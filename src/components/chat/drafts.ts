import { useMemo, useSyncExternalStore } from "react";

// Unsent message text, in localStorage under tm:draft:<userId>:<channelId>:<parentId|''>. The user id is part of the
// key because a shared browser kept one person's draft and showed it to the next person who signed in there.
const PREFIX = "tm:draft:";

export const draftKey = (uid: string, channelId: string, parentId?: string | null) => `${PREFIX}${uid}:${channelId}:${parentId ?? ""}`;

const listeners = new Set<() => void>();
// Bumped on every change, so each sidebar row reads storage once per change rather than once per render
let version = 0;
const notify = () => {
  version++;
  listeners.forEach((l) => l());
};

export function readDraft(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(key: string, text: string) {
  try {
    if (text === readDraft(key)) return;
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    // Storage full or blocked: the draft just isn't kept
    return;
  }
  notify();
}

// Drafts saved before keys had a user id (tm:draft:<channelId>:<parentId>) can't be told apart by person, so they are
// dropped rather than shown to whoever signs in next
let purged = false;
function purgeUnscoped() {
  if (purged) return;
  purged = true;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX) && k.slice(PREFIX.length).split(":").length === 2) localStorage.removeItem(k);
    }
  } catch {}
}

function subscribe(listener: () => void) {
  purgeUnscoped();
  listeners.add(listener);
  // Another tab typing or sending changes the same storage
  const onStorage = (e: StorageEvent) => {
    if (e.key !== null && !e.key.startsWith(PREFIX)) return;
    version++;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

// Conversations with a draft in their own message box (not a thread's), as a sorted, comma-joined string so the
// snapshot compares equal while nothing changed
const cache = new Map<string, { version: number; ids: string }>();
function snapshot(uid: string) {
  const hit = cache.get(uid);
  if (hit?.version === version) return hit.ids;
  const ids: string[] = [];
  try {
    const mine = `${PREFIX}${uid}:`;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(mine) && k.endsWith(":")) ids.push(k.slice(mine.length, -1));
    }
  } catch {}
  const joined = ids.sort().join(",");
  cache.set(uid, { version, ids: joined });
  return joined;
}

export function useDraftChannels(uid: string): Set<string> {
  const ids = useSyncExternalStore(subscribe, () => snapshot(uid), () => "");
  return useMemo(() => new Set(ids ? ids.split(",") : []), [ids]);
}
