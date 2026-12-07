import { NextRequest, NextResponse } from "next/server";
import { hasHealthBearer, isAuthorized } from "@/app/lib/auth";
import { isGammaMode } from "@/app/lib/gamma0dte";
import { loadGammaView, setGammaMode } from "@/app/lib/gamma0dteRun";
import { withBlobReadCache } from "@/app/lib/schwabStore";

export const dynamic = "force-dynamic";

/**
 * Gamma 0DTE paper book. Read with the health bearer or a session.
 * GET /api/gamma-0dte?day=YYYY-MM-DD&include=sets,events,bars
 * POST { mode: "off" | "proof" | "paper" } stores the flag. No env var.
 * Nothing here places an order or sends Telegram.
 */
export async function GET(request: NextRequest) {
  return withBlobReadCache(async () => {
    if (!(await allowed(request))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const day = request.nextUrl.searchParams.get("day");
    const include = new Set((request.nextUrl.searchParams.get("include") ?? "sets,events").split(",").map((part) => part.trim()).filter(Boolean));
    const view = await loadGammaView(day, include);
    return NextResponse.json(view);
  });
}

export async function POST(request: NextRequest) {
  return withBlobReadCache(async () => {
    if (!(await allowed(request))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    let mode: unknown = null;
    try {
      const body = await request.json() as { mode?: unknown };
      mode = body.mode;
    } catch {
      mode = null;
    }
    if (!isGammaMode(mode)) {
      return NextResponse.json({ ok: false, error: "mode must be off, proof, or paper" }, { status: 400 });
    }
    const saved = await setGammaMode(mode);
    if (!saved) return NextResponse.json({ ok: false, error: "The mode was not saved" }, { status: 502 });
    return NextResponse.json({ ok: true, mode });
  });
}

async function allowed(request: NextRequest): Promise<boolean> {
  if (await hasHealthBearer(request)) return true;
  return isAuthorized(request);
}
