"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase, displayName, type Message, type Profile } from "@/lib/supabase";

// Who is typing, over a conversation's broadcast room `typing:<channel id>` (private: can_use_topic lets in whoever
// can read the conversation). A thread reply's keystrokes carry `thread: <parent id>`, so the thread panel shows
// them and the channel doesn't; keystrokes without it (older clients too) are the channel's.
// The conversation and a thread open beside it share one room: the realtime client hands back the same channel for
// the same topic, so each joins it here and the last to leave removes it (before, closing one would have cut off
// the other).
type Payload = { user?: unknown; thread?: unknown };
const rooms = new Map<string, { ch: RealtimeChannel; listeners: Set<(p: Payload) => void> }>();

function join(channelId: string, listener: (p: Payload) => void) {
  let room = rooms.get(channelId);
  if (!room) {
    const listeners = new Set<(p: Payload) => void>();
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

// User id → when their last keystroke arrived, for this conversation (threadId null) or one thread; and the
// function the message box calls as this person types (sent at most every 2.5 s)
export function useTyping(channelId: string, threadId: string | null, me: string) {
  const [typing, setTyping] = useState<Record<string, number>>({});
  const lastSent = useRef(0);

  useEffect(() => {
    const leave = join(channelId, (p) => {
      if (typeof p.user !== "string" || p.user === me) return;
      if ((typeof p.thread === "string" ? p.thread : null) !== threadId) return;
      const user = p.user;
      setTyping((t) => ({ ...t, [user]: Date.now() }));
    });
    const sweep = setInterval(() => setTyping((t) => Object.fromEntries(Object.entries(t).filter(([, at]) => Date.now() - at < 4000))), 1500);
    return () => {
      clearInterval(sweep);
      leave();
    };
  }, [channelId, threadId, me]);

  const sendTyping = useCallback(() => {
    if (Date.now() - lastSent.current < 2500) return;
    lastSent.current = Date.now();
    rooms.get(channelId)?.ch.send({ type: "broadcast", event: "typing", payload: threadId ? { user: me, thread: threadId } : { user: me } });
  }, [channelId, threadId, me]);

  return [typing, sendTyping] as const;
}

// "Ana is typing" under the messages. A message sent after someone's last keystroke ends their typing state.
export function TypingLine({ typing, messages, profiles, className = "px-6" }: { typing: Record<string, number>; messages: Message[]; profiles: Record<string, Profile>; className?: string }) {
  const lastMsg = messages[messages.length - 1];
  const typers = Object.entries(typing)
    .filter(([id, at]) => !(lastMsg?.user_id === id && new Date(lastMsg.created_at).getTime() > at - 1000))
    .map(([id]) => displayName(profiles[id]));
  return (
    <div className={`h-6 text-xs text-zinc-400 ${className}`}>
      {typers.length > 0 && (
        <span className="tm-fade inline-flex items-center gap-1.5">
          <span className="inline-flex gap-0.5 text-tm-blue">
            <span className="tm-dot">●</span>
            <span className="tm-dot" style={{ animationDelay: "0.15s" }}>●</span>
            <span className="tm-dot" style={{ animationDelay: "0.3s" }}>●</span>
          </span>
          {typers.join(", ")} {typers.length > 1 ? "are" : "is"} typing
        </span>
      )}
    </div>
  );
}
