/**
 * Replays of SPY and TQQQ for Dec 8 to Dec 10, 2026, run through the same book rules after SPY and TQQQ were added.
 * They are NOT live results. Nothing here is stored in the paper book, nothing sends Telegram,
 * and these rows never enter the paper totals.
 *
 * How they were built (Dec 10, 2026): each day's strike list, end-of-day open interest and 3-minute
 * bid/ask candles were read back from the same Tastytrade feed the book uses. Gamma was rebuilt from
 * the implied volatility of the 9:45 and 12:00 New York bars. The same builder reproduced the stored
 * live QQQ walls, shelves and controls for Dec 8, 9 and 10 (walls and shelves exactly, flip within 0.2).
 * Times are Central.
 */

export const GAMMA_REPLAY_LABEL = "replay (backfilled Dec 10)";

export interface GammaReplaySet {
  underlying: "SPY" | "TQQQ";
  set: 1 | 2;
  basis: "own" | "qqq-mapped";
  spot: number;
  callWall: number;
  putWall: number;
  note: string | null;
}

export interface GammaReplayTrade {
  underlying: "SPY" | "TQQQ";
  kind: "call" | "put";
  strike: number;
  expiration: string;
  contracts: number;
  entryAt: string | null;
  entryDebit: number;
  exitAt: string | null;
  exitCredit: number | null;
  exitReason: string | null;
  fees: number | null;
  pnl: number | null;
}

export interface GammaReplaySkip {
  underlying: "SPY" | "TQQQ";
  strike: number;
  reason: string;
  at: string | null;
}

export interface GammaReplayDay {
  date: string;
  weekday: string;
  sets: GammaReplaySet[];
  trades: GammaReplayTrade[];
  skips: GammaReplaySkip[];
}

export interface GammaReplayTotals {
  underlying: "SPY" | "TQQQ";
  trades: number;
  wins: number;
  pnl: number;
}

export interface GammaReplayView {
  label: string;
  note: string;
  days: GammaReplayDay[];
  totals: GammaReplayTotals[];
}

export const GAMMA_REPLAY_DAYS: readonly GammaReplayDay[] = [
  {
    "date": "2026-12-08",
    "weekday": "Tue",
    "sets": [
      {
        "underlying": "SPY",
        "set": 1,
        "basis": "own",
        "spot": 724.41,
        "callWall": 725.0,
        "putWall": 720.0,
        "note": null
      },
      {
        "underlying": "TQQQ",
        "set": 1,
        "basis": "qqq-mapped",
        "spot": 48.225,
        "callWall": 48.5,
        "putWall": 47.16,
        "note": "no TQQQ 0DTE listed that day"
      },
      {
        "underlying": "SPY",
        "set": 2,
        "basis": "own",
        "spot": 721.82,
        "callWall": 723.0,
        "putWall": 720.0,
        "note": null
      },
      {
        "underlying": "TQQQ",
        "set": 2,
        "basis": "qqq-mapped",
        "spot": 47.519,
        "callWall": 48.52,
        "putWall": 47.2,
        "note": "no TQQQ 0DTE listed that day"
      }
    ],
    "trades": [
      {
        "underlying": "SPY",
        "kind": "call",
        "strike": 725,
        "expiration": "2026-12-08",
        "contracts": 4,
        "entryAt": "08:51",
        "entryDebit": 2.04,
        "exitAt": "08:57",
        "exitCredit": 1.37,
        "exitReason": "stop",
        "fees": 4.97,
        "pnl": -272.97
      },
      {
        "underlying": "SPY",
        "kind": "put",
        "strike": 720,
        "expiration": "2026-12-08",
        "contracts": 4,
        "entryAt": "10:00",
        "entryDebit": 1.82,
        "exitAt": "10:09",
        "exitCredit": 1.5,
        "exitReason": "stop",
        "fees": 4.97,
        "pnl": -132.97
      }
    ],
    "skips": [
      {
        "underlying": "SPY",
        "strike": 720,
        "reason": "level traded",
        "at": "10:33"
      },
      {
        "underlying": "SPY",
        "strike": 723,
        "reason": "daily stop",
        "at": "11:48"
      },
      {
        "underlying": "TQQQ",
        "strike": 48.5,
        "reason": "no 0DTE contract",
        "at": "08:51"
      },
      {
        "underlying": "TQQQ",
        "strike": 47.16,
        "reason": "no 0DTE contract",
        "at": "09:42"
      },
      {
        "underlying": "TQQQ",
        "strike": 47.16,
        "reason": "no 0DTE contract",
        "at": "10:00"
      },
      {
        "underlying": "TQQQ",
        "strike": 47.16,
        "reason": "no 0DTE contract",
        "at": "10:12"
      },
      {
        "underlying": "TQQQ",
        "strike": 47.16,
        "reason": "no 0DTE contract",
        "at": "10:21"
      },
      {
        "underlying": "TQQQ",
        "strike": 47.16,
        "reason": "no 0DTE contract",
        "at": "10:27"
      },
      {
        "underlying": "TQQQ",
        "strike": 47.16,
        "reason": "no 0DTE contract",
        "at": "10:33"
      }
    ]
  },
  {
    "date": "2026-12-09",
    "weekday": "Wed",
    "sets": [
      {
        "underlying": "SPY",
        "set": 1,
        "basis": "own",
        "spot": 726.075,
        "callWall": 728.0,
        "putWall": 715.0,
        "note": null
      },
      {
        "underlying": "TQQQ",
        "set": 1,
        "basis": "qqq-mapped",
        "spot": 48.745,
        "callWall": 50.51,
        "putWall": 45.5,
        "note": "own chain had 6 strikes, under the 20-strike rule; QQQ walls scaled 3x"
      },
      {
        "underlying": "SPY",
        "set": 2,
        "basis": "own",
        "spot": 722.65,
        "callWall": 725.0,
        "putWall": 715.0,
        "note": null
      },
      {
        "underlying": "TQQQ",
        "set": 2,
        "basis": "qqq-mapped",
        "spot": 48.3,
        "callWall": 50.5,
        "putWall": 45.5,
        "note": "own chain had 6 strikes, under the 20-strike rule; QQQ walls scaled 3x"
      }
    ],
    "trades": [],
    "skips": []
  },
  {
    "date": "2026-12-10",
    "weekday": "Thu",
    "sets": [
      {
        "underlying": "SPY",
        "set": 1,
        "basis": "own",
        "spot": 723.5,
        "callWall": 730.0,
        "putWall": 715.0,
        "note": null
      },
      {
        "underlying": "TQQQ",
        "set": 1,
        "basis": "qqq-mapped",
        "spot": 49.47,
        "callWall": 50.5,
        "putWall": 48.24,
        "note": "no TQQQ 0DTE listed that day"
      }
    ],
    "trades": [],
    "skips": [
      {
        "underlying": "TQQQ",
        "strike": 48.24,
        "reason": "cpi morning",
        "at": "09:09"
      }
    ]
  }
];

export function gammaReplayView(): GammaReplayView {
  const names: Array<"SPY" | "TQQQ"> = ["SPY", "TQQQ"];
  const totals = names.map((underlying) => {
    const trades = GAMMA_REPLAY_DAYS.flatMap((day) => day.trades).filter((trade) => trade.underlying === underlying);
    const pnls = trades.map((trade) => trade.pnl ?? 0);
    return {
      underlying,
      trades: trades.length,
      wins: pnls.filter((pnl) => pnl > 0).length,
      pnl: Math.round(pnls.reduce((sum, pnl) => sum + pnl, 0) * 100) / 100,
    };
  });
  return {
    label: GAMMA_REPLAY_LABEL,
    note: "Not live results. Replayed Dec 10 with the live book rules (one long call or put, CPI and FOMC blocks, 20-strike rule or QQQ walls scaled 3x for TQQQ). No Telegram was sent and these rows are not in the paper totals. TQQQ has a 0DTE only Mon, Wed and Fri, so only Dec 9 had one.",
    days: GAMMA_REPLAY_DAYS.map((day) => ({ ...day })),
    totals,
  };
}
