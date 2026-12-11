import { SCAN_TIME_BUDGET_MS } from "@/app/lib/scanHealth";
import { fetchOptionCandles } from "@/app/lib/tastytradeCandles";
import { ttGexFeed, ttOptionExpirations } from "@/app/lib/tastytradeMarket";
import { parseOccSymbol, streamerFromOcc } from "@/app/lib/tastytradeMarketParse";
import { readGammaBookText, readGammaV2Text, updateGammaBook, updateGammaV2Book } from "@/app/lib/schwabStore";
import { GAMMA_V2_ID, V2_RULES, emptyV2Book, parseV2Book, simulateV2Day, v2SkipCounts, v2Totals, type V2Book, type V2Day } from "@/app/lib/gamma0dteV2";
import { newYorkDate } from "@/app/lib/flow";
import { sendTelegramAlert } from "@/app/lib/telegram";
import {
  GAMMA_ALERT_EVENT_CAP,
  GAMMA_SOURCE_CORE,
  GAMMA_STRIKE_BAND,
  GAMMA_UNDERLYINGS,
  TQQQ_LISTED_BAND,
  applySimulation,
  barsFromCandles,
  buildLevelSet,
  capBook,
  emptyGammaBars,
  emptyGammaBook,
  emptyGammaDay,
  gammaPublicView,
  keepBookRoot,
  legKey,
  mapQqqSetToTqqq,
  needsCatchup,
  nyClock,
  nyWallTimeMs,
  overlayStoredSpreads,
  parseGammaBook,
  phaseAt,
  planGammaAlerts,
  sessionEligibility,
  simulateDay,
  storeSet,
  type GammaAlertSend,
  type GammaBook,
  type GammaContract,
  type GammaDay,
  type GammaMode,
  type GammaPublicView,
  type GammaUnderlying,
  type PriceBar,
  type QuotePrint,
} from "@/app/lib/gamma0dte";

/**
 * I/O for the Gamma 0DTE paper book.
 * Tastytrade only, for SPX, QQQ, SPY, and TQQQ. A failure here is logged and swallowed by the caller.
 * No Schwab call and no order. Paper entries and exits use sendTelegramAlert.
 */

export const GAMMA_MIN_REMAINING_MS = 120_000;

export interface GammaRunResult {
  log: string;
  saved: boolean;
}

export interface GammaRunDeps {
  loadBars?: (symbol: GammaUnderlying, sessionDate: string) => Promise<PriceBar[]>;
  loadChain?: (underlying: GammaUnderlying, sessionDate: string, spot: number) => Promise<GammaContract[] | null>;
  loadQuotes?: (legs: readonly QuoteLeg[], sessionDate: string) => Promise<Map<string, QuotePrint[]>>;
  nowMs?: () => number;
  /** Plain send. Tests inject this. The default is sendTelegramAlert, same chat as AVWAP. */
  send?: (message: string) => Promise<boolean>;
}

export interface QuoteLeg {
  underlying: GammaUnderlying;
  expiration: string;
  strike: number;
  putCall: "call" | "put";
}

const PAPER_LINE = "(PAPER ONLY)";

export async function runGamma0dte(
  now: Date,
  options: { budgetDeadline?: number; manual?: boolean; deps?: GammaRunDeps } = {},
): Promise<GammaRunResult> {
  try {
    return await runBody(now, options);
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 160) : "update failed";
    return { log: `Gamma 0DTE: update failed: ${detail} ${PAPER_LINE}`, saved: false };
  }
}

async function runBody(
  now: Date,
  options: { budgetDeadline?: number; manual?: boolean; deps?: GammaRunDeps },
): Promise<GammaRunResult> {
  const deadline = options.budgetDeadline ?? now.getTime() + SCAN_TIME_BUDGET_MS;
  const nowMs = options.deps?.nowMs ?? (() => Date.now());
  if (deadline - nowMs() < GAMMA_MIN_REMAINING_MS) {
    return { log: `Gamma 0DTE: skipped, under 120 seconds left ${PAPER_LINE}`, saved: false };
  }
  const text = await readGammaBookText();
  const parsed = parseGammaBook(text);
  if (text != null && text.trim() !== "" && parsed == null) {
    return { log: `Gamma 0DTE: update failed: unreadable book ${PAPER_LINE}`, saved: false };
  }
  let book = parsed ?? emptyGammaBook();
  if (book.mode === "off") {
    return { log: `Gamma 0DTE: off ${PAPER_LINE}`, saved: false };
  }
  const today = newYorkDate(now);
  const yesterday = latestBefore(book, today);
  if (needsCatchup(yesterday, today)) {
    book = await rebuild(book, yesterday as GammaDay, true, options.deps, deadline, nowMs);
  }
  const phase = phaseAt(now, book.days.find((day) => day.date === today) ?? null, options.manual === true);
  if (phase === "idle") {
    return { log: `Gamma 0DTE: ${book.mode} idle ${PAPER_LINE}`, saved: book.days.some((day) => day.date === today) };
  }
  let day = book.days.find((row) => row.date === today) ?? emptyGammaDay(today);
  if (phase === "build-1" || phase === "build-2") {
    day = await buildMissing(day, phase === "build-1" ? 1 : 2, now, options.deps, deadline, nowMs);
  }
  const settled = phase === "settle";
  book = await rebuild(replaceDay(book, day), day, settled, options.deps, deadline, nowMs);
  const saved = await saveBook(book, now);
  const v2Note = await updateV2Safely(book, now, options.deps, deadline, nowMs);
  let telegramNote = "";
  if (saved.saved && saved.sends.length > 0) {
    try {
      const results = await deliverGammaAlerts(saved.sends, options.deps?.send ?? sendGammaTelegram);
      const ok = results.filter((row) => row.ok).length;
      telegramNote = ` telegram ${ok}/${results.length}`;
      await recordGammaAlertResults(results, now);
    } catch {
      telegramNote = " telegram failed";
    }
  }
  const fresh = book.days.find((row) => row.date === today);
  const trades = fresh?.trades.length ?? 0;
  const sets = fresh?.sets.filter((set) => set.valid).length ?? 0;
  return {
    log: `Gamma 0DTE: ${book.mode} ${phase} sets ${sets} trades ${trades} ${PAPER_LINE}${telegramNote}${v2Note}`,
    saved: saved.saved,
  };
}

/** Same token and chat as AVWAP paper alerts. Category avwap is not muted with the other alerts. No button. */
function sendGammaTelegram(message: string): Promise<boolean> {
  return sendTelegramAlert(message, "avwap");
}

export async function deliverGammaAlerts(
  sends: readonly GammaAlertSend[],
  send: (message: string) => Promise<boolean>,
): Promise<Array<{ tradeId: string; kind: "entry" | "exit"; ok: boolean }>> {
  const results: Array<{ tradeId: string; kind: "entry" | "exit"; ok: boolean }> = [];
  for (let i = 0; i < sends.length; i++) {
    const item = sends[i];
    let ok = false;
    try {
      ok = await send(item.text);
    } catch {
      ok = false;
    }
    console.info(`Gamma 0DTE telegram ${item.kind} ${ok ? "sent" : "failed"} ${item.tradeId}`);
    results.push({ tradeId: item.tradeId, kind: item.kind, ok });
  }
  return results;
}

async function recordGammaAlertResults(
  results: readonly { tradeId: string; kind: "entry" | "exit"; ok: boolean }[],
  now: Date,
): Promise<void> {
  if (results.length === 0) return;
  try {
    await updateGammaBook((current) => {
      const book = parseGammaBook(current);
      if (!book) return current && current.trim() !== "" ? current : JSON.stringify(emptyGammaBook());
      const events = book.alertEvents.slice();
      for (let i = 0; i < results.length; i++) {
        const result = results[i];
        events.push({
          at: now.toISOString(),
          tradeId: result.tradeId,
          kind: result.kind,
          ok: result.ok,
          result: result.ok ? "sent" : "failed",
        });
        const mark = book.alertMarks[result.tradeId];
        if (!mark) continue;
        const state = result.ok ? "sent" : "failed";
        if (result.kind === "entry") mark.entry = state;
        else mark.exit = state;
      }
      book.alertEvents = events.slice(-GAMMA_ALERT_EVENT_CAP);
      return JSON.stringify(book);
    });
  } catch {
    // The fill is already saved. A log write must not fail the book or the scan.
  }
}

function latestBefore(book: GammaBook, today: string): GammaDay | null {
  const older = book.days.filter((day) => day.date < today).sort((a, b) => b.date.localeCompare(a.date));
  return older[0] ?? null;
}

function replaceDay(book: GammaBook, day: GammaDay): GammaBook {
  const days = book.days.filter((row) => row.date !== day.date);
  days.push(day);
  return { ...book, days };
}

async function buildMissing(
  day: GammaDay,
  set: 1 | 2,
  now: Date,
  deps: GammaRunDeps | undefined,
  deadline: number,
  nowMs: () => number,
): Promise<GammaDay> {
  let next = day;
  for (let i = 0; i < GAMMA_UNDERLYINGS.length; i++) {
    if (deadline - nowMs() < 30_000) break;
    const underlying = GAMMA_UNDERLYINGS[i];
    if (next.sets.some((row) => row.set === set && row.underlying === underlying && row.valid)) continue;
    const bars = await loadBars(underlying, day.date, deps);
    const target = set === 1 ? 9 * 60 + 45 : 12 * 60;
    const spotBar = latestSpot(bars, now.getTime(), target);
    if (!spotBar) continue;
    const chain = await loadChain(underlying, day.date, spotBar.c, deps);
    const built = buildLevelSet({
      underlying,
      source: GAMMA_SOURCE_CORE,
      set,
      sessionDate: day.date,
      builtAtMs: now.getTime(),
      spot: spotBar.c,
      dataCloseMs: spotBar.closeMs,
      contracts: chain ?? [],
    });
    if (underlying === "TQQQ" && !built.valid) {
      const qqq = next.sets.find((row) => row.set === set && row.underlying === "QQQ" && row.valid);
      if (qqq) {
        next = storeSet(next, mapQqqSetToTqqq({
          qqq,
          own: built,
          tqqqSpot: spotBar.c,
          tqqqDataCloseMs: spotBar.closeMs,
          builtAtMs: now.getTime(),
          listedStrikes: listedStrikes(chain ?? [], day.date),
        }));
        continue;
      }
    }
    next = storeSet(next, built);
  }
  return next;
}

function listedStrikes(contracts: readonly GammaContract[], sessionDate: string): number[] {
  const strikes = new Set<number>();
  for (let i = 0; i < contracts.length; i++) {
    const contract = contracts[i];
    if (contract.expiration !== sessionDate || !keepBookRoot("TQQQ", contract.root)) continue;
    strikes.add(contract.strike);
  }
  return Array.from(strikes);
}

function latestSpot(bars: readonly PriceBar[], nowMs: number, targetMinute: number): PriceBar | null {
  const done = bars.filter((bar) => bar.closeMs <= nowMs);
  const ready = done.some((bar) => {
    const clock = nyClock(bar.closeMs);
    return clock != null && clock.minutes >= targetMinute;
  });
  if (!ready || done.length === 0) return null;
  return done[done.length - 1];
}

async function rebuild(
  book: GammaBook,
  day: GammaDay,
  settled: boolean,
  deps: GammaRunDeps | undefined,
  deadline: number,
  nowMs: () => number,
): Promise<GammaBook> {
  if (deadline - nowMs() < 20_000) return book;
  const bars = emptyGammaBars();
  for (let i = 0; i < GAMMA_UNDERLYINGS.length; i++) {
    const name = GAMMA_UNDERLYINGS[i];
    bars[name] = await loadBars(name, day.date, deps);
  }
  const quotes = await loadQuotes(quoteLegs(day), day.date, deps);
  const sim = simulateDay({
    sessionDate: day.date,
    sets: day.sets,
    externalLevels: day.externalLevels,
    bars,
    quotes,
    nowMs: Number.POSITIVE_INFINITY,
    mode: book.mode,
    preservedSpreads: day.trades.filter((trade) => trade.structure === "spread"),
  });
  const next = applySimulation(day, sim, bars, settled);
  return replaceDay(book, next);
}

export function quoteLegs(day: GammaDay): QuoteLeg[] {
  const legs: QuoteLeg[] = [];
  const seen = new Set<string>();
  const add = (underlying: GammaUnderlying, strike: number, putCall: "call" | "put") => {
    const key = legKey(underlying, day.date, strike, putCall);
    if (seen.has(key)) return;
    seen.add(key);
    legs.push({ underlying, expiration: day.date, strike, putCall });
  };
  for (let i = 0; i < day.sets.length; i++) {
    const set = day.sets[i];
    if (!set.valid) continue;
    for (let j = 0; j < set.levels.length; j++) {
      const level = set.levels[j];
      if (!level.tradable || level.nextShelf == null || level.entrySkip) continue;
      const side = level.kind === "put-wall" ? "put" : "call";
      add(set.underlying, level.strike, side);
    }
  }
  for (let i = 0; i < day.trades.length; i++) {
    const trade = day.trades[i];
    if (trade.structure !== "spread" || trade.exitReason) continue;
    add(trade.underlying, trade.longStrike, trade.kind);
    add(trade.underlying, trade.shortStrike, trade.kind);
  }
  return legs;
}

async function saveBook(book: GammaBook, now: Date): Promise<{ saved: boolean; sends: GammaAlertSend[] }> {
  const sends: GammaAlertSend[] = [];
  const saved = await updateGammaBook((current) => {
    const stored = current == null || current.trim() === "" ? null : parseGammaBook(current);
    let next = capBook({ ...book, mode: stored?.mode ?? book.mode, updatedAt: now.toISOString() });
    if (stored) {
      for (let i = 0; i < next.days.length; i++) {
        const prior = stored.days.find((day) => day.date === next.days[i].date);
        if (prior && prior.externalLevels.length > 0 && next.days[i].externalLevels.length === 0) {
          next.days[i].externalLevels = prior.externalLevels;
        }
      }
      next = overlayStoredSpreads(stored, next);
    }
    const planned = planGammaAlerts(stored ?? emptyGammaBook(), next, now.toISOString());
    sends.splice(0, sends.length, ...planned.sends);
    return JSON.stringify(planned.book);
  });
  if (!saved) sends.splice(0, sends.length);
  return { saved, sends };
}

export async function setGammaMode(mode: GammaMode, now: Date = new Date()): Promise<boolean> {
  return updateGammaBook((current) => {
    const book = parseGammaBook(current) ?? emptyGammaBook();
    book.mode = mode;
    book.updatedAt = now.toISOString();
    return JSON.stringify(capBook(book));
  });
}

export async function loadGammaView(day: string | null, include: ReadonlySet<string>, now: Date = new Date()): Promise<GammaPublicView & {
  requestedDay: string;
  eligibility: ReturnType<typeof sessionEligibility>;
  sets: GammaDay["sets"] | GammaPublicView["sets"];
  events: GammaDay["events"];
  bars: GammaDay["bars"] | null;
  v2: GammaV2View;
}> {
  const text = await readGammaBookText();
  const book = parseGammaBook(text) ?? emptyGammaBook();
  const view = gammaPublicView(book, day ? new Date(nyWallTimeMs(day, 12, 0) ?? now.getTime()) : now);
  const requested = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : view.sessionDate;
  const stored = book.days.find((row) => row.date === requested) ?? null;
  const eligibility = sessionEligibility(requested);
  return {
    ...view,
    sessionDate: requested,
    tags: stored?.tags ?? eligibility.tags,
    requestedDay: requested,
    eligibility,
    sets: include.has("sets") ? (stored?.sets ?? []) : view.sets,
    events: include.has("events") ? (stored?.events ?? []) : [],
    trades: stored?.trades ?? [],
    skips: stored?.skips ?? [],
    bars: include.has("bars") ? (stored?.bars ?? emptyGammaBars()) : null,
    levelsBySource: levelsBySource(stored),
    v2: await loadGammaV2View(),
  };
}

function levelsBySource(day: GammaDay | null): Record<string, GammaDay["sets"][number]["levels"]> {
  const out: Record<string, GammaDay["sets"][number]["levels"]> = {};
  if (!day) return out;
  const levels = day.sets.flatMap((set) => set.levels).concat(day.externalLevels);
  for (let i = 0; i < levels.length; i++) {
    const source = levels[i].source;
    if (!out[source]) out[source] = [];
    out[source].push(levels[i]);
  }
  return out;
}

async function loadBars(symbol: GammaUnderlying, sessionDate: string, deps?: GammaRunDeps): Promise<PriceBar[]> {
  if (deps?.loadBars) return deps.loadBars(symbol, sessionDate);
  return defaultBars(symbol, sessionDate);
}

async function loadChain(
  underlying: GammaUnderlying,
  sessionDate: string,
  spot: number,
  deps?: GammaRunDeps,
): Promise<GammaContract[] | null> {
  if (deps?.loadChain) return deps.loadChain(underlying, sessionDate, spot);
  return defaultChain(underlying, sessionDate, spot);
}

export async function loadQuotes(legs: readonly QuoteLeg[], sessionDate: string, deps?: GammaRunDeps): Promise<Map<string, QuotePrint[]>> {
  if (deps?.loadQuotes) return deps.loadQuotes(legs, sessionDate);
  return defaultQuotes(legs, sessionDate);
}

async function defaultBars(symbol: GammaUnderlying, sessionDate: string): Promise<PriceBar[]> {
  try {
    const from = nyWallTimeMs(sessionDate, 9, 30);
    if (from == null) return [];
    const result = await fetchOptionCandles([{ streamer: symbol, fromTime: from, period: "3m", regularHours: true }], { timeoutMs: 20_000 });
    const bars = result.candles.get(symbol) ?? [];
    return barsFromCandles(bars, sessionDate);
  } catch {
    return [];
  }
}

async function defaultChain(underlying: GammaUnderlying, sessionDate: string, spot: number): Promise<GammaContract[] | null> {
  try {
    const expirations = await ttOptionExpirations(underlying === "SPX" ? "SPX" : underlying);
    const band = underlying === "TQQQ" ? TQQQ_LISTED_BAND : GAMMA_STRIKE_BAND;
    const wanted: Array<{ occ: string; streamer: string; contract: GammaContract }> = [];
    const seen = new Set<string>();
    for (let i = 0; i < expirations.length; i++) {
      const exp = expirations[i];
      if (exp.expiration !== sessionDate) continue;
      for (let k = 0; k < exp.strikes.length; k++) {
        const row = exp.strikes[k];
        const symbols = [row.call, row.put];
        for (let s = 0; s < symbols.length; s++) {
          const occ = symbols[s];
          if (!occ) continue;
          const parsed = parseOccSymbol(occ);
          if (!parsed || parsed.expiration !== sessionDate) continue;
          if (!keepBookRoot(underlying, parsed.root)) continue;
          if (!(spot > 0) || Math.abs(parsed.strike / spot - 1) > band + 1e-9) continue;
          const streamer = streamerFromOcc(occ);
          if (!streamer || seen.has(streamer)) continue;
          seen.add(streamer);
          wanted.push({
            occ,
            streamer,
            contract: {
              root: parsed.root,
              expiration: parsed.expiration,
              strike: parsed.strike,
              putCall: parsed.putCall,
              gamma: null,
              iv: null,
              openInterest: null,
            },
          });
        }
      }
    }
    if (wanted.length === 0) return [];
    const feed = await ttGexFeed(wanted.map((row) => row.streamer), { timeoutMs: 45_000 });
    return wanted.map((row) => {
      const reading = feed.get(row.streamer);
      return {
        ...row.contract,
        gamma: reading?.gamma ?? null,
        iv: reading?.iv ?? null,
        openInterest: reading?.openInterest ?? null,
      };
    });
  } catch {
    return null;
  }
}

async function defaultQuotes(legs: readonly QuoteLeg[], sessionDate: string): Promise<Map<string, QuotePrint[]>> {
  const out = new Map<string, QuotePrint[]>();
  if (legs.length === 0) return out;
  try {
    const from = nyWallTimeMs(sessionDate, 9, 30);
    if (from == null) return out;
    const rows: Array<{ streamer: string; key: string }> = [];
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i];
      const root = leg.underlying === "SPX" ? "SPXW" : leg.underlying;
      const streamer = streamerFromOcc(occSymbol(root, leg));
      if (!streamer) continue;
      rows.push({ streamer, key: legKey(leg.underlying, leg.expiration, leg.strike, leg.putCall) });
    }
    const bid = await fetchOptionCandles(rows.map((row) => ({
      streamer: row.streamer, fromTime: from, period: "3m" as const, price: "bid" as const,
    })), { timeoutMs: 25_000 });
    const ask = await fetchOptionCandles(rows.map((row) => ({
      streamer: row.streamer, fromTime: from, period: "3m" as const, price: "ask" as const,
    })), { timeoutMs: 25_000 });
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const bids = new Map(barsFromCandles(bid.candles.get(row.streamer) ?? [], sessionDate).map((bar) => [bar.closeMs, bar.c]));
      const asks = new Map(barsFromCandles(ask.candles.get(row.streamer) ?? [], sessionDate).map((bar) => [bar.closeMs, bar.c]));
      const times = new Set<number>(Array.from(bids.keys()).concat(Array.from(asks.keys())));
      const prints: QuotePrint[] = [];
      times.forEach((closeMs) => {
        prints.push({ closeMs, bid: bids.get(closeMs) ?? null, ask: asks.get(closeMs) ?? null });
      });
      prints.sort((a, b) => a.closeMs - b.closeMs);
      out.set(row.key, prints);
    }
  } catch {
    return out;
  }
  return out;
}

function occSymbol(root: string, leg: QuoteLeg): string {
  const [year, month, day] = leg.expiration.split("-");
  const side = leg.putCall === "call" ? "C" : "P";
  const strike = Math.round(leg.strike * 1000).toString().padStart(8, "0");
  return `${root.padEnd(6, " ")}${year.slice(2)}${month}${day}${side}${strike}`;
}

/**
 * Gamma 0DTE v2 (fixed rules) paper book. Reads the live book's stored levels and bars, then simulates
 * the v2 entry and exit rules on them. It writes only its own document and never throws into the live run.
 * Today is always redone. A past day is redone until it is settled. One run works through every
 * missing past day, oldest first after today, and stops early only when under 20 seconds remain.
 */
async function updateV2Safely(
  book: GammaBook,
  now: Date,
  deps: GammaRunDeps | undefined,
  deadline: number,
  nowMs: () => number,
): Promise<string> {
  try {
    return await updateV2(book, now, deps, deadline, nowMs);
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 80) : "failed";
    return ` v2 failed: ${detail}`;
  }
}

async function updateV2(
  book: GammaBook,
  now: Date,
  deps: GammaRunDeps | undefined,
  deadline: number,
  nowMs: () => number,
): Promise<string> {
  if (book.mode === "off") return "";
  const text = await readGammaV2Text();
  const stored = parseV2Book(text);
  if (text != null && text.trim() !== "" && stored == null) return " v2 unreadable";
  const v2 = stored ?? emptyV2Book();
  const today = newYorkDate(now);
  const candidates = book.days
    .filter((day) => day.date >= "2026-12-08" && day.date <= today && day.sets.some((set) => set.valid))
    .filter((day) => day.date === today || !v2.days.some((row) => row.date === day.date && row.settled))
    .sort((a, b) => (a.date === today ? -1 : b.date === today ? 1 : a.date.localeCompare(b.date)));
  const results: V2Day[] = [];
  for (let i = 0; i < candidates.length; i++) {
    if (deadline - nowMs() < 20_000) break;
    const day = candidates[i];
    const bars = day.bars;
    const quotes = await loadQuotes(quoteLegs(day), day.date, deps);
    const sim = simulateV2Day({ sessionDate: day.date, sets: day.sets, bars, quotes, nowMs: Number.POSITIVE_INFINITY });
    const settled = day.settled || day.date < today;
    const noQuotes = quotes.size === 0;
    if (noQuotes && settled) continue;
    results.push({ date: day.date, settled: settled && !noQuotes, trades: sim.trades, skips: sim.skips });
  }
  if (results.length === 0) return " v2 idle";
  const saved = await updateGammaV2Book((current) => {
    const base = parseV2Book(current) ?? emptyV2Book();
    const days = base.days.filter((row) => !results.some((r) => r.date === row.date));
    for (let i = 0; i < results.length; i++) {
      const prior = base.days.find((row) => row.date === results[i].date);
      // A settled day stays as stored. Replays never rewrite it.
      days.push(prior?.settled ? prior : results[i]);
    }
    days.sort((a, b) => a.date.localeCompare(b.date));
    return JSON.stringify({ ...base, updatedAt: now.toISOString(), days });
  });
  const trades = results.reduce((sum, row) => sum + row.trades.length, 0);
  return saved ? ` v2 days ${results.length} trades ${trades}` : " v2 not saved";
}

export interface GammaV2View {
  id: string;
  name: string;
  rules: readonly string[];
  updatedAt: string | null;
  days: V2Day[];
  totals: ReturnType<typeof v2Totals>;
  skips: Record<string, number>;
  note: string;
}

export async function loadGammaV2View(): Promise<GammaV2View> {
  const parsed = parseV2Book(await readGammaV2Text());
  const book: V2Book = parsed ?? emptyV2Book();
  return {
    id: GAMMA_V2_ID,
    name: "Gamma 0DTE v2: fixed rules (paper)",
    rules: V2_RULES,
    updatedAt: book.updatedAt,
    days: book.days,
    totals: v2Totals(book),
    skips: v2SkipCounts(book),
    note: "Paper only. Sits beside the live book and reads its levels. Not part of the live totals. Days before this book went live are replayed from the live book's stored levels and the day's recorded option prices.",
  };
}
