import {
  GAMMA_DAILY_STOP_LOSSES,
  closedBeyond,
  contractsUnderCap,
  entryBlockReason,
  entrySet,
  exitCredit,
  feeFor,
  legKey,
  nyClock,
  onOriginalSide,
  productFor,
  quoteAt,
  regimeFor,
  singleQuoteSkip,
  skipOf,
  tradeBlock,
  GAMMA_UNDERLYINGS,
  type GammaLevel,
  type GammaSkip,
  type GammaTrade,
  type GammaUnderlying,
  type LevelSet,
  type PriceBar,
  type QuotePrint,
} from "@/app/lib/gamma0dte";
import { roundCents } from "@/app/lib/gamma0dteFees";

/**
 * Gamma 0DTE v2 ("fixed rules") paper book. Paper only. It never places an order and never sends Telegram.
 * It reads the same gamma levels and 3-minute bars as the live book and only changes how a trade is entered and managed.
 *
 *  1. Negative gamma only: the entry bar must close below the gamma flip (call or put).
 *  2. Break and retest: a 3-minute close through the wall, then within 1 to 3 bars a bar that wicks back to within
 *     0.05% of the wall and still closes beyond it, with every close since the break beyond the wall. Enter at that close.
 *  3. The stop is not the entry line: it is a 3-minute close back through the wall by 0.03% of the wall price.
 *  4. Profit lock: once the option's bid has been 50% above the entry price, a bid back at or below the entry price exits.
 *  5. Same as the live book: one simple long call or put, $875 cap with fees, skip the first 15 minutes, FOMC and CPI morning,
 *     last entry 3:25 PM ET, target is the next shelf on a 3-minute close, exit at the 3:54 PM ET close, two losses stop the
 *     underlying for the day, each wall trades once.
 */
export const GAMMA_V2_ID = "gamma-0dte-v2-fixed";
export const V2_RETEST_MAX_BARS = 3;
export const V2_RETEST_TOUCH = 0.0005;
export const V2_STOP_BUFFER = 0.0003;
export const V2_LOCK_MFE = 0.5;
const FINAL_MINUTE = 15 * 60 + 54;

export const V2_RULES: readonly string[] = [
  "Trade only when the entry bar closes below the gamma flip (negative gamma). Calls and puts.",
  "Break and retest: a 3-minute close through the call or put wall, then within 1 to 3 bars a bar that wicks back to within 0.05% of the wall and still closes beyond it. Every close since the break must be beyond the wall. Buy at that close.",
  "Stop: a 3-minute close back through the wall by 0.03% of the wall price. A penny back across the line does not stop the trade.",
  "Profit lock: after the option bid has been 50% above the entry price, a bid at or below the entry price sells it.",
  "Target: a 3-minute close at the next gamma shelf. Final exit at the 3:54 PM ET close.",
  "Same as the live book: one simple long call or put, never a spread. $875 cap including fees. No entries in the first 15 minutes, on FOMC days or CPI mornings, or after 3:25 PM ET. Two losses stop that ticker for the day. Each wall trades once.",
  "Paper only. No orders and no Telegram.",
];

export type V2ExitReason = "stop" | "target" | "final" | "lock";

export interface V2Trade extends Omit<GammaTrade, "exitReason"> {
  exitReason: V2ExitReason | null;
  /** Underlying price the stop watches. */
  stopLine: number;
  /** Highest option bid minus the entry price, per share. */
  optionMfe: number;
  /** Bar close of the break that this retest followed. */
  breakCloseMs: number;
}

export interface V2DayResult {
  trades: V2Trade[];
  skips: GammaSkip[];
}

export function v2StopLine(kind: "call" | "put", wall: number): number {
  return kind === "call" ? wall - wall * V2_STOP_BUFFER : wall + wall * V2_STOP_BUFFER;
}

/** A retest at bar i: the most recent break was 1 to 3 bars ago, every close since is beyond the wall, and this bar wicked back to the wall. */
export function retestAt(level: Pick<GammaLevel, "side" | "zoneLow" | "zoneHigh" | "strike">, bars: readonly PriceBar[], i: number): { ok: boolean; breakCloseMs: number | null } {
  const wall = level.strike;
  for (let j = i - 1; j >= Math.max(1, i - V2_RETEST_MAX_BARS); j--) {
    const broke = onOriginalSide(level, bars[j - 1].c) && closedBeyond(level, bars[j].c);
    if (!broke) continue;
    let held = true;
    for (let k = j; k <= i; k++) if (!closedBeyond(level, bars[k].c)) held = false;
    const bar = bars[i];
    const touched = level.side === "above" ? bar.l <= wall + wall * V2_RETEST_TOUCH : bar.h >= wall - wall * V2_RETEST_TOUCH;
    return { ok: held && touched, breakCloseMs: bars[j].closeMs };
  }
  return { ok: false, breakCloseMs: null };
}

export function simulateV2Day(input: {
  sessionDate: string;
  sets: readonly LevelSet[];
  bars: Partial<Record<GammaUnderlying, readonly PriceBar[]>>;
  quotes: ReadonlyMap<string, readonly QuotePrint[]>;
  nowMs: number;
}): V2DayResult {
  const trades: V2Trade[] = [];
  const skips: GammaSkip[] = [];
  for (let u = 0; u < GAMMA_UNDERLYINGS.length; u++) runV2(input, GAMMA_UNDERLYINGS[u], trades, skips);
  return { trades, skips };
}

function asLive(trade: V2Trade): GammaTrade {
  return trade as unknown as GammaTrade;
}

function runV2(
  input: Parameters<typeof simulateV2Day>[0],
  underlying: GammaUnderlying,
  trades: V2Trade[],
  skips: GammaSkip[],
): void {
  const bars = (input.bars[underlying] ?? [])
    .filter((bar) => bar.closeMs <= input.nowMs && nyClock(bar.closeMs)?.date === input.sessionDate)
    .slice()
    .sort((a, b) => a.closeMs - b.closeMs);
  const sets = input.sets.filter((set) => set.underlying === underlying);
  const traded = new Set<string>();
  let open: V2Trade | null = null;
  let losses = 0;
  let stopped = false;
  const expiration = input.sessionDate;
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i];
    if (open) {
      const trade: V2Trade = open;
      const long = trade.kind === "call";
      const stop = long ? bar.c <= trade.stopLine : bar.c >= trade.stopLine;
      const target = long ? bar.c >= trade.shortStrike : bar.c <= trade.shortStrike;
      const final = nyClock(bar.closeMs)?.minutes === FINAL_MINUTE;
      const quote = quoteAt(input.quotes, legKey(underlying, expiration, trade.longStrike, trade.kind), bars, i, "back");
      if (quote) trade.optionMfe = Math.max(trade.optionMfe, quote.bid - trade.entryDebit);
      const lock = quote != null && trade.optionMfe >= trade.entryDebit * V2_LOCK_MFE && quote.bid <= trade.entryDebit;
      if (!(stop || target || final || lock)) continue;
      const priced = exitCredit(asLive(trade), bars, i, input.quotes, underlying, expiration);
      if (!priced) continue;
      const fees = feeFor(asLive(trade), priced.longBid, trade.sessionDate);
      const pnl = fees == null ? null : roundCents((priced.credit - trade.entryDebit) * 100 * trade.contracts - fees.exact);
      trades.push({
        ...trade,
        exitCloseMs: priced.closeMs,
        exitCredit: Math.max(0, priced.credit),
        exitReason: target ? "target" : stop ? "stop" : lock ? "lock" : "final",
        latePrice: priced.late,
        fees: fees?.dollars ?? null,
        pnl,
      });
      open = null;
      if ((pnl ?? 0) < 0) {
        losses += 1;
        if (losses >= GAMMA_DAILY_STOP_LOSSES) stopped = true;
      } else losses = 0;
      continue;
    }
    const active = entrySet(sets, bar);
    const block = entryBlockReason(input.sessionDate, bar.closeMs);
    const walls = active ? active.levels.filter((level) => level.tradable && (level.kind === "call-wall" || level.kind === "put-wall")) : [];
    for (let w = 0; w < walls.length; w++) {
      const level = walls[w];
      if (traded.has(level.id)) continue;
      if (!closedBeyond(level, bar.c)) continue;
      const retest = retestAt(level, bars, i);
      if (!retest.ok || retest.breakCloseMs == null) continue;
      const reason = tradeBlock(block, active, level, stopped, traded);
      if (reason) {
        skips.push(skipOf(level, bar, reason));
        continue;
      }
      const regime = regimeFor(bar.c, level.flip, level.totalNetGex);
      if (regime !== "-") {
        skips.push(skipOf(level, bar, regime === "unknown" ? "regime unknown" : "positive gamma"));
        continue;
      }
      const side = level.kind === "put-wall" ? "put" : "call";
      const quote = quoteAt(input.quotes, legKey(underlying, expiration, level.strike, side), bars, i, "back");
      const quoteSkip = singleQuoteSkip(quote);
      if (quoteSkip || !quote) {
        skips.push(skipOf(level, bar, quoteSkip ?? "missing quote"));
        continue;
      }
      if (!(quote.ask > 0)) {
        skips.push(skipOf(level, bar, "no debit"));
        continue;
      }
      const count = contractsUnderCap(quote.ask, productFor(underlying), level.sessionDate);
      if (count < 1) {
        skips.push(skipOf(level, bar, "over cap"));
        continue;
      }
      traded.add(level.id);
      open = {
        id: `${level.sessionDate}|v2|${level.id}|${bar.closeMs}`,
        sessionDate: level.sessionDate,
        underlying,
        source: level.source,
        mode: "paper",
        structure: "single",
        kind: side,
        longStrike: level.strike,
        shortStrike: level.nextShelf as number,
        expiration,
        contracts: count,
        entryCloseMs: bar.closeMs,
        entryDebit: quote.ask,
        longAsk: quote.ask,
        shortBid: 0,
        exitCloseMs: null,
        exitCredit: null,
        exitReason: null,
        latePrice: false,
        fees: null,
        pnl: null,
        regime,
        levelId: level.id,
        spreadMfe: null,
        spreadMae: null,
        stopLine: v2StopLine(side, level.strike),
        optionMfe: 0,
        breakCloseMs: retest.breakCloseMs,
      };
      break;
    }
  }
  if (open) trades.push(open);
}

export interface V2Day {
  date: string;
  settled: boolean;
  trades: V2Trade[];
  skips: GammaSkip[];
}

export interface V2Book {
  id: string;
  version: 1;
  updatedAt: string | null;
  days: V2Day[];
}

export function emptyV2Book(): V2Book {
  return { id: GAMMA_V2_ID, version: 1, updatedAt: null, days: [] };
}

export function parseV2Book(text: string | null): V2Book | null {
  if (text == null || text.trim() === "") return null;
  try {
    const raw = JSON.parse(text) as Partial<V2Book>;
    if (!raw || !Array.isArray(raw.days)) return null;
    const days: V2Day[] = [];
    for (let i = 0; i < raw.days.length; i++) {
      const row = raw.days[i] as Partial<V2Day>;
      if (!row || typeof row.date !== "string" || !Array.isArray(row.trades)) continue;
      days.push({ date: row.date, settled: row.settled === true, trades: row.trades as V2Trade[], skips: Array.isArray(row.skips) ? row.skips : [] });
    }
    return { id: GAMMA_V2_ID, version: 1, updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null, days };
  } catch {
    return null;
  }
}

export interface V2Totals {
  underlying: GammaUnderlying | "ALL";
  trades: number;
  wins: number;
  losses: number;
  pnl: number;
}

export function v2Totals(book: V2Book): V2Totals[] {
  const closed = book.days.flatMap((day) => day.trades).filter((trade) => trade.pnl != null);
  const names: Array<GammaUnderlying | "ALL"> = [...GAMMA_UNDERLYINGS, "ALL"];
  return names.map((name) => {
    const rows = name === "ALL" ? closed : closed.filter((trade) => trade.underlying === name);
    const pnls = rows.map((trade) => trade.pnl as number);
    return {
      underlying: name,
      trades: rows.length,
      wins: pnls.filter((value) => value > 0).length,
      losses: pnls.filter((value) => value < 0).length,
      pnl: roundCents(pnls.reduce((sum, value) => sum + value, 0)),
    };
  });
}

/** Skips by reason, so the page can show what the new filters turned away. */
export function v2SkipCounts(book: V2Book): Record<string, number> {
  const out: Record<string, number> = {};
  const skips = book.days.flatMap((day) => day.skips);
  for (let i = 0; i < skips.length; i++) out[skips[i].reason] = (out[skips[i].reason] ?? 0) + 1;
  return out;
}
