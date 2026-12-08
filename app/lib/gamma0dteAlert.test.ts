import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatGammaEntryAlert, formatGammaExitAlert, formatGammaTradeLabel } from "@/app/lib/gamma0dteAlert";
import { singleLegFees } from "@/app/lib/gamma0dteFees";
import {
  QQQ_645_PUT_SPREAD_ID,
  contractsUnderCap,
  convertOpenQqq645Put,
  emptyGammaBook,
  emptyGammaDay,
  levelOf,
  nyWallTimeMs,
  overlayStoredSpreads,
  parseGammaBook,
  planGammaAlerts,
  simulateDay,
  type GammaLevel,
  type GammaTrade,
  type LevelSet,
  type PriceBar,
} from "@/app/lib/gamma0dte";
import { deliverGammaAlerts, runGamma0dte } from "@/app/lib/gamma0dteRun";
import { clearMemoryStoreForTests, readGammaBookText, updateGammaBook } from "@/app/lib/schwabStore";

const DAY = "2026-12-08";

function at(date: string, hour: number, minute: number): number {
  const ms = nyWallTimeMs(date, hour, minute);
  if (ms == null) throw new Error(`no clock ${date} ${hour}:${minute}`);
  return ms;
}

function bar(hour: number, minute: number, close: number): PriceBar {
  return { closeMs: at(DAY, hour, minute), o: close, h: close + 1, l: close - 1, c: close };
}

function trade(over: Partial<GammaTrade> = {}): GammaTrade {
  return {
    id: "new-call",
    sessionDate: DAY,
    underlying: "QQQ",
    source: "core",
    mode: "paper",
    structure: "single",
    kind: "call",
    longStrike: 651,
    shortStrike: 655,
    expiration: DAY,
    contracts: 4,
    entryCloseMs: at(DAY, 10, 3),
    entryDebit: 1.84,
    longAsk: 1.84,
    shortBid: 0,
    exitCloseMs: null,
    exitCredit: null,
    exitReason: null,
    latePrice: false,
    fees: null,
    pnl: null,
    regime: "+",
    levelId: "level",
    spreadMfe: null,
    spreadMae: null,
    ...over,
  };
}

function recordedSpread(): GammaTrade {
  return trade({
    id: "qqq-651-655",
    structure: "spread",
    longStrike: 651,
    shortStrike: 655,
    contracts: 4,
    entryDebit: 1.84,
    longAsk: 2.4,
    shortBid: 0.56,
    entryCloseMs: at(DAY, 9, 51),
    exitCloseMs: at(DAY, 9, 57),
    exitCredit: 1.2,
    exitReason: "stop",
    fees: 9.94,
    pnl: -265.94,
    levelId: "recorded",
  });
}

describe("gamma 0DTE telegram text", () => {
  it("names one call on entry and one put on exit, with paper P&L", () => {
    const entry = formatGammaEntryAlert(trade());
    expect(entry).toBe(`<b>PAPER ONLY</b> Gamma 0DTE
QQQ <b>CALL</b> $651.00 exp 2026-12-08
Paper only. No order is placed.
Buy <b>4</b> at the ask $1.84. Debit $736.00, within the $875 cap.`);
    const exit = formatGammaExitAlert(trade({
      kind: "put",
      longStrike: 100,
      exitCloseMs: at(DAY, 10, 6),
      exitCredit: 1.2,
      exitReason: "stop",
      pnl: -80,
      fees: 2.5,
    }));
    expect(exit).toBe(`<b>PAPER ONLY</b> Gamma 0DTE
QQQ <b>PUT</b> $100.00 exp 2026-12-08
Paper only. No order is placed.
Sell <b>4</b>. Exit price $1.20. Reason stop. P&L after fees -$80.00.`);
    expect(formatGammaExitAlert(trade({ exitReason: "target", exitCredit: 3, pnl: 40 }))).toContain("Reason target.");
    expect(formatGammaExitAlert(trade({ exitReason: "final", exitCredit: 0.5, pnl: -12.5 }))).toContain("Reason time.");
    expect(entry + exit).not.toMatch(/spread/i);
    expect(entry + exit).not.toContain("Got it");
    expect(entry + exit).not.toContain("reply_markup");
    const ugly = formatGammaEntryAlert({ ...trade(), underlying: "QQQ&<", expiration: "2026-12-08<>" });
    expect(ugly).toContain("QQQ&amp;&lt;");
    expect(ugly).toContain("2026-12-08&lt;&gt;");
    expect(formatGammaTradeLabel(trade())).toBe("paper QQQ call 651 exp 2026-12-08 × 4 debit 1.84 open");
    expect(formatGammaTradeLabel(recordedSpread())).toContain("QQQ call spread 651/655");
    expect(formatGammaTradeLabel(trade({ exitReason: "final", pnl: 1, fees: 2.44 }))).toContain("time P&L 1");
  });
});

describe("gamma 0DTE telegram dedupe", () => {
  it("sends a paper entry and exit once, and skips off, proof, and recorded spreads", () => {
    const armed = emptyGammaBook();
    armed.mode = "paper";
    armed.alertsArmed = true;
    const openBook = emptyGammaBook();
    openBook.mode = "paper";
    openBook.days = [{ ...emptyGammaDay(DAY), trades: [trade()] }];
    const first = planGammaAlerts(armed, openBook, "2026-12-08T16:00:00.000Z");
    expect(first.sends.map((row) => row.kind)).toEqual(["entry"]);
    const second = planGammaAlerts(first.book, openBook, "2026-12-08T16:05:00.000Z");
    expect(second.sends).toHaveLength(0);

    const closedBook = emptyGammaBook();
    closedBook.mode = "paper";
    closedBook.days = [{
      ...emptyGammaDay(DAY),
      trades: [trade({ exitReason: "target", exitCredit: 3, exitCloseMs: at(DAY, 11, 0), pnl: 40, fees: 2 })],
    }];
    const both = planGammaAlerts(armed, closedBook, "2026-12-08T16:00:00.000Z");
    expect(both.sends.map((row) => row.kind)).toEqual(["entry", "exit"]);
    expect(planGammaAlerts(both.book, closedBook, "2026-12-08T16:05:00.000Z").sends).toHaveLength(0);

    const off = emptyGammaBook();
    off.mode = "off";
    off.days = openBook.days;
    expect(planGammaAlerts(emptyGammaBook(), off, "2026-12-08T16:00:00.000Z").sends).toHaveLength(0);
    const proof = emptyGammaBook();
    proof.mode = "proof";
    proof.days = openBook.days;
    expect(planGammaAlerts(emptyGammaBook(), proof, "2026-12-08T16:00:00.000Z").sends).toHaveLength(0);

    const history = emptyGammaBook();
    history.mode = "paper";
    history.days = [{ ...emptyGammaDay(DAY), trades: [recordedSpread()] }];
    const kept = planGammaAlerts(history, history, "2026-12-08T16:00:00.000Z");
    expect(kept.sends).toHaveLength(0);
    expect(kept.book.alertMarks["qqq-651-655"]).toEqual({ entry: "skipped", exit: "skipped" });
    expect(kept.book.alertEvents.some((event) => event.result === "skipped" && event.tradeId === "qqq-651-655")).toBe(true);
    const withNew = emptyGammaBook();
    withNew.mode = "paper";
    withNew.days = [{ ...emptyGammaDay(DAY), trades: [recordedSpread(), trade()] }];
    const onlyNew = planGammaAlerts(history, withNew, "2026-12-08T16:00:00.000Z");
    expect(onlyNew.sends.map((row) => row.tradeId)).toEqual(["new-call"]);
  });

  it("swallows a thrown send", async () => {
    const results = await deliverGammaAlerts(
      [{ tradeId: "new-call", kind: "entry", text: "hello" }],
      () => Promise.reject(new Error("telegram down")),
    );
    expect(results).toEqual([{ tradeId: "new-call", kind: "entry", ok: false }]);
    const failed = await deliverGammaAlerts(
      [{ tradeId: "new-call", kind: "exit", text: "hello" }],
      () => Promise.resolve(false),
    );
    expect(failed[0]?.ok).toBe(false);
  });
});

describe("recorded spread stays a spread", () => {
  const level = levelOf({
    source: "core", underlying: "SPX", set: 1, regime: "-", totalNetGex: -1, flip: 110,
    spot: 100, dataCloseMs: at(DAY, 9, 0), sessionDate: DAY,
  }, "put-wall", "below", 100, 100, 90, true, null);

  function setOf(levels: GammaLevel[]): LevelSet {
    return {
      id: "set", source: "core", set: 1, underlying: "SPX", sessionDate: DAY, builtAtMs: 0,
      dataCloseMs: level.dataCloseMs, spot: 100, coverage: 100, usableContracts: 40, usableStrikes: 40,
      inBand: 40, totalNetGex: -1, flip: 110, regime: "-", callWall: null, putWall: 100,
      callShelves: [], putShelves: [90], callControl: null, putControl: null, valid: true,
      rejectReason: null, late: false, levels,
    };
  }

  it("keeps a closed spread's debit, size, and P&L, and still manages an open spread as a spread", () => {
    const bars = [bar(10, 0, 101), bar(10, 3, 99), bar(10, 6, 101)];
    const closed = recordedSpread();
    closed.underlying = "SPX";
    closed.levelId = level.id;
    closed.longStrike = 100;
    closed.shortStrike = 90;
    closed.kind = "put";
    const quotes = new Map([
      ["SPX|2026-12-08|100|put", [{ closeMs: bars[1].closeMs, bid: 2, ask: 2.2 }, { closeMs: bars[2].closeMs, bid: 1.5, ask: 1.6 }]],
      ["SPX|2026-12-08|90|put", [{ closeMs: bars[2].closeMs, bid: 0.2, ask: 0.3 }]],
    ]);
    const kept = simulateDay({
      sessionDate: DAY, sets: [setOf([level])], bars: { SPX: bars, QQQ: [] }, quotes, nowMs: bars[2].closeMs + 1,
      mode: "paper", preservedSpreads: [closed],
    });
    expect(kept.trades).toHaveLength(1);
    expect(kept.trades[0]).toMatchObject({
      structure: "spread", contracts: 4, entryDebit: 1.84, exitCredit: 1.2, exitReason: "stop", pnl: -265.94,
    });

    const open = { ...closed, exitCloseMs: null, exitCredit: null, exitReason: null, pnl: null, fees: null, entryCloseMs: bars[1].closeMs };
    const managed = simulateDay({
      sessionDate: DAY, sets: [setOf([level])], bars: { SPX: bars, QQQ: [] }, quotes, nowMs: bars[2].closeMs + 1,
      mode: "paper", preservedSpreads: [open],
    });
    expect(managed.trades).toHaveLength(1);
    expect(managed.trades[0].structure).toBe("spread");
    expect(managed.trades[0].entryDebit).toBe(1.84);
    expect(managed.trades[0].contracts).toBe(4);
    expect(managed.trades[0].exitReason).toBe("stop");
    expect(managed.trades[0].exitCredit).toBeCloseTo(1.2, 8);

    const stored = emptyGammaBook();
    stored.days = [{ ...emptyGammaDay(DAY), trades: [closed] }];
    const replaced = emptyGammaBook();
    replaced.days = [{ ...emptyGammaDay(DAY), trades: [trade({ id: closed.id, entryDebit: 9, contracts: 1, pnl: 10 })] }];
    const overlaid = overlayStoredSpreads(stored, replaced);
    expect(overlaid.days[0].trades[0]).toMatchObject({ entryDebit: 1.84, contracts: 4, pnl: -265.94, structure: "spread" });
    const raw = JSON.parse(JSON.stringify(stored)) as { days: Array<{ trades: Array<Record<string, unknown>> }> };
    delete raw.days[0].trades[0].structure;
    const parsed = parseGammaBook(JSON.stringify(raw));
    expect(parsed?.days[0].trades[0].structure).toBe("spread");
    expect(parsed?.days[0].trades[0].pnl).toBe(-265.94);
  });
});

describe("gamma telegram run", () => {
  beforeEach(() => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.VERCEL;
    clearMemoryStoreForTests();
  });

  function level(): GammaLevel {
    return levelOf({
      source: "core", underlying: "SPX", set: 1, regime: "-", totalNetGex: -1, flip: 110,
      spot: 100, dataCloseMs: at(DAY, 9, 0), sessionDate: DAY,
    }, "put-wall", "below", 100, 100, 90, true, null);
  }

  function bare(underlying: "SPX" | "QQQ", levels: GammaLevel[]): LevelSet {
    return {
      id: underlying, source: "core", set: 1, underlying, sessionDate: DAY, builtAtMs: 0,
      dataCloseMs: at(DAY, 9, 0), spot: 100, coverage: 100, usableContracts: 40, usableStrikes: 40,
      inBand: 40, totalNetGex: -1, flip: 110, regime: "-", callWall: null, putWall: 100,
      callShelves: [], putShelves: [90], callControl: null, putControl: null, valid: true,
      rejectReason: null, late: false, levels,
    };
  }

  async function seed(mode: "off" | "proof" | "paper") {
    const book = emptyGammaBook();
    book.mode = mode;
    const wall = level();
    const day = emptyGammaDay(DAY);
    day.sets = [bare("SPX", [wall]), bare("QQQ", [])];
    day.trades = [recordedSpread()];
    book.days = [day];
    const raw = JSON.parse(JSON.stringify(book)) as { days: Array<{ trades: Array<Record<string, unknown>> }> };
    delete raw.days[0].trades[0].structure;
    delete (raw as { alertsArmed?: boolean }).alertsArmed;
    await updateGammaBook(() => JSON.stringify(raw));
    return wall;
  }

  function deps(send: (message: string) => Promise<boolean>) {
    const bars = [bar(10, 0, 101), bar(10, 3, 99)];
    const quotes = new Map([
      ["SPX|2026-12-08|100|put", [{ closeMs: bars[1].closeMs, bid: 1.2, ask: 1.4 }]],
    ]);
    const now = new Date(at(DAY, 10, 15));
    return {
      now,
      options: {
        budgetDeadline: now.getTime() + 600_000,
        deps: {
          nowMs: () => now.getTime(),
          loadBars: async (symbol: "SPX" | "QQQ" | "TQQQ") => symbol === "SPX" ? bars : [],
          loadQuotes: async () => quotes,
          loadChain: async () => [],
          send,
        },
      },
    };
  }

  it("sends one new paper put and does not backfill the recorded spread", async () => {
    await seed("paper");
    const send = vi.fn(async (_message: string) => true);
    const ran = deps(send);
    const first = await runGamma0dte(ran.now, ran.options);
    expect(first.saved).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const text = String(send.mock.calls[0][0]);
    expect(text).toContain("<b>PAPER ONLY</b> Gamma 0DTE");
    expect(text).toContain("<b>PUT</b>");
    expect(text).toContain("$100.00");
    expect(text).not.toMatch(/spread/i);
    expect(text).not.toContain("Got it");
    const second = await runGamma0dte(ran.now, ran.options);
    expect(second.saved).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const stored = parseGammaBook(await readGammaBookText());
    const spread = stored?.days[0].trades.find((row) => row.id === "qqq-651-655");
    expect(spread).toMatchObject({ structure: "spread", contracts: 4, entryDebit: 1.84, exitCredit: 1.2, pnl: -265.94 });
    expect(stored?.alertMarks["qqq-651-655"]).toEqual({ entry: "skipped", exit: "skipped" });
    expect(stored?.alertEvents.some((event) => event.tradeId !== "qqq-651-655" && event.result === "sent")).toBe(true);
  });

  it("does not send in off or proof mode, and a send error does not drop the book", async () => {
    await seed("off");
    const quiet = vi.fn(async () => true);
    const off = deps(quiet);
    const offRun = await runGamma0dte(off.now, off.options);
    expect(offRun.log).toContain("off");
    expect(quiet).not.toHaveBeenCalled();

    clearMemoryStoreForTests();
    await seed("proof");
    const proofSend = vi.fn(async () => true);
    const proof = deps(proofSend);
    const proofRun = await runGamma0dte(proof.now, proof.options);
    expect(proofRun.saved).toBe(true);
    expect(proofSend).not.toHaveBeenCalled();

    clearMemoryStoreForTests();
    await seed("paper");
    const boom = deps(() => Promise.reject(new Error("telegram down")));
    const failed = await runGamma0dte(boom.now, boom.options);
    expect(failed.saved).toBe(true);
    expect(failed.log).toContain("telegram 0/1");
    const stored = parseGammaBook(await readGammaBookText());
    expect(stored?.days[0].trades.some((row) => row.id === "qqq-651-655" && row.pnl === -265.94)).toBe(true);
    expect(stored?.alertEvents.some((event) => event.result === "failed")).toBe(true);
  });
});

describe("open QQQ 645 put spread becomes the long put", () => {
  const PUT_ID = "2026-12-08|core|1|QQQ|put-wall|645|645|1796744520000";

  function openSpread(over: Partial<GammaTrade> = {}): GammaTrade {
    return trade({
      id: PUT_ID,
      structure: "spread",
      kind: "put",
      longStrike: 645,
      shortStrike: 641,
      contracts: 6,
      entryCloseMs: 1796744520000,
      entryDebit: 1.34,
      longAsk: 2.45,
      shortBid: 1.11,
      regime: "-",
      levelId: "core|1|QQQ|put-wall|645|645",
      exitCloseMs: null,
      exitCredit: null,
      exitReason: null,
      fees: null,
      pnl: null,
      ...over,
    });
  }

  function putWall(): GammaLevel {
    return levelOf({
      source: "core", underlying: "QQQ", set: 1, regime: "-", totalNetGex: -1, flip: 650,
      spot: 648, dataCloseMs: at(DAY, 9, 45), sessionDate: DAY,
    }, "put-wall", "below", 645, 645, 641, true, null);
  }

  function qqqSet(wall: GammaLevel): LevelSet {
    return {
      id: "qqq", source: "core", set: 1, underlying: "QQQ", sessionDate: DAY, builtAtMs: 0,
      dataCloseMs: wall.dataCloseMs, spot: 648, coverage: 100, usableContracts: 40, usableStrikes: 40,
      inBand: 40, totalNetGex: -1, flip: 650, regime: "-", callWall: null, putWall: 645,
      callShelves: [], putShelves: [641], callControl: null, putControl: null, valid: true,
      rejectReason: null, late: false, levels: [wall],
    };
  }

  function sessionBars(): PriceBar[] {
    return [
      bar(9, 48, 652),
      bar(9, 54, 648),
      bar(9, 57, 650),
      bar(10, 39, 646),
      bar(10, 42, 644),
      bar(10, 45, 647),
    ];
  }

  it("converts once, resizes to the cap, and a later read does not restore the spread", () => {
    expect(QQQ_645_PUT_SPREAD_ID).toBe(PUT_ID);
    expect(at(DAY, 10, 42)).toBe(1796744520000);
    expect(contractsUnderCap(2.45, "equity", DAY)).toBe(3);
    expect(2.45 * 100 * 3).toBeCloseTo(735, 8);

    const book = emptyGammaBook();
    book.mode = "paper";
    book.days = [{ ...emptyGammaDay(DAY), trades: [openSpread(), recordedSpread()] }];
    const first = parseGammaBook(JSON.stringify(book));
    const put = first?.days[0].trades.find((row) => row.id === PUT_ID);
    expect(put).toMatchObject({
      id: PUT_ID,
      structure: "single",
      kind: "put",
      longStrike: 645,
      shortStrike: 641,
      expiration: DAY,
      contracts: 3,
      entryCloseMs: 1796744520000,
      entryDebit: 2.45,
      longAsk: 2.45,
      shortBid: 0,
      levelId: "core|1|QQQ|put-wall|645|645",
      convertedFrom: "spread",
      originalContracts: 6,
    });
    expect(put && put.entryDebit * 100 * put.contracts).toBeCloseTo(735, 8);
    const closedCall = first?.days[0].trades.find((row) => row.id === "qqq-651-655");
    expect(closedCall).toMatchObject({ structure: "spread", contracts: 4, entryDebit: 1.84, exitCredit: 1.2, pnl: -265.94 });

    const again = parseGammaBook(JSON.stringify(first));
    const reread = again?.days[0].trades.find((row) => row.id === PUT_ID);
    expect(reread).toMatchObject({ structure: "single", contracts: 3, originalContracts: 6, entryDebit: 2.45, shortBid: 0 });
    expect(convertOpenQqq645Put(reread as GammaTrade)).toEqual(reread);
    expect(again?.days[0].trades.filter((row) => row.id === PUT_ID)).toHaveLength(1);

    const closedPut = parseGammaBook(JSON.stringify({
      ...book,
      days: [{ ...book.days[0], trades: [openSpread({ exitCloseMs: at(DAY, 10, 45), exitCredit: 1, exitReason: "stop", pnl: -20 })] }],
    }));
    expect(closedPut?.days[0].trades[0]).toMatchObject({ structure: "spread", contracts: 6, entryDebit: 1.34, exitCredit: 1 });

    const other = parseGammaBook(JSON.stringify({
      ...book,
      days: [{ ...book.days[0], trades: [trade({ id: "other-spread", structure: "spread", contracts: 2, entryDebit: 1.1 })] }],
    }));
    expect(other?.days[0].trades[0]).toMatchObject({ id: "other-spread", structure: "spread", contracts: 2, entryDebit: 1.1 });
  });

  it("exits at the 645 put bid, and a missing quote stays unknown instead of the spread", () => {
    const wall = putWall();
    const bars = sessionBars();
    const exitMs = at(DAY, 10, 45);
    const quotes = new Map([
      ["QQQ|2026-12-08|645|put", [
        { closeMs: at(DAY, 10, 42), bid: 2.2, ask: 2.45 },
        { closeMs: exitMs, bid: 1.55, ask: 1.7 },
      ]],
      ["QQQ|2026-12-08|641|put", [{ closeMs: exitMs, bid: 0.4, ask: 0.5 }]],
    ]);
    const first = simulateDay({
      sessionDate: DAY, sets: [qqqSet(wall)], bars: { SPX: [], QQQ: bars }, quotes,
      nowMs: exitMs + 1, mode: "paper", preservedSpreads: [openSpread(), recordedSpread()],
    });
    expect(first.trades.filter((row) => row.id === PUT_ID)).toHaveLength(1);
    expect(first.trades.filter((row) => row.structure === "spread").map((row) => row.id)).toEqual(["qqq-651-655"]);
    const exited = first.trades.find((row) => row.id === PUT_ID);
    const fees = singleLegFees({ product: "equity", contracts: 3, sessionDate: DAY, closeSalePremium: 1.55 });
    expect(exited).toMatchObject({
      structure: "single",
      contracts: 3,
      originalContracts: 6,
      convertedFrom: "spread",
      entryDebit: 2.45,
      longAsk: 2.45,
      shortBid: 0,
      shortStrike: 641,
      exitReason: "stop",
      exitCredit: 1.55,
    });
    expect(exited?.fees).toBe(fees?.dollars ?? null);
    expect(exited?.pnl).toBeCloseTo(((1.55 - 2.45) * 100 * 3) - (fees?.exact ?? 0), 2);
    expect(exited?.exitCredit).not.toBeCloseTo(1.55 - 0.5, 8);
    const call = first.trades.find((row) => row.id === "qqq-651-655");
    expect(call).toMatchObject({ structure: "spread", contracts: 4, entryDebit: 1.84, shortBid: 0.56, exitCredit: 1.2, pnl: -265.94 });

    const replay = simulateDay({
      sessionDate: DAY, sets: [qqqSet(wall)], bars: { SPX: [], QQQ: bars }, quotes,
      nowMs: exitMs + 1, mode: "paper", preservedSpreads: first.trades,
    });
    expect(replay.trades.filter((row) => row.id === PUT_ID)).toHaveLength(1);
    expect(replay.trades.find((row) => row.id === PUT_ID)).toMatchObject({
      structure: "single", contracts: 3, originalContracts: 6, exitCredit: 1.55, entryDebit: 2.45,
    });
    expect(replay.trades.filter((row) => row.structure === "spread")).toHaveLength(1);

    const missing = simulateDay({
      sessionDate: DAY, sets: [qqqSet(wall)], bars: { SPX: [], QQQ: bars },
      quotes: new Map([["QQQ|2026-12-08|641|put", [{ closeMs: exitMs, bid: 0.4, ask: 0.5 }]]]),
      nowMs: exitMs + 1, mode: "paper", preservedSpreads: [openSpread()],
    });
    expect(missing.trades).toHaveLength(1);
    expect(missing.trades[0]).toMatchObject({
      id: PUT_ID,
      structure: "single",
      contracts: 3,
      exitReason: "stop",
      exitCredit: null,
      fees: null,
      pnl: null,
      exitQuote: "unknown",
    });
    expect(missing.trades[0].exitCredit).not.toBe(1.05);
  });

  it("does not copy the spread back over the converted put", () => {
    const stored = emptyGammaBook();
    stored.days = [{ ...emptyGammaDay(DAY), trades: [openSpread(), recordedSpread()] }];
    const converted = convertOpenQqq645Put(openSpread());
    const next = emptyGammaBook();
    next.days = [{
      ...emptyGammaDay(DAY),
      trades: [
        { ...converted, exitReason: "stop", exitCloseMs: at(DAY, 10, 45), exitCredit: 1.55, pnl: -270 },
        trade({ id: "qqq-651-655", entryDebit: 9, contracts: 1, pnl: 10 }),
        { ...converted, contracts: 6, structure: "spread", entryDebit: 1.34 },
      ],
    }];
    const overlaid = overlayStoredSpreads(stored, next);
    const rows = overlaid.days[0].trades;
    expect(rows.filter((row) => row.id === PUT_ID)).toHaveLength(1);
    expect(rows.find((row) => row.id === PUT_ID)).toMatchObject({
      structure: "single", contracts: 3, originalContracts: 6, entryDebit: 2.45, exitCredit: 1.55,
    });
    expect(rows.find((row) => row.id === "qqq-651-655")).toMatchObject({
      structure: "spread", contracts: 4, entryDebit: 1.84, pnl: -265.94,
    });

    const dropped = emptyGammaBook();
    dropped.days = [{ ...emptyGammaDay(DAY), trades: [] }];
    const restored = overlayStoredSpreads(stored, dropped);
    expect(restored.days[0].trades.filter((row) => row.id === PUT_ID)).toHaveLength(1);
    expect(restored.days[0].trades.find((row) => row.id === PUT_ID)?.structure).toBe("single");
    expect(restored.days[0].trades.find((row) => row.id === "qqq-651-655")?.structure).toBe("spread");

    const kept = overlayStoredSpreads(overlaid, overlaid);
    expect(kept.days[0].trades.filter((row) => row.id === PUT_ID)).toHaveLength(1);
    expect(kept.days[0].trades.find((row) => row.id === PUT_ID)?.structure).toBe("single");
  });

  it("skips an entry text and sends the exit as one 645 put", () => {
    const armed = emptyGammaBook();
    armed.mode = "paper";
    armed.alertsArmed = true;
    const closed = convertOpenQqq645Put(openSpread());
    const book = emptyGammaBook();
    book.mode = "paper";
    book.alertsArmed = true;
    book.days = [{
      ...emptyGammaDay(DAY),
      trades: [{
        ...closed,
        exitCloseMs: at(DAY, 10, 45),
        exitCredit: 1.55,
        exitReason: "stop",
        fees: 3.73,
        pnl: -273.73,
      }],
    }];
    const planned = planGammaAlerts(armed, book, "2026-12-08T16:45:00.000Z");
    expect(planned.sends.map((row) => row.kind)).toEqual(["exit"]);
    expect(planned.sends[0]?.text).toContain("QQQ <b>PUT</b> $645.00 exp 2026-12-08");
    expect(planned.sends[0]?.text).toContain("Sell <b>3</b>");
    expect(planned.sends[0]?.text).toContain("Exit price $1.55");
    expect(planned.sends[0]?.text).not.toMatch(/spread/i);
    expect(planned.sends[0]?.text).not.toContain("641");
    expect(planned.sends[0]?.text).not.toContain("Got it");
    expect(planned.sends[0]?.text).not.toContain("reply_markup");
    expect(planned.book.alertMarks[PUT_ID]).toEqual({ entry: "skipped", exit: "sent" });
    expect(planGammaAlerts(planned.book, book, "2026-12-08T16:50:00.000Z").sends).toHaveLength(0);

    const unknown = emptyGammaBook();
    unknown.mode = "paper";
    unknown.alertsArmed = true;
    unknown.days = [{
      ...emptyGammaDay(DAY),
      trades: [{ ...closed, exitCloseMs: at(DAY, 10, 45), exitReason: "stop", exitCredit: null, exitQuote: "unknown", pnl: null }],
    }];
    const quiet = planGammaAlerts(armed, unknown, "2026-12-08T16:45:00.000Z");
    expect(quiet.sends).toHaveLength(0);
    expect(quiet.book.alertMarks[PUT_ID]).toEqual({ entry: "skipped", exit: "skipped" });
  });
});

describe("converted 645 put on a scan", () => {
  beforeEach(() => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.VERCEL;
    clearMemoryStoreForTests();
  });

  const PUT_ID = "2026-12-08|core|1|QQQ|put-wall|645|645|1796744520000";

  function wall(): GammaLevel {
    return levelOf({
      source: "core", underlying: "QQQ", set: 1, regime: "-", totalNetGex: -1, flip: 650,
      spot: 648, dataCloseMs: at(DAY, 9, 45), sessionDate: DAY,
    }, "put-wall", "below", 645, 645, 641, true, null);
  }

  function seed(quotesReady: boolean) {
    const book = emptyGammaBook();
    book.mode = "paper";
    book.alertsArmed = true;
    const day = emptyGammaDay(DAY);
    const level = wall();
    day.sets = [{
      id: "qqq", source: "core", set: 1, underlying: "QQQ", sessionDate: DAY, builtAtMs: 0,
      dataCloseMs: level.dataCloseMs, spot: 648, coverage: 100, usableContracts: 40, usableStrikes: 40,
      inBand: 40, totalNetGex: -1, flip: 650, regime: "-", callWall: null, putWall: 645,
      callShelves: [], putShelves: [641], callControl: null, putControl: null, valid: true,
      rejectReason: null, late: false, levels: [level],
    }];
    day.trades = [
      trade({
        id: PUT_ID,
        structure: "spread",
        kind: "put",
        longStrike: 645,
        shortStrike: 641,
        contracts: 6,
        entryCloseMs: 1796744520000,
        entryDebit: 1.34,
        longAsk: 2.45,
        shortBid: 1.11,
        regime: "-",
        levelId: level.id,
        exitCloseMs: null,
        exitCredit: null,
        exitReason: null,
        fees: null,
        pnl: null,
      }),
      recordedSpread(),
    ];
    book.days = [day];
    return { book, quotesReady };
  }

  function bars(): PriceBar[] {
    return [bar(9, 48, 652), bar(9, 54, 648), bar(9, 57, 650), bar(10, 39, 646), bar(10, 42, 644), bar(10, 45, 647)];
  }

  async function run(quotesReady: boolean, send: (message: string) => Promise<boolean>) {
    const seeded = seed(quotesReady);
    await updateGammaBook(() => JSON.stringify(seeded.book));
    const exitMs = at(DAY, 10, 45);
    const quotes = new Map<string, Array<{ closeMs: number; bid: number; ask: number }>>();
    if (quotesReady) {
      quotes.set("QQQ|2026-12-08|645|put", [
        { closeMs: at(DAY, 10, 42), bid: 2.2, ask: 2.45 },
        { closeMs: exitMs, bid: 1.55, ask: 1.7 },
      ]);
    }
    quotes.set("QQQ|2026-12-08|641|put", [{ closeMs: exitMs, bid: 0.4, ask: 0.5 }]);
    const now = new Date(at(DAY, 10, 48));
    return runGamma0dte(now, {
      budgetDeadline: now.getTime() + 600_000,
      deps: {
        nowMs: () => now.getTime(),
        loadBars: async (symbol: "SPX" | "QQQ" | "TQQQ") => symbol === "QQQ" ? bars() : [],
        loadQuotes: async () => quotes,
        loadChain: async () => [],
        send,
      },
    });
  }

  it("persists the resized put, texts only its exit, and leaves the 651/655 call spread", async () => {
    const send = vi.fn(async (_message: string) => true);
    const first = await run(true, send);
    expect(first.saved).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const text = String(send.mock.calls[0]?.[0]);
    expect(text).toContain("QQQ <b>PUT</b> $645.00 exp 2026-12-08");
    expect(text).toContain("Sell <b>3</b>");
    expect(text).toContain("Exit price $1.55");
    expect(text).not.toMatch(/spread/i);
    expect(text).not.toContain("Got it");
    expect(text).not.toContain("Buy");
    const stored = parseGammaBook(await readGammaBookText());
    const puts = stored?.days[0].trades.filter((row) => row.id === PUT_ID) ?? [];
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      structure: "single",
      contracts: 3,
      originalContracts: 6,
      convertedFrom: "spread",
      entryDebit: 2.45,
      longAsk: 2.45,
      shortBid: 0,
      shortStrike: 641,
      entryCloseMs: 1796744520000,
      exitCredit: 1.55,
      exitReason: "stop",
    });
    expect(puts[0].entryDebit * 100 * puts[0].contracts).toBeCloseTo(735, 8);
    const call = stored?.days[0].trades.find((row) => row.id === "qqq-651-655");
    expect(call).toMatchObject({
      structure: "spread", contracts: 4, entryDebit: 1.84, longAsk: 2.4, shortBid: 0.56,
      exitCredit: 1.2, exitReason: "stop", fees: 9.94, pnl: -265.94,
    });
    expect(stored?.days[0].trades.filter((row) => row.structure === "spread").map((row) => row.id)).toEqual(["qqq-651-655"]);
    expect(stored?.alertMarks[PUT_ID]).toEqual({ entry: "skipped", exit: "sent" });

    const second = await runGamma0dte(new Date(at(DAY, 10, 48)), {
      budgetDeadline: at(DAY, 10, 48) + 600_000,
      deps: {
        nowMs: () => at(DAY, 10, 48),
        loadBars: async (symbol: "SPX" | "QQQ" | "TQQQ") => symbol === "QQQ" ? bars() : [],
        loadQuotes: async () => new Map([
          ["QQQ|2026-12-08|645|put", [{ closeMs: at(DAY, 10, 45), bid: 1.55, ask: 1.7 }]],
          ["QQQ|2026-12-08|641|put", [{ closeMs: at(DAY, 10, 45), bid: 9, ask: 9.5 }]],
        ]),
        loadChain: async () => [],
        send,
      },
    });
    expect(second.saved).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const after = parseGammaBook(await readGammaBookText());
    expect(after?.days[0].trades.filter((row) => row.id === PUT_ID)).toHaveLength(1);
    expect(after?.days[0].trades.find((row) => row.id === PUT_ID)).toMatchObject({
      structure: "single", contracts: 3, originalContracts: 6, exitCredit: 1.55, entryDebit: 2.45,
    });
    expect(after?.days[0].trades.find((row) => row.id === "qqq-651-655")?.pnl).toBe(-265.94);
  });

  it("records an unknown exit when the 645 put quote is missing and does not text it", async () => {
    const send = vi.fn(async () => true);
    const ran = await run(false, send);
    expect(ran.saved).toBe(true);
    expect(send).not.toHaveBeenCalled();
    const stored = parseGammaBook(await readGammaBookText());
    const put = stored?.days[0].trades.find((row) => row.id === PUT_ID);
    expect(put).toMatchObject({
      structure: "single",
      contracts: 3,
      originalContracts: 6,
      exitQuote: "unknown",
      exitCredit: null,
      pnl: null,
      exitReason: "stop",
    });
    expect(stored?.days[0].trades.filter((row) => row.structure === "spread").map((row) => row.id)).toEqual(["qqq-651-655"]);
    expect(stored?.alertMarks[PUT_ID]).toEqual({ entry: "skipped", exit: "skipped" });
  });
});

describe("Got it ack path", () => {
  it("leaves the webhook, the setup route, and the button sender untouched", () => {
    const webhook = readFileSync("app/api/telegram/webhook/route.ts", "utf8");
    expect(webhook).toContain("acknowledgeFromTelegram");
    expect(webhook).toContain("x-telegram-bot-api-secret-token");
    expect(webhook).not.toContain("gamma");
    const setup = readFileSync("app/api/telegram/setup/route.ts", "utf8");
    expect(setup).toContain("setTelegramWebhook");
    expect(setup).not.toContain("deleteWebhook");
    expect(setup).not.toContain("gamma");
    const telegram = readFileSync("app/lib/telegram.ts", "utf8");
    expect(telegram).toContain('text: "Got it"');
    expect(telegram).toContain("inline_keyboard");
    const avwap = readFileSync("app/lib/avwapPaperRun.ts", "utf8");
    expect(avwap).toContain("deliverAvwapOpenAlert");
    expect(avwap).not.toContain("gamma0dte");
    const cron = readFileSync("vercel.json", "utf8");
    expect(cron).not.toContain("gamma");
    const runner = readFileSync("app/lib/gamma0dteRun.ts", "utf8");
    expect(runner).toContain('sendTelegramAlert(message, "avwap")');
    expect(runner).not.toContain("sendTelegramAlertWithButton");
  });
});
