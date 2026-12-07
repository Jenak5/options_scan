"use client";

/** The only pages linked from the site menu. Other routes stay reachable by URL. */
export const VISIBLE_PAGE_LINKS = [
  { id: "avwap", href: "/avwap", label: "AVWAP Paper" },
  { id: "gamma", href: "/gamma", label: "Gamma 0DTE" },
  { id: "trades", href: "/trades", label: "Trade log" },
] as const;

export type PageLinkId =
  | "flow"
  | "gate"
  | "trades"
  | "report"
  | "scorecard"
  | "grade"
  | "learn"
  | "avwap"
  | "calls"
  | "unusual"
  | "eod"
  | "gamma";

const linkStyle = {
  color: "#06b6d4",
  fontSize: 16,
  fontWeight: 700,
  textDecoration: "none",
  minHeight: 44,
  display: "inline-flex",
  alignItems: "center",
  padding: "0 12px",
  border: "1px solid rgba(6,182,212,0.35)",
  borderRadius: 8,
  background: "rgba(6,182,212,0.08)",
} as const;

export function PageLinks({ current }: { current: PageLinkId }) {
  return (
    <nav aria-label="Pages" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
      {VISIBLE_PAGE_LINKS.map((link) => {
        const here = link.id === current;
        return (
          <a
            key={link.id}
            href={link.href}
            aria-current={here ? "page" : undefined}
            style={here ? { ...linkStyle, color: "#e2e8f0", border: "1px solid rgba(226,232,240,0.45)", background: "rgba(255,255,255,0.08)" } : linkStyle}
          >{link.label}</a>
        );
      })}
      <button
        type="button"
        onClick={async () => {
          await fetch("/api/auth/logout", { method: "POST" });
          window.location.href = "/login";
        }}
        style={{ ...linkStyle, color: "#94a3b8", border: "1px solid rgba(255,255,255,0.12)", background: "transparent", cursor: "pointer" }}
      >Log out</button>
    </nav>
  );
}
