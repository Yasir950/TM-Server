import { ImageResponse } from "next/og";
import { APP_NAME } from "@/lib/brand";

// The picture shown when a Workchime link is shared (WhatsApp, Slack, LinkedIn, X, iMessage, …)
export const alt = `${APP_NAME}: where your team talks, meets and gets work done`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Paths copied from public/asset/AppIcon.svg
const TILE = "M125,251 L116,264 L115,268 L112,273 L111,279 L108,285 L108,291 L107,292 L107,297 L106,298 L106,459 L107,460 L107,467 L109,472 L109,476 L111,480 L111,483 L114,488 L114,490 L125,507 L131,513 L132,513 L133,515 L144,523 L157,530 L164,531 L168,533 L181,534 L182,535 L368,535 L369,534 L376,534 L377,533 L385,532 L394,528 L399,527 L415,516 L425,506 L430,499 L431,496 L434,493 L437,487 L441,475 L442,467 L443,466 L443,456 L444,455 L444,300 L443,299 L442,286 L436,268 L434,266 L430,257 L421,247 L421,246 L412,239 L411,237 L399,231 L395,228 L392,228 L383,224 L377,224 L372,222 L371,223 L370,222 L369,223 L368,222 L177,222 L174,224 L168,224 L167,225 L164,225 L158,227 L144,234 L136,240 Z";
const MARK = "M270,430 L272,433 L276,435 L280,435 L285,432 L287,425 L270,425 Z M152,320 L152,329 L154,335 L156,338 L156,340 L158,342 L161,352 L168,367 L169,372 L173,379 L176,389 L182,401 L183,406 L185,409 L185,411 L188,416 L188,418 L198,441 L200,449 L204,453 L210,456 L240,456 L247,453 L251,448 L251,446 L255,439 L255,437 L258,432 L260,425 L247,425 L245,424 L243,421 L243,416 L248,411 L253,403 L254,395 L255,394 L256,379 L259,371 L267,363 L271,361 L271,358 L275,353 L281,353 L284,356 L286,361 L288,363 L291,364 L299,373 L301,379 L301,382 L302,383 L302,392 L303,393 L303,399 L305,405 L314,417 L313,422 L309,425 L297,425 L306,449 L310,453 L316,456 L345,456 L350,454 L356,447 L363,426 L368,416 L371,406 L375,399 L376,394 L381,384 L387,366 L391,359 L391,356 L394,351 L394,349 L396,346 L396,344 L398,341 L399,336 L402,331 L402,328 L403,327 L403,321 L402,319 L400,318 L399,316 L396,315 L366,315 L359,318 L355,323 L353,331 L348,341 L347,346 L345,349 L342,359 L336,372 L335,377 L333,380 L331,387 L327,393 L324,389 L323,384 L318,375 L315,365 L312,360 L312,358 L309,353 L309,351 L306,346 L306,344 L299,328 L294,323 L283,319 L274,319 L273,320 L267,321 L263,323 L257,329 L253,341 L248,350 L246,357 L237,376 L233,389 L231,393 L229,394 L227,391 L226,386 L224,383 L219,368 L216,363 L211,348 L206,338 L205,333 L198,319 L190,315 L161,315 L160,316 L156,316 Z";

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
          background: "linear-gradient(135deg, #0b105f 0%, #0b105f 55%, #1008d9 85%, #0755f4 100%)",
          color: "white",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 28 }}>
          {/* The app icon (public/asset/AppIcon.svg): the white W and bell on the brand gradient tile */}
          <svg width="148" height="148" viewBox="95 202 360 360">
            <defs>
              <linearGradient id="brand" x1="0" y1="0" x2="1" y2="1">
                <stop stopColor="#00C4ED" />
                <stop offset=".48" stopColor="#0678F5" />
                <stop offset="1" stopColor="#1008D9" />
              </linearGradient>
            </defs>
            <path d={TILE} fill="url(#brand)" fillRule="evenodd" />
            <path d={MARK} fill="#FFFFFF" fillRule="evenodd" />
          </svg>
          <div style={{ fontSize: 76, fontWeight: 700, letterSpacing: -2 }}>{APP_NAME}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <div style={{ fontSize: 64, fontWeight: 700, lineHeight: 1.1, letterSpacing: -1.5, maxWidth: 980 }}>
            Where your team talks, meets and gets work done
          </div>
          <div style={{ fontSize: 32, color: "#c9d6ff" }}>
            Channels · Messages · Video meetings · Task tracking
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 30, color: "#c9d6ff" }}>
          <div style={{ width: 14, height: 14, borderRadius: 7, background: "#00c4ed" }} />
          workchime.app
        </div>
      </div>
    ),
    size,
  );
}
