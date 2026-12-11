"use client";

import { useEffect, useState } from "react";
import { formatGammaTradeLabel, type GammaAlertTrade } from "@/app/lib/gamma0dteAlert";

interface Level {
  source: string;
  underlying: string;
  kind: string;
  strike: number;
  regime: string;
  set: number | null;
  tradable: boolean;
  nextShelf: number | null;
  mappedPrice?: number | null;
}

interface Trade extends GammaAlertTrade {
  id: string;
  exitReason: GammaAlertTrade["exitReason"];
}

interface EventRow {
  source: string;
  underlying: string;
  kind: string;
  strike: number;
  regime: string;
  confirmedBreak: boolean;
  falseBreak: boolean | null;
  barsToReclaim: number | null;
  skipReason: string | null;
}

interface Totals {
  underlying: string;
  trades: number;
  wins: number;
  pnl: number;
  maxDrawdown: number;
  confirmedBreaks: number;
  falseBreaks: number;
  skips: Record<string, number>;
}

interface SetRow {
  source: string;
  set: number;
  underlying: string;
  valid: boolean;
  rejectReason: string | null;
  coverage: number | null;
  regime: string;
  callWall: number | null;
  putWall: number | null;
  flip: number | null;
  spot: number;
  late: boolean;
  basis?: string;
  basisNote?: string | null;
}

interface View {
  name: string;
  mode: string;
  sessionDate: string;
  tags: string[];
  scheduleFetched: string;
  fees: {
    spxRoundTrip: number;
    qqqRoundTrip: number;
    spx: { commission: number; clearing: number; orf: number; cboe: number };
    qqq: { commission: number; clearing: number; orf: number; commissionCap: number };
    secPerDollar: number;
    tafPerContractSold: number;
    tafStartsOn: string;
  };
  alertEvents?: Array<{ kind: string; result: string; tradeId: string }>;
  eligibility: { eligible: boolean; reason: string | null; tags: string[] } | null;
  levelsBySource: Record<string, Level[]>;
  trades: Trade[];
  events: EventRow[];
  totals: Totals[];
  sets: SetRow[];
  note: string;
  replays?: ReplayView;
  v2?: V2View;
}

interface V2Trade {
  id: string;
  underlying: string;
  kind: string;
  longStrike: number;
  shortStrike: number;
  stopLine: number;
  contracts: number;
  entryCloseMs: number;
  entryDebit: number;
  exitCloseMs: number | null;
  exitCredit: number | null;
  exitReason: string | null;
  fees: number | null;
  pnl: number | null;
}

interface V2View {
  name: string;
  rules: string[];
  note: string;
  updatedAt: string | null;
  totals: Array<{ underlying: string; trades: number; wins: number; losses: number; pnl: number }>;
  skips: Record<string, number>;
  days: Array<{ date: string; settled: boolean; trades: V2Trade[]; skips: Array<{ underlying: string; strike: number; reason: string; closeMs: number }> }>;
}

interface ReplayTrade {
  underlying: string;
  kind: string;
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

interface ReplayView {
  label: string;
  note: string;
  totals: Array<{ underlying: string; trades: number; wins: number; pnl: number }>;
  days: Array<{
    date: string;
    weekday: string;
    sets: Array<{ underlying: string; set: number; basis: string; spot: number; callWall: number; putWall: number; note: string | null }>;
    trades: ReplayTrade[];
    skips: Array<{ underlying: string; strike: number; reason: string; at: string | null }>;
  }>;
}

export function Gamma0dtePanel() {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    fetch(`/api/gamma-0dte?day=${day}&include=sets,events`)
      .then(async (res) => {
        const body = await res.json() as View & { error?: string };
        if (!res.ok) throw new Error(body.error ?? "The gamma book did not load");
        if (!gone) setView(body);
      })
      .catch((err: unknown) => {
        if (!gone) setError(err instanceof Error ? err.message : "The gamma book did not load");
      });
    return () => {
      gone = true;
    };
  }, []);

  return (
    <section style={{ marginBottom: 28, padding: 16, border: "1px solid rgba(6,182,212,0.25)", borderRadius: 10, background: "rgba(6,182,212,0.04)" }}>
      <h2 style={{ margin: "0 0 6px", fontSize: 18 }}>Gamma 0DTE breaks (paper)</h2>
      <p style={{ margin: "0 0 12px", color: "#94a3b8", fontSize: 14 }}>
        Paper only. No order is placed. SPX, QQQ, SPY, and TQQQ each have their own levels and totals. A new entry buys one same-day call or put at the broken wall. In paper mode, the entry and the exit each send one Telegram message. Totals stay in this book.
      </p>
      {error ? <p style={{ color: "#f87171" }}>{error}</p> : null}
      {!view && !error ? <p style={{ color: "#94a3b8" }}>Loading the gamma book.</p> : null}
      {view ? <Body view={view} /> : null}
    </section>
  );
}

function Body({ view }: { view: View }) {
  const sources = Object.keys(view.levelsBySource);
  const breaks = view.events.filter((event) => event.confirmedBreak);
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <p style={{ margin: 0, fontSize: 14 }}>
        Mode <strong>{view.mode}</strong>
        {" · "}{view.sessionDate}
        {" · "}{view.tags.length > 0 ? view.tags.join(", ") : "no tag"}
        {view.eligibility ? ` · ${view.eligibility.eligible ? "entries allowed" : view.eligibility.reason}` : ""}
      </p>
      <p style={{ margin: 0, color: "#94a3b8", fontSize: 13 }}>
        Fee schedule fetched {view.scheduleFetched}. One SPX contract ${money(view.fees.spxRoundTrip)} before SEC:
        commission {money(view.fees.spx.commission)}, clearing {money(view.fees.spx.clearing)}, ORF {money(view.fees.spx.orf)}, Cboe {money(view.fees.spx.cboe)}.
        One QQQ, SPY, or TQQQ contract {money(view.fees.qqqRoundTrip)} before SEC and the {money(view.fees.qqq.commissionCap)} commission cap:
        commission {money(view.fees.qqq.commission)}, clearing {money(view.fees.qqq.clearing)}, ORF {money(view.fees.qqq.orf)}.
        SEC {view.fees.secPerDollar} per dollar of the sale. FINRA TAF {view.fees.tafPerContractSold} per contract sold from {view.fees.tafStartsOn}.
      </p>
      <h3 style={{ margin: 0, fontSize: 15 }}>Levels by source</h3>
      {sources.length === 0 ? <p style={{ margin: 0, color: "#94a3b8" }}>No levels stored for this day.</p> : sources.map((source) => (
        <div key={source}>
          <div style={{ fontSize: 13, color: "#67e8f9", marginBottom: 4 }}>{source}</div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
            {view.levelsBySource[source].map((level) => (
              <li key={`${level.underlying}-${level.kind}-${level.strike}-${level.set}`}>
                {level.underlying} set {level.set ?? "—"} {level.kind} {level.strike} regime {level.regime}
                {level.mappedPrice != null ? ` scaled ${level.mappedPrice.toFixed(2)}` : ""}
                {level.nextShelf != null ? ` shelf ${level.nextShelf}` : ""}
                {level.tradable ? "" : " score only"}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <h3 style={{ margin: 0, fontSize: 15 }}>Level sets</h3>
      {view.sets.length === 0 ? <p style={{ margin: 0, color: "#94a3b8" }}>No build yet.</p> : (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
          {view.sets.map((set) => (
            <li key={`${set.underlying}-${set.set}`}>
              {set.underlying} set {set.set}{set.basis === "qqq-mapped" ? " qqq-mapped" : ""} {set.valid ? `spot ${set.spot} regime ${set.regime} walls ${set.callWall ?? "—"} / ${set.putWall ?? "—"} flip ${set.flip ?? "—"}` : `rejected: ${set.rejectReason}`}
              {set.coverage != null ? ` coverage ${set.coverage.toFixed(1)}%` : ""}
              {set.late ? " late" : ""}
              {set.basisNote ? <div style={{ color: "#94a3b8", fontSize: 13 }}>{set.basisNote}</div> : null}
            </li>
          ))}
        </ul>
      )}
      <h3 style={{ margin: 0, fontSize: 15 }}>Today&apos;s trades</h3>
      {view.trades.length === 0 ? <p style={{ margin: 0, color: "#94a3b8" }}>No paper trades.</p> : (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
          {view.trades.map((trade) => (
            <li key={trade.id}>{formatGammaTradeLabel(trade)}</li>
          ))}
        </ul>
      )}
      <h3 style={{ margin: 0, fontSize: 15 }}>Level scores</h3>
      <p style={{ margin: 0, fontSize: 14 }}>
        {breaks.length} confirmed breaks. {breaks.filter((event) => event.falseBreak).length} false at 5 bars.
        {breaks.length === 0 ? "" : ` Sources: ${Array.from(new Set(breaks.map((event) => event.source))).join(", ")}.`}
      </p>
      {(view.alertEvents ?? []).length > 0 ? (
        <p style={{ margin: 0, color: "#94a3b8", fontSize: 13 }}>
          Telegram {(view.alertEvents ?? []).slice(-3).map((event) => `${event.result} ${event.kind}`).join(", ")}.
        </p>
      ) : null}
      <h3 style={{ margin: 0, fontSize: 15 }}>Running totals</h3>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
        {view.totals.map((row) => (
          <li key={row.underlying}>
            {row.underlying}: {row.trades} trades, {row.wins} wins, P&L ${row.pnl.toFixed(2)}, drawdown ${row.maxDrawdown.toFixed(2)}, breaks {row.confirmedBreaks}, false {row.falseBreaks}
            {Object.keys(row.skips).length > 0 ? `, skips ${Object.entries(row.skips).map(([reason, count]) => `${reason} ${count}`).join(", ")}` : ""}
          </li>
        ))}
      </ul>
      {view.v2 ? <V2Section v2={view.v2} /> : null}
      {view.replays ? <Replays replays={view.replays} /> : null}
    </div>
  );
}

function Replays({ replays }: { replays: ReplayView }) {
  return (
    <div style={{ borderTop: "1px solid rgba(148,163,184,0.3)", paddingTop: 10 }}>
      <h3 style={{ margin: "0 0 4px", fontSize: 15 }}>Replays: SPY and TQQQ, Dec 8 to Dec 10 ({replays.label})</h3>
      <p style={{ margin: "0 0 8px", color: "#fbbf24", fontSize: 13 }}>{replays.note}</p>
      <ul style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: 14 }}>
        {replays.totals.map((row) => (
          <li key={row.underlying}>
            {row.underlying} replay: {row.trades} trades, {row.wins} wins, P&L ${row.pnl.toFixed(2)}
          </li>
        ))}
      </ul>
      {replays.days.map((day) => (
        <div key={day.date} style={{ marginBottom: 8, fontSize: 14 }}>
          <div style={{ color: "#67e8f9" }}>{day.weekday} {day.date}</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {day.sets.map((set) => (
              <li key={`${set.underlying}-${set.set}`} style={{ color: "#94a3b8" }}>
                {set.underlying} set {set.set}{set.basis === "qqq-mapped" ? " qqq-mapped" : ""} spot {set.spot} walls {set.callWall} / {set.putWall}{set.note ? ` (${set.note})` : ""}
              </li>
            ))}
            {day.trades.length === 0 ? <li>No replay trades.</li> : day.trades.map((trade) => (
              <li key={`${trade.underlying}-${trade.kind}-${trade.strike}-${trade.entryAt}`}>
                {replays.label} {trade.underlying} {trade.kind} {trade.strike} exp {trade.expiration} × {trade.contracts} in {trade.entryAt} CT at {trade.entryDebit.toFixed(2)}, out {trade.exitAt} CT at {trade.exitCredit?.toFixed(2) ?? "—"} ({trade.exitReason}), fees {trade.fees?.toFixed(2) ?? "—"}, P&L ${trade.pnl?.toFixed(2) ?? "—"}
              </li>
            ))}
            {day.skips.length > 0 ? <li style={{ color: "#94a3b8" }}>Skips: {day.skips.map((skip) => `${skip.underlying} ${skip.strike} ${skip.reason} ${skip.at} CT`).join("; ")}</li> : null}
          </ul>
        </div>
      ))}
    </div>
  );
}

function ct(ms: number | null): string {
  if (ms == null) return "—";
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}

function V2Section({ v2 }: { v2: V2View }) {
  const all = v2.totals.find((row) => row.underlying === "ALL");
  const days = v2.days.slice().sort((a, b) => b.date.localeCompare(a.date));
  return (
    <div style={{ borderTop: "1px solid rgba(148,163,184,0.3)", paddingTop: 10 }}>
      <h3 style={{ margin: "0 0 4px", fontSize: 15 }}>{v2.name}</h3>
      <p style={{ margin: "0 0 8px", color: "#fbbf24", fontSize: 13 }}>{v2.note}</p>
      <h4 style={{ margin: "0 0 4px", fontSize: 14 }}>Rules</h4>
      <ol style={{ margin: "0 0 8px", paddingLeft: 20, fontSize: 14 }}>
        {v2.rules.map((rule) => <li key={rule}>{rule}</li>)}
      </ol>
      <p style={{ margin: "0 0 8px", fontSize: 14 }}>
        {all ? `${all.trades} trades, ${all.wins} wins, ${all.losses} losses, P&L ${money(all.pnl)}` : "No trades yet."}
        {v2.totals.filter((row) => row.underlying !== "ALL" && row.trades > 0).map((row) => ` | ${row.underlying}: ${row.trades} trades, ${money(row.pnl)}`).join("")}
      </p>
      {Object.keys(v2.skips).length > 0 ? (
        <p style={{ margin: "0 0 8px", color: "#94a3b8", fontSize: 13 }}>
          Turned away: {Object.entries(v2.skips).map(([reason, count]) => `${reason} ${count}`).join(", ")}
        </p>
      ) : null}
      {days.length === 0 ? <p style={{ margin: 0, fontSize: 14 }}>No v2 days stored yet. The next scan fills Dec 8 to today.</p> : null}
      {days.map((day) => (
        <div key={day.date} style={{ marginBottom: 8, fontSize: 14 }}>
          <div style={{ color: "#67e8f9" }}>{day.date}{day.settled ? "" : " (open)"}</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {day.trades.length === 0 ? <li>No v2 trades.</li> : day.trades.map((trade) => (
              <li key={trade.id}>
                {trade.underlying} {trade.kind} {trade.longStrike} × {trade.contracts} in {ct(trade.entryCloseMs)} CT at {trade.entryDebit.toFixed(2)}, stop line {trade.stopLine.toFixed(2)}, target {trade.shortStrike}, out {ct(trade.exitCloseMs)} CT at {trade.exitCredit?.toFixed(2) ?? "—"} ({trade.exitReason ?? "open"}), P&L {trade.pnl == null ? "—" : money(trade.pnl)}
              </li>
            ))}
            {day.skips.length > 0 ? <li style={{ color: "#94a3b8" }}>Skips: {day.skips.map((skip) => `${skip.underlying} ${skip.strike} ${skip.reason} ${ct(skip.closeMs)} CT`).join("; ")}</li> : null}
          </ul>
        </div>
      ))}
    </div>
  );
}

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}
