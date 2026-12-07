import { NextRequest, NextResponse } from "next/server";
import { verdictBanner } from "@/app/lib/alertConfig";
import { loadAlertBook, loadRiskStatus } from "@/app/lib/alertStore";
import { denyIfUnauthorized } from "@/app/lib/auth";
import {
  FLOW_DISCLAIMER,
  FLOW_LIQUIDITY_RULES,
  TICKER_GROUP_PAUSE_MS,
  filterFlowRows,
  isFlowTicker,
  pauseBetweenTickerGroups,
  watchlistChunk,
  watchlistFromEnv,
  watchlistOverrideNote,
} from "@/app/lib/flow";
import { pinTodayAlerts } from "@/app/lib/flowAlerts";
import { scanEstimatedFlow } from "@/app/lib/flowScan";
import { preferredDataSource } from "@/app/lib/dataSourcePref";
import { providerFailureText } from "@/app/lib/providerCopy";
import { BothSourcesFailedError, isSchwabBackupMiss } from "@/app/lib/marketData";
import { chicagoDate, isChicagoMarketHours, isMarketDay, isNyseHoliday } from "@/app/lib/marketHours";
import { noteBrowserScan, recordFlowPageSession } from "@/app/lib/pageScan";
import { backgroundLimitedToAvwapGamma, scannerFocusSkippedBody } from "@/app/lib/scannerFocus";
import { formatScanRunLine, normalizeSkippedTickers } from "@/app/lib/scanHealth";
import { SchwabConfigError, SchwabNotConnectedError } from "@/app/lib/schwab";
import { withBlobReadCache } from "@/app/lib/schwabStore";
import { gradeFlowRow } from "@/app/lib/verdict";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Estimated flow from Schwab chains.
 * Session required. Read-only. No order endpoint.
 */
export async function GET(request: NextRequest) {
  return withBlobReadCache(() => handleFlow(request));
}

async function handleFlow(request: NextRequest) {
  const denied = await denyIfUnauthorized(request);
  if (denied) return denied;
  if (await backgroundLimitedToAvwapGamma()) {
    return NextResponse.json(scannerFocusSkippedBody());
  }

  const params = request.nextUrl.searchParams;
  const ticker = (params.get("ticker") || "").trim().toUpperCase();
  const minPremium = nonNegative(params.get("minPremium") ?? params.get("min_premium"), 0);
  const otmOnly = params.get("otmOnly") === "true" || params.get("is_otm") === "true";
  const liquidOnly = params.get("liquidOnly") !== "false";
  const limit = boundedInt(params.get("limit"), 80, 1, 200);
  const fresh = params.get("fresh") === "true";
  const offset = boundedInt(params.get("offset"), 0, 0, 10_000);

  const fullWatchlist = watchlistFromEnv(process.env.FLOW_WATCHLIST);
  let tickers: string[];
  let scanComplete = true;
  let nextOffset = fullWatchlist.length;
  if (ticker) {
    if (!isFlowTicker(ticker)) return NextResponse.json({ error: "Enter a ticker" }, { status: 400 });
    tickers = [ticker];
  } else {
    const chunk = watchlistChunk(fullWatchlist, offset);
    tickers = chunk.tickers;
    scanComplete = chunk.complete;
    nextOffset = chunk.nextOffset;
  }

  if (!ticker && offset > 0) await pauseBetweenTickerGroups();

  try {
    const now = new Date();
    const scan = await scanEstimatedFlow({
      tickers,
      bypassCache: fresh,
      reuseRecentChains: true,
      groupPauseMs: TICKER_GROUP_PAUSE_MS,
    });
    const skippedNames = normalizeSkippedTickers(scan.errors.map((item) => item.ticker));
    const pageOutcome = skippedNames.length > 0 ? "partial" as const : "success" as const;
    const risk = await loadRiskStatus(now);
    const losses = risk.stop.consecutiveLosses;
    const graded = filterFlowRows(scan.rows, { minPremium, otmOnly, liquidOnly, limit })
      .map((row) => ({ ...row, verdict: gradeFlowRow(row, losses), alertId: null as string | null }));
    const inSession = isMarketDay(now) && isChicagoMarketHours(now);
    let recorded = { saved: 0, opened: 0, marked: 0, closed: 0 };
    if (inSession) {
      try {
        recorded = await recordFlowPageSession(scan.rows, scan.chainInterest, losses, now);
        const touched = recorded.opened > 0 || recorded.marked > 0 || recorded.closed > 0;
        await noteBrowserScan(now, touched ? now.getTime() : null, pageOutcome, skippedNames);
        console.info(formatScanRunLine({
          outcome: pageOutcome,
          tickers: scan.watchlist.length,
          alertsSaved: recorded.saved,
          shadowsOpened: recorded.opened,
          shadowsMarked: recorded.marked,
          shadowsClosed: recorded.closed,
          reason: scan.cached ? "Flow page, cached chain" : "Flow page",
        }));
      } catch {
        console.info(formatScanRunLine({
          outcome: "failed",
          tickers: scan.watchlist.length,
          alertsSaved: 0,
          shadowsOpened: 0,
          shadowsMarked: 0,
          shadowsClosed: 0,
          reason: "Flow page could not save shadows",
        }));
      }
    } else {
      console.info(formatScanRunLine({
        outcome: pageOutcome,
        tickers: scan.watchlist.length,
        alertsSaved: 0,
        shadowsOpened: 0,
        shadowsMarked: 0,
        shadowsClosed: 0,
        reason: isNyseHoliday(now) ? "Flow page, market holiday" : "Flow page, outside Central market hours",
      }));
    }
    let data = graded;
    try {
      const book = await loadAlertBook();
      data = pinTodayAlerts(graded, book.records, chicagoDate(now), now, ticker, tickers);
    } catch {
      data = graded;
    }
    return NextResponse.json({
      data,
      disclaimer: FLOW_DISCLAIMER,
      verdictBanner: verdictBanner(),
      consecutiveLosses: losses,
      dailyStop: risk.stop.dailyStop,
      weeklyNote: risk.weeklyNote,
      connected: true,
      cached: scan.cached,
      scannedAt: scan.scannedAt,
      watchlist: fullWatchlist,
      watchlistNote: watchlistOverrideNote(process.env.FLOW_WATCHLIST),
      scanComplete,
      nextOffset,
      errors: scan.errors,
      skipped: skippedNames,
      liquidity: { ...FLOW_LIQUIDITY_RULES, liquidOnly },
    });
  } catch (err) {
    if (preferredDataSource() === "tastytrade" && isSchwabBackupMiss(err)) {
      const skipped = err instanceof BothSourcesFailedError ? [err.label] : [];
      return NextResponse.json({
        data: [],
        disclaimer: FLOW_DISCLAIMER,
        verdictBanner: verdictBanner(),
        connected: true,
        errors: skipped.map((ticker) => ({
          ticker,
          message: err instanceof Error ? err.message.slice(0, 180) : "skipped",
        })),
        skipped,
      });
    }
    if (err instanceof SchwabNotConnectedError) {
      return NextResponse.json({
        error: err.message,
        reconnect: "/api/schwab/connect",
        connected: false,
        disclaimer: FLOW_DISCLAIMER,
        verdictBanner: verdictBanner(),
      }, { status: 409 });
    }
    if (err instanceof SchwabConfigError) {
      return NextResponse.json({
        error: err.message,
        connected: false,
        disclaimer: FLOW_DISCLAIMER,
        verdictBanner: verdictBanner(),
      }, { status: 503 });
    }
    const message = providerFailureText(
      err,
      preferredDataSource() === "tastytrade" ? "Tastytrade market data request failed. Tap Refresh to retry." : "Schwab market data request failed",
    );
    // Only a Schwab-only setup includes a reconnect URL. A Tastytrade miss names Tastytrade.
    return NextResponse.json({ error: message, connected: preferredDataSource() === "tastytrade" }, { status: 502 });
  }
}

function nonNegative(value: string | null, fallback: number): number {
  if (value == null || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

function boundedInt(value: string | null, fallback: number, min: number, max: number): number {
  const parsed = value == null ? Number.NaN : Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
