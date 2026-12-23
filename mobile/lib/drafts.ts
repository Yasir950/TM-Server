import { useMemo, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

// Unsent message text, in AsyncStorage under tm:draft:<userId>:<channelId>:<parentId|''> (same key as the web app's
// localStorage). The user id is part of the key so one person's draft is never shown to the next on a shared device.
const PREFIX = "tm:draft:";

export const draftKey = (uid: string, channelId: string, parentId?: string | null) => `${PREFIX}${uid}:${channelId}:${parentId ?? ""}`;

// Which keys currently hold a draft, so conversation lists can mark them without reading storage per row
let keys = new Set<string>();
let version = 0;
const listeners = new Set<() => void>();
const emit = () => {
  version++;
  listeners.forEach((l) => l());
};
let ready: Promise<void> | null = null;
const load = () =>
  (ready ??= AsyncStorage.getAllKeys().then(
    (all) => {
      const found = all.filter((k) => k.startsWith(PREFIX));
      keys = new Set([...keys, ...found]);
      emit();
    },
    () => {},
  ));

// Writes the draft (or removes it when empty) and tells the lists
export async function writeDraft(key: string, text: string) {
  await load();
  const had = keys.has(key);
  if (text) {
    if (!had) {
      keys = new Set(keys).add(key);
      emit();
    }
    await AsyncStorage.setItem(key, text).catch(() => {});
  } else {
    if (had) {
      keys = new Set([...keys].filter((k) => k !== key));
      emit();
    }
    await AsyncStorage.removeItem(key).catch(() => {});
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  load();
  return () => void listeners.delete(l);
}

// Conversations with a draft in their own message box (not a thread's), as a sorted, comma-joined string so the
// snapshot compares equal while nothing changed
let cache: { uid: string; version: number; ids: string } | null = null;
function snapshot(uid: string) {
  if (cache?.uid === uid && cache.version === version) return cache.ids;
  const mine = `${PREFIX}${uid}:`;
  const ids = [...keys].filter((k) => k.startsWith(mine) && k.endsWith(":")).map((k) => k.slice(mine.length, -1));
  cache = { uid, version, ids: ids.sort().join(",") };
  return cache.ids;
}

export function useDraftChannels(uid: string): Set<string> {
  const ids = useSyncExternalStore(subscribe, () => snapshot(uid), () => "");
  return useMemo(() => new Set(ids ? ids.split(",") : []), [ids]);
}
