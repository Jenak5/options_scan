import { contractGex } from "@/app/lib/gex";
import { isMarketDay, isNyseEarlyCloseYmd, isNyseHoliday } from "@/app/lib/marketHours";
import { newYorkDate } from "@/app/lib/flow";
import { parseOccSymbol } from "@/app/lib/tastytradeMarketParse";
import {
  GAMMA_FEES,
  roundCents,
  singleLegFeeComponents,
  singleLegFees,
  spreadFees,
  type FeeProduct,
} from "@/app/lib/gamma0dteFees";
import { formatGammaEntryAlert, formatGammaExitAlert } from "@/app/lib/gamma0dteAlert";
import { gammaReplayView, type GammaReplayView } from "@/app/lib/gamma0dteReplay";

/**
 * Gamma 0DTE breaks. Paper rules only. No orders.
 * SPX, QQQ, and SPY each use their own same-day chain. TQQQ uses its own chain
 * when that chain passes the same rules. When it does not, TQQQ levels are the
 * QQQ walls scaled by the 3x daily move and labeled qqq-mapped. They are not
 * TQQQ gamma. A new entry is one long 0DTE call or put. Recorded debit spreads
 * stay as stored. Paper mode sends entry and exit text through the scanner's
 * existing Telegram sender. This file does not fetch and does not call Telegram.
 *
 * The stored book ships in mode "off". An admin route flips it to "proof" or "paper".
 * Core levels use source "core". Later add-ons pass their own source and are scored here.
 */

export const GAMMA_BOOK_ID = "gamma-0dte-breaks";
export const GAMMA_DEBIT_CAP = 875;
export const GAMMA_DRAWDOWN_FLAG = 1_500;
export const GAMMA_DAILY_STOP_LOSSES = 2;
export const GAMMA_FALSE_BREAK_BARS = 5;
export const GAMMA_QUOTE_CARRY_BARS = 2;
export const GAMMA_MAX_QUOTE_WIDTH = 0.25;
/** Recorded spreads sold the short leg at this bid or better. A new single entry does not sell a leg. */
export const GAMMA_MIN_SHORT_BID = 0.05;
export const GAMMA_COVERAGE_MIN = 90;
export const GAMMA_MIN_STRIKES = 20;
export const GAMMA_STRIKE_BAND = 0.03;
export const GAMMA_SHELF_COUNT = 5;
export const GAMMA_MAX_BREAKS = 8;
export const GAMMA_ARCHIVE_DAYS = 30;
export const GAMMA_TRADE_CAP = 400;
export const GAMMA_EVENT_CAP = 4_000;
/** Send log on the book. Level scores stay in the day events. */
export const GAMMA_ALERT_EVENT_CAP = 200;
/** The book's own calendar covers sessions through this New York date. After it, entries stop. */
export const GAMMA_CALENDAR_THROUGH = "2027-01-31";
/** Last session that may open a new paper trade. Jan 8, 2027 is included. */
export const GAMMA_RUN_LAST = "2027-01-08";
/** Thirty minutes, in years. The flip uses this floor instead of a quarter day. */
export const GAMMA_MIN_T_YEARS = 30 / (365 * 24 * 60);
/** Deployed default. The admin route is the only switch. */
export const GAMMA_INITIAL_MODE: GammaMode = "off";

/** Core 9:45 and 12:00 builds. The set number tells them apart. */
export const GAMMA_SOURCE_CORE = "core";
/** TQQQ levels taken from a valid QQQ set. Not TQQQ's own gamma. */
export const GAMMA_SOURCE_QQQ_MAPPED = "qqq-mapped";
/** TQQQ prospectus daily leverage used only when its own chain cannot make walls. */
export const TQQQ_DAILY_LEVERAGE = 3;
/**
 * Listed TQQQ strikes are read out to this fraction of spot.
 * A 3x map of a wall inside the 3% band can sit about 9% from the TQQQ spot.
 * Own-chain walls still use GAMMA_STRIKE_BAND.
 */
export const TQQQ_LISTED_BAND = 0.12;

export const GAMMA_UNDERLYINGS = ["SPX", "QQQ", "SPY", "TQQQ"] as const;

export type GammaMode = "off" | "proof" | "paper";
export type GammaUnderlying = (typeof GAMMA_UNDERLYINGS)[number];
export type GammaLevelBasis = "own" | "qqq-mapped";
export type GammaSide = "above" | "below";
export type GammaRegime = "+" | "-" | "unknown";
export type GammaPhase = "idle" | "build-1" | "build-2" | "settle" | "peek";
/** New entries are a single long option. Rows already in the book stay spreads. */
export type GammaStructure = "single" | "spread";
export type GammaAlertState = "sent" | "failed" | "skipped";

export interface GammaContract {
  root: string;
  expiration: string;
  strike: number;
  putCall: "call" | "put";
  gamma: number | null;
  iv: number | null;
  openInterest: number | null;
}

export interface PriceBar {
  /** Epoch millis of the bar close. Feed candles are converted before they get here. */
  closeMs: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface QuotePrint {
  closeMs: number;
  bid: number | null;
  ask: number | null;
}

/**
 * One scored level. `source` is "book-945", "book-1200", or a later add-on
 * such as a her-style band or a GammaGirlLab map. `kind` is free text so
 * those add-ons can add cap, floor, shelf, air, and expected-move bands
 * without a scorer change. A zone uses zoneLow and zoneHigh. A single strike
 * sets them equal.
 */
export interface GammaLevel {
  id: string;
  source: string;
  underlying: GammaUnderlying;
  kind: string;
  side: GammaSide;
  strike: number;
  zoneLow: number;
  zoneHigh: number;
  nextShelf: number | null;
  tradable: boolean;
  gex: number | null;
  set: 1 | 2 | null;
  regime: GammaRegime;
  totalNetGex: number | null;
  flip: number | null;
  spot: number;
  dataCloseMs: number;
  sessionDate: string;
  /** Unscaled QQQ price is not stored. This is the 3x-scaled price before a listed strike is chosen. */
  mappedPrice: number | null;
  /** When set, a break is scored and the entry is skipped for this reason. */
  entrySkip: string | null;
}

export interface LevelSet {
  id: string;
  source: string;
  set: 1 | 2;
  underlying: GammaUnderlying;
  sessionDate: string;
  builtAtMs: number;
  dataCloseMs: number;
  spot: number;
  coverage: number | null;
  usableContracts: number;
  usableStrikes: number;
  inBand: number;
  totalNetGex: number | null;
  flip: number | null;
  regime: GammaRegime;
  callWall: number | null;
  putWall: number | null;
  callShelves: number[];
  putShelves: number[];
  callControl: number | null;
  putControl: number | null;
  valid: boolean;
  rejectReason: string | null;
  late: boolean;
  /** own: this chain. qqq-mapped: QQQ walls scaled onto TQQQ. */
  basis: GammaLevelBasis;
  /** Plain label for a mapped set. Null on an own-chain set. */
  basisNote: string | null;
  levels: GammaLevel[];
}

export interface LevelEvent {
  sessionDate: string;
  source: string;
  underlying: GammaUnderlying;
  kind: string;
  levelId: string;
  side: GammaSide;
  strike: number;
  set: 1 | 2 | null;
  regime: GammaRegime;
  tags: string[];
  touched: boolean;
  touchCloseMs: number | null;
  confirmedBreak: boolean;
  breakCloseMs: number | null;
  falseBreak: boolean | null;
  barsToReclaim: number | null;
  heldBreak: boolean | null;
  nextShelfTouch: boolean | null;
  nextShelfTouchCloseMs: number | null;
  nextShelfClose: boolean | null;
  nextShelfCloseMs: number | null;
  minutesToShelfTouch: number | null;
  minutesToShelfClose: number | null;
  mfePoints: number | null;
  maePoints: number | null;
  mfePercent: number | null;
  maePercent: number | null;
  skipReason: string | null;
  tqqq: {
    atTouch: number | null;
    atBreak: number | null;
    atResolution: number | null;
    atFinal: number | null;
    ratio: number | null;
  } | null;
}

export interface GammaTrade {
  id: string;
  sessionDate: string;
  underlying: GammaUnderlying;
  source: string;
  mode: GammaMode;
  /** Missing on a book saved before single-leg entries. Those rows are spreads. */
  structure: GammaStructure;
  kind: "call" | "put";
  longStrike: number;
  /** Shelf the target uses. On a recorded spread this is also the short strike. */
  shortStrike: number;
  expiration: string;
  contracts: number;
  entryCloseMs: number;
  entryDebit: number;
  longAsk: number;
  shortBid: number;
  exitCloseMs: number | null;
  exitCredit: number | null;
  exitReason: "stop" | "target" | "final" | null;
  latePrice: boolean;
  fees: number | null;
  pnl: number | null;
  regime: GammaRegime;
  levelId: string;
  spreadMfe: number | null;
  spreadMae: number | null;
}

export interface GammaSkip {
  sessionDate: string;
  underlying: GammaUnderlying;
  source: string;
  levelId: string;
  closeMs: number;
  reason: string;
  strike: number;
}

export interface GammaDay {
  date: string;
  tags: string[];
  sets: LevelSet[];
  externalLevels: GammaLevel[];
  trades: GammaTrade[];
  skips: GammaSkip[];
  events: LevelEvent[];
  bars: Record<GammaUnderlying, PriceBar[]>;
  settled: boolean;
  drawdownFlag: GammaDrawdownFlag;
}

export interface GammaDrawdownFlag {
  SPX: boolean;
  QQQ: boolean;
  SPY: boolean;
  TQQQ: boolean;
  book: boolean;
}

export interface GammaAlertMark {
  entry: GammaAlertState;
  exit: GammaAlertState | null;
}

/** One Telegram attempt, or a skipped historical fill. Stored on the book, not in the level scores. */
export interface GammaAlertEvent {
  at: string;
  tradeId: string;
  kind: "entry" | "exit";
  ok: boolean;
  result: GammaAlertState;
}

export interface GammaAlertSend {
  tradeId: string;
  kind: "entry" | "exit";
  text: string;
}

export interface GammaBook {
  version: 1;
  mode: GammaMode;
  updatedAt: string | null;
  days: GammaDay[];
  /** False until this code has seen the book. Existing fills are marked skipped and not sent. */
  alertsArmed: boolean;
  alertMarks: Record<string, GammaAlertMark>;
  alertEvents: GammaAlertEvent[];
}

export interface MacroRow {
  kind: "fomc" | "cpi" | "ppi" | "jobs" | "monthly";
  /** skip-day and skip-morning block entries. tag does not. */
  action: "skip-day" | "skip-morning" | "tag";
  label: string;
}

/**
 * The book's own macro table. Not EVENT_RULES. A date after GAMMA_CALENDAR_THROUGH
 * is unknown and blocks entries. A date in range with no row is a normal session.
 */
export const GAMMA_MACRO: Readonly<Record<string, MacroRow>> = {
  "2026-12-09": { kind: "fomc", action: "skip-day", label: "FOMC" },
  "2026-12-10": { kind: "cpi", action: "skip-morning", label: "CPI" },
  "2026-12-15": { kind: "ppi", action: "tag", label: "PPI" },
  "2026-12-18": { kind: "monthly", action: "tag", label: "monthly expiry" },
  "2027-01-08": { kind: "jobs", action: "tag", label: "jobs" },
  "2027-01-13": { kind: "cpi", action: "skip-morning", label: "CPI" },
  "2027-01-15": { kind: "monthly", action: "tag", label: "monthly expiry" },
  "2027-01-27": { kind: "fomc", action: "skip-day", label: "FOMC" },
};

const BAR_MS = 3 * 60 * 1000;
const ENTRY_START = 9 * 60 + 45;
const ENTRY_END = 15 * 60 + 25;
const CPI_START = 11 * 60;
const NOON = 12 * 60;
const FINAL_MINUTE = 15 * 60 + 54;
const BUILD1_START = 9 * 60 + 45;
const BUILD1_END = 10 * 60 + 30;
const BUILD1_LATE = 10 * 60;
const BUILD2_START = 12 * 60;
const BUILD2_END = 13 * 60;
const BUILD2_LATE = 12 * 60 + 30;
const SETTLE_START = 15 * 60 + 55;

const nyFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

export function emptyGammaBook(): GammaBook {
  return {
    version: 1,
    mode: GAMMA_INITIAL_MODE,
    updatedAt: null,
    days: [],
    alertsArmed: false,
    alertMarks: {},
    alertEvents: [],
  };
}

export function emptyGammaDay(date: string): GammaDay {
  return {
    date,
    tags: sessionTags(date),
    sets: [],
    externalLevels: [],
    trades: [],
    skips: [],
    events: [],
    bars: emptyGammaBars(),
    settled: false,
    drawdownFlag: emptyDrawdownFlag(),
  };
}

export function emptyGammaBars(): Record<GammaUnderlying, PriceBar[]> {
  return { SPX: [], QQQ: [], SPY: [], TQQQ: [] };
}

export function emptyDrawdownFlag(): GammaDrawdownFlag {
  return { SPX: false, QQQ: false, SPY: false, TQQQ: false, book: false };
}

export function isGammaUnderlying(value: unknown): value is GammaUnderlying {
  return value === "SPX" || value === "QQQ" || value === "SPY" || value === "TQQQ";
}

export function nyClock(ms: number): { date: string; minutes: number; weekday: string } | null {
  if (!Number.isFinite(ms)) return null;
  const parts = nyFormatter.formatToParts(new Date(ms));
  const weekday = parts.find((part) => part.type === "weekday")?.value ?? "";
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  let hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  if (!year || !month || !day || !Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  if (hour === 24) hour = 0;
  return { date: `${year}-${month}-${day}`, minutes: hour * 60 + minute, weekday };
}

/** UTC millis for a New York wall time. Null when the clock does not exist. */
export function nyWallTimeMs(ymd: string, hour: number, minute: number): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const [year, month, day] = ymd.split("-").map((part) => Number(part));
  const want = hour * 60 + minute;
  for (const offset of [4, 5]) {
    const utc = Date.UTC(year, month - 1, day, hour + offset, minute, 0, 0);
    const clock = nyClock(utc);
    if (clock && clock.date === ymd && clock.minutes === want) return utc;
  }
  return null;
}

export function keepBookRoot(underlying: GammaUnderlying, root: string): boolean {
  const name = root.trim().toUpperCase();
  if (underlying === "SPX") return name === "SPXW";
  return name === underlying;
}

export function occRoot(symbol: string): string | null {
  return parseOccSymbol(symbol)?.root ?? null;
}

export const GAMMA_HOLIDAYS = ["2026-12-25", "2027-01-01", "2027-01-18"] as const;
export const GAMMA_EARLY_CLOSES = ["2026-12-24"] as const;
export const GAMMA_FIRST_LIVE_DAY = "2026-12-08";

export function sessionTags(date: string): string[] {
  const tags: string[] = [];
  if (date === GAMMA_FIRST_LIVE_DAY) tags.push("firstLiveDay");
  const row = GAMMA_MACRO[date];
  if (row) tags.push(row.label);
  const clock = nyClock(nyWallTimeMs(date, 12, 0) ?? Date.UTC(2000, 0, 1));
  if (clock && clock.date === date && clock.weekday === "Mon") tags.push("Monday");
  if (previousWeekday(date) && GAMMA_MACRO[previousWeekday(date) as string]?.kind === "fomc") {
    tags.push("day after FOMC");
  }
  return tags;
}

/** Whether new entries are allowed on this New York date. CPI mornings stay eligible after 11:00. */
export function sessionEligibility(date: string): { eligible: boolean; reason: string | null; tags: string[] } {
  const tags = sessionTags(date);
  if (date > GAMMA_CALENDAR_THROUGH) return { eligible: false, reason: "calendar expired", tags };
  const noon = nyWallTimeMs(date, 12, 0);
  if (noon == null || !isMarketDay(new Date(noon))) return { eligible: false, reason: "not a session", tags };
  if (date > GAMMA_RUN_LAST) return { eligible: false, reason: "run ended", tags };
  if (isNyseEarlyCloseYmd(date) || (GAMMA_EARLY_CLOSES as readonly string[]).includes(date)) {
    return { eligible: false, reason: "early close", tags };
  }
  const row = GAMMA_MACRO[date];
  if (row?.action === "skip-day") return { eligible: false, reason: row.kind === "fomc" ? "fomc" : row.label, tags };
  if (row?.action === "skip-morning") return { eligible: true, reason: "cpi morning", tags };
  return { eligible: true, reason: null, tags };
}

function previousWeekday(ymd: string): string | null {
  const start = nyWallTimeMs(ymd, 12, 0);
  if (start == null) return null;
  for (let i = 1; i <= 6; i++) {
    const clock = nyClock(start - i * 86_400_000);
    if (!clock) continue;
    const day = new Date(nyWallTimeMs(clock.date, 12, 0) ?? 0);
    if (isMarketDay(day)) return clock.date;
  }
  return null;
}

/**
 * Why a new entry is blocked on this bar. Null means the bar may be entered.
 * Open trades are still managed when this returns a reason. Levels are still scored.
 */
export function entryBlockReason(sessionDate: string, closeMs: number): string | null {
  const clock = nyClock(closeMs);
  if (!clock || clock.date !== sessionDate) return "outside session";
  if (sessionDate > GAMMA_CALENDAR_THROUGH) return "calendar expired";
  if (sessionDate > GAMMA_RUN_LAST) return "run ended";
  if (isNyseEarlyCloseYmd(sessionDate)) return "early close";
  const row = GAMMA_MACRO[sessionDate];
  if (row?.action === "skip-day") return row.kind === "fomc" ? "fomc" : row.label;
  if (clock.minutes < ENTRY_START) return "before 9:45";
  if (clock.minutes > ENTRY_END) return "after 3:25";
  if (row?.action === "skip-morning" && clock.minutes < CPI_START) return "cpi morning";
  return null;
}

export function yearsToFourPm(nowMs: number, sessionDate: string): number {
  const closeMs = nyWallTimeMs(sessionDate, 16, 0);
  const minutes = closeMs == null ? 30 : Math.max(0, (closeMs - nowMs) / 60_000);
  return Math.max(minutes, 30) / (365 * 24 * 60);
}

/** Black-Scholes gamma with a 30-minute floor. The shared bsGamma floor is a quarter day. */
export function gammaWithFloor(spot: number, strike: number, iv: number, tYears: number): number | null {
  if (!(spot > 0) || !(strike > 0) || !(iv > 0) || !Number.isFinite(tYears)) return null;
  const t = Math.max(tYears, GAMMA_MIN_T_YEARS);
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + 0.5 * iv * iv * t) / (iv * sqrtT);
  const gamma = Math.exp(-d1 * d1 / 2) / Math.sqrt(2 * Math.PI) / (spot * iv * sqrtT);
  return Number.isFinite(gamma) ? gamma : null;
}

export function regimeFor(price: number, flip: number | null, totalNetGex: number | null): GammaRegime {
  if (!(price > 0) || !Number.isFinite(price)) return "unknown";
  if (flip != null && Number.isFinite(flip)) return price >= flip ? "+" : "-";
  if (totalNetGex != null && Number.isFinite(totalNetGex) && totalNetGex !== 0) return totalNetGex > 0 ? "+" : "-";
  return "unknown";
}

interface SideBook {
  strike: number;
  gex: number;
}

/**
 * Call wall: largest call GEX strictly above spot.
 * Put wall: most negative put GEX strictly below spot.
 * Shelves: the rest of the top 5 on that side, taken greedily by size,
 * at least `spacing` points from the wall and from each other, and beyond
 * the wall in the break direction. The next shelf is the nearest of those.
 */
export function pickWalls(
  callByStrike: ReadonlyMap<number, number>,
  putByStrike: ReadonlyMap<number, number>,
  spot: number,
  spacing: number,
): {
  callWall: number | null;
  putWall: number | null;
  callShelves: number[];
  putShelves: number[];
  callNext: number | null;
  putNext: number | null;
  callControl: number | null;
  putControl: number | null;
} {
  const calls = ranked(callByStrike, spot, "above");
  const puts = ranked(putByStrike, spot, "below");
  const callPick = shelvesFrom(calls, spacing, "above");
  const putPick = shelvesFrom(puts, spacing, "below");
  return {
    callWall: callPick.wall,
    putWall: putPick.wall,
    callShelves: callPick.shelves,
    putShelves: putPick.shelves,
    callNext: nearest(callPick.wall, callPick.shelves, "above"),
    putNext: nearest(putPick.wall, putPick.shelves, "below"),
    callControl: medianStrike(calls),
    putControl: medianStrike(puts),
  };
}

function ranked(book: ReadonlyMap<number, number>, spot: number, side: GammaSide): SideBook[] {
  const rows: SideBook[] = [];
  book.forEach((gex, strike) => {
    if (!Number.isFinite(gex) || !Number.isFinite(strike)) return;
    if (side === "above" && strike > spot) rows.push({ strike, gex });
    if (side === "below" && strike < spot) rows.push({ strike, gex });
  });
  rows.sort((a, b) => side === "above" ? b.gex - a.gex || a.strike - b.strike : a.gex - b.gex || a.strike - b.strike);
  return rows;
}

function shelvesFrom(rankedRows: readonly SideBook[], spacing: number, side: GammaSide): { wall: number | null; shelves: number[] } {
  const top = rankedRows.slice(0, GAMMA_SHELF_COUNT);
  if (top.length === 0) return { wall: null, shelves: [] };
  const wall = top[0].strike;
  const chosen: number[] = [wall];
  const shelves: number[] = [];
  for (let i = 1; i < top.length; i++) {
    const strike = top[i].strike;
    const beyond = side === "above" ? strike > wall : strike < wall;
    if (!beyond) continue;
    if (chosen.every((kept) => Math.abs(kept - strike) + 1e-9 >= spacing)) {
      chosen.push(strike);
      shelves.push(strike);
    }
  }
  return { wall, shelves };
}

function nearest(wall: number | null, shelves: readonly number[], side: GammaSide): number | null {
  if (wall == null || shelves.length === 0) return null;
  const beyond = shelves.filter((strike) => side === "above" ? strike > wall : strike < wall);
  if (beyond.length === 0) return null;
  beyond.sort((a, b) => side === "above" ? a - b : b - a);
  return beyond[0];
}

/** Lower median, so the control level is always one of the strikes. */
function medianStrike(rows: readonly SideBook[]): number | null {
  if (rows.length === 0) return null;
  const ordered = rows.slice().sort((a, b) => a.gex - b.gex || a.strike - b.strike);
  return ordered[Math.floor((ordered.length - 1) / 2)].strike;
}

export function zeroDteFlip(
  contracts: readonly GammaContract[],
  spot: number,
  tYears: number,
): number | null {
  const ok = contracts.filter((contract) => contract.iv != null && contract.iv > 0 && contract.openInterest != null && contract.openInterest >= 0);
  if (ok.length === 0 || !(spot > 0)) return null;
  const count = 301;
  const start = spot * (1 - GAMMA_STRIKE_BAND);
  const end = spot * (1 + GAMMA_STRIKE_BAND);
  const step = (end - start) / (count - 1);
  const grid: number[] = [];
  const profile: number[] = [];
  for (let i = 0; i < count; i++) {
    const price = start + step * i;
    grid.push(price);
    profile.push(profileAt(ok, price, tYears));
  }
  const crossings: number[] = [];
  for (let i = 0; i + 1 < profile.length; i++) {
    const left = profile[i];
    const right = profile[i + 1];
    if (left === 0) crossings.push(i);
    else if (right !== 0 && Math.sign(left) !== Math.sign(right)) crossings.push(i);
  }
  if (crossings.length === 0) return null;
  let best = crossings[0];
  let bestDistance = Math.abs(grid[best] - spot);
  for (let i = 1; i < crossings.length; i++) {
    const distance = Math.abs(grid[crossings[i]] - spot);
    if (distance < bestDistance) {
      best = crossings[i];
      bestDistance = distance;
    }
  }
  if (profile[best] === 0) return grid[best];
  const left = profile[best];
  const right = profile[best + 1];
  if (right === left) return grid[best];
  return grid[best] - left * (grid[best + 1] - grid[best]) / (right - left);
}

function profileAt(contracts: readonly GammaContract[], price: number, tYears: number): number {
  let total = 0;
  for (let i = 0; i < contracts.length; i++) {
    const contract = contracts[i];
    const gamma = gammaWithFloor(price, contract.strike, contract.iv as number, tYears);
    if (gamma == null || contract.openInterest == null) continue;
    const sign = contract.putCall === "call" ? 1 : -1;
    total += sign * gamma * contract.openInterest * 100 * price * price * 0.01;
  }
  return total;
}

export function buildLevelSet(input: {
  underlying: GammaUnderlying;
  source: string;
  set: 1 | 2;
  sessionDate: string;
  builtAtMs: number;
  spot: number;
  dataCloseMs: number;
  contracts: readonly GammaContract[];
}): LevelSet {
  const spacing = wallSpacing(input.underlying);
  const clock = nyClock(input.builtAtMs);
  const late = clock != null && (input.set === 1 ? clock.minutes > BUILD1_LATE : clock.minutes > BUILD2_LATE);
  const base = blankSet(input, late);
  if (!(input.spot > 0) || !Number.isFinite(input.spot)) {
    return { ...base, rejectReason: "spot unavailable" };
  }
  const seen = new Set<string>();
  const today = input.contracts.filter((contract) => {
    if (contract.expiration !== input.sessionDate || !keepBookRoot(input.underlying, contract.root)) return false;
    const key = `${contract.root}|${contract.strike}|${contract.putCall}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (today.length === 0) return { ...base, rejectReason: "no 0DTE chain" };
  const inBand = today.filter((contract) => Math.abs(contract.strike / input.spot - 1) <= GAMMA_STRIKE_BAND + 1e-9);
  const usable = inBand.filter((contract) => contractGex({
    gamma: contract.gamma ?? Number.NaN,
    openInterest: contract.openInterest ?? Number.NaN,
    spot: input.spot,
    putCall: contract.putCall,
  }) != null);
  const coverage = inBand.length === 0 ? null : (usable.length / inBand.length) * 100;
  const calls = new Map<number, number>();
  const puts = new Map<number, number>();
  const strikes = new Set<number>();
  let total = 0;
  for (let i = 0; i < usable.length; i++) {
    const contract = usable[i];
    const gex = contractGex({
      gamma: contract.gamma as number,
      openInterest: contract.openInterest as number,
      spot: input.spot,
      putCall: contract.putCall,
    }) as number;
    total += gex;
    strikes.add(contract.strike);
    const book = contract.putCall === "call" ? calls : puts;
    book.set(contract.strike, (book.get(contract.strike) ?? 0) + gex);
  }
  const tYears = yearsToFourPm(input.builtAtMs, input.sessionDate);
  const flip = zeroDteFlip(inBand, input.spot, tYears);
  const regime = regimeFor(input.spot, flip, usable.length > 0 ? total : null);
  const walls = pickWalls(calls, puts, input.spot, spacing);
  const filled: LevelSet = {
    ...base,
    spot: input.spot,
    coverage,
    usableContracts: usable.length,
    usableStrikes: strikes.size,
    inBand: inBand.length,
    totalNetGex: usable.length > 0 ? total : null,
    flip,
    regime,
    callWall: walls.callWall,
    putWall: walls.putWall,
    callShelves: walls.callShelves,
    putShelves: walls.putShelves,
    callControl: walls.callControl,
    putControl: walls.putControl,
  };
  if (coverage == null || coverage + 1e-9 < GAMMA_COVERAGE_MIN) return { ...filled, rejectReason: "coverage" };
  if (strikes.size < GAMMA_MIN_STRIKES) return { ...filled, rejectReason: "few strikes" };
  if (walls.callWall == null || walls.putWall == null) return { ...filled, rejectReason: "no wall" };
  filled.valid = true;
  filled.rejectReason = null;
  filled.levels = levelsFrom(filled, walls.callNext, walls.putNext);
  return filled;
}

function blankSet(input: {
  underlying: GammaUnderlying;
  source: string;
  set: 1 | 2;
  sessionDate: string;
  builtAtMs: number;
  dataCloseMs: number;
}, late: boolean): LevelSet {
  return {
    id: `${input.sessionDate}|${input.source}|${input.underlying}`,
    source: input.source,
    set: input.set,
    underlying: input.underlying,
    sessionDate: input.sessionDate,
    builtAtMs: input.builtAtMs,
    dataCloseMs: input.dataCloseMs,
    spot: 0,
    coverage: null,
    usableContracts: 0,
    usableStrikes: 0,
    inBand: 0,
    totalNetGex: null,
    flip: null,
    regime: "unknown",
    callWall: null,
    putWall: null,
    callShelves: [],
    putShelves: [],
    callControl: null,
    putControl: null,
    valid: false,
    rejectReason: "spot unavailable",
    late,
    basis: "own",
    basisNote: null,
    levels: [],
  };
}

/** SPX shelves stay 10 points apart. SPY uses QQQ's 2 points. A $1 strike grid then skips the adjacent strike. */
export function wallSpacing(underlying: GammaUnderlying): number {
  return underlying === "SPX" ? 10 : 2;
}

function levelsFrom(set: LevelSet, callNext: number | null, putNext: number | null): GammaLevel[] {
  const out: GammaLevel[] = [];
  const push = (kind: string, side: GammaSide, strike: number | null, next: number | null, tradable: boolean, gex: number | null) => {
    if (strike == null) return;
    out.push(levelOf(set, kind, side, strike, strike, next, tradable, gex));
  };
  push("call-wall", "above", set.callWall, callNext, callNext != null, null);
  push("put-wall", "below", set.putWall, putNext, putNext != null, null);
  for (let i = 0; i < set.callShelves.length; i++) push("call-shelf", "above", set.callShelves[i], null, false, null);
  for (let i = 0; i < set.putShelves.length; i++) push("put-shelf", "below", set.putShelves[i], null, false, null);
  push("flip", set.flip != null && set.flip >= set.spot ? "above" : "below", set.flip, null, false, null);
  push("call-control", "above", set.callControl, null, false, null);
  push("put-control", "below", set.putControl, null, false, null);
  return out;
}

export function levelOf(
  set: Pick<LevelSet, "source" | "underlying" | "set" | "regime" | "totalNetGex" | "flip" | "spot" | "dataCloseMs" | "sessionDate">,
  kind: string,
  side: GammaSide,
  zoneLow: number,
  zoneHigh: number,
  nextShelf: number | null,
  tradable: boolean,
  gex: number | null,
): GammaLevel {
  const low = Math.min(zoneLow, zoneHigh);
  const high = Math.max(zoneLow, zoneHigh);
  const strike = side === "above" ? high : low;
  return {
    id: `${set.source}|${set.set ?? "ext"}|${set.underlying}|${kind}|${low}|${high}`,
    source: set.source,
    underlying: set.underlying,
    kind,
    side,
    strike,
    zoneLow: low,
    zoneHigh: high,
    nextShelf,
    tradable,
    gex,
    set: set.set,
    regime: set.regime,
    totalNetGex: set.totalNetGex,
    flip: set.flip,
    spot: set.spot,
    dataCloseMs: set.dataCloseMs,
    sessionDate: set.sessionDate,
    mappedPrice: null,
    entrySkip: null,
  };
}

/**
 * Scale a QQQ price onto TQQQ by the daily leverage.
 * A QQQ wall 1% above the QQQ spot becomes a TQQQ price 3% above the TQQQ spot.
 */
export function mapQqqPrice(qqqSpot: number, qqqPrice: number, tqqqSpot: number): number | null {
  if (!(qqqSpot > 0) || !(tqqqSpot > 0) || !Number.isFinite(qqqPrice)) return null;
  const mapped = tqqqSpot * (1 + TQQQ_DAILY_LEVERAGE * (qqqPrice / qqqSpot - 1));
  return Number.isFinite(mapped) ? mapped : null;
}

/**
 * Nearest listed strike on the break side of spot.
 * Null when none is within half the listed strike step of `price`.
 */
export function snapListedStrike(
  price: number,
  spot: number,
  side: GammaSide,
  listed: readonly number[],
): number | null {
  if (!(price > 0) || !(spot > 0)) return null;
  const unique = Array.from(new Set(listed.filter((strike) => Number.isFinite(strike)))).sort((a, b) => a - b);
  if (unique.length === 0) return null;
  let step = Number.POSITIVE_INFINITY;
  for (let i = 1; i < unique.length; i++) {
    const gap = unique[i] - unique[i - 1];
    if (gap > 1e-9 && gap < step) step = gap;
  }
  if (!Number.isFinite(step)) return null;
  const sideStrikes = unique.filter((strike) => side === "above" ? strike > spot : strike < spot);
  if (sideStrikes.length === 0) return null;
  let best = sideStrikes[0];
  let bestDist = Math.abs(sideStrikes[0] - price);
  for (let i = 1; i < sideStrikes.length; i++) {
    const strike = sideStrikes[i];
    const dist = Math.abs(strike - price);
    const closer = dist < bestDist - 1e-9;
    const tie = Math.abs(dist - bestDist) <= 1e-9 && (side === "above" ? strike < best : strike > best);
    if (closer || tie) {
      best = strike;
      bestDist = dist;
    }
  }
  if (bestDist > step / 2 + 1e-9) return null;
  return best;
}

/**
 * TQQQ level set from a valid QQQ set. Dollar gamma is not copied.
 * The wall strike is a listed TQQQ strike when one sits within half a strike
 * of the scaled price. Otherwise the scaled price is the level and a break
 * is skipped because there is no same-day contract there.
 */
export function mapQqqSetToTqqq(input: {
  qqq: LevelSet;
  own: LevelSet;
  tqqqSpot: number;
  tqqqDataCloseMs: number;
  builtAtMs: number;
  listedStrikes: readonly number[];
}): LevelSet {
  const qqq = input.qqq;
  const spot = input.tqqqSpot;
  const map = (price: number | null) => price == null ? null : mapQqqPrice(qqq.spot, price, spot);
  const callMapped = map(qqq.callWall);
  const putMapped = map(qqq.putWall);
  const callSnap = callMapped == null ? null : snapListedStrike(callMapped, spot, "above", input.listedStrikes);
  const putSnap = putMapped == null ? null : snapListedStrike(putMapped, spot, "below", input.listedStrikes);
  const callWall = callSnap ?? callMapped;
  const putWall = putSnap ?? putMapped;
  const callNext = map(wallNext(qqq, "call-wall"));
  const putNext = map(wallNext(qqq, "put-wall"));
  const callShelf = callWall != null && callNext != null && callNext > callWall + 1e-9 ? callNext : null;
  const putShelf = putWall != null && putNext != null && putNext < putWall - 1e-9 ? putNext : null;
  const flip = map(qqq.flip);
  const totalNetGex = flip != null ? null : gammaSign(qqq.totalNetGex);
  const usable = qqq.valid && spot > 0 && callWall != null && putWall != null;
  const set: LevelSet = {
    id: `${qqq.sessionDate}|${GAMMA_SOURCE_QQQ_MAPPED}|TQQQ|${qqq.set}`,
    source: GAMMA_SOURCE_QQQ_MAPPED,
    set: qqq.set,
    underlying: "TQQQ",
    sessionDate: qqq.sessionDate,
    builtAtMs: input.builtAtMs,
    dataCloseMs: input.tqqqDataCloseMs,
    spot,
    coverage: input.own.coverage,
    usableContracts: input.own.usableContracts,
    usableStrikes: input.own.usableStrikes,
    inBand: input.own.inBand,
    totalNetGex,
    flip,
    regime: regimeFor(spot, flip, totalNetGex),
    callWall,
    putWall,
    callShelves: qqq.callShelves.map((strike) => map(strike)).filter((strike): strike is number => strike != null && callWall != null && strike > callWall + 1e-9),
    putShelves: qqq.putShelves.map((strike) => map(strike)).filter((strike): strike is number => strike != null && putWall != null && strike < putWall - 1e-9),
    callControl: map(qqq.callControl),
    putControl: map(qqq.putControl),
    valid: usable,
    rejectReason: usable ? null : (input.own.rejectReason ?? "no wall"),
    late: qqq.late,
    basis: "qqq-mapped",
    basisNote: tqqqBasisNote(qqq, input.own, callSnap == null || putSnap == null),
    levels: [],
  };
  if (!usable) return set;
  set.levels = mappedWalls(set, callMapped, putMapped, callSnap, putSnap, callShelf, putShelf);
  return set;
}

function wallNext(set: LevelSet, kind: "call-wall" | "put-wall"): number | null {
  const level = set.levels.find((row) => row.kind === kind);
  return level?.nextShelf ?? null;
}

function gammaSign(value: number | null): number | null {
  if (value == null || !Number.isFinite(value) || value === 0) return null;
  return value > 0 ? 1 : -1;
}

function tqqqBasisNote(qqq: LevelSet, own: LevelSet, missingContract: boolean): string {
  const reason = own.rejectReason ?? "not used";
  const band = `${GAMMA_STRIKE_BAND * 100}%`;
  const contract = missingContract
    ? " No listed same-day strike is within half a strike of a scaled wall, so that break is skipped."
    : " A wall strike is the nearest listed same-day strike on that side of spot, within half a strike of the scaled price.";
  const regime = qqq.flip != null
    ? " The flip is the QQQ flip scaled the same way."
    : " QQQ had no flip, so the regime keeps the sign of QQQ net gamma and not the dollar amount.";
  return `TQQQ's own same-day chain did not pass the book's rules (${reason}, ${own.usableStrikes} strikes inside ${band} of spot). These levels scale the QQQ walls and shelves by ${TQQQ_DAILY_LEVERAGE} times the percent move from the QQQ spot onto the TQQQ spot. They are not TQQQ gamma.${contract}${regime}`;
}

function mappedWalls(
  set: LevelSet,
  callMapped: number | null,
  putMapped: number | null,
  callSnap: number | null,
  putSnap: number | null,
  callShelf: number | null,
  putShelf: number | null,
): GammaLevel[] {
  const out: GammaLevel[] = [];
  const push = (
    kind: string,
    side: GammaSide,
    strike: number | null,
    mapped: number | null,
    next: number | null,
    tradable: boolean,
    entrySkip: string | null,
  ) => {
    if (strike == null) return;
    const level = levelOf(set, kind, side, strike, strike, next, tradable, null);
    level.mappedPrice = mapped;
    level.entrySkip = tradable ? entrySkip : null;
    out.push(level);
  };
  push("call-wall", "above", set.callWall, callMapped, callShelf, callShelf != null, callSnap == null ? "no 0DTE contract" : null);
  push("put-wall", "below", set.putWall, putMapped, putShelf, putShelf != null, putSnap == null ? "no 0DTE contract" : null);
  for (let i = 0; i < set.callShelves.length; i++) push("call-shelf", "above", set.callShelves[i], set.callShelves[i], null, false, null);
  for (let i = 0; i < set.putShelves.length; i++) push("put-shelf", "below", set.putShelves[i], set.putShelves[i], null, false, null);
  push("flip", set.flip != null && set.flip >= set.spot ? "above" : "below", set.flip, set.flip, null, false, null);
  push("call-control", "above", set.callControl, set.callControl, null, false, null);
  push("put-control", "below", set.putControl, set.putControl, null, false, null);
  return out;
}

export function onOriginalSide(level: Pick<GammaLevel, "side" | "zoneLow" | "zoneHigh">, close: number): boolean {
  if (!Number.isFinite(close)) return false;
  return level.side === "above" ? close <= level.zoneHigh : close >= level.zoneLow;
}

export function closedBeyond(level: Pick<GammaLevel, "side" | "zoneLow" | "zoneHigh">, close: number): boolean {
  if (!Number.isFinite(close)) return false;
  return level.side === "above" ? close > level.zoneHigh : close < level.zoneLow;
}

export function touchedLevel(level: Pick<GammaLevel, "side" | "zoneLow" | "zoneHigh">, bar: PriceBar): boolean {
  if (level.zoneLow === level.zoneHigh) {
    return level.side === "above" ? bar.h >= level.zoneHigh : bar.l <= level.zoneLow;
  }
  return bar.h >= level.zoneLow && bar.l <= level.zoneHigh;
}

function shelfReached(side: GammaSide, shelf: number, close: number): boolean {
  return side === "above" ? close >= shelf : close <= shelf;
}

function shelfTouched(side: GammaSide, shelf: number, bar: PriceBar): boolean {
  return side === "above" ? bar.h >= shelf : bar.l <= shelf;
}

export function scoreLevel(
  level: GammaLevel,
  bars: readonly PriceBar[],
  tags: readonly string[],
  tqqq: readonly PriceBar[] | null,
): LevelEvent[] {
  const session = bars.filter((bar) => bar.closeMs > level.dataCloseMs);
  const touchAt = session.find((bar) => touchedLevel(level, bar)) ?? null;
  const breaks: number[] = [];
  for (let i = 1; i < session.length && breaks.length < GAMMA_MAX_BREAKS; i++) {
    if (!onOriginalSide(level, session[i - 1].c)) continue;
    if (!closedBeyond(level, session[i].c)) continue;
    breaks.push(i);
  }
  if (breaks.length === 0) {
    return [eventShell(level, tags, touchAt, false, null)];
  }
  return breaks.map((index) => measureBreak(level, session, index, tags, touchAt, tqqq));
}

function eventShell(level: GammaLevel, tags: readonly string[], touchAt: PriceBar | null, confirmed: boolean, breakBar: PriceBar | null): LevelEvent {
  return {
    sessionDate: level.sessionDate,
    source: level.source,
    underlying: level.underlying,
    kind: level.kind,
    levelId: level.id,
    side: level.side,
    strike: level.strike,
    set: level.set,
    regime: level.regime,
    tags: tags.slice(),
    touched: touchAt != null,
    touchCloseMs: touchAt?.closeMs ?? null,
    confirmedBreak: confirmed,
    breakCloseMs: breakBar?.closeMs ?? null,
    falseBreak: null,
    barsToReclaim: null,
    heldBreak: null,
    nextShelfTouch: null,
    nextShelfTouchCloseMs: null,
    nextShelfClose: null,
    nextShelfCloseMs: null,
    minutesToShelfTouch: null,
    minutesToShelfClose: null,
    mfePoints: null,
    maePoints: null,
    mfePercent: null,
    maePercent: null,
    skipReason: null,
    tqqq: null,
  };
}

function measureBreak(
  level: GammaLevel,
  session: readonly PriceBar[],
  index: number,
  tags: readonly string[],
  touchAt: PriceBar | null,
  tqqq: readonly PriceBar[] | null,
): LevelEvent {
  const breakBar = session[index];
  let reclaimAt: number | null = null;
  for (let j = index + 1; j < session.length; j++) {
    if (onOriginalSide(level, session[j].c)) {
      reclaimAt = j;
      break;
    }
  }
  const barsToReclaim = reclaimAt == null ? null : reclaimAt - index;
  const falseBreak = barsToReclaim != null && barsToReclaim <= GAMMA_FALSE_BREAK_BARS;
  let shelfTouchAt: number | null = null;
  let shelfCloseAt: number | null = null;
  if (level.nextShelf != null) {
    for (let j = index; j < session.length; j++) {
      if (shelfTouchAt == null && shelfTouched(level.side, level.nextShelf, session[j])) shelfTouchAt = j;
      if (shelfCloseAt == null && shelfReached(level.side, level.nextShelf, session[j].c)) shelfCloseAt = j;
    }
  }
  let end = session.length - 1;
  for (let j = index; j < session.length; j++) {
    const clock = nyClock(session[j].closeMs);
    if (clock && clock.minutes <= FINAL_MINUTE) end = j;
  }
  if (falseBreak && reclaimAt != null && reclaimAt < end) end = reclaimAt;
  if (shelfCloseAt != null && shelfCloseAt < end) end = shelfCloseAt;
  let maxHigh = breakBar.h;
  let minLow = breakBar.l;
  for (let j = index; j <= end; j++) {
    if (session[j].h > maxHigh) maxHigh = session[j].h;
    if (session[j].l < minLow) minLow = session[j].l;
  }
  const favorable = level.side === "above" ? maxHigh - breakBar.c : breakBar.c - minLow;
  const adverse = level.side === "above" ? breakBar.c - minLow : maxHigh - breakBar.c;
  const spot = level.spot > 0 ? level.spot : breakBar.c;
  const event = eventShell(level, tags, touchAt, true, breakBar);
  event.regime = regimeFor(breakBar.c, level.flip, level.totalNetGex);
  event.falseBreak = falseBreak;
  event.heldBreak = !falseBreak;
  event.barsToReclaim = barsToReclaim;
  event.nextShelfTouch = level.nextShelf == null ? null : shelfTouchAt != null;
  event.nextShelfTouchCloseMs = shelfTouchAt == null ? null : session[shelfTouchAt].closeMs;
  event.nextShelfClose = level.nextShelf == null ? null : shelfCloseAt != null;
  event.nextShelfCloseMs = shelfCloseAt == null ? null : session[shelfCloseAt].closeMs;
  event.minutesToShelfTouch = shelfTouchAt == null ? null : (session[shelfTouchAt].closeMs - breakBar.closeMs) / 60_000;
  event.minutesToShelfClose = shelfCloseAt == null ? null : (session[shelfCloseAt].closeMs - breakBar.closeMs) / 60_000;
  event.mfePoints = favorable;
  event.maePoints = adverse;
  event.mfePercent = spot > 0 ? (favorable / spot) * 100 : null;
  event.maePercent = spot > 0 ? (adverse / spot) * 100 : null;
  if (level.underlying === "QQQ" && tqqq) event.tqqq = tqqqFollow(tqqq, session, touchAt, breakBar, session[end]);
  return event;
}

function tqqqFollow(
  tqqq: readonly PriceBar[],
  session: readonly PriceBar[],
  touchAt: PriceBar | null,
  breakBar: PriceBar,
  resolution: PriceBar,
): LevelEvent["tqqq"] {
  const at = (ms: number | null) => {
    if (ms == null) return null;
    const bar = tqqq.find((row) => row.closeMs === ms);
    return bar ? bar.c : null;
  };
  const finalBar = session[session.length - 1];
  const qqqMove = breakBar.c !== 0 ? (resolution.c - breakBar.c) / breakBar.c : null;
  const tBreak = at(breakBar.closeMs);
  const tEnd = at(resolution.closeMs);
  const tMove = tBreak != null && tEnd != null && tBreak !== 0 ? (tEnd - tBreak) / tBreak : null;
  return {
    atTouch: at(touchAt?.closeMs ?? null),
    atBreak: tBreak,
    atResolution: tEnd,
    atFinal: at(finalBar?.closeMs ?? null),
    ratio: qqqMove != null && tMove != null && qqqMove !== 0 ? tMove / qqqMove : null,
  };
}

export interface DaySimulation {
  events: LevelEvent[];
  trades: GammaTrade[];
  skips: GammaSkip[];
  drawdownFlag: GammaDay["drawdownFlag"];
}

export function simulateDay(input: {
  sessionDate: string;
  sets: readonly LevelSet[];
  externalLevels?: readonly GammaLevel[];
  bars: Partial<Record<GammaUnderlying, readonly PriceBar[]>>;
  quotes: ReadonlyMap<string, readonly QuotePrint[]>;
  nowMs: number;
  mode: GammaMode;
  /** Closed and open debit spreads already stored. They are not repriced into singles. */
  preservedSpreads?: readonly GammaTrade[];
}): DaySimulation {
  const tags = sessionTags(input.sessionDate);
  const levels: GammaLevel[] = [];
  for (let i = 0; i < input.sets.length; i++) {
    if (input.sets[i].valid) levels.push(...input.sets[i].levels);
  }
  if (input.externalLevels) {
    for (let i = 0; i < input.externalLevels.length; i++) levels.push({ ...input.externalLevels[i], tradable: false });
  }
  const events: LevelEvent[] = [];
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i];
    const bars = (input.bars[level.underlying] ?? []).filter((bar) => bar.closeMs <= input.nowMs);
    const scored = scoreLevel(level, bars, tags, level.underlying === "QQQ" ? input.bars.TQQQ ?? null : null);
    for (let j = 0; j < scored.length; j++) events.push(scored[j]);
  }
  const trades: GammaTrade[] = [];
  const skips: GammaSkip[] = [];
  for (let i = 0; i < GAMMA_UNDERLYINGS.length; i++) {
    runUnderlying(input, GAMMA_UNDERLYINGS[i], trades, skips);
  }
  for (let i = 0; i < skips.length; i++) {
    const skip = skips[i];
    for (let j = 0; j < events.length; j++) {
      if (events[j].levelId === skip.levelId && events[j].breakCloseMs === skip.closeMs) {
        events[j].skipReason = skip.reason;
      }
    }
  }
  const flagged = drawdownFlags(trades, input);
  return { events, trades, skips, drawdownFlag: flagged };
}

function runUnderlying(
  input: Parameters<typeof simulateDay>[0],
  underlying: GammaUnderlying,
  trades: GammaTrade[],
  skips: GammaSkip[],
): void {
  const bars = (input.bars[underlying] ?? [])
    .filter((bar) => bar.closeMs <= input.nowMs && nyClock(bar.closeMs)?.date === input.sessionDate)
    .slice()
    .sort((a, b) => a.closeMs - b.closeMs);
  const sets = input.sets.filter((set) => set.underlying === underlying);
  const preserved = (input.preservedSpreads ?? [])
    .filter((trade) => trade.underlying === underlying && trade.structure === "spread")
    .slice()
    .sort((a, b) => a.entryCloseMs - b.entryCloseMs);
  const consumed = new Set<string>();
  const traded = new Set<string>();
  let open: GammaTrade | null = null;
  let frozenExit: GammaTrade | null = null;
  let streak = 0;
  let stopped = false;
  const expiration = input.sessionDate;
  const notePnl = (trade: GammaTrade) => {
    if ((trade.pnl ?? 0) < 0) {
      streak += 1;
      if (streak >= GAMMA_DAILY_STOP_LOSSES) stopped = true;
    } else {
      streak = 0;
    }
  };
  const releaseFrozen = (throughMs: number | null) => {
    if (!frozenExit) return;
    if (throughMs != null && frozenExit.exitCloseMs != null && throughMs < frozenExit.exitCloseMs) return;
    const done = frozenExit;
    frozenExit = null;
    open = null;
    trades.push({ ...done });
    notePnl(done);
  };
  const takePreserved = (bar: PriceBar) => {
    if (open) return;
    let due: GammaTrade | null = null;
    for (let p = 0; p < preserved.length; p++) {
      const trade = preserved[p];
      if (consumed.has(trade.id)) continue;
      if (trade.entryCloseMs > bar.closeMs) continue;
      if (!due || trade.entryCloseMs < due.entryCloseMs) due = trade;
    }
    if (!due) return;
    consumed.add(due.id);
    traded.add(due.levelId);
    const copy = { ...due };
    open = copy;
    frozenExit = copy.exitReason != null && copy.exitCloseMs != null ? copy : null;
  };
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i];
    const prev = bars[i - 1];
    takePreserved(bar);
    releaseFrozen(bar.closeMs);
    if (open && !frozenExit) {
      const managed = manageOpen(open, bar, bars, i, input.quotes, underlying, expiration);
      if (managed.closed) {
        trades.push(managed.trade);
        notePnl(managed.trade);
        open = null;
      } else {
        open = managed.trade;
      }
    }
    const heldOpen = open != null;
    if (heldOpen) {
      const active = entrySet(sets, bar);
      const walls = active ? active.levels.filter((level) => level.tradable && (level.kind === "call-wall" || level.kind === "put-wall")) : [];
      for (let w = 0; w < walls.length; w++) {
        const level = walls[w];
        if (!onOriginalSide(level, prev.c) || !closedBeyond(level, bar.c)) continue;
        skips.push({
          sessionDate: input.sessionDate,
          underlying,
          source: level.source,
          levelId: level.id,
          closeMs: bar.closeMs,
          reason: "position open",
          strike: level.strike,
        });
      }
      continue;
    }
    const active = entrySet(sets, bar);
    const block = entryBlockReason(input.sessionDate, bar.closeMs);
    const walls = active ? active.levels.filter((level) => level.tradable && (level.kind === "call-wall" || level.kind === "put-wall")) : [];
    for (let w = 0; w < walls.length; w++) {
      const level = walls[w];
      if (!onOriginalSide(level, prev.c) || !closedBeyond(level, bar.c)) continue;
      const side = level.kind === "put-wall" ? "put" : "call";
      const recorded = preserved.some((trade) => trade.levelId === level.id
        || (trade.entryCloseMs === bar.closeMs && trade.longStrike === level.strike && trade.kind === side));
      const reason = recorded ? "recorded spread" : tradeBlock(block, active, level, stopped, traded);
      if (reason) {
        skips.push({
          sessionDate: input.sessionDate,
          underlying,
          source: level.source,
          levelId: level.id,
          closeMs: bar.closeMs,
          reason,
          strike: level.strike,
        });
        continue;
      }
      const attempt = tryEntry(level, bar, bars, i, input, underlying, expiration);
      if (attempt.skip) {
        skips.push(attempt.skip);
        continue;
      }
      if (attempt.trade) {
        traded.add(level.id);
        if (attempt.trade.exitReason) {
          trades.push(attempt.trade);
          if ((attempt.trade.pnl ?? 0) < 0) {
            streak += 1;
            if (streak >= GAMMA_DAILY_STOP_LOSSES) stopped = true;
          } else streak = 0;
        } else {
          open = attempt.trade;
        }
        break;
      }
    }
  }
  releaseFrozen(null);
  if (open) trades.push(open);
  for (let p = 0; p < preserved.length; p++) {
    const trade = preserved[p];
    if (consumed.has(trade.id)) continue;
    trades.push({ ...trade });
    if (trade.exitReason) notePnl(trade);
    consumed.add(trade.id);
  }
}

export function tradeBlock(
  block: string | null,
  active: LevelSet | null,
  level: GammaLevel,
  stopped: boolean,
  traded: ReadonlySet<string>,
): string | null {
  if (!active || !active.valid) return "invalid set";
  if (block === "outside session") return null;
  if (block) return block;
  if (level.entrySkip) return level.entrySkip;
  const clock = nyClock(level.dataCloseMs);
  if (clock && clock.minutes >= NOON && active.set !== 2) return "no afternoon set";
  if (level.nextShelf == null) return "no shelf";
  if (traded.has(level.id)) return "level traded";
  if (stopped) return "daily stop";
  return null;
}

export function entrySet(sets: readonly LevelSet[], bar: PriceBar): LevelSet | null {
  const clock = nyClock(bar.closeMs);
  if (!clock) return null;
  if (clock.minutes > NOON) {
    const afternoon = sets.filter((set) => set.set === 2 && set.valid && bar.closeMs > set.dataCloseMs);
    return afternoon[0] ?? null;
  }
  const morning = sets.filter((set) => set.set === 1 && set.valid && bar.closeMs > set.dataCloseMs);
  return morning[0] ?? null;
}

interface EntryAttempt {
  trade: GammaTrade | null;
  skip: GammaSkip | null;
}

function tryEntry(
  level: GammaLevel,
  bar: PriceBar,
  bars: readonly PriceBar[],
  index: number,
  input: Parameters<typeof simulateDay>[0],
  underlying: GammaUnderlying,
  expiration: string,
): EntryAttempt {
  const regime = regimeFor(bar.c, level.flip, level.totalNetGex);
  if (regime === "unknown") {
    return { trade: null, skip: skipOf(level, bar, "regime unknown") };
  }
  const longStrike = level.strike;
  const shelf = level.nextShelf as number;
  const side = level.kind === "put-wall" ? "put" : "call";
  const longQuote = quoteAt(input.quotes, legKey(underlying, expiration, longStrike, side), bars, index, "back");
  const reason = singleQuoteSkip(longQuote);
  if (reason || !longQuote) return { trade: null, skip: skipOf(level, bar, reason ?? "missing quote") };
  const ask = longQuote.ask;
  if (!(ask > 0)) return { trade: null, skip: skipOf(level, bar, "no debit") };
  const count = contractsUnderCap(ask, productFor(underlying), level.sessionDate);
  if (count < 1) return { trade: null, skip: skipOf(level, bar, "over cap") };
  const trade: GammaTrade = {
    id: `${level.sessionDate}|${level.id}|${bar.closeMs}`,
    sessionDate: level.sessionDate,
    underlying,
    source: level.source,
    mode: input.mode,
    structure: "single",
    kind: side,
    longStrike,
    shortStrike: shelf,
    expiration,
    contracts: count,
    entryCloseMs: bar.closeMs,
    entryDebit: ask,
    longAsk: ask,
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
  };
  const managed = manageOpen(trade, bar, bars, index, input.quotes, underlying, expiration);
  return { trade: managed.trade, skip: null };
}

export function skipOf(level: GammaLevel, bar: PriceBar, reason: string): GammaSkip {
  return {
    sessionDate: level.sessionDate,
    underlying: level.underlying,
    source: level.source,
    levelId: level.id,
    closeMs: bar.closeMs,
    reason,
    strike: level.strike,
  };
}

export function singleQuoteSkip(quote: { bid: number; ask: number } | null): string | null {
  if (!quote) return "missing quote";
  if (quote.ask < quote.bid) return "crossed quote";
  if (!(quote.ask > 0) || (quote.ask - quote.bid) / quote.ask > GAMMA_MAX_QUOTE_WIDTH + 1e-9) return "long width";
  return null;
}

/**
 * Whole contracts whose ask debit plus one-leg fees fit under the cap.
 * The ask stands in for the unknown exit bid when the SEC fee is estimated.
 * Zero means one contract costs more than the cap.
 */
export function contractsUnderCap(ask: number, product: FeeProduct, sessionDate: string): number {
  if (!(ask > 0) || !Number.isFinite(ask)) return 0;
  let count = Math.floor((GAMMA_DEBIT_CAP + 1e-6) / (ask * 100));
  if (count > 500) count = 500;
  while (count >= 1) {
    const fees = singleLegFees({ product, contracts: count, sessionDate, closeSalePremium: ask });
    if (fees && ask * 100 * count + fees.exact <= GAMMA_DEBIT_CAP + 1e-6) return count;
    count -= 1;
  }
  return 0;
}

export function legKey(underlying: GammaUnderlying, expiration: string, strike: number, putCall: "call" | "put"): string {
  return `${underlying}|${expiration}|${strike}|${putCall}`;
}

export function quoteAt(
  quotes: ReadonlyMap<string, readonly QuotePrint[]>,
  key: string,
  bars: readonly PriceBar[],
  index: number,
  direction: "back" | "forward",
): { bid: number; ask: number; late: boolean } | null {
  const series = quotes.get(key) ?? [];
  const byClose = new Map<number, QuotePrint>();
  for (let i = 0; i < series.length; i++) byClose.set(series[i].closeMs, series[i]);
  const usable = (print: QuotePrint | undefined): { bid: number; ask: number } | null => {
    if (!print || print.bid == null || print.ask == null) return null;
    if (!Number.isFinite(print.bid) || !Number.isFinite(print.ask)) return null;
    return { bid: print.bid, ask: print.ask };
  };
  const here = usable(byClose.get(bars[index].closeMs));
  if (here) return { ...here, late: false };
  if (direction === "back") {
    for (let step = 1; step <= GAMMA_QUOTE_CARRY_BARS; step++) {
      const prior = index - step;
      if (prior < 0) break;
      const carried = usable(byClose.get(bars[prior].closeMs));
      if (carried) return { ...carried, late: false };
    }
    return null;
  }
  for (let step = 1; step < bars.length - index; step++) {
    const carried = usable(byClose.get(bars[index + step].closeMs));
    if (carried) return { ...carried, late: true };
  }
  return null;
}

function manageOpen(
  trade: GammaTrade,
  bar: PriceBar,
  bars: readonly PriceBar[],
  index: number,
  quotes: ReadonlyMap<string, readonly QuotePrint[]>,
  underlying: GammaUnderlying,
  expiration: string,
): { trade: GammaTrade; closed: boolean } {
  const side: GammaSide = trade.kind === "put" ? "below" : "above";
  const level = { side, zoneLow: trade.longStrike, zoneHigh: trade.longStrike };
  const clock = nyClock(bar.closeMs);
  const isFinal = clock != null && clock.minutes === FINAL_MINUTE;
  const stop = bar.closeMs > trade.entryCloseMs && onOriginalSide(level, bar.c);
  const target = bar.closeMs > trade.entryCloseMs && Number.isFinite(trade.shortStrike) && shelfReached(side, trade.shortStrike, bar.c);
  const hold = !stop && !target && !isFinal;
  if (hold) {
    if (trade.structure === "spread") return { trade, closed: false };
    return { trade: markOption(trade, bar, bars, index, quotes, underlying, expiration, false), closed: false };
  }
  const reason = target ? "target" : stop ? "stop" : "final";
  const priced = exitCredit(trade, bars, index, quotes, underlying, expiration);
  if (!priced) {
    if (trade.structure === "spread") return { trade, closed: false };
    return { trade: markOption(trade, bar, bars, index, quotes, underlying, expiration, false), closed: false };
  }
  const fees = feeFor(trade, priced.longBid, trade.sessionDate);
  const pnl = fees == null ? null : roundCents((priced.credit - trade.entryDebit) * 100 * trade.contracts - fees.exact);
  const marked = trade.structure === "spread"
    ? trade
    : markOption(trade, bar, bars, index, quotes, underlying, expiration, true);
  return {
    closed: true,
    trade: {
      ...marked,
      exitCloseMs: priced.closeMs,
      exitCredit: Math.max(0, priced.credit),
      exitReason: reason,
      latePrice: priced.late,
      fees: fees?.dollars ?? null,
      pnl,
    },
  };
}

export function exitCredit(
  trade: GammaTrade,
  bars: readonly PriceBar[],
  index: number,
  quotes: ReadonlyMap<string, readonly QuotePrint[]>,
  underlying: GammaUnderlying,
  expiration: string,
): { credit: number; longBid: number; closeMs: number; late: boolean } | null {
  const longQuote = quoteAt(quotes, legKey(underlying, expiration, trade.longStrike, trade.kind), bars, index, "back")
    ?? quoteAt(quotes, legKey(underlying, expiration, trade.longStrike, trade.kind), bars, index, "forward");
  const shortQuote = quoteAt(quotes, legKey(underlying, expiration, trade.shortStrike, trade.kind), bars, index, "back")
    ?? quoteAt(quotes, legKey(underlying, expiration, trade.shortStrike, trade.kind), bars, index, "forward");
  if (trade.structure === "spread") {
    if (!longQuote || !shortQuote) return null;
    return {
      credit: Math.max(0, longQuote.bid - shortQuote.ask),
      longBid: longQuote.bid,
      closeMs: bars[index].closeMs,
      late: longQuote.late || shortQuote.late,
    };
  }
  if (!longQuote) return null;
  return {
    credit: Math.max(0, longQuote.bid),
    longBid: longQuote.bid,
    closeMs: bars[index].closeMs,
    late: longQuote.late,
  };
}

function markOption(
  trade: GammaTrade,
  bar: PriceBar,
  bars: readonly PriceBar[],
  index: number,
  quotes: ReadonlyMap<string, readonly QuotePrint[]>,
  underlying: GammaUnderlying,
  expiration: string,
  includeExit: boolean,
): GammaTrade {
  let best = trade.spreadMfe;
  let worst = trade.spreadMae;
  const start = bars.findIndex((row) => row.closeMs >= trade.entryCloseMs);
  const from = start < 0 ? index : start;
  const to = includeExit ? index : index;
  for (let i = from; i <= to; i++) {
    const priced = exitCredit(trade, bars, i, quotes, underlying, expiration);
    if (!priced) continue;
    const mark = priced.credit - trade.entryDebit;
    best = best == null ? mark : Math.max(best, mark);
    worst = worst == null ? mark : Math.min(worst, mark);
  }
  return { ...trade, spreadMfe: best, spreadMae: worst };
}

export function feeFor(trade: GammaTrade, longBid: number, sessionDate: string) {
  if (trade.structure === "spread") {
    return spreadFees({
      product: productFor(trade.underlying),
      contracts: trade.contracts,
      sessionDate,
      openSalePremium: Math.max(0, trade.shortBid),
      closeSalePremium: Math.max(0, longBid),
    });
  }
  return singleLegFees({
    product: productFor(trade.underlying),
    contracts: trade.contracts,
    sessionDate,
    closeSalePremium: Math.max(0, longBid),
  });
}

/** SPX is the index schedule. QQQ, SPY, and TQQQ are the equity schedule. */
export function productFor(underlying: GammaUnderlying): FeeProduct {
  return underlying === "SPX" ? "index" : "equity";
}

function drawdownFlags(trades: readonly GammaTrade[], input: Parameters<typeof simulateDay>[0]): GammaDrawdownFlag {
  const paper = trades.filter((trade) => trade.mode === "paper");
  const flag = emptyDrawdownFlag();
  flag.book = curveDrawdown(paper.map((trade) => trade.pnl ?? 0)) > GAMMA_DRAWDOWN_FLAG;
  for (let i = 0; i < GAMMA_UNDERLYINGS.length; i++) {
    const name = GAMMA_UNDERLYINGS[i];
    const loss = curveDrawdown(paper.filter((trade) => trade.underlying === name).map((trade) => trade.pnl ?? 0));
    flag[name] = loss > GAMMA_DRAWDOWN_FLAG;
  }
  void input;
  return flag;
}

function curveDrawdown(pnls: readonly number[]): number {
  let equity = 0;
  let peak = 0;
  let worst = 0;
  for (let i = 0; i < pnls.length; i++) {
    equity += pnls[i];
    if (equity > peak) peak = equity;
    worst = Math.max(worst, peak - equity);
  }
  return worst;
}

export function phaseAt(now: Date, day: GammaDay | null, manual: boolean): GammaPhase {
  if (!isMarketDay(now)) return "idle";
  const clock = nyClock(now.getTime());
  if (!clock) return "idle";
  const settleWindow = clock.minutes >= SETTLE_START && clock.minutes < 16 * 60 + 20;
  const afterHours = clock.minutes >= 16 * 60 || clock.minutes < 9 * 60 + 30;
  if (settleWindow || (manual && afterHours)) return "settle";
  if (clock.minutes < BUILD1_START) return "idle";
  if (clock.minutes >= BUILD1_START && clock.minutes < BUILD1_END && missingValid(day, 1)) return "build-1";
  if (clock.minutes >= BUILD2_START && clock.minutes < BUILD2_END && missingValid(day, 2)) return "build-2";
  if (clock.minutes < 16 * 60) return "peek";
  return "idle";
}

function missingValid(day: GammaDay | null, set: 1 | 2): boolean {
  if (!day) return true;
  for (let i = 0; i < GAMMA_UNDERLYINGS.length; i++) {
    const name = GAMMA_UNDERLYINGS[i];
    if (!day.sets.some((row) => row.set === set && row.underlying === name && row.valid)) return true;
  }
  return false;
}

export function needsCatchup(yesterday: GammaDay | null, today: string): boolean {
  if (!yesterday || yesterday.settled) return false;
  if (yesterday.date >= today) return false;
  const from = nyWallTimeMs(yesterday.date, 12, 0);
  const to = nyWallTimeMs(today, 12, 0);
  if (from == null || to == null) return false;
  const days = Math.round((to - from) / 86_400_000);
  return days >= 1 && days <= 3;
}

export function storeSet(day: GammaDay, next: LevelSet): GammaDay {
  if (day.sets.some((row) => row.set === next.set && row.underlying === next.underlying && row.valid)) return day;
  const sets = day.sets.filter((row) => !(row.set === next.set && row.underlying === next.underlying));
  sets.push(next);
  return { ...day, sets };
}

export function applySimulation(day: GammaDay, sim: DaySimulation, bars: GammaDay["bars"], settled: boolean): GammaDay {
  return {
    ...day,
    tags: sessionTags(day.date),
    trades: sim.trades,
    skips: sim.skips,
    events: sim.events,
    bars,
    settled: settled || day.settled,
    drawdownFlag: sim.drawdownFlag,
  };
}

export function capBook(book: GammaBook): GammaBook {
  const days = book.days.slice().sort((a, b) => a.date.localeCompare(b.date)).slice(-GAMMA_ARCHIVE_DAYS);
  let trades = 0;
  let events = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    trades += days[i].trades.length;
    events += days[i].events.length;
  }
  const trimmed = days.map((day) => ({ ...day, trades: day.trades.slice(), events: day.events.slice() }));
  while (trades > GAMMA_TRADE_CAP && trimmed.length > 0) {
    const host = trimmed.find((day) => day.trades.length > 0);
    if (!host) break;
    host.trades.shift();
    trades -= 1;
  }
  while (events > GAMMA_EVENT_CAP && trimmed.length > 0) {
    const host = trimmed.find((day) => day.events.length > 0);
    if (!host) break;
    host.events.shift();
    events -= 1;
  }
  return { ...book, days: trimmed };
}

export interface GammaTotals {
  underlying: GammaUnderlying | "ALL";
  trades: number;
  wins: number;
  losses: number;
  pnl: number;
  maxDrawdown: number;
  skips: Record<string, number>;
  confirmedBreaks: number;
  falseBreaks: number;
  falseBreakRate: number | null;
  wilson: { low: number; high: number } | null;
  pnlInterval: { low: number; high: number } | null;
}

export function paperTotals(book: GammaBook): GammaTotals[] {
  const paperDays = book.days;
  const allTrades = paperDays.flatMap((day) => day.trades).filter((trade) => trade.mode === "paper" && trade.pnl != null);
  const allSkips = paperDays.flatMap((day) => day.skips);
  const allEvents = paperDays.flatMap((day) => day.events).filter((event) => event.confirmedBreak);
  const names: Array<GammaUnderlying | "ALL"> = [...GAMMA_UNDERLYINGS, "ALL"];
  return names.map((name) => {
    const trades = name === "ALL" ? allTrades : allTrades.filter((trade) => trade.underlying === name);
    const skips = name === "ALL" ? allSkips : allSkips.filter((skip) => skip.underlying === name);
    const events = name === "ALL" ? allEvents : allEvents.filter((event) => event.underlying === name);
    const pnls = trades.map((trade) => trade.pnl as number);
    const wins = pnls.filter((pnl) => pnl > 0).length;
    const losses = pnls.filter((pnl) => pnl < 0).length;
    const falseBreaks = events.filter((event) => event.falseBreak === true).length;
    const skipCounts: Record<string, number> = {};
    for (let i = 0; i < skips.length; i++) skipCounts[skips[i].reason] = (skipCounts[skips[i].reason] ?? 0) + 1;
    return {
      underlying: name,
      trades: trades.length,
      wins,
      losses,
      pnl: roundCents(pnls.reduce((sum, pnl) => sum + pnl, 0)),
      maxDrawdown: roundCents(curveDrawdown(pnls)),
      skips: skipCounts,
      confirmedBreaks: events.length,
      falseBreaks,
      falseBreakRate: events.length === 0 ? null : falseBreaks / events.length,
      wilson: wilsonInterval(falseBreaks, events.length),
      pnlInterval: bootstrapMean(pnls),
    };
  });
}

export function wilsonInterval(successes: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (!Number.isInteger(n) || n < 1 || successes < 0 || successes > n) return null;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

export function bootstrapMean(values: readonly number[], seed = 20261208, samples = 1000): { low: number; high: number } | null {
  if (values.length === 0) return null;
  const means: number[] = [];
  let state = seed >>> 0;
  for (let i = 0; i < samples; i++) {
    let sum = 0;
    for (let j = 0; j < values.length; j++) {
      state = (1664525 * state + 1013904223) >>> 0;
      sum += values[state % values.length];
    }
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return { low: means[Math.floor(samples * 0.025)], high: means[Math.floor(samples * 0.975)] };
}

export interface GammaPublicView {
  id: string;
  name: string;
  mode: GammaMode;
  paperOnly: true;
  /** True when this book's mode sends entry and exit messages. */
  telegram: boolean;
  sessionDate: string;
  tags: string[];
  levelsBySource: Record<string, GammaLevel[]>;
  trades: GammaTrade[];
  skips: GammaSkip[];
  events: LevelEvent[];
  totals: GammaTotals[];
  drawdownFlag: GammaDay["drawdownFlag"] | null;
  sets: Array<Pick<LevelSet, "source" | "set" | "underlying" | "valid" | "rejectReason" | "coverage" | "regime" | "callWall" | "putWall" | "flip" | "late" | "spot" | "basis" | "basisNote">>;
  note: string;
  scheduleFetched: string;
  alertEvents: GammaAlertEvent[];
  /** Backfilled replays. Kept apart from the paper book and its totals. */
  replays: GammaReplayView;
  fees: {
    spxRoundTrip: number;
    qqqRoundTrip: number;
    spx: { commission: number; clearing: number; orf: number; cboe: number };
    qqq: { commission: number; clearing: number; orf: number; commissionCap: number };
    secPerDollar: number;
    tafPerContractSold: number;
    tafStartsOn: string;
  };
}

export function gammaPublicView(book: GammaBook, now: Date = new Date()): GammaPublicView {
  const sessionDate = newYorkDate(now);
  const day = book.days.find((row) => row.date === sessionDate) ?? null;
  const levels = day ? day.sets.flatMap((set) => set.levels).concat(day.externalLevels) : [];
  const levelsBySource: Record<string, GammaLevel[]> = {};
  for (let i = 0; i < levels.length; i++) {
    const source = levels[i].source;
    if (!levelsBySource[source]) levelsBySource[source] = [];
    levelsBySource[source].push(levels[i]);
  }
  return {
    id: GAMMA_BOOK_ID,
    name: "Gamma 0DTE breaks (paper)",
    mode: book.mode,
    paperOnly: true,
    telegram: book.mode === "paper",
    sessionDate,
    tags: day?.tags ?? sessionTags(sessionDate),
    levelsBySource,
    trades: day?.trades ?? [],
    skips: day?.skips ?? [],
    events: day?.events ?? [],
    totals: paperTotals(book),
    drawdownFlag: day?.drawdownFlag ?? null,
    sets: (day?.sets ?? []).map((set) => ({
      source: set.source,
      set: set.set,
      underlying: set.underlying,
      valid: set.valid,
      rejectReason: set.rejectReason,
      coverage: set.coverage,
      regime: set.regime,
      callWall: set.callWall,
      putWall: set.putWall,
      flip: set.flip,
      late: set.late,
      spot: set.spot,
      basis: set.basis,
      basisNote: set.basisNote,
    })),
    note: "Paper only. No order is placed. A new entry buys one same-day call or put. SPX, QQQ, and SPY use their own same-day gamma. TQQQ uses its own chain when that chain passes the same rules, and otherwise uses QQQ levels scaled by the 3x daily move, labeled qqq-mapped. In paper mode that entry and its exit send one Telegram message. Totals are this book only.",
    scheduleFetched: GAMMA_FEES.scheduleFetched,
    alertEvents: book.alertEvents.slice(-20),
    replays: gammaReplayView(),
    fees: feeCard(),
  };
}

function feeCard(): GammaPublicView["fees"] {
  const spx = singleLegFeeComponents("index");
  const qqq = singleLegFeeComponents("equity");
  return {
    spxRoundTrip: spx?.roundTrip ?? 0,
    qqqRoundTrip: qqq?.roundTrip ?? 0,
    spx: {
      commission: spx?.commission ?? 0,
      clearing: spx?.clearing ?? 0,
      orf: spx?.orf ?? 0,
      cboe: spx?.cboe ?? 0,
    },
    qqq: {
      commission: qqq?.commission ?? 0,
      clearing: qqq?.clearing ?? 0,
      orf: qqq?.orf ?? 0,
      commissionCap: qqq?.commissionCap ?? 0,
    },
    secPerDollar: GAMMA_FEES.secPerDollar,
    tafPerContractSold: GAMMA_FEES.tafPerContractSold,
    tafStartsOn: GAMMA_FEES.tafStartsOn,
  };
}

/** Settle and the next-morning catch-up both call this. Same inputs, same day. */
export function rebuildDay(
  day: GammaDay,
  input: Parameters<typeof simulateDay>[0],
  bars: GammaDay["bars"],
  settled: boolean,
): GammaDay {
  return applySimulation(day, simulateDay(input), bars, settled);
}

export function barsForSession(day: GammaDay | null): { date: string | null; bars: Record<GammaUnderlying, PriceBar[]>; levelsBySource: Record<string, GammaLevel[]> } {
  const levels = day ? day.sets.flatMap((set) => set.levels).concat(day.externalLevels) : [];
  const levelsBySource: Record<string, GammaLevel[]> = {};
  for (let i = 0; i < levels.length; i++) {
    const source = levels[i].source;
    if (!levelsBySource[source]) levelsBySource[source] = [];
    levelsBySource[source].push(levels[i]);
  }
  return {
    date: day?.date ?? null,
    bars: { SPX: day?.bars.SPX ?? [], QQQ: day?.bars.QQQ ?? [], SPY: day?.bars.SPY ?? [], TQQQ: day?.bars.TQQQ ?? [] },
    levelsBySource,
  };
}

/** Feed candle time is the bar start. The book scores the close, one period later. */
export function barsFromCandles(candles: readonly { t: number; o: number; h: number; l: number; c: number }[], sessionDate: string): PriceBar[] {
  const out: PriceBar[] = [];
  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    if (!Number.isFinite(candle.t) || !(candle.c > 0)) continue;
    const closeMs = candle.t + BAR_MS;
    const clock = nyClock(closeMs);
    if (!clock || clock.date !== sessionDate) continue;
    if (clock.minutes <= 9 * 60 + 30 || clock.minutes > 16 * 60) continue;
    out.push({ closeMs, o: candle.o, h: candle.h, l: candle.l, c: candle.c });
  }
  out.sort((a, b) => a.closeMs - b.closeMs);
  return out;
}

export function isGammaMode(value: unknown): value is GammaMode {
  return value === "off" || value === "proof" || value === "paper";
}

export function parseGammaBook(text: string | null): GammaBook | null {
  if (text == null || text.trim() === "") return emptyGammaBook();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.days)) return null;
  const days: GammaDay[] = [];
  for (let i = 0; i < record.days.length; i++) {
    const day = parseDay(record.days[i]);
    if (day) days.push(day);
  }
  const mode = isGammaMode(record.mode) ? record.mode : "off";
  const updatedAt = typeof record.updatedAt === "string" ? record.updatedAt : null;
  return {
    version: 1,
    mode,
    updatedAt,
    days,
    alertsArmed: record.alertsArmed === true,
    alertMarks: parseAlertMarks(record.alertMarks),
    alertEvents: parseAlertEvents(record.alertEvents),
  };
}

function parseDay(value: unknown): GammaDay | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) return null;
  const day = emptyGammaDay(row.date);
  day.tags = Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === "string") : sessionTags(row.date);
  day.sets = Array.isArray(row.sets) ? row.sets.map(parseSet).filter((set): set is LevelSet => set != null) : [];
  day.externalLevels = Array.isArray(row.externalLevels) ? row.externalLevels.map(parseLevel).filter((level): level is GammaLevel => level != null) : [];
  day.trades = Array.isArray(row.trades) ? row.trades.map(parseTrade).filter((trade): trade is GammaTrade => trade != null) : [];
  day.skips = Array.isArray(row.skips) ? row.skips.map(parseSkip).filter((skip): skip is GammaSkip => skip != null) : [];
  day.events = Array.isArray(row.events) ? row.events.map(parseEvent).filter((event): event is LevelEvent => event != null) : [];
  day.bars = parseBars(row.bars);
  day.settled = row.settled === true;
  const flag = row.drawdownFlag as Record<string, unknown> | null;
  day.drawdownFlag = {
    SPX: flag?.SPX === true,
    QQQ: flag?.QQQ === true,
    SPY: flag?.SPY === true,
    TQQQ: flag?.TQQQ === true,
    book: flag?.book === true,
  };
  return day;
}

function parseBars(value: unknown): GammaDay["bars"] {
  const empty = emptyGammaBars();
  if (!value || typeof value !== "object") return empty;
  const row = value as Record<string, unknown>;
  return {
    SPX: parseBarList(row.SPX),
    QQQ: parseBarList(row.QQQ),
    SPY: parseBarList(row.SPY),
    TQQQ: parseBarList(row.TQQQ),
  };
}

function parseBarList(value: unknown): PriceBar[] {
  if (!Array.isArray(value)) return [];
  const out: PriceBar[] = [];
  for (let i = 0; i < value.length; i++) {
    const bar = value[i] as Record<string, unknown>;
    if (!bar || typeof bar.closeMs !== "number") continue;
    if (typeof bar.c !== "number") continue;
    out.push({
      closeMs: bar.closeMs,
      o: typeof bar.o === "number" ? bar.o : bar.c,
      h: typeof bar.h === "number" ? bar.h : bar.c,
      l: typeof bar.l === "number" ? bar.l : bar.c,
      c: bar.c,
    });
  }
  return out;
}

function parseSet(value: unknown): LevelSet | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (row.set !== 1 && row.set !== 2) return null;
  if (!isGammaUnderlying(row.underlying)) return null;
  if (typeof row.source !== "string" || typeof row.sessionDate !== "string") return null;
  const set: LevelSet = {
    id: typeof row.id === "string" ? row.id : `${row.sessionDate}|${row.source}|${row.underlying}`,
    source: row.source,
    set: row.set,
    underlying: row.underlying,
    sessionDate: row.sessionDate,
    builtAtMs: num(row.builtAtMs) ?? 0,
    dataCloseMs: num(row.dataCloseMs) ?? 0,
    spot: num(row.spot) ?? 0,
    coverage: num(row.coverage),
    usableContracts: num(row.usableContracts) ?? 0,
    usableStrikes: num(row.usableStrikes) ?? 0,
    inBand: num(row.inBand) ?? 0,
    totalNetGex: num(row.totalNetGex),
    flip: num(row.flip),
    regime: row.regime === "+" || row.regime === "-" || row.regime === "unknown" ? row.regime : "unknown",
    callWall: num(row.callWall),
    putWall: num(row.putWall),
    callShelves: numList(row.callShelves),
    putShelves: numList(row.putShelves),
    callControl: num(row.callControl),
    putControl: num(row.putControl),
    valid: row.valid === true,
    rejectReason: typeof row.rejectReason === "string" ? row.rejectReason : null,
    late: row.late === true,
    basis: row.basis === "qqq-mapped" ? "qqq-mapped" : "own",
    basisNote: typeof row.basisNote === "string" ? row.basisNote : null,
    levels: Array.isArray(row.levels) ? row.levels.map(parseLevel).filter((level): level is GammaLevel => level != null) : [],
  };
  return set;
}

function parseLevel(value: unknown): GammaLevel | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.source !== "string" || typeof row.kind !== "string") return null;
  if (!isGammaUnderlying(row.underlying)) return null;
  if (row.side !== "above" && row.side !== "below") return null;
  const strike = num(row.strike);
  const zoneLow = num(row.zoneLow);
  const zoneHigh = num(row.zoneHigh);
  if (strike == null || zoneLow == null || zoneHigh == null) return null;
  return {
    id: typeof row.id === "string" ? row.id : `${row.source}|${row.underlying}|${row.kind}|${zoneLow}|${zoneHigh}`,
    source: row.source,
    underlying: row.underlying,
    kind: row.kind,
    side: row.side,
    strike,
    zoneLow,
    zoneHigh,
    nextShelf: num(row.nextShelf),
    tradable: row.tradable === true,
    gex: num(row.gex),
    set: row.set === 1 || row.set === 2 ? row.set : null,
    regime: row.regime === "+" || row.regime === "-" || row.regime === "unknown" ? row.regime : "unknown",
    totalNetGex: num(row.totalNetGex),
    flip: num(row.flip),
    spot: num(row.spot) ?? 0,
    dataCloseMs: num(row.dataCloseMs) ?? 0,
    sessionDate: typeof row.sessionDate === "string" ? row.sessionDate : "",
    mappedPrice: num(row.mappedPrice),
    entrySkip: typeof row.entrySkip === "string" ? row.entrySkip : null,
  };
}

function parseTrade(value: unknown): GammaTrade | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string") return null;
  if (!isGammaUnderlying(row.underlying)) return null;
  if (row.kind !== "call" && row.kind !== "put") return null;
  if (!isGammaMode(row.mode)) return null;
  const contracts = num(row.contracts);
  const entryDebit = num(row.entryDebit);
  if (contracts == null || entryDebit == null) return null;
  return {
    id: row.id,
    sessionDate: typeof row.sessionDate === "string" ? row.sessionDate : "",
    underlying: row.underlying,
    source: typeof row.source === "string" ? row.source : "",
    mode: row.mode,
    structure: row.structure === "single" ? "single" : "spread",
    kind: row.kind,
    longStrike: num(row.longStrike) ?? 0,
    shortStrike: num(row.shortStrike) ?? 0,
    expiration: typeof row.expiration === "string" ? row.expiration : "",
    contracts,
    entryCloseMs: num(row.entryCloseMs) ?? 0,
    entryDebit,
    longAsk: num(row.longAsk) ?? 0,
    shortBid: num(row.shortBid) ?? 0,
    exitCloseMs: num(row.exitCloseMs),
    exitCredit: num(row.exitCredit),
    exitReason: row.exitReason === "stop" || row.exitReason === "target" || row.exitReason === "final" ? row.exitReason : null,
    latePrice: row.latePrice === true,
    fees: num(row.fees),
    pnl: num(row.pnl),
    regime: row.regime === "+" || row.regime === "-" || row.regime === "unknown" ? row.regime : "unknown",
    levelId: typeof row.levelId === "string" ? row.levelId : "",
    spreadMfe: num(row.spreadMfe),
    spreadMae: num(row.spreadMae),
  };
}

function parseSkip(value: unknown): GammaSkip | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (!isGammaUnderlying(row.underlying)) return null;
  if (typeof row.reason !== "string") return null;
  return {
    sessionDate: typeof row.sessionDate === "string" ? row.sessionDate : "",
    underlying: row.underlying,
    source: typeof row.source === "string" ? row.source : "",
    levelId: typeof row.levelId === "string" ? row.levelId : "",
    closeMs: num(row.closeMs) ?? 0,
    reason: row.reason,
    strike: num(row.strike) ?? 0,
  };
}

function parseEvent(value: unknown): LevelEvent | null {
  if (!value || typeof value !== "object") return null;
  const row = value as LevelEvent;
  if (!isGammaUnderlying(row.underlying)) return null;
  if (typeof row.source !== "string" || typeof row.kind !== "string") return null;
  return row;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function numList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
}

function alertState(value: unknown): GammaAlertState | null {
  if (value === "sent" || value === "failed" || value === "skipped") return value;
  return null;
}

function parseAlertMarks(value: unknown): GammaBook["alertMarks"] {
  const out: GammaBook["alertMarks"] = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const record = value as Record<string, unknown>;
  for (const id of Object.keys(record)) {
    const row = record[id];
    if (!row || typeof row !== "object") continue;
    const mark = row as Record<string, unknown>;
    const entry = alertState(mark.entry);
    if (!entry) continue;
    out[id] = { entry, exit: alertState(mark.exit) };
  }
  return out;
}

function parseAlertEvents(value: unknown): GammaAlertEvent[] {
  if (!Array.isArray(value)) return [];
  const out: GammaAlertEvent[] = [];
  for (let i = 0; i < value.length; i++) {
    const row = value[i] as Record<string, unknown> | null;
    if (!row || typeof row !== "object") continue;
    if ((row.kind !== "entry" && row.kind !== "exit") || typeof row.tradeId !== "string") continue;
    const result = alertState(row.result);
    if (!result) continue;
    out.push({
      at: typeof row.at === "string" ? row.at : "",
      tradeId: row.tradeId,
      kind: row.kind,
      ok: row.ok === true,
      result,
    });
  }
  return out;
}

/**
 * A closed spread is copied back as stored. An open spread keeps the managed
 * row when the simulator still has it as a spread, and the stored row otherwise.
 */
export function overlayStoredSpreads(stored: GammaBook, next: GammaBook): GammaBook {
  const prior = new Map<string, GammaTrade>();
  for (let d = 0; d < stored.days.length; d++) {
    const trades = stored.days[d].trades;
    for (let t = 0; t < trades.length; t++) {
      if (trades[t].structure === "spread") prior.set(trades[t].id, trades[t]);
    }
  }
  if (prior.size === 0) return next;
  const days = next.days.map((day) => ({ ...day, trades: day.trades.slice() }));
  const byDate = new Map(days.map((day) => [day.date, day]));
  for (let d = 0; d < days.length; d++) {
    days[d].trades = days[d].trades.map((trade) => {
      const old = prior.get(trade.id);
      if (!old) return trade;
      prior.delete(trade.id);
      if (old.exitReason) return { ...old };
      return trade.structure === "spread" ? trade : { ...old };
    });
  }
  const leftover = Array.from(prior.values());
  for (let i = 0; i < leftover.length; i++) {
    const trade = leftover[i];
    let day = byDate.get(trade.sessionDate);
    if (!day) {
      day = emptyGammaDay(trade.sessionDate);
      days.push(day);
      byDate.set(trade.sessionDate, day);
    }
    if (!day.trades.some((row) => row.id === trade.id)) day.trades.push({ ...trade });
  }
  return { ...next, days };
}

/**
 * Claim each new paper single once. Trades already in the book when alerts
 * arm, and every spread, are marked skipped and are not sent.
 */
export function planGammaAlerts(stored: GammaBook, next: GammaBook, at: string): { book: GammaBook; sends: GammaAlertSend[] } {
  const marks: Record<string, { entry: GammaAlertState | null; exit: GammaAlertState | null }> = {};
  for (const id of Object.keys(stored.alertMarks)) {
    const mark = stored.alertMarks[id];
    marks[id] = { entry: mark.entry, exit: mark.exit };
  }
  const events = stored.alertEvents.slice();
  const sends: GammaAlertSend[] = [];
  const skip = (trade: GammaTrade) => {
    const prior = marks[trade.id];
    const entry = prior?.entry ?? "skipped";
    let exit = prior?.exit ?? null;
    if (!prior?.entry) {
      events.push({ at, tradeId: trade.id, kind: "entry", ok: false, result: "skipped" });
    }
    if (trade.exitReason && !prior?.exit) {
      exit = "skipped";
      events.push({ at, tradeId: trade.id, kind: "exit", ok: false, result: "skipped" });
    }
    marks[trade.id] = { entry, exit };
  };
  if (stored.alertsArmed !== true) {
    for (let d = 0; d < stored.days.length; d++) {
      for (let t = 0; t < stored.days[d].trades.length; t++) skip(stored.days[d].trades[t]);
    }
  }
  const trades = next.days.flatMap((day) => day.trades);
  for (let i = 0; i < trades.length; i++) {
    const trade = trades[i];
    if (trade.structure !== "single" || trade.mode !== "paper" || next.mode !== "paper") {
      skip(trade);
      continue;
    }
    let mark = marks[trade.id] ?? { entry: null, exit: null };
    if (!mark.entry) {
      mark = { entry: "sent", exit: mark.exit };
      marks[trade.id] = mark;
      sends.push({ tradeId: trade.id, kind: "entry", text: formatGammaEntryAlert(trade) });
    }
    if (trade.exitReason && !mark.exit) {
      mark = { ...mark, exit: "sent" };
      marks[trade.id] = mark;
      sends.push({ tradeId: trade.id, kind: "exit", text: formatGammaExitAlert(trade) });
    }
  }
  const live = new Set(trades.map((trade) => trade.id));
  const alertMarks: GammaBook["alertMarks"] = {};
  for (const id of Object.keys(marks)) {
    if (!live.has(id)) continue;
    const mark = marks[id];
    if (!mark.entry) continue;
    alertMarks[id] = { entry: mark.entry, exit: mark.exit };
  }
  return {
    book: { ...next, alertsArmed: true, alertMarks, alertEvents: events.slice(-GAMMA_ALERT_EVENT_CAP) },
    sends: next.mode === "paper" ? sends : [],
  };
}

export function holidaySkip(now: Date): boolean {
  return !isMarketDay(now) || isNyseHoliday(now);
}
