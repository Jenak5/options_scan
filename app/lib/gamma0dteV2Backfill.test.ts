import { beforeEach, describe, expect, it } from "vitest";
import {
  emptyGammaBook,
  emptyGammaDay,
  levelOf,
  nyWallTimeMs,
  type GammaDay,
  type LevelSet,
} from "@/app/lib/gamma0dte";
import { parseV2Book } from "@/app/lib/gamma0dteV2";
import { runGamma0dte } from "@/app/lib/gamma0dteRun";
import { clearMemoryStoreForTests, readGammaV2Text, updateGammaBook } from "@/app/lib/schwabStore";

function at(date: string, hour: number, minute: number): number {
  const ms = nyWallTimeMs(date, hour, minute);
  if (ms == null) throw new Error(`no clock ${date} ${hour}:${minute}`);
  return ms;
}

function validSet(date: string, set: 1 | 2): LevelSet {
  const wall = levelOf({
    source: "core", underlying: "QQQ", set, regime: "-", totalNetGex: -1, flip: 650,
    spot: 645, dataCloseMs: at(date, 9, 0), sessionDate: date,
  }, "put-wall", "below", 640, 640, 630, true, null);
  return {
    id: `QQQ-${set}`, source: "core", set, underlying: "QQQ", sessionDate: date, builtAtMs: 0,
    dataCloseMs: at(date, 9, 0), spot: 645, coverage: 100, usableContracts: 40, usableStrikes: 40,
    inBand: 40, totalNetGex: -1, flip: 650, regime: "-", callWall: null, putWall: 640,
    callShelves: [], putShelves: [630], callControl: null, putControl: null, valid: true,
    rejectReason: null, late: false, basis: "own", basisNote: null, levels: [wall],
  };
}

function day(date: string): GammaDay {
  const row = emptyGammaDay(date);
  row.sets = [validSet(date, 1), validSet(date, 2)];
  row.settled = date < "2026-12-11";
  return row;
}

describe("gamma v2 backfill", () => {
  beforeEach(() => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.VERCEL;
    clearMemoryStoreForTests();
  });

  it("fills every missing past day, including the oldest, in one run", async () => {
    const book = emptyGammaBook();
    book.mode = "paper";
    book.days = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"].map(day);
    await updateGammaBook(() => JSON.stringify(book));

    const now = new Date(at("2026-12-11", 10, 0));
    const asked: string[] = [];
    const result = await runGamma0dte(now, {
      budgetDeadline: now.getTime() + 600_000,
      deps: {
        nowMs: () => now.getTime(),
        loadBars: async () => [],
        loadChain: async () => [],
        loadQuotes: async (_legs, sessionDate) => {
          asked.push(sessionDate);
          return new Map([[`QQQ|${sessionDate}|640|put`, [{ closeMs: at(sessionDate, 10, 0), bid: 1, ask: 1.1 }]]]);
        },
        send: async () => true,
      },
    });
    expect(result.log).toContain("v2 days 4");
    const v2 = parseV2Book(await readGammaV2Text());
    expect(v2?.days.map((row) => row.date)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
    expect(v2?.days.filter((row) => row.date < "2026-12-11").every((row) => row.settled)).toBe(true);
  });
});
