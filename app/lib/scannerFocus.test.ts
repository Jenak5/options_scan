import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as alertsGet } from "@/app/api/alerts/route";
import { GET as candleGet } from "@/app/api/cron/candles/route";
import { GET as noteGet } from "@/app/api/cron/daily-note/route";
import { GET as eodGet } from "@/app/api/cron/eod-flow/route";
import { GET as gexGet } from "@/app/api/cron/gex/route";
import { GET as flowGet } from "@/app/api/flow/route";
import { GET as focusGet, POST as focusPost } from "@/app/api/scan/focus/route";
import { middleware } from "@/middleware";
import * as candleJob from "@/app/lib/candleJob";
import * as dayTally from "@/app/lib/dayTally";
import * as eodJob from "@/app/lib/eodFlowJob";
import * as flowScan from "@/app/lib/flowScan";
import * as gexJob from "@/app/lib/gexJob";
import * as pageScan from "@/app/lib/pageScan";
import { readScanPauseView, setScanPaused } from "@/app/lib/scanPause";
import {
  SCANNER_FOCUS_SKIP_REASON,
  parseScannerFocusBook,
  readScannerFocusView,
  setScannerFocus,
} from "@/app/lib/scannerFocus";
import { clearMemoryStoreForTests, readScanPauseText } from "@/app/lib/schwabStore";
import * as schwabStore from "@/app/lib/schwabStore";
import * as telegram from "@/app/lib/telegram";

const SKIP = { skipped: true, reason: SCANNER_FOCUS_SKIP_REASON };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clearMemoryStoreForTests();
});

describe("scanner focus book", () => {
  it("defaults a missing document to AVWAP + gamma and keeps the scan pause document alone", async () => {
    expect(parseScannerFocusBook(null)).toEqual({ version: 1, background: "avwap-gamma-only" });
    expect(parseScannerFocusBook("{\"version\":1}")).toEqual({ version: 1, background: "avwap-gamma-only" });
    expect(parseScannerFocusBook("{")).toBeNull();
    expect(parseScannerFocusBook("{\"background\":\"sideways\"}")).toBeNull();
    expect(await readScannerFocusView()).toEqual({
      background: "avwap-gamma-only",
      limited: true,
      storeUnreadable: false,
    });

    expect(await setScanPaused(true)).toBe(true);
    const pauseText = await readScanPauseText();
    expect(await setScannerFocus("all")).toBe(true);
    expect(await readScanPauseText()).toBe(pauseText);
    expect((await readScanPauseView()).paused).toBe(true);
    expect(await readScannerFocusView()).toMatchObject({ background: "all", limited: false, storeUnreadable: false });
  });

  it("accepts the health bearer, rejects a bad bearer, and reads back the write", async () => {
    vi.stubEnv("HEALTH_TOKEN", "health-token");
    vi.stubEnv("CRON_SECRET", "cron-token");
    const open = await middleware(new NextRequest("https://options-scan.vercel.app/api/scan/focus"));
    expect(open.status).not.toBe(401);
    expect(open.headers.get("location")).toBeNull();

    const denied = await focusGet(new NextRequest("https://options-scan.vercel.app/api/scan/focus"));
    expect(denied.status).toBe(401);
    const cronBearer = await focusPost(jsonRequest("https://options-scan.vercel.app/api/scan/focus", "cron-token", { background: "all" }));
    expect(cronBearer.status).toBe(401);

    const first = await focusGet(authed("https://options-scan.vercel.app/api/scan/focus", "health-token"));
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ background: "avwap-gamma-only", limited: true, storeUnreadable: false });

    const bad = await focusPost(jsonRequest("https://options-scan.vercel.app/api/scan/focus", "health-token", { background: "paused" }));
    expect(bad.status).toBe(400);
    const empty = await focusPost(new NextRequest("https://options-scan.vercel.app/api/scan/focus", {
      method: "POST",
      headers: { authorization: "Bearer health-token", "content-type": "application/json" },
      body: "not-json",
    }));
    expect(empty.status).toBe(400);

    const saved = await focusPost(jsonRequest("https://options-scan.vercel.app/api/scan/focus", "health-token", { background: "all" }));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true, background: "all", limited: false });
    const again = await focusGet(authed("https://options-scan.vercel.app/api/scan/focus", "health-token"));
    expect(await again.json()).toMatchObject({ background: "all", limited: false, storeUnreadable: false });

    const back = await focusPost(jsonRequest("https://options-scan.vercel.app/api/scan/focus", "health-token", { background: "avwap-gamma-only" }));
    expect(await back.json()).toMatchObject({ ok: true, background: "avwap-gamma-only", limited: true });
  });
});

describe("background jobs under scanner focus", () => {
  it("skips the separate crons, the flow page, and the alert scan without fetching or sending", async () => {
    vi.stubEnv("CRON_SECRET", "cron-token");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("should not be called"));
    const gex = vi.spyOn(gexJob, "runGexJob");
    const eod = vi.spyOn(eodJob, "runEodFlowJob");
    const candles = vi.spyOn(candleJob, "runCandleJob");
    const note = vi.spyOn(dayTally, "deliverDailyNote");
    const scan = vi.spyOn(flowScan, "scanEstimatedFlow");
    const record = vi.spyOn(pageScan, "recordFlowPageSession");
    const send = vi.spyOn(telegram, "sendTelegramAlert");

    const gexResponse = await gexGet(authed("https://options-scan.vercel.app/api/cron/gex?manual=true"));
    const eodResponse = await eodGet(authed("https://options-scan.vercel.app/api/cron/eod-flow?manual=true"));
    const candleResponse = await candleGet(authed("https://options-scan.vercel.app/api/cron/candles?manual=true"));
    const noteResponse = await noteGet(authed("https://options-scan.vercel.app/api/cron/daily-note?manual=true"));
    const flowResponse = await flowGet(authed("https://options-scan.vercel.app/api/flow"));
    const alertResponse = await alertsGet(authed("https://options-scan.vercel.app/api/alerts?action=scan"));

    for (const response of [gexResponse, eodResponse, candleResponse, noteResponse, flowResponse, alertResponse]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(SKIP);
    }
    expect(gex).not.toHaveBeenCalled();
    expect(eod).not.toHaveBeenCalled();
    expect(candles).not.toHaveBeenCalled();
    expect(note).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(SCANNER_FOCUS_SKIP_REASON);
  });

  it("runs those jobs again when the stored focus is all", async () => {
    vi.stubEnv("CRON_SECRET", "cron-token");
    expect(await setScannerFocus("all")).toBe(true);
    const gex = vi.spyOn(gexJob, "runGexJob").mockResolvedValue({
      ok: true, skipped: null, reason: null, date: "2026-12-08", saved: [], pending: null,
    });
    const eod = vi.spyOn(eodJob, "runEodFlowJob").mockResolvedValue({
      ok: true, skipped: null, reason: null, date: "2026-12-07", saved: [], pending: null, remainingChunks: 0, errors: [],
    });
    const candles = vi.spyOn(candleJob, "runCandleJob").mockResolvedValue({
      ok: true, alerts: 0, fetched: 0, processed: 0, remaining: 0, daysWritten: 0, daysSkipped: 0,
      errors: 0, errorNotes: [], errorSample: null, rateLimited: false,
    });
    const note = vi.spyOn(dayTally, "deliverDailyNote").mockResolvedValue({
      sent: true, note: "Options scanner today: fixture", date: "2026-12-07",
    });
    const scan = vi.spyOn(flowScan, "scanEstimatedFlow").mockResolvedValue({
      rows: [], scannedAt: Date.now(), cached: false, watchlist: [], errors: [],
      chainInterest: { openInterest: {}, tickers: [] },
    });

    const gexBody = await (await gexGet(authed("https://options-scan.vercel.app/api/cron/gex?manual=true"))).json();
    const eodBody = await (await eodGet(authed("https://options-scan.vercel.app/api/cron/eod-flow?manual=true"))).json();
    const candleBody = await (await candleGet(authed("https://options-scan.vercel.app/api/cron/candles?manual=true"))).json();
    const noteBody = await (await noteGet(authed("https://options-scan.vercel.app/api/cron/daily-note?manual=true"))).json();
    const flowBody = await (await flowGet(authed("https://options-scan.vercel.app/api/flow"))).json();
    const alertBody = await (await alertsGet(authed("https://options-scan.vercel.app/api/alerts?action=scan"))).json();

    expect(gexBody.reason).not.toBe(SCANNER_FOCUS_SKIP_REASON);
    expect(eodBody.reason).not.toBe(SCANNER_FOCUS_SKIP_REASON);
    expect(candleBody.reason).not.toBe(SCANNER_FOCUS_SKIP_REASON);
    expect(noteBody.sent).toBe(true);
    expect(flowBody.reason).not.toBe(SCANNER_FOCUS_SKIP_REASON);
    expect(alertBody.reason).not.toBe(SCANNER_FOCUS_SKIP_REASON);
    expect(gex).toHaveBeenCalled();
    expect(eod).toHaveBeenCalled();
    expect(candles).toHaveBeenCalled();
    expect(note).toHaveBeenCalled();
    expect(scan).toHaveBeenCalled();
  });

  it("fails safe to AVWAP + gamma when the focus store cannot be read", async () => {
    vi.stubEnv("CRON_SECRET", "cron-token");
    vi.spyOn(console, "info").mockImplementation(() => {});
    const gex = vi.spyOn(gexJob, "runGexJob");
    const state = vi.spyOn(schwabStore, "readScannerFocusState");
    state.mockResolvedValue("unreadable");
    const response = await gexGet(authed("https://options-scan.vercel.app/api/cron/gex?manual=true"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(SKIP);
    expect(gex).not.toHaveBeenCalled();

    state.mockResolvedValue("ok");
    vi.spyOn(schwabStore, "readScannerFocusText").mockResolvedValue("{");
    const corrupt = await eodGet(authed("https://options-scan.vercel.app/api/cron/eod-flow?manual=true"));
    expect(corrupt.status).toBe(200);
    expect(await corrupt.json()).toEqual(SKIP);

    state.mockRejectedValue(new Error("blob down"));
    const thrown = await candleGet(authed("https://options-scan.vercel.app/api/cron/candles?manual=true"));
    expect(thrown.status).toBe(200);
    expect(await thrown.json()).toEqual(SKIP);
  });

  it("leaves the 5-minute cron, gamma, and the AVWAP repeat path ungated, and keeps the cron schedule", () => {
    const cron = readFileSync(resolve(process.cwd(), "app/api/cron/route.ts"), "utf8");
    expect(cron).not.toContain("scannerFocus");
    expect(cron).toContain("runAvwapPaper");
    expect(cron).toContain("runGamma0dte");
    expect(readFileSync(resolve(process.cwd(), "app/api/gamma-0dte/route.ts"), "utf8")).not.toContain("scannerFocus");
    expect(readFileSync(resolve(process.cwd(), "app/api/cron/avwap-repeat/route.ts"), "utf8")).not.toContain("scannerFocus");
    expect(readFileSync(resolve(process.cwd(), "app/api/telegram/webhook/route.ts"), "utf8")).not.toContain("scannerFocus");
    const vercel = readFileSync(resolve(process.cwd(), "vercel.json"), "utf8");
    expect(vercel).toContain("/api/cron/gex");
    expect(vercel).toContain("/api/cron/eod-flow");
    expect(vercel).toContain("/api/cron/candles");
    expect(vercel).toContain("/api/cron/daily-note");
  });
});

function authed(url: string, token = "cron-token"): NextRequest {
  return new NextRequest(url, { headers: { authorization: `Bearer ${token}` } });
}

function jsonRequest(url: string, token: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
