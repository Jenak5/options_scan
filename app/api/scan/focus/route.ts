import { NextRequest, NextResponse } from "next/server";
import { hasHealthBearer } from "@/app/lib/auth";
import { isScannerFocusMode, readScannerFocusView, setScannerFocus } from "@/app/lib/scannerFocus";
import { withBlobReadCache } from "@/app/lib/schwabStore";

export const dynamic = "force-dynamic";

/**
 * Background focus for the jobs outside the 5-minute scan.
 * Bearer HEALTH_TOKEN, or CRON_SECRET when HEALTH_TOKEN is unset.
 * A session cookie is not enough. GET reads the flag. POST stores it.
 * Body: {"background":"avwap-gamma-only"|"all"}.
 */
export async function GET(request: NextRequest) {
  return withBlobReadCache(() => readFocus(request));
}

export async function POST(request: NextRequest) {
  return withBlobReadCache(() => writeFocus(request));
}

async function readFocus(request: NextRequest) {
  if (!(await hasHealthBearer(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await readScannerFocusView());
}

async function writeFocus(request: NextRequest) {
  if (!(await hasHealthBearer(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let background: unknown;
  try {
    const body = await request.json() as { background?: unknown };
    background = body.background;
  } catch {
    background = undefined;
  }
  if (!isScannerFocusMode(background)) {
    return NextResponse.json({ ok: false, error: "background must be avwap-gamma-only or all" }, { status: 400 });
  }
  const saved = await setScannerFocus(background);
  if (!saved) return NextResponse.json({ ok: false, error: "The focus setting could not be saved" }, { status: 503 });
  const view = await readScannerFocusView();
  return NextResponse.json({ ok: true, ...view });
}
