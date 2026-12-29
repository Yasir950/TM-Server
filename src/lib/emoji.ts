import { useSyncExternalStore } from "react";

// The workspace's custom emoji, name → image address. Set by the chat store; read wherever emoji are shown or picked.
let current: Record<string, string> = {};
const listeners = new Set<() => void>();
const none: Record<string, string> = {};

export function setCustomEmoji(next: Record<string, string>) {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  listeners.forEach((l) => l());
}

export const useCustomEmoji = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => current,
    () => none,
  );

const attr = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Puts custom emoji into already rendered (escaped) message HTML: only in its text, never in tags, code or links' addresses
export function withEmoji(html: string, emoji: Record<string, string>) {
  if (!html.includes(":") || !Object.keys(emoji).length) return html;
  let code = 0;
  return html
    .split(/(<[^>]*>)/)
    .map((part) => {
      if (part.startsWith("<")) {
        if (/^<(code|pre)\b/i.test(part)) code++;
        else if (/^<\/(code|pre)\b/i.test(part)) code--;
        return part;
      }
      if (code > 0) return part;
      return part.replace(/:([a-z0-9_+-]{2,32}):/g, (all, name: string) =>
        Object.hasOwn(emoji, name) && /^https?:\/\//.test(emoji[name])
          ? `<img src="${attr(emoji[name])}" alt=":${name}:" title=":${name}:" style="display:inline-block;height:1.35em;width:auto;vertical-align:-0.3em">`
          : all,
      );
    })
    .join("");
}
