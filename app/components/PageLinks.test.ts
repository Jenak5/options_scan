import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PageLinks, VISIBLE_PAGE_LINKS, type PageLinkId } from "@/app/components/PageLinks";
import OptionsEdgeScanner from "@/app/page";

const HIDDEN_HREFS = [
  "/?tab=flow",
  "/?tab=report",
  "/scorecard",
  "/eod",
  "/calls",
  "/unusual",
  "/grade",
  "/learn",
  "/gate",
];

function markup(current: PageLinkId): string {
  return renderToStaticMarkup(createElement(PageLinks, { current }));
}

describe("PageLinks", () => {
  it("lists the AVWAP paper book, Gamma 0DTE, and the trade log", () => {
    expect(VISIBLE_PAGE_LINKS.map((link) => link.href)).toEqual(["/avwap", "/gamma", "/trades"]);
    expect(VISIBLE_PAGE_LINKS.map((link) => link.label)).toEqual(["AVWAP Paper", "Gamma 0DTE", "Trade log"]);
  });

  it.each(["avwap", "gamma", "trades", "flow", "eod"] as const)("renders only those links when the current page is %s", (current) => {
    const html = markup(current);
    expect(html).toContain('href="/avwap"');
    expect(html).toContain("AVWAP Paper");
    expect(html).toContain('href="/gamma"');
    expect(html).toContain("Gamma 0DTE");
    expect(html).toContain('href="/trades"');
    expect(html).toContain("Trade log");
    expect(html).toContain("Log out");
    for (const href of HIDDEN_HREFS) {
      expect(html).not.toContain(`href="${href}"`);
    }
  });

  it("marks the page you are on", () => {
    expect(markup("avwap")).toContain('href="/avwap" aria-current="page"');
    expect(markup("gamma")).toContain('href="/gamma" aria-current="page"');
    expect(markup("trades")).toContain('href="/trades" aria-current="page"');
  });
});

describe("home page", () => {
  it("shows the AVWAP book and a Gamma 0DTE link instead of the other sections", () => {
    const html = renderToStaticMarkup(createElement(OptionsEdgeScanner));
    expect(html).toContain("AVWAP Paper");
    expect(html).toContain('href="/gamma"');
    expect(html).toContain("Gamma 0DTE breaks");
    expect(html).toContain('href="/trades"');
    expect(html).toContain("Trade log");
    expect(html).not.toContain("Flow Scanner");
    expect(html).not.toContain("OPTIONS EDGE SCANNER");
    expect(html).not.toContain("Alert Report");
    expect(html).not.toContain("Research");
    for (const href of HIDDEN_HREFS) {
      expect(html).not.toContain(`href="${href}"`);
    }
    const banner = readFileSync(resolve(process.cwd(), "app/components/ScanPauseBanner.tsx"), "utf8");
    expect(banner).not.toContain("Resume the full scan");
    expect(banner).not.toContain("Pause to AVWAP only");
  });
});
