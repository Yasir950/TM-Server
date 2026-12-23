import { useEffect, useMemo, useState } from "react";
import { Image, Linking, Pressable, View } from "react-native";
import { Text } from "@/components/Text";
import { WEB_URL } from "@/lib/supabase";
import Body from "./Body";
import { useColors } from "./ui";

type T = { type: "plain_text" | "mrkdwn"; text: string };
// The Block Kit subset bots post (src/lib/supabase.ts Block); unknown types are skipped
export type Block =
  | { type: "header"; text: T }
  | { type: "section"; text?: T; fields?: T[]; accessory?: { type: "image"; image_url: string; alt_text?: string } }
  | { type: "divider" }
  | { type: "context"; elements: (T | { type: "image"; image_url: string; alt_text?: string })[] }
  | { type: "image"; image_url: string; alt_text?: string; title?: T }
  | { type: "actions"; elements: { type: "button"; text: T; url?: string; style?: "primary" | "danger" }[] }
  | { type: "call"; duration?: number; people?: string[] };

// Blocks arrive from webhooks and clients as arbitrary JSON, and rows saved before the server checked them can be
// malformed. Everything is checked here, shape by shape, and anything that doesn't fit is dropped, so one bad message
// can't take down the conversation it is in (same rules as normalizeBlocks in src/components/chat/BlockKit.tsx).
const str = (v: unknown, max = 3000): string | undefined => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : undefined);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
function text(v: unknown): T | undefined {
  if (typeof v === "string") return { type: "mrkdwn", text: v.slice(0, 3000) };
  const o = obj(v);
  const t = o ? str(o.text) : undefined;
  return o && t !== undefined ? { type: o.type === "plain_text" ? "plain_text" : "mrkdwn", text: t } : undefined;
}
function image(v: unknown) {
  const o = obj(v);
  const url = o && safe(str(o.image_url, 2000));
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
        const fields = arr(b.fields, 10).map(text).filter((f): f is T => !!f);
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
          return [{ type: "button" as const, text: t, url: safe(str(o!.url, 2000)), style }];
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

function safe(u?: string) {
  return u && /^https?:\/\//i.test(u) ? u : undefined;
}

const Txt = ({ t }: { t?: T }) => (t ? t.type === "mrkdwn" ? <Body text={t.text ?? ""} /> : <Text style={{ fontSize: 15 }}>{t.text}</Text> : null);

export default function BlockKit({ blocks: raw }: { blocks: unknown }) {
  const C = useColors();
  const blocks = useMemo(() => normalizeBlocks(raw), [raw]);
  return (
    <View style={{ borderLeftWidth: 4, borderColor: C.line, paddingLeft: 10, gap: 8, marginTop: 4 }}>
      {blocks.map((b, i) => {
        switch (b.type) {
          case "header":
            return (
              <Text key={i} style={{ fontSize: 18, fontWeight: "800" }}>
                {b.text?.text}
              </Text>
            );
          case "divider":
            return <View key={i} style={{ height: 1, backgroundColor: C.line }} />;
          case "section":
            return (
              <View key={i} style={{ flexDirection: "row", gap: 10 }}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Txt t={b.text} />
                  {b.fields && (
                    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                      {b.fields.map((f, j) => (
                        <View key={j} style={{ width: "50%", paddingRight: 8 }}>
                          <Txt t={f} />
                        </View>
                      ))}
                    </View>
                  )}
                </View>
                {safe(b.accessory?.image_url) && <Image source={{ uri: safe(b.accessory?.image_url) }} style={{ width: 72, height: 72, borderRadius: 8 }} />}
              </View>
            );
          case "context":
            return (
              <View key={i} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                {b.elements.map((e, j) =>
                  e.type === "image" ? (
                    safe(e.image_url) && <Image key={j} source={{ uri: safe(e.image_url) }} style={{ width: 16, height: 16, borderRadius: 3 }} />
                  ) : (
                    <Text key={j} style={{ color: C.muted, fontSize: 12 }}>
                      {e.text}
                    </Text>
                  ),
                )}
              </View>
            );
          case "image":
            return safe(b.image_url) ? (
              <View key={i} style={{ gap: 4 }}>
                {b.title && <Text style={{ color: C.muted }}>{b.title.text}</Text>}
                <Image source={{ uri: safe(b.image_url) }} style={{ width: "100%", height: 200, borderRadius: 8 }} resizeMode="contain" />
              </View>
            ) : null;
          case "actions":
            return (
              <View key={i} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {b.elements.map((e, j) => (
                  <Pressable
                    key={j}
                    disabled={!safe(e.url)}
                    onPress={() => Linking.openURL(safe(e.url)!)}
                    style={{ borderWidth: 1, borderColor: e.style === "primary" ? C.greenFill : e.style === "danger" ? C.redLine : C.line, backgroundColor: e.style === "primary" ? C.greenFill : C.bg, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 }}
                  >
                    <Text style={{ fontWeight: "600", color: e.style === "primary" ? "#ffffff" : e.style === "danger" ? C.red : C.text }}>{e.text?.text}</Text>
                  </Pressable>
                ))}
              </View>
            );
          default:
            return null;
        }
      })}
    </View>
  );
}

// Link preview for a message's first URL, from the web app's /api/unfurl (cached per URL)
type Preview = { title: string; description?: string; image: string | null; site: string } | null;
const cache = new Map<string, Promise<Preview>>();
export function Unfurl({ url }: { url: string }) {
  const C = useColors();
  const [data, setData] = useState<Preview>(null);
  useEffect(() => {
    if (!cache.has(url)) cache.set(url, fetch(`${WEB_URL}/api/unfurl?url=${encodeURIComponent(url)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
    let live = true;
    cache.get(url)!.then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, [url]);
  if (!data) return null;
  return (
    <Pressable onPress={() => Linking.openURL(url)} style={{ borderLeftWidth: 4, borderColor: C.line, paddingLeft: 10, marginTop: 6, gap: 2 }}>
      <Text style={{ color: C.muted, fontSize: 12 }}>{data.site}</Text>
      <Text style={{ color: C.blue, fontWeight: "700" }}>{data.title}</Text>
      {!!data.description && (
        <Text numberOfLines={3} style={{ color: C.muted }}>
          {data.description}
        </Text>
      )}
      {data.image && <Image source={{ uri: data.image }} style={{ width: 240, height: 130, borderRadius: 8, marginTop: 4 }} resizeMode="cover" />}
    </Pressable>
  );
}
