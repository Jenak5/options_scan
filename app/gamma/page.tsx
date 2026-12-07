"use client";

import { Gamma0dtePanel } from "@/app/components/Gamma0dtePanel";
import { PageLinks } from "@/app/components/PageLinks";

export default function GammaPage() {
  return (
    <div style={{ minHeight: "100vh", background: "#0b0f1a", color: "#e2e8f0", fontFamily: "system-ui, sans-serif", padding: 24 }}>
      <h1 style={{ margin: "0 0 8px", fontSize: 22 }}>Gamma 0DTE breaks</h1>
      <PageLinks current="gamma" />
      <div style={{ marginTop: 20 }}>
        <Gamma0dtePanel />
      </div>
    </div>
  );
}
