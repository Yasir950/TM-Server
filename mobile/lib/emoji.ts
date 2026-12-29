import { useSyncExternalStore } from "react";

// The workspace's custom emoji, name → image address (as src/lib/emoji.ts on the web)
let current: Record<string, string> = {};
const listeners = new Set<() => void>();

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
  );
