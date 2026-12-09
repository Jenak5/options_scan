import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { candleSubscriptionSymbol } from "@/app/lib/optionStreamer";
import {
  GAMMA_FEES,
  TODO_ORF_RATE_ROUNDED,
  TODO_SEC_ON_INDEX_SALES,
  TODO_SPXW_CBOE_FEE_UNVERIFIED,
  singleLegFeeComponents,
  singleLegFees,
  singleLegFixedFees,
  spreadFees,
  spreadFixedFees,
} from "@/app/lib/gamma0dteFees";
import {
  GAMMA_INITIAL_MODE,
  GAMMA_SOURCE_CORE,
  GAMMA_SOURCE_QQQ_MAPPED,
  barsFromCandles,
  buildLevelSet,
  closedBeyond,
  emptyGammaBook,
  emptyGammaDay,
  entryBlockReason,
  levelOf,
  mapQqqPrice,
  mapQqqSetToTqqq,
  nyWallTimeMs,
  onOriginalSide,
  pickWalls,
  paperTotals,
  parseGammaBook,
  rebuildDay,
  regimeFor,
  scoreLevel,
  sessionEligibility,
  sessionTags,
  contractsUnderCap,
  simulateDay,
  yearsToFourPm,
  zeroDteFlip,
  type GammaContract,
  type GammaLevel,
  type LevelSet,
  type PriceBar,
  type QuotePrint,
} from "@/app/lib/gamma0dte";
import { formatGammaEntryAlert } from "@/app/lib/gamma0dteAlert";
import { runGamma0dte } from "@/app/lib/gamma0dteRun";

const DAY = "2026-12-08";

function at(date: string, hour: number, minute: number): number {
  const ms = nyWallTimeMs(date, hour, minute);
  if (ms == null) throw new Error(`no clock ${date} ${hour}:${minute}`);
  return ms;
}

function bar(date: string, hour: number, minute: number, close: number, low = close - 1, high = close + 1): PriceBar {
  return { closeMs: at(date, hour, minute), o: close, h: high, l: low, c: close };
}

function contract(root: string, expiration: string, strike: number, putCall: "call" | "put", gex: number, spot: number): GammaContract {
  const sign = putCall === "call" ? 1 : -1;
  const openInterest = 10;
  const gamma = gex / (sign * openInterest * 100 * spot * spot * 0.01);
  return { root, expiration, strike, putCall, gamma, iv: 0.2, openInterest };
}

describe("gamma 0DTE fees", () => {
  it("charges the published SPX and QQQ fixed fees, the cap, SEC, and TAF from Jan 1", () => {
    expect(TODO_SPXW_CBOE_FEE_UNVERIFIED).toBe(true);
    expect(TODO_ORF_RATE_ROUNDED).toBe(true);
    expect(TODO_SEC_ON_INDEX_SALES).toBe(true);
    expect(spreadFixedFees("index", 1)).toBe(4.88);
    expect(spreadFixedFees("equity", 1)).toBe(2.48);
    expect(spreadFixedFees("index", 3)).toBe(4.88 * 3);
    const capped = spreadFixedFees("equity", 15);
    const uncapped = (1 + 0.12 + 0.12) * 15 * 2;
    expect(capped).toBeCloseTo(uncapped - (15 - 10) * 2, 8);
    const spx = spreadFees({ product: "index", contracts: 1, sessionDate: "2026-12-08", openSalePremium: 5, closeSalePremium: 9 });
    expect(spx?.fixed).toBe(4.88);
    expect(spx?.taf).toBe(0);
    expect(spx?.sec).toBeCloseTo(GAMMA_FEES.secPerDollar * 100 * 14, 10);
    expect(spx?.exact).toBeCloseTo(4.88 + GAMMA_FEES.secPerDollar * 1400, 8);
    const qqq = spreadFees({ product: "equity", contracts: 1, sessionDate: "2026-12-08", openSalePremium: 5, closeSalePremium: 9 });
    expect(qqq?.fixed).toBe(2.48);
    expect(qqq?.taf).toBe(0);
    const later = spreadFees({ product: "index", contracts: 2, sessionDate: "2027-01-08", openSalePremium: 1, closeSalePremium: 2 });
    expect(later?.taf).toBeCloseTo(GAMMA_FEES.tafPerContractSold * 2 * 2, 10);
    expect(later?.sec).toBeCloseTo(GAMMA_FEES.secPerDollar * 100 * 2 * 3, 10);
    expect(GAMMA_FEES.scheduleFetched).toBe("2026-12-07");
    expect(GAMMA_FEES.tafStartsOn).toBe("2027-01-01");
  });

  it("prices one long contract, with the published SPX and QQQ pieces", () => {
    expect(singleLegFixedFees("index", 1)).toBeCloseTo((spreadFixedFees("index", 1) ?? 0) / 2, 8);
    expect(singleLegFixedFees("equity", 1)).toBeCloseTo((spreadFixedFees("equity", 1) ?? 0) / 2, 8);
    expect(singleLegFixedFees("index", 1)).toBeCloseTo(2.44, 8);
    expect(singleLegFixedFees("equity", 1)).toBeCloseTo(1.24, 8);
    const spx = singleLegFeeComponents("index");
    const qqq = singleLegFeeComponents("equity");
    if (!spx || !qqq) throw new Error("fee components missing");
    expect(spx).toMatchObject({ commission: 1, cboe: 1.2, commissionCap: null });
    expect(spx.commission + spx.clearing + spx.orf + spx.cboe).toBeCloseTo(spx.roundTrip, 8);
    expect(spx?.roundTrip).toBeCloseTo(2.44, 8);
    expect(spx?.clearing).toBeCloseTo(0.2, 8);
    expect(spx?.orf).toBeCloseTo(0.04, 8);
    expect(qqq.commission + qqq.clearing + qqq.orf).toBeCloseTo(qqq.roundTrip, 8);
    expect(qqq?.roundTrip).toBeCloseTo(1.24, 8);
    expect(qqq?.cboe).toBe(0);
    expect(qqq?.commissionCap).toBe(10);
    expect(GAMMA_FEES.SPX.commissionOpen + GAMMA_FEES.SPX.clearingPerSide + GAMMA_FEES.SPX.orfPerSide + GAMMA_FEES.SPX.cboePerSide).toBeCloseTo(GAMMA_FEES.SPX.openPerContract, 8);
    expect(GAMMA_FEES.SPX.clearingPerSide + GAMMA_FEES.SPX.orfPerSide + GAMMA_FEES.SPX.cboePerSide).toBeCloseTo(GAMMA_FEES.SPX.closePerContract, 8);
    const open = singleLegFees({ product: "index", contracts: 1, sessionDate: "2026-12-08", closeSalePremium: 2 });
    expect(open?.fixed).toBeCloseTo(2.44, 8);
    expect(open?.taf).toBe(0);
    expect(open?.sec).toBeCloseTo(GAMMA_FEES.secPerDollar * 100 * 2, 10);
    const twoSales = spreadFees({ product: "index", contracts: 1, sessionDate: "2026-12-08", openSalePremium: 2, closeSalePremium: 2 });
    expect(open?.sec).toBeCloseTo((twoSales?.sec ?? 0) / 2, 10);
    const later = singleLegFees({ product: "equity", contracts: 2, sessionDate: "2027-01-08", closeSalePremium: 1.2 });
    expect(later?.taf).toBeCloseTo(GAMMA_FEES.tafPerContractSold * 2, 10);
    expect(later?.fixed).toBeCloseTo(1.24 * 2, 8);
  });
});

describe("gamma 0DTE levels", () => {
  const spot = 7000;
  it("picks the wall, the spaced shelf, and the control strike", () => {
    const calls = new Map<number, number>([[7100, 100], [7090, 90], [7110, 80], [7120, 70], [7080, 60], [7130, 10]]);
    const puts = new Map<number, number>([[6900, -100], [6910, -90], [6890, -80], [6880, -70], [6920, -60]]);
    const walls = pickWalls(calls, puts, spot, 10);
    expect(walls.callWall).toBe(7100);
    expect(walls.callNext).toBe(7110);
    expect(walls.callShelves).toEqual([7110, 7120]);
    expect(walls.putWall).toBe(6900);
    expect(walls.putNext).toBe(6890);
    expect(walls.callControl).not.toBeNull();
  });

  it("keeps SPXW, drops SPX, and rejects a chain with no SPXW expiry", () => {
    const rows: GammaContract[] = [];
    for (let i = 1; i <= 24; i++) {
      rows.push(contract("SPXW", DAY, spot + i * 5, "call", 10 + (i === 20 ? 500 : i), spot));
      rows.push(contract("SPXW", DAY, spot - i * 5, "put", -(10 + (i === 20 ? 500 : i)), spot));
    }
    rows.push(contract("SPX", DAY, spot + 15, "call", 50_000, spot));
    const set = buildLevelSet({
      underlying: "SPX", source: GAMMA_SOURCE_CORE, set: 1, sessionDate: DAY,
      builtAtMs: at(DAY, 9, 50), spot, dataCloseMs: at(DAY, 9, 45), contracts: rows,
    });
    expect(set.valid).toBe(true);
    expect(set.callWall).not.toBe(spot + 15);
    expect(set.source).toBe("core");
    expect(set.late).toBe(false);
    const onlyAm = buildLevelSet({
      underlying: "SPX", source: GAMMA_SOURCE_CORE, set: 1, sessionDate: DAY,
      builtAtMs: at(DAY, 9, 50), spot, dataCloseMs: at(DAY, 9, 45),
      contracts: [contract("SPX", DAY, spot + 10, "call", 100, spot)],
    });
    expect(onlyAm.rejectReason).toBe("no 0DTE chain");
  });

  it("rejects thin coverage, few strikes, a missing wall, and a missing spot", () => {
    const thin: GammaContract[] = [];
    for (let i = 1; i <= 20; i++) {
      thin.push({ ...contract("SPXW", DAY, spot + i * 5, "call", 10, spot), gamma: i < 5 ? 0.01 : null });
    }
    expect(buildLevelSet({
      underlying: "SPX", source: "core", set: 1, sessionDate: DAY, builtAtMs: at(DAY, 9, 50),
      spot, dataCloseMs: at(DAY, 9, 45), contracts: thin,
    }).rejectReason).toBe("coverage");
    const few: GammaContract[] = [];
    for (let i = 1; i <= 8; i++) {
      few.push(contract("QQQ", DAY, 500 + i, "call", 10, 500));
      few.push(contract("QQQ", DAY, 500 - i, "put", -10, 500));
    }
    expect(buildLevelSet({
      underlying: "QQQ", source: "core", set: 1, sessionDate: DAY, builtAtMs: at(DAY, 9, 50),
      spot: 500, dataCloseMs: at(DAY, 9, 45), contracts: few,
    }).rejectReason).toBe("few strikes");
    const callsOnly: GammaContract[] = [];
    for (let i = 1; i <= 24; i++) callsOnly.push(contract("SPXW", DAY, spot + i * 5, "call", 10, spot));
    expect(buildLevelSet({
      underlying: "SPX", source: "core", set: 1, sessionDate: DAY, builtAtMs: at(DAY, 9, 50),
      spot, dataCloseMs: at(DAY, 9, 45), contracts: callsOnly,
    }).rejectReason).toBe("no wall");
    expect(buildLevelSet({
      underlying: "SPX", source: "core", set: 1, sessionDate: DAY, builtAtMs: at(DAY, 9, 50),
      spot: 0, dataCloseMs: at(DAY, 9, 45), contracts: [],
    }).rejectReason).toBe("spot unavailable");
  });

  it("flags a late build and leaves the flip null when gamma does not cross", () => {
    const late = buildLevelSet({
      underlying: "QQQ", source: "core", set: 2, sessionDate: DAY, builtAtMs: at(DAY, 12, 40),
      spot: 500, dataCloseMs: at(DAY, 12, 0), contracts: [],
    });
    expect(late.late).toBe(true);
    const onTime = buildLevelSet({
      underlying: "QQQ", source: "core", set: 2, sessionDate: DAY, builtAtMs: at(DAY, 12, 5),
      spot: 500, dataCloseMs: at(DAY, 12, 0), contracts: [],
    });
    expect(onTime.late).toBe(false);
    const calls: GammaContract[] = [contract("SPXW", DAY, spot + 10, "call", 20, spot)];
    expect(zeroDteFlip(calls, spot, yearsToFourPm(at(DAY, 12, 0), DAY))).toBeNull();
    expect(regimeFor(100, null, 0)).toBe("unknown");
    expect(regimeFor(100, null, 5)).toBe("+");
    expect(regimeFor(100, null, -5)).toBe("-");
    expect(regimeFor(100, 90, null)).toBe("+");
    expect(regimeFor(80, 90, null)).toBe("-");
    const noon = at(DAY, 12, 0);
    expect(yearsToFourPm(noon, DAY)).toBeCloseTo(4 / (365 * 24), 6);
    expect(yearsToFourPm(at(DAY, 15, 50), DAY)).toBeCloseTo(30 / (365 * 24 * 60), 8);
  });
});

describe("gamma 0DTE breaks and trades", () => {
  const level = (kind: string, side: "above" | "below", strike: number, shelf: number | null, dataHour = 9, dataMinute = 0): GammaLevel => levelOf({
    source: "core", underlying: "SPX", set: 1, regime: "-", totalNetGex: -1, flip: 7300,
    spot: 7250, dataCloseMs: at(DAY, dataHour, dataMinute), sessionDate: DAY,
  }, kind, side, strike, strike, shelf, shelf != null && (kind === "call-wall" || kind === "put-wall"), null);

  it("ignores a wick, requires the prior close to arm, and caps breaks at 8", () => {
    const above = level("call-wall", "above", 100, 110);
    const wick = [bar(DAY, 10, 0, 99), bar(DAY, 10, 3, 99.5, 99, 101)];
    const wickScore = scoreLevel(above, wick, [], null);
    expect(wickScore.some((event) => event.confirmedBreak)).toBe(false);
    expect(wickScore[0].touched).toBe(true);
    const unarmed = [bar(DAY, 10, 0, 101), bar(DAY, 10, 3, 102)];
    expect(scoreLevel(above, unarmed, [], null).some((event) => event.confirmedBreak)).toBe(false);
    const bars: PriceBar[] = [bar(DAY, 10, 0, 101)];
    for (let i = 0; i < 9; i++) {
      const minute = 3 + i * 6;
      const hour = 10 + Math.floor(minute / 60);
      const min = minute % 60;
      bars.push(bar(DAY, hour, min, 99));
      const back = minute + 3;
      bars.push(bar(DAY, 10 + Math.floor(back / 60), back % 60, 101));
    }
    const breaks = scoreLevel(level("put-wall", "below", 100, 90), bars, [], null).filter((event) => event.confirmedBreak);
    expect(breaks).toHaveLength(8);
  });

  it("labels a reclaim inside 5 bars as false and keeps the raw count", () => {
    const put = level("put-wall", "below", 100, 90);
    const falseBars = [bar(DAY, 10, 0, 101), bar(DAY, 10, 3, 99), bar(DAY, 10, 6, 98), bar(DAY, 10, 9, 98), bar(DAY, 10, 12, 98), bar(DAY, 10, 15, 98), bar(DAY, 10, 18, 101)];
    const falseEvent = scoreLevel(put, falseBars, [], null).find((event) => event.confirmedBreak);
    expect(falseEvent?.barsToReclaim).toBe(5);
    expect(falseEvent?.falseBreak).toBe(true);
    const heldBars = [...falseBars];
    heldBars[6] = bar(DAY, 10, 18, 98);
    heldBars.push(bar(DAY, 10, 21, 101));
    const held = scoreLevel(put, heldBars, [], null).find((event) => event.confirmedBreak);
    expect(held?.barsToReclaim).toBe(6);
    expect(held?.falseBreak).toBe(false);
    expect(held?.heldBreak).toBe(true);
  });

  it("stops, targets, and finishes on 3-minute closes, and a close cannot be both", () => {
    expect(onOriginalSide({ side: "below", zoneLow: 100, zoneHigh: 100 }, 90) && closedBeyond({ side: "below", zoneLow: 90, zoneHigh: 90 }, 90)).toBe(false);
    for (const close of [80, 95, 100, 110]) {
      const stop = onOriginalSide({ side: "below", zoneLow: 100, zoneHigh: 100 }, close);
      const target = close <= 90;
      expect(stop && target).toBe(false);
    }
    const put = level("put-wall", "below", 100, 90);
    const set: LevelSet = {
      ...emptySet(),
      levels: [put],
      valid: true,
      dataCloseMs: put.dataCloseMs,
    };
    const stopBars = [bar(DAY, 10, 0, 101), bar(DAY, 10, 3, 99), bar(DAY, 10, 6, 101)];
    const quotes = quoteBook(100, 90, [
      [stopBars[1].closeMs, 1.2, 1.4, 0.4, 0.5],
      [stopBars[2].closeMs, 0.2, 0.3, 0.5, 0.6],
    ]);
    const stopped = simulateDay({
      sessionDate: DAY, sets: [set], bars: { SPX: stopBars, QQQ: [] }, quotes, nowMs: stopBars[2].closeMs + 1, mode: "paper",
    });
    expect(stopped.trades[0]?.exitReason).toBe("stop");
    expect(stopped.trades[0]?.structure).toBe("single");
    expect(stopped.trades[0]?.kind).toBe("put");
    expect(stopped.trades[0]?.longStrike).toBe(100);
    expect(stopped.trades[0]?.entryDebit).toBeCloseTo(1.4, 8);
    expect(stopped.trades[0]?.shortBid).toBe(0);
    const targetBars = [bar(DAY, 10, 0, 101), bar(DAY, 10, 3, 99), bar(DAY, 10, 6, 89, 88, 90)];
    const targeted = simulateDay({
      sessionDate: DAY, sets: [set], bars: { SPX: targetBars, QQQ: [] },
      quotes: quoteBook(100, 90, [
        [targetBars[1].closeMs, 1.2, 1.4, 0.4, 0.5],
        [targetBars[2].closeMs, 2, 2.1, 0.1, 0.15],
      ]),
      nowMs: targetBars[2].closeMs + 1, mode: "paper",
    });
    expect(targeted.trades[0]?.exitReason).toBe("target");
    expect(targeted.trades[0]?.exitCredit).toBeCloseTo(2, 8);
    const crushed = simulateDay({
      sessionDate: DAY, sets: [set], bars: { SPX: targetBars, QQQ: [] },
      quotes: quoteBook(100, 90, [
        [targetBars[1].closeMs, 1.2, 1.4, 0.4, 0.5],
        [targetBars[2].closeMs, 0, 0.2, 0.4, 0.5],
      ]),
      nowMs: targetBars[2].closeMs + 1, mode: "paper",
    });
    expect(crushed.trades[0]?.exitCredit).toBe(0);
  });

  it("carries a quote two bars, skips a longer gap, and logs over cap", () => {
    const put = level("put-wall", "below", 100, 80);
    const set: LevelSet = { ...emptySet(), levels: [put], valid: true, dataCloseMs: put.dataCloseMs };
    const bars = [bar(DAY, 10, 0, 101), bar(DAY, 10, 3, 101), bar(DAY, 10, 6, 101), bar(DAY, 10, 9, 99)];
    const carried = simulateDay({
      sessionDate: DAY, sets: [set], bars: { SPX: bars, QQQ: [] },
      quotes: quoteBook(100, 80, [[bars[1].closeMs, 2, 2.2, 0.5, 0.6]]),
      nowMs: bars[3].closeMs + 1, mode: "paper",
    });
    expect(carried.trades[0]?.entryDebit).toBeCloseTo(2.2, 8);
    const stale = simulateDay({
      sessionDate: DAY, sets: [set], bars: { SPX: bars, QQQ: [] },
      quotes: quoteBook(100, 80, [[bars[0].closeMs, 2, 2.2, 0.5, 0.6]]),
      nowMs: bars[3].closeMs + 1, mode: "paper",
    });
    expect(stale.trades).toHaveLength(0);
    expect(stale.skips[0]?.reason).toBe("missing quote");
    const wide = [bar(DAY, 10, 0, 101), bar(DAY, 10, 3, 99)];
    const capped = simulateDay({
      sessionDate: DAY, sets: [set], bars: { SPX: wide, QQQ: [] },
      quotes: quoteBook(100, 80, [[wide[1].closeMs, 10, 10.2, 0.2, 0.24]]),
      nowMs: wide[1].closeMs + 1, mode: "paper",
    });
    expect(capped.trades).toHaveLength(0);
    expect(capped.skips.map((skip) => skip.reason)).toContain("over cap");
    expect(capped.events.some((event) => event.confirmedBreak && event.skipReason === "over cap")).toBe(true);
    expect(Math.floor((875 + 1e-6) / (4.36 * 100))).toBe(2);
    expect(contractsUnderCap(4.36, "index", DAY)).toBe(1);
    expect(contractsUnderCap(8.74, "equity", DAY)).toBe(0);
  });

  it("buys a call at an upside wall and a put at a downside wall", () => {
    const call = level("call-wall", "above", 651, 655);
    const callSet: LevelSet = { ...emptySet(), underlying: "QQQ", levels: [call], valid: true, dataCloseMs: call.dataCloseMs };
    const bars = [bar(DAY, 10, 0, 650), bar(DAY, 10, 3, 652)];
    const opened = simulateDay({
      sessionDate: DAY, sets: [callSet], bars: { SPX: [], QQQ: bars },
      quotes: quoteBook(651, 655, [[bars[1].closeMs, 1.7, 1.84, 0.4, 0.5]], "QQQ", DAY, "call"),
      nowMs: bars[1].closeMs + 1, mode: "paper",
    });
    expect(opened.trades).toHaveLength(1);
    expect(opened.trades[0]).toMatchObject({
      structure: "single", kind: "call", underlying: "QQQ", longStrike: 651, expiration: DAY, entryDebit: 1.84, contracts: 4,
    });
    const put = level("put-wall", "below", 100, 90);
    const putSet: LevelSet = { ...emptySet(), levels: [put], valid: true, dataCloseMs: put.dataCloseMs };
    const down = [bar(DAY, 10, 0, 101), bar(DAY, 10, 3, 99)];
    const bought = simulateDay({
      sessionDate: DAY, sets: [putSet], bars: { SPX: down, QQQ: [] },
      quotes: quoteBook(100, 90, [[down[1].closeMs, 1.2, 1.4, 0.4, 0.5]]),
      nowMs: down[1].closeMs + 1, mode: "paper",
    });
    expect(bought.trades[0]).toMatchObject({ structure: "single", kind: "put", longStrike: 100, entryDebit: 1.4 });
  });
});

describe("gamma 0DTE calendar", () => {
  it("skips FOMC and the early close, holds CPI until 11:00, and tags the jobs report and monthly expiries", () => {
    expect(entryBlockReason("2026-12-09", at("2026-12-09", 10, 30))).toBe("fomc");
    expect(entryBlockReason("2026-12-24", at("2026-12-24", 10, 30))).toBe("early close");
    expect(sessionEligibility("2026-12-09").eligible).toBe(false);
    expect(sessionEligibility("2026-12-24").eligible).toBe(false);
    expect(entryBlockReason("2026-12-10", at("2026-12-10", 10, 30))).toBe("cpi morning");
    expect(entryBlockReason("2026-12-10", at("2026-12-10", 11, 0))).toBeNull();
    expect(sessionEligibility("2026-12-10").eligible).toBe(true);
    expect(sessionTags("2027-01-08")).toContain("jobs");
    expect(entryBlockReason("2027-01-08", at("2027-01-08", 10, 0))).toBeNull();
    expect(sessionTags("2026-12-18")).toContain("monthly expiry");
    expect(sessionTags("2027-01-15")).toContain("monthly expiry");
    expect(sessionTags("2026-12-10")).toContain("day after FOMC");
    expect(entryBlockReason("2027-02-01", at("2027-02-01", 10, 0))).toBe("calendar expired");
    expect(sessionEligibility("2026-12-08")).toMatchObject({ eligible: true });
    expect(sessionTags("2026-12-08")).toContain("firstLiveDay");
    expect(entryBlockReason(DAY, at(DAY, 9, 42))).toBe("before 9:45");
    expect(entryBlockReason(DAY, at(DAY, 9, 48))).toBeNull();
    expect(entryBlockReason(DAY, at(DAY, 15, 24))).toBeNull();
    expect(entryBlockReason(DAY, at(DAY, 15, 27))).toBe("after 3:25");
    expect(GAMMA_INITIAL_MODE).toBe("off");
    expect(emptyGammaBook().mode).toBe("off");
  });
});

describe("Dec 7 SPX replay", () => {
  it("matches the 7245 breaks and prices the held break from the fixture quotes", () => {
    const date = "2026-12-07";
    const candles = dec7Candles(date);
    const bars = barsFromCandles(candles, date);
    const low = Math.min(...bars.map((row) => row.l));
    expect(low).toBe(7201.24);
    expect(bars.some((row) => row.l <= 7200 || row.c <= 7200)).toBe(false);
    const level = levelOf({
      source: "core", underlying: "SPX", set: 1, regime: "-", totalNetGex: -1, flip: 7300,
      spot: 7250, dataCloseMs: at(date, 9, 0), sessionDate: date,
    }, "put-wall", "below", 7245, 7245, 7200, true, null);
    const scored = scoreLevel(level, bars, sessionTags(date), null).filter((event) => event.confirmedBreak);
    expect(scored.map((event) => event.breakCloseMs)).toEqual([
      at(date, 9, 39), at(date, 9, 45), at(date, 10, 15), at(date, 10, 42),
    ]);
    expect(scored.map((event) => round(bars.find((row) => row.closeMs === event.breakCloseMs)?.c ?? 0))).toEqual([
      7238.34, 7241.36, 7240.9, 7243.7,
    ]);
    expect(scored.map((event) => event.barsToReclaim)).toEqual([1, 2, 3, null]);
    expect(scored.map((event) => event.falseBreak)).toEqual([true, true, true, false]);
    expect(scored.filter((event) => event.heldBreak)).toHaveLength(1);
    const set: LevelSet = { ...emptySet(), sessionDate: date, levels: [level], valid: true, dataCloseMs: level.dataCloseMs, underlying: "SPX" };
    const entry = at(date, 10, 42);
    const final = at(date, 15, 54);
    const quotes = quoteBook(7245, 7200, [
      [entry, 4, 4.2, 1, 1.15],
      [final, 2, 2.2, 0.4, 0.5],
    ], "SPX", date);
    const sim = simulateDay({
      sessionDate: date, sets: [set], bars: { SPX: bars, QQQ: [] }, quotes, nowMs: final + 1, mode: "paper",
    });
    const again = simulateDay({
      sessionDate: date, sets: [set], bars: { SPX: bars, QQQ: [] }, quotes, nowMs: final + 1, mode: "paper",
    });
    expect(JSON.stringify(again)).toBe(JSON.stringify(sim));
    expect(sim.trades).toHaveLength(1);
    expect(sim.trades[0].structure).toBe("single");
    expect(sim.trades[0].kind).toBe("put");
    expect(sim.trades[0].longStrike).toBe(7245);
    expect(sim.trades[0].entryDebit).toBeCloseTo(4.2, 8);
    expect(sim.trades[0].contracts).toBe(2);
    expect(sim.trades[0].exitReason).toBe("final");
    expect(sim.trades[0].exitCredit).toBeCloseTo(2, 8);
    const fees = singleLegFees({ product: "index", contracts: 2, sessionDate: date, closeSalePremium: 2 });
    expect(sim.trades[0].pnl).toBeCloseTo(((2 - 4.2) * 100 * 2) - (fees?.exact ?? 0), 2);
    expect(sim.skips.some((skip) => skip.reason === "before 9:45")).toBe(true);
    const day = emptyGammaDay(date);
    const rebuilt = rebuildDay(day, {
      sessionDate: date, sets: [set], bars: { SPX: bars, QQQ: [] }, quotes, nowMs: final + 1, mode: "paper",
    }, { SPX: bars, QQQ: [], SPY: [], TQQQ: [] }, true);
    const caughtUp = rebuildDay(day, {
      sessionDate: date, sets: [set], bars: { SPX: bars, QQQ: [] }, quotes, nowMs: final + 1, mode: "paper",
    }, { SPX: bars, QQQ: [], SPY: [], TQQQ: [] }, true);
    expect(JSON.stringify(caughtUp.trades)).toBe(JSON.stringify(rebuilt.trades));
    expect(rebuilt.settled).toBe(true);
  });
});

describe("SPY and TQQQ gamma books", () => {
  it("builds SPY from its own root and leaves a thin TQQQ chain invalid", () => {
    const spyRows: GammaContract[] = [];
    for (let i = 1; i <= 24; i++) {
      spyRows.push(contract("SPY", DAY, 700 + i, "call", 10 + (i === 8 ? 500 : i), 700));
      spyRows.push(contract("SPY", DAY, 700 - i, "put", -(10 + (i === 8 ? 500 : i)), 700));
    }
    spyRows.push(contract("QQQ", DAY, 712, "call", 50_000, 700));
    const spy = buildLevelSet({
      underlying: "SPY", source: GAMMA_SOURCE_CORE, set: 1, sessionDate: DAY,
      builtAtMs: at(DAY, 9, 50), spot: 700, dataCloseMs: at(DAY, 9, 45), contracts: spyRows,
    });
    expect(spy.valid).toBe(true);
    expect(spy.basis).toBe("own");
    expect(spy.callWall).toBe(708);
    expect(spy.callWall).not.toBe(712);
    expect(spy.levels.every((level) => level.entrySkip == null && level.mappedPrice == null)).toBe(true);
    const thin: GammaContract[] = [];
    for (let i = 1; i <= 4; i++) {
      thin.push(contract("TQQQ", DAY, 50 + i * 0.5, "call", 20, 50));
      thin.push(contract("TQQQ", DAY, 50 - i * 0.5, "put", -20, 50));
    }
    const own = buildLevelSet({
      underlying: "TQQQ", source: GAMMA_SOURCE_CORE, set: 1, sessionDate: DAY,
      builtAtMs: at(DAY, 9, 50), spot: 50, dataCloseMs: at(DAY, 9, 45), contracts: thin,
    });
    expect(own.valid).toBe(false);
    expect(own.rejectReason).toBe("few strikes");
    expect(own.usableStrikes).toBeLessThan(20);
    const dense: GammaContract[] = [];
    for (let i = 1; i <= 30; i++) {
      dense.push(contract("TQQQ", DAY, 200 + i * 0.5, "call", 10 + (i === 10 ? 400 : i), 200));
      dense.push(contract("TQQQ", DAY, 200 - i * 0.5, "put", -(10 + (i === 10 ? 400 : i)), 200));
    }
    const passed = buildLevelSet({
      underlying: "TQQQ", source: GAMMA_SOURCE_CORE, set: 1, sessionDate: DAY,
      builtAtMs: at(DAY, 9, 50), spot: 200, dataCloseMs: at(DAY, 9, 45), contracts: dense,
    });
    expect(passed.valid).toBe(true);
    expect(passed.basis).toBe("own");
    expect(passed.source).toBe(GAMMA_SOURCE_CORE);
  });

  it("maps QQQ walls onto TQQQ by the 3x daily move and buys one listed call", () => {
    const qqq = qqqSet();
    const own = buildLevelSet({
      underlying: "TQQQ", source: "core", set: 1, sessionDate: DAY, builtAtMs: at(DAY, 9, 50),
      spot: 50, dataCloseMs: at(DAY, 9, 45), contracts: [],
    });
    own.rejectReason = "few strikes";
    own.usableStrikes = 6;
    const listed: number[] = [];
    for (let strike = 40; strike <= 60; strike += 0.5) listed.push(strike);
    const mapped = mapQqqSetToTqqq({
      qqq,
      own,
      tqqqSpot: 50,
      tqqqDataCloseMs: at(DAY, 9, 45),
      builtAtMs: at(DAY, 9, 50),
      listedStrikes: listed,
    });
    expect(mapped.valid).toBe(true);
    expect(mapped.underlying).toBe("TQQQ");
    expect(mapped.source).toBe(GAMMA_SOURCE_QQQ_MAPPED);
    expect(mapped.basis).toBe("qqq-mapped");
    expect(mapped.basisNote).toMatch(/not TQQQ gamma/);
    expect(mapped.basisNote).toMatch(/few strikes/);
    expect(mapped.basisNote).toMatch(/3 times/);
    expect(mapped.callWall).toBeCloseTo(mapQqqPrice(600, 610, 50) as number, 8);
    expect(mapped.callWall).toBe(52.5);
    expect(mapped.putWall).toBe(47.5);
    const call = mapped.levels.find((level) => level.kind === "call-wall");
    expect(call).toMatchObject({ tradable: true, strike: 52.5, entrySkip: null, underlying: "TQQQ" });
    expect(call?.mappedPrice).toBeCloseTo(52.5, 8);
    expect(call?.nextShelf).toBeCloseTo(53.5, 8);
    const bars = [bar(DAY, 10, 0, 51), bar(DAY, 10, 3, 53)];
    const opened = simulateDay({
      sessionDate: DAY,
      sets: [mapped],
      bars: { TQQQ: bars },
      quotes: quoteBook(52.5, 53.5, [[bars[1].closeMs, 1.2, 1.4, 0.2, 0.3]], "TQQQ", DAY, "call"),
      nowMs: bars[1].closeMs + 1,
      mode: "paper",
    });
    expect(opened.trades).toHaveLength(1);
    expect(opened.trades[0]).toMatchObject({
      underlying: "TQQQ", structure: "single", kind: "call", longStrike: 52.5, shortBid: 0, entryDebit: 1.4,
    });
    expect(opened.trades[0].shortStrike).toBeCloseTo(53.5, 8);
    const alert = formatGammaEntryAlert(opened.trades[0]);
    expect(alert).toContain("TQQQ");
    expect(alert).toContain("<b>CALL</b>");
    expect(alert).not.toMatch(/spread/i);
    const fees = singleLegFees({ product: "equity", contracts: opened.trades[0].contracts, sessionDate: DAY, closeSalePremium: 1.4 });
    expect(fees).not.toBeNull();

    const unlisted = mapQqqSetToTqqq({
      qqq, own, tqqqSpot: 50, tqqqDataCloseMs: at(DAY, 9, 45), builtAtMs: at(DAY, 9, 50), listedStrikes: [],
    });
    expect(unlisted.levels.find((level) => level.kind === "call-wall")?.entrySkip).toBe("no 0DTE contract");
    const skipped = simulateDay({
      sessionDate: DAY,
      sets: [unlisted],
      bars: { TQQQ: bars },
      quotes: new Map(),
      nowMs: bars[1].closeMs + 1,
      mode: "paper",
    });
    expect(skipped.trades).toHaveLength(0);
    expect(skipped.skips.map((skip) => skip.reason)).toContain("no 0DTE contract");
    expect(skipped.events.some((event) => event.underlying === "TQQQ" && event.skipReason === "no 0DTE contract")).toBe(true);
  });

  it("buys one SPY put and keeps a totals row for each symbol", () => {
    const put = levelOf({
      source: "core", underlying: "SPY", set: 1, regime: "-", totalNetGex: -1, flip: 710,
      spot: 700, dataCloseMs: at(DAY, 9, 0), sessionDate: DAY,
    }, "put-wall", "below", 698, 698, 694, true, null);
    const set: LevelSet = { ...emptySet(), underlying: "SPY", spot: 700, levels: [put], valid: true, dataCloseMs: put.dataCloseMs };
    const bars = [bar(DAY, 10, 0, 699), bar(DAY, 10, 3, 697), bar(DAY, 10, 6, 693)];
    const sim = simulateDay({
      sessionDate: DAY,
      sets: [set],
      bars: { SPY: bars },
      quotes: quoteBook(698, 694, [
        [bars[1].closeMs, 1.2, 1.4, 0.4, 0.5],
        [bars[2].closeMs, 2, 2.1, 0.1, 0.2],
      ], "SPY", DAY, "put"),
      nowMs: bars[2].closeMs + 1,
      mode: "paper",
    });
    expect(sim.trades[0]).toMatchObject({
      underlying: "SPY", structure: "single", kind: "put", longStrike: 698, exitReason: "target", shortBid: 0,
    });
    const book = emptyGammaBook();
    book.mode = "paper";
    const day = emptyGammaDay(DAY);
    day.trades = sim.trades;
    day.skips = sim.skips;
    day.events = sim.events;
    book.days = [day];
    expect(paperTotals(book).map((row) => row.underlying)).toEqual(["SPX", "QQQ", "SPY", "TQQQ", "ALL"]);
    expect(paperTotals(book).find((row) => row.underlying === "SPY")?.trades).toBe(1);
    expect(paperTotals(book).find((row) => row.underlying === "TQQQ")?.trades).toBe(0);
    const stored = {
      version: 1,
      mode: "paper",
      days: [{
        date: DAY,
        bars: { SPX: [], QQQ: [] },
        drawdownFlag: { SPX: false, QQQ: false, book: false },
        trades: [],
        sets: [],
      }],
    };
    const parsed = parseGammaBook(JSON.stringify(stored));
    expect(parsed?.days[0].bars.SPY).toEqual([]);
    expect(parsed?.days[0].bars.TQQQ).toEqual([]);
    expect(parsed?.days[0].drawdownFlag).toMatchObject({ SPY: false, TQQQ: false, SPX: false });
    expect(parsed?.days[0].trades).toEqual([]);
  });
});

function qqqSet(): LevelSet {
  const set: LevelSet = {
    ...emptySet(),
    id: "qqq",
    underlying: "QQQ",
    spot: 600,
    flip: 590,
    regime: "+",
    totalNetGex: 10,
    callWall: 610,
    putWall: 590,
    callShelves: [614],
    putShelves: [586],
    valid: true,
    levels: [],
  };
  set.levels = [
    levelOf(set, "call-wall", "above", 610, 610, 614, true, null),
    levelOf(set, "put-wall", "below", 590, 590, 586, true, null),
  ];
  return set;
}

describe("gamma 0DTE isolation", () => {
  it("runs before the pause gate, stays out of Telegram, and survives a thrown feed", async () => {
    const cron = readFileSync("app/api/cron/route.ts", "utf8");
    const gammaAt = cron.indexOf("runGamma0dte");
    const pauseAt = cron.indexOf("if (await nonAvwapScanPaused())");
    const avwapAt = cron.indexOf("runAvwapPaper");
    expect(avwapAt).toBeGreaterThan(0);
    expect(gammaAt).toBeGreaterThan(avwapAt);
    expect(pauseAt).toBeGreaterThan(gammaAt);
    expect(cron.slice(gammaAt, pauseAt)).toContain("catch");
    for (const file of [
      "app/lib/gamma0dte.ts",
      "app/lib/gamma0dteFees.ts",
      "app/lib/gamma0dteAlert.ts",
      "app/api/gamma-0dte/route.ts",
      "app/components/Gamma0dtePanel.tsx",
    ]) {
      const text = readFileSync(file, "utf8");
      expect(text).not.toMatch(/from ["']@\/app\/lib\/telegram/);
      expect(text).not.toMatch(/sendTelegram/);
    }
    const runner = readFileSync("app/lib/gamma0dteRun.ts", "utf8");
    expect(runner).toContain("sendTelegramAlert");
    expect(runner).not.toContain("sendTelegramAlertWithButton");
    expect(runner).not.toContain("setTelegramWebhook");
    expect(runner).not.toContain("deleteWebhook");
    expect(readFileSync("app/lib/bearerPaths.ts", "utf8")).toContain("/api/gamma-0dte");
    expect(candleSubscriptionSymbol(".SPXW261207P7200", "3m", false, "bid")).toBe(".SPXW261207P7200{=3m,price=bid}");
    expect(candleSubscriptionSymbol("SPX", "3m", true)).toBe("SPX{=3m,tho=true}");
    const result = await runGamma0dte(new Date(at(DAY, 10, 0)), {
      manual: true,
      deps: { loadBars: () => Promise.reject(new Error("feed down")) },
    });
    expect(result.log).toContain("PAPER ONLY");
    expect(result.log).not.toContain("telegram");
  });
});

function emptySet(): LevelSet {
  return {
    id: "set", source: "core", set: 1, underlying: "SPX", sessionDate: DAY, builtAtMs: 0, dataCloseMs: 0,
    spot: 100, coverage: 100, usableContracts: 40, usableStrikes: 40, inBand: 40, totalNetGex: -1,
    flip: 110, regime: "-", callWall: null, putWall: 100, callShelves: [], putShelves: [90],
    callControl: null, putControl: null, valid: true, rejectReason: null, late: false, basis: "own", basisNote: null, levels: [],
  };
}

function quoteBook(
  longStrike: number,
  shortStrike: number,
  rows: Array<[number, number, number, number, number]>,
  underlying: "SPX" | "QQQ" | "SPY" | "TQQQ" = "SPX",
  expiration = DAY,
  putCall: "call" | "put" = "put",
): Map<string, QuotePrint[]> {
  const quotes = new Map<string, QuotePrint[]>();
  const longKey = `${underlying}|${expiration}|${longStrike}|${putCall}`;
  const shortKey = `${underlying}|${expiration}|${shortStrike}|${putCall}`;
  quotes.set(longKey, rows.map(([closeMs, bid, ask]) => ({ closeMs, bid, ask })));
  quotes.set(shortKey, rows.map(([closeMs, , , bid, ask]) => ({ closeMs, bid, ask })));
  return quotes;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function dec7Candles(date: string): Array<{ t: number; o: number; h: number; l: number; c: number }> {
  const overrides = new Map<string, { c: number; l: number; h: number }>();
  const put = (hour: number, minute: number, c: number, l: number, h: number) => {
    overrides.set(`${hour}:${minute}`, { c, l, h });
  };
  put(9, 33, 7241.01, 7239, 7252);
  put(9, 36, 7248, 7244, 7250);
  put(9, 39, 7238.34, 7236, 7246);
  put(9, 42, 7246.5, 7238, 7248);
  put(9, 45, 7241.36, 7239, 7247);
  put(9, 48, 7242, 7240, 7244);
  put(9, 51, 7247, 7241, 7249);
  put(10, 15, 7240.9, 7238, 7248);
  put(10, 18, 7242, 7240, 7244);
  put(10, 21, 7241, 7239, 7243);
  put(10, 24, 7246, 7240, 7248);
  put(10, 42, 7243.7, 7240, 7248);
  const out: Array<{ t: number; o: number; h: number; l: number; c: number }> = [];
  let cursor = at(date, 9, 33);
  const end = at(date, 15, 54);
  while (cursor <= end) {
    const clock = cursor;
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(clock));
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    const spec = overrides.get(`${hour}:${minute}`);
    let c = 7252;
    let l = 7248;
    let h = 7256;
    if (hour * 60 + minute > 10 * 60 + 42 && hour * 60 + minute < 13 * 60) {
      const along = hour * 60 + minute - (10 * 60 + 42);
      c = 7243.7 - (7243.7 - 7210) * (along / (13 * 60 - (10 * 60 + 42)));
      l = c - 2;
      h = c + 2;
    }
    if (hour === 13 && minute === 0) {
      c = 7205;
      l = 7201.24;
      h = 7210;
    } else if (hour * 60 + minute > 13 * 60) {
      c = 7210;
      l = 7206;
      h = 7214;
    }
    if (spec) {
      c = spec.c;
      l = spec.l;
      h = spec.h;
    }
    out.push({ t: cursor - 3 * 60 * 1000, o: c, h, l, c });
    cursor += 3 * 60 * 1000;
  }
  return out;
}
