import { describe, expect, it } from "vitest";
import { GAMMA_SOURCE_CORE, legKey, levelOf, nyWallTimeMs, type LevelSet, type PriceBar, type QuotePrint } from "@/app/lib/gamma0dte";
import { V2_STOP_BUFFER, emptyV2Book, parseV2Book, retestAt, simulateV2Day, v2StopLine, v2Totals } from "@/app/lib/gamma0dteV2";

const DATE = "2026-12-08";
const T0 = nyWallTimeMs(DATE, 10, 0) as number;
const BAR = 180_000;

function bar(i: number, o: number, h: number, l: number, c: number): PriceBar {
  return { closeMs: T0 + i * BAR, o, h, l, c };
}

function putSet(flip: number): LevelSet {
  const base = { source: GAMMA_SOURCE_CORE, underlying: "QQQ" as const, set: 1 as const, regime: "-" as const, totalNetGex: -1, flip, spot: 101, dataCloseMs: T0 - BAR, sessionDate: DATE };
  const wall = levelOf(base, "put-wall", "below", 100, 100, 98, true, null);
  return {
    id: "s", source: GAMMA_SOURCE_CORE, set: 1, underlying: "QQQ", sessionDate: DATE, builtAtMs: T0 - BAR, dataCloseMs: T0 - BAR, spot: 101,
    coverage: 100, usableContracts: 10, usableStrikes: 10, inBand: 10, totalNetGex: -1, flip, regime: "-", callWall: null, putWall: 100,
    callShelves: [], putShelves: [98], callControl: null, putControl: null, valid: true, rejectReason: null, late: false, basis: "own", basisNote: null, levels: [wall],
  } as LevelSet;
}

function quotes(ask: number, bids: Record<number, number>): Map<string, QuotePrint[]> {
  const prints: QuotePrint[] = [];
  for (let i = 0; i < 12; i++) {
    const bid = bids[i] ?? ask - 0.04;
    prints.push({ closeMs: T0 + i * BAR, bid, ask: Math.max(ask, bid + 0.04) });
  }
  return new Map([[legKey("QQQ", DATE, 100, "put"), prints]]);
}

describe("v2 retest and stop", () => {
  const bars = [
    bar(0, 101, 101.2, 100.8, 101),
    bar(1, 101, 101, 99.7, 99.8),
    bar(2, 99.8, 100.05, 99.6, 99.7),
    bar(3, 99.7, 99.8, 99.2, 99.3),
    bar(4, 99.3, 99.4, 99.0, 99.1),
  ];

  it("enters on the retest bar, not on the first close through the wall", () => {
    const level = putSet(100.5).levels[0];
    expect(retestAt(level, bars, 1).ok).toBe(false);
    const hit = retestAt(level, bars, 2);
    expect(hit.ok).toBe(true);
    const res = simulateV2Day({ sessionDate: DATE, sets: [putSet(100.5)], bars: { QQQ: bars }, quotes: quotes(1.5, { 4: 2.4 }), nowMs: Number.POSITIVE_INFINITY });
    expect(res.trades).toHaveLength(1);
    expect(res.trades[0].entryCloseMs).toBe(bars[2].closeMs);
    expect(res.trades[0].structure).toBe("single");
  });

  it("skips above the flip", () => {
    const res = simulateV2Day({ sessionDate: DATE, sets: [putSet(99)], bars: { QQQ: bars }, quotes: quotes(1.5, {}), nowMs: Number.POSITIVE_INFINITY });
    expect(res.trades).toHaveLength(0);
    expect(res.skips.some((skip) => skip.reason === "positive gamma")).toBe(true);
  });

  it("a penny back through the wall does not stop it, the buffer does", () => {
    const wick = [bars[0], bars[1], bars[2], bar(3, 99.7, 100.1, 99.6, 100.02), bar(4, 100, 100.05, 99.4, 99.5)];
    const kept = simulateV2Day({ sessionDate: DATE, sets: [putSet(100.5)], bars: { QQQ: wick }, quotes: quotes(1.5, {}), nowMs: Number.POSITIVE_INFINITY });
    expect(kept.trades[0].exitReason).toBeNull();
    const stopLine = v2StopLine("put", 100);
    expect(stopLine).toBeCloseTo(100 + 100 * V2_STOP_BUFFER, 6);
    const hit = [bars[0], bars[1], bars[2], bar(3, 99.7, 100.2, 99.6, 100.05), bar(4, 100, 100.1, 99.9, 100.04)];
    const out = simulateV2Day({ sessionDate: DATE, sets: [putSet(100.5)], bars: { QQQ: hit }, quotes: quotes(1.5, {}), nowMs: Number.POSITIVE_INFINITY });
    expect(out.trades[0].exitReason).toBe("stop");
  });

  it("the profit lock sells at breakeven after a 50% bid gain", () => {
    const run = [bars[0], bars[1], bars[2], bar(3, 99.7, 99.8, 99.2, 99.3), bar(4, 99.4, 99.9, 99.3, 99.8)];
    const res = simulateV2Day({ sessionDate: DATE, sets: [putSet(100.5)], bars: { QQQ: run }, quotes: quotes(1.5, { 3: 2.4, 4: 1.5 }), nowMs: Number.POSITIVE_INFINITY });
    expect(res.trades[0].exitReason).toBe("lock");
    expect(res.trades[0].exitCredit).toBe(1.5);
  });

  it("respects the $875 cap", () => {
    const res = simulateV2Day({ sessionDate: DATE, sets: [putSet(100.5)], bars: { QQQ: bars }, quotes: quotes(9.5, {}), nowMs: Number.POSITIVE_INFINITY });
    expect(res.trades).toHaveLength(0);
    expect(res.skips.some((skip) => skip.reason === "over cap")).toBe(true);
  });

  it("parses and totals a stored book", () => {
    expect(parseV2Book("not json")).toBeNull();
    expect(v2Totals(emptyV2Book()).find((row) => row.underlying === "ALL")?.trades).toBe(0);
  });
});
