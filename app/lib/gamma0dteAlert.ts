/**
 * Plain text for a Gamma 0DTE paper fill.
 * No button, no callback, and no webhook. The runner posts the text.
 */

export interface GammaAlertTrade {
  underlying: string;
  kind: string;
  longStrike: number;
  shortStrike: number;
  expiration: string;
  contracts: number;
  entryDebit: number;
  exitCredit: number | null;
  exitReason: "stop" | "target" | "final" | null;
  pnl: number | null;
  fees: number | null;
  mode: string;
  structure: "single" | "spread";
}

/** The final scan is the time exit. Target and stop keep their names. */
export function gammaExitReasonLabel(reason: GammaAlertTrade["exitReason"]): string {
  if (reason === "target") return "target";
  if (reason === "stop") return "stop";
  return "time";
}

export function formatGammaEntryAlert(trade: GammaAlertTrade): string {
  const debit = trade.entryDebit * 100 * trade.contracts;
  return `<b>PAPER ONLY</b> Gamma 0DTE
${contractLine(trade)}
Paper only. No order is placed.
Buy <b>${trade.contracts}</b> at the ask $${money(trade.entryDebit)}. Debit $${money(debit)}, within the $875 cap.`;
}

export function formatGammaExitAlert(trade: GammaAlertTrade): string {
  const price = trade.exitCredit == null || !Number.isFinite(trade.exitCredit) ? "n/a" : `$${money(trade.exitCredit)}`;
  const pnl = trade.pnl == null || !Number.isFinite(trade.pnl) ? "n/a" : signedMoney(trade.pnl);
  return `<b>PAPER ONLY</b> Gamma 0DTE
${contractLine(trade)}
Paper only. No order is placed.
Sell <b>${trade.contracts}</b>. Exit price ${price}. Reason ${escapeHtml(gammaExitReasonLabel(trade.exitReason))}. P&L after fees ${pnl}.`;
}

/** Page row. A recorded spread keeps both strikes. A new trade names one option. */
export function formatGammaTradeLabel(trade: GammaAlertTrade): string {
  const name = trade.structure === "spread"
    ? `${trade.underlying} ${trade.kind} spread ${trade.longStrike}/${trade.shortStrike}`
    : `${trade.underlying} ${trade.kind} ${trade.longStrike} exp ${trade.expiration}`;
  const reason = trade.structure === "single" && trade.exitReason === "final" ? "time" : trade.exitReason;
  const tail = reason ? ` ${reason} P&L ${trade.pnl ?? "—"}` : " open";
  const fee = trade.fees != null && Number.isFinite(trade.fees) ? ` fees ${trade.fees.toFixed(2)}` : "";
  return `${trade.mode} ${name} × ${trade.contracts} debit ${trade.entryDebit.toFixed(2)}${tail}${fee}`;
}

function contractLine(trade: GammaAlertTrade): string {
  const side = trade.kind === "put" ? "PUT" : "CALL";
  return `${escapeHtml(trade.underlying)} <b>${side}</b> $${money(trade.longStrike)} exp ${escapeHtml(trade.expiration)}`;
}

function money(value: number): string {
  return value.toFixed(2);
}

function signedMoney(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
