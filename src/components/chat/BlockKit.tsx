"use client";

import { renderBody } from "@/lib/format";
import type { Block } from "@/lib/supabase";

type Text = { type: "plain_text" | "mrkdwn"; text: string };
const none = new Set<string>();
const safeUrl = (u?: string) => (u && /^https?:\/\//i.test(u) ? u : undefined);

// Plain text is escaped by the same renderer, without mention/channel linking
const T = ({ t, className = "" }: { t?: Text; className?: string }) =>
  t ? <span className={className} dangerouslySetInnerHTML={{ __html: renderBody(t.text ?? "", new Map(), none) }} /> : null;

// Blocks arrive from webhooks and clients as arbitrary JSON. Everything is checked here, shape by shape, and
// anything that doesn't fit is dropped, so one malformed message can't take down the conversation it is in.
const str = (v: unknown, max = 3000): string | undefined => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : undefined);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
function text(v: unknown): Text | undefined {
  if (typeof v === "string") return { type: "mrkdwn", text: v.slice(0, 3000) };
  const o = obj(v);
  const t = o ? str(o.text) : undefined;
  return o && t !== undefined ? { type: o.type === "plain_text" ? "plain_text" : "mrkdwn", text: t } : undefined;
}
function image(v: unknown) {
  const o = obj(v);
  const url = o && safeUrl(str(o.image_url, 2000));
  return url ? { type: "image" as const, image_url: url, alt_text: str(o!.alt_text, 300) } : undefined;
}

export function normalizeBlocks(raw: unknown): Block[] {
  const out: Block[] = [];
  for (const item of arr(raw, 50)) {
    const b = obj(item);
    if (!b) continue;
    switch (b.type) {
      case "header": {
        const t = text(b.text);
        if (t) out.push({ type: "header", text: t });
        break;
      }
      case "divider":
        out.push({ type: "divider" });
        break;
      case "section": {
        const t = text(b.text);
        const fields = arr(b.fields, 10).map(text).filter((f): f is Text => !!f);
        const accessory = image(b.accessory);
        if (t || fields.length || accessory) out.push({ type: "section", text: t, fields: fields.length ? fields : undefined, accessory });
        break;
      }
      case "context": {
        const elements = arr(b.elements, 10)
          .map((e) => (obj(e)?.type === "image" ? image(e) : text(e)))
          .filter((e): e is NonNullable<typeof e> => !!e);
        if (elements.length) out.push({ type: "context", elements });
        break;
      }
      case "image": {
        const img = image(b);
        if (img) out.push({ ...img, title: text(b.title) });
        break;
      }
      case "actions": {
        const elements = arr(b.elements, 10).flatMap((e) => {
          const o = obj(e);
          const t = o && text(o.text);
          if (!t) return [];
          const style: "primary" | "danger" | undefined = o!.style === "primary" ? "primary" : o!.style === "danger" ? "danger" : undefined;
          return [{ type: "button" as const, text: t, url: safeUrl(str(o!.url, 2000)), style }];
        });
        if (elements.length) out.push({ type: "actions", elements });
        break;
      }
      case "call": {
        const duration = typeof b.duration === "number" && Number.isFinite(b.duration) ? Math.max(0, b.duration) : 0;
        const people = Array.isArray(b.people) ? b.people.filter((p): p is string => typeof p === "string").slice(0, 100) : undefined;
        out.push({ type: "call", duration, people });
        break;
      }
    }
  }
  return out;
}

// Renders the Block Kit subset in Block (already passed through normalizeBlocks); unknown block types are skipped
export default function BlockKit({ blocks }: { blocks: Block[] }) {
  return (
    <div className="mt-1 max-w-xl space-y-2 border-l-4 border-tm-line pl-3 text-[15px]">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "header":
            return <T key={i} t={b.text} className="block text-lg font-bold" />;
          case "divider":
            return <hr key={i} className="border-tm-line" />;
          case "section":
            return (
              <div key={i} className="flex gap-3">
                <div className="min-w-0 flex-1">
                  <T t={b.text} className="tm-rich block" />
                  {b.fields && (
                    <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1">
                      {b.fields.map((f, j) => (
                        <T key={j} t={f} className="tm-rich block" />
                      ))}
                    </div>
                  )}
                </div>
                {safeUrl(b.accessory?.image_url) && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={safeUrl(b.accessory?.image_url)} alt={b.accessory?.alt_text ?? ""} className="h-20 w-20 shrink-0 rounded-lg object-cover" />
                )}
              </div>
            );
          case "context":
            return (
              <div key={i} className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
                {b.elements.map((e, j) =>
                  e.type === "image" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    safeUrl(e.image_url) && <img key={j} src={safeUrl(e.image_url)} alt={e.alt_text ?? ""} className="h-4 w-4 rounded" />
                  ) : (
                    <T key={j} t={e} />
                  ),
                )}
              </div>
            );
          case "image":
            return safeUrl(b.image_url) ? (
              <figure key={i}>
                <T t={b.title} className="block text-sm text-zinc-500" />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={safeUrl(b.image_url)} alt={b.alt_text ?? ""} className="mt-1 max-h-72 rounded-lg" />
              </figure>
            ) : null;
          case "actions":
            return (
              <div key={i} className="flex flex-wrap gap-2">
                {b.elements.map((e, j) => (
                  <a
                    key={j}
                    href={safeUrl(e.url)}
                    target="_blank"
                    rel="noreferrer"
                    className={`rounded-lg border px-3 py-1 text-sm font-medium transition ${
                      e.style === "primary"
                        ? "border-tm-green bg-tm-green text-white hover:opacity-90"
                        : e.style === "danger"
                          ? "border-red-300 text-red-600 hover:bg-red-50"
                          : "border-tm-line hover:bg-tm-surface"
                    }`}
                  >
                    {e.text?.text}
                  </a>
                ))}
              </div>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}
