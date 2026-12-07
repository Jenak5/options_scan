"use client";

import { useEffect, useState } from "react";

interface PauseView {
  paused: boolean;
  forced: boolean;
  storeUnreadable: boolean;
}

/** Status only. The pause is not flipped from the page. */
export function ScanPauseBanner() {
  const [view, setView] = useState<PauseView | null>(null);

  useEffect(() => {
    let cancel = false;
    fetch("/api/scan/pause")
      .then((res) => (res.ok ? res.json() : null))
      .then((json: PauseView | null) => {
        if (!cancel && json && typeof json.paused === "boolean") setView(json);
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, []);

  if (!view) return null;

  if (!view.paused) {
    return (
      <p style={{ margin: "0 0 14px", color: "#94a3b8", fontSize: 15, lineHeight: 1.45 }}>
        {view.forced ? "SCAN_PAUSE_NON_AVWAP=0 is forcing the full scan on." : "Full scan is on."}
      </p>
    );
  }

  return (
    <p role="status" style={{ margin: "0 0 14px", padding: "10px 12px", color: "#fde68a", background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.45)", borderRadius: 8, fontSize: 15, lineHeight: 1.45 }}>
      Scan paused: AVWAP only. Open rows in the other books are left as they were and are not scored.
      {view.storeUnreadable ? " The saved setting could not be read, so the scan stays on AVWAP only." : ""}
    </p>
  );
}
