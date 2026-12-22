"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { supabase, type Message, type Reaction } from "@/lib/supabase";

const PAGE = 50;

// Realtime came back after a drop (or the device came back online): open conversations refetch what they missed.
// ChatProvider fires it; every useMessages listens.
const resyncListeners = new Set<() => void>();
export const onResync = (l: () => void) => {
  resyncListeners.add(l);
  return () => void resyncListeners.delete(l);
};
export const emitResync = () => resyncListeners.forEach((l) => l());

const byTime = (a: Message, b: Message) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
// Adds or replaces by id, keeps time order
const merge = (list: Message[], incoming: Message[]) => {
  if (!incoming.length) return list;
  const map = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort(byTime);
};
const reactionKey = (r: Reaction) => `${r.message_id}|${r.user_id}|${r.emoji}`;
// Each subscription gets its own topic. supabase.channel() hands back an existing channel with the same topic, so
// when an effect re-ran before the old channel finished leaving (React StrictMode mounts twice in development),
// the new handlers were bound onto the channel being torn down, next to the old ones.
let topicSeq = 0;

// Loads a channel's top-level messages (parentId null) or one thread (parent + replies), kept live via Realtime
export function useMessages(channelId: string, parentId: string | null) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  // The oldest message loaded by a page fetch. Realtime updates never move it, so editing or reacting to a
  // message older than what's loaded can't make "load older" skip the messages in between.
  const oldest = useRef<string | null>(null);
  // One "load older" at a time: two at once fetched and prepended the same page twice
  const loadingOlder = useRef<Promise<void> | null>(null);
  const messagesRef = useRef<Message[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const upsert = useCallback((m: Message) => setMessages((list) => merge(list, [m])), []);
  // An edit or deletion only changes messages already on screen
  const replace = useCallback((m: Message) => setMessages((list) => (list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : list)), []);

  const addReactions = useCallback((rx: Reaction[], forIds?: Set<string>) => {
    setReactions((r) => {
      const map = new Map((forIds ? r.filter((x) => !forIds.has(x.message_id)) : r).map((x) => [reactionKey(x), x]));
      for (const x of rx) map.set(reactionKey(x), x);
      return [...map.values()];
    });
  }, []);

  const fetchPage = useCallback(
    async (before?: string) => {
      let q = supabase.from("messages").select("*").eq("channel_id", channelId);
      if (parentId) q = q.or(`id.eq.${parentId},parent_id.eq.${parentId}`).order("created_at");
      else {
        q = q.or("parent_id.is.null,also_in_channel.eq.true").order("created_at", { ascending: false }).limit(PAGE);
        if (before) q = q.lt("created_at", before);
      }
      const { data, error } = await q;
      if (error) throw error;
      const page = ((data ?? []) as Message[]).sort(byTime);
      if (page.length) {
        const ids = page.map((m) => m.id);
        const { data: rx } = await supabase.from("reactions").select("*").in("message_id", ids).order("created_at");
        addReactions((rx ?? []) as Reaction[], new Set(ids));
      }
      return page;
    },
    [channelId, parentId, addReactions],
  );

  useEffect(() => {
    let active = true;
    oldest.current = null;
    loadingOlder.current = null;
    // State is set after the async fetch resolves, not synchronously
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMessages([]);
    setReactions([]);
    setLoading(true);
    const first = () =>
      fetchPage().then(
        (page) => {
          if (!active) return;
          oldest.current = page[0]?.created_at ?? null;
          if (!parentId) setHasMore(page.length === PAGE);
          setMessages(page);
          setLoading(false);
        },
        () => active && setTimeout(() => active && first(), 3000),
      );
    first();

    // Catch up after a disconnect: fetch the newest page and merge it in. When more than a page was missed,
    // the list starts over from the newest page so there is no hole in the middle of it.
    const resync = () => {
      fetchPage().then(
        (page) => {
          if (!active || !page.length) return;
          const have = messagesRef.current;
          const newestHave = have[have.length - 1]?.created_at;
          const gap = !parentId && page.length === PAGE && newestHave && page[0].created_at > newestHave;
          if (gap || !have.length) {
            oldest.current = page[0].created_at;
            if (!parentId) setHasMore(page.length === PAGE);
            setMessages(page);
          } else setMessages((list) => merge(list, page));
          setLoading(false);
        },
        () => {},
      );
    };
    const offResync = onResync(resync);

    const belongs = (m: Message) => (parentId ? m.id === parentId || m.parent_id === parentId : !m.parent_id || m.also_in_channel);
    let dropped = false;
    const rt = supabase
      .channel(`msgs:${channelId}:${parentId ?? "root"}:${++topicSeq}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `channel_id=eq.${channelId}` }, ({ new: m }) => {
        if (belongs(m as Message)) upsert(m as Message);
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `channel_id=eq.${channelId}` }, ({ new: m }) => {
        if (belongs(m as Message)) replace(m as Message);
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "reactions", filter: `channel_id=eq.${channelId}` }, ({ new: r }) =>
        setReactions((list) => [...list.filter((x) => !same(x, r as Reaction)), r as Reaction]),
      )
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "reactions" }, ({ old: r }) =>
        setReactions((list) => list.filter((x) => !same(x, r as Reaction))),
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") dropped = true;
        else if (status === "SUBSCRIBED" && dropped) {
          dropped = false;
          resync();
        }
      });
    return () => {
      active = false;
      offResync();
      supabase.removeChannel(rt);
    };
  }, [channelId, parentId, fetchPage, upsert, replace]);

  const loadOlder = useCallback(async () => {
    if (loadingOlder.current) return loadingOlder.current;
    const before = oldest.current;
    if (!before) return;
    const run = (async () => {
      try {
        const page = await fetchPage(before);
        if (oldest.current !== before) return; // the conversation changed or was reloaded meanwhile
        if (page.length) oldest.current = page[0].created_at;
        setHasMore(page.length === PAGE);
        // Always a new list, so the message list's scroll keeper runs and lets go of its "loading older" state
        setMessages((list) => [...merge(list, page)]);
      } finally {
        loadingOlder.current = null;
      }
    })();
    loadingOlder.current = run;
    return run;
  }, [fetchPage]);

  return { messages, reactions, setReactions, upsert, hasMore, loading, loadOlder };
}

// Saved message ids, shared by every message row and the Saved view
let saved: Set<string> | null = null;
const savedListeners = new Set<() => void>();
const emitSaved = () => savedListeners.forEach((l) => l());

function subscribeSaved(l: () => void) {
  savedListeners.add(l);
  if (!saved) {
    saved = new Set();
    supabase.from("saved_items").select("message_id").then(({ data }) => {
      saved = new Set((data ?? []).map((r) => r.message_id));
      emitSaved();
    });
  }
  return () => savedListeners.delete(l);
}

export const useSavedIds = () => useSyncExternalStore(subscribeSaved, () => saved, () => null);

export async function toggleSaved(messageId: string) {
  const next = new Set(saved);
  const has = next.has(messageId);
  if (has) next.delete(messageId);
  else next.add(messageId);
  saved = next;
  emitSaved();
  if (has) await supabase.from("saved_items").delete().eq("message_id", messageId);
  else await supabase.from("saved_items").insert({ message_id: messageId });
}

const same = (a: Reaction, b: Reaction) => a.message_id === b.message_id && a.user_id === b.user_id && a.emoji === b.emoji;

export async function toggleReaction(
  msg: Message,
  emoji: string,
  me: string,
  reactions: Reaction[],
  setReactions: React.Dispatch<React.SetStateAction<Reaction[]>>,
) {
  // Stamped now so a new emoji's pill takes its place at the end straight away (the database's own time replaces it)
  const r: Reaction = { message_id: msg.id, user_id: me, emoji, channel_id: msg.channel_id, created_at: new Date().toISOString() };
  if (reactions.some((x) => same(x, r))) {
    setReactions((list) => list.filter((x) => !same(x, r)));
    await supabase.from("reactions").delete().match({ message_id: msg.id, user_id: me, emoji });
  } else {
    setReactions((list) => [...list.filter((x) => !same(x, r)), r]);
    await supabase.from("reactions").insert({ message_id: r.message_id, user_id: me, emoji, channel_id: r.channel_id });
  }
}
