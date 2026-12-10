import { describe, expect, it } from "vitest";
import { GAMMA_REPLAY_DAYS, GAMMA_REPLAY_LABEL, gammaReplayView } from "@/app/lib/gamma0dteReplay";
import { emptyGammaBook, gammaPublicView } from "@/app/lib/gamma0dte";

describe("gamma replays", () => {
  it("are labeled, single-leg only, and add up per ticker", () => {
    const view = gammaReplayView();
    expect(view.label).toBe(GAMMA_REPLAY_LABEL);
    expect(view.label).toContain("replay (backfilled Dec 10)");
    const trades = GAMMA_REPLAY_DAYS.flatMap((day) => day.trades);
    expect(trades.length).toBeGreaterThan(0);
    for (const trade of trades) {
      expect(["call", "put"]).toContain(trade.kind);
      expect(trade.expiration).toBe(GAMMA_REPLAY_DAYS.find((day) => day.trades.includes(trade))?.date);
    }
    const spy = view.totals.find((row) => row.underlying === "SPY");
    expect(spy?.trades).toBe(trades.filter((trade) => trade.underlying === "SPY").length);
    expect(spy?.pnl).toBeCloseTo(trades.filter((trade) => trade.underlying === "SPY").reduce((sum, trade) => sum + (trade.pnl ?? 0), 0), 2);
  });

  it("stay out of the paper totals and the paper book", () => {
    const book = emptyGammaBook();
    const view = gammaPublicView(book, new Date("2026-12-10T18:00:00Z"));
    expect(view.replays.days.length).toBe(GAMMA_REPLAY_DAYS.length);
    const all = view.totals.find((row) => row.underlying === "ALL");
    expect(all?.trades).toBe(0);
    expect(view.trades).toEqual([]);
    expect(book.days).toEqual([]);
  });

  it("only TQQQ's Wednesday had a same-day contract", () => {
    const tqqq = GAMMA_REPLAY_DAYS.flatMap((day) => day.sets.map((set) => ({ day, set }))).filter((row) => row.set.underlying === "TQQQ");
    for (const row of tqqq) expect(row.set.basis).toBe("qqq-mapped");
    const noContract = GAMMA_REPLAY_DAYS.filter((day) => day.sets.some((set) => set.underlying === "TQQQ" && set.note === "no TQQQ 0DTE listed that day")).map((day) => day.weekday);
    expect(noContract).toEqual(["Tue", "Thu"]);
  });
});
