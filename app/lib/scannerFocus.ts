import { readScannerFocusState, readScannerFocusText, updateScannerFocus } from "@/app/lib/schwabStore";

/**
 * Background focus for the jobs that are not the 5-minute scan.
 * A missing document is AVWAP + gamma only, so a deploy applies that
 * without a follow-up write. "all" turns the other jobs back on.
 * The scan-pause document is a different switch and is not read here.
 */

export const SCANNER_FOCUS_SKIP_REASON = "scanner focus: AVWAP + gamma only";

export type ScannerFocusMode = "avwap-gamma-only" | "all";

export interface ScannerFocusBook {
  version: 1;
  background: ScannerFocusMode;
}

export interface ScannerFocusView {
  background: ScannerFocusMode;
  limited: boolean;
  storeUnreadable: boolean;
}

export function emptyScannerFocusBook(): ScannerFocusBook {
  return { version: 1, background: "avwap-gamma-only" };
}

export function isScannerFocusMode(value: unknown): value is ScannerFocusMode {
  return value === "avwap-gamma-only" || value === "all";
}

/** Null text is the default. Invalid JSON is unreadable and returns null. */
export function parseScannerFocusBook(text: string | null): ScannerFocusBook | null {
  if (text == null || text.trim() === "") return emptyScannerFocusBook();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const background = (parsed as { background?: unknown }).background;
  if (background == null) return emptyScannerFocusBook();
  if (!isScannerFocusMode(background)) return null;
  return { version: 1, background };
}

export async function readScannerFocusView(): Promise<ScannerFocusView> {
  const state = await readScannerFocusState();
  if (state === "unreadable") {
    return { background: "avwap-gamma-only", limited: true, storeUnreadable: true };
  }
  const book = parseScannerFocusBook(await readScannerFocusText());
  if (!book) return { background: "avwap-gamma-only", limited: true, storeUnreadable: true };
  return {
    background: book.background,
    limited: book.background !== "all",
    storeUnreadable: false,
  };
}

/** True when the separate crons and browser scans should not run. A read error fails safe to true. */
export async function backgroundLimitedToAvwapGamma(): Promise<boolean> {
  try {
    const view = await readScannerFocusView();
    return view.limited;
  } catch {
    return true;
  }
}

export function scannerFocusSkippedBody(): { skipped: true; reason: string } {
  console.info(SCANNER_FOCUS_SKIP_REASON);
  return { skipped: true, reason: SCANNER_FOCUS_SKIP_REASON };
}

export async function setScannerFocus(background: ScannerFocusMode): Promise<boolean> {
  return updateScannerFocus(() => JSON.stringify({ version: 1, background }));
}
