import { ImageResponse } from "next/og";
import { APP_NAME } from "@/lib/brand";

// The picture shown when a Workchime link is shared (WhatsApp, Slack, LinkedIn, X, iMessage, …)
export const alt = `${APP_NAME}: where your team talks, meets and gets work done`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background: "linear-gradient(135deg, #0f2d4d 0%, #14456f 60%, #1c75bc 100%)",
          color: "white",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 28 }}>
          {/* The logo, drawn like app/icon.svg: three dots in a triangle on a white tile */}
          <svg width="148" height="148" viewBox="0 0 64 64">
            <rect x="0" y="0" width="64" height="64" rx="16" fill="#fff" />
            <circle cx="19.5" cy="42.8" r="10.5" fill="#1c75bc" />
            <circle cx="32" cy="21.2" r="10.5" fill="#0f2d4d" />
            <circle cx="44.5" cy="42.8" r="10.5" fill="#39b54a" />
          </svg>
          <div style={{ fontSize: 76, fontWeight: 700, letterSpacing: -2 }}>{APP_NAME}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <div style={{ fontSize: 64, fontWeight: 700, lineHeight: 1.1, letterSpacing: -1.5, maxWidth: 980 }}>
            Where your team talks, meets and gets work done
          </div>
          <div style={{ fontSize: 32, color: "#cfe3f5" }}>
            Channels · Messages · Video meetings · Task tracking
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 30, color: "#cfe3f5" }}>
          <div style={{ width: 14, height: 14, borderRadius: 7, background: "#39b54a" }} />
          workchime.app
        </div>
      </div>
    ),
    size,
  );
}
