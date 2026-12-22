import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "./supabase";

// A conversation's typing room (`typing:<channel id>`, the web app's too). A channel screen and a thread pushed over
// it use the same topic, and the realtime client hands back the same channel for it, so each joins it here and the
// last to leave removes it: before, going back from a thread cut off the channel screen's typing line.
// Keystrokes in a thread carry `thread: <parent id>`; those without it are the channel's.
export type TypingPayload = { user?: unknown; thread?: unknown };
const rooms = new Map<string, { ch: RealtimeChannel; listeners: Set<(p: TypingPayload) => void> }>();

export function joinTyping(channelId: string, listener: (p: TypingPayload) => void) {
  let room = rooms.get(channelId);
  if (!room) {
    const listeners = new Set<(p: TypingPayload) => void>();
    const ch = supabase.channel(`typing:${channelId}`, { config: { private: true } });
    ch.on("broadcast", { event: "typing" }, ({ payload }) => listeners.forEach((l) => l(payload ?? {}))).subscribe();
    room = { ch, listeners };
    rooms.set(channelId, room);
  }
  const joined = room;
  joined.listeners.add(listener);
  return () => {
    joined.listeners.delete(listener);
    if (joined.listeners.size || rooms.get(channelId) !== joined) return;
    rooms.delete(channelId);
    supabase.removeChannel(joined.ch);
  };
}

export const sendTyping = (channelId: string, user: string, thread: string | null) =>
  rooms.get(channelId)?.ch.send({ type: "broadcast", event: "typing", payload: thread ? { user, thread } : { user } });
