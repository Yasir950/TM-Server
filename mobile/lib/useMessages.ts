import { useCallback, useEffect, useRef, useState } from "react";
import { supabase, type Message, type Reaction } from "./supabase";
import { onResync } from "./resync";

const PAGE = 50;
const same = (a: Reaction, b: Reaction) => a.message_id === b.message_id && a.user_id === b.user_id && a.emoji === b.emoji;
const reactionKey = (r: Reaction) => `${r.message_id}|${r.user_id}|${r.emoji}`;
// Newest first
const byTime = (a: Message, b: Message) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id);
// Adds or replaces by id, so a page that overlaps what is already loaded never shows a message twice
const merge = (list: Message[], incoming: Message[]) => {
  if (!incoming.length) return list;
  const map = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort(byTime);
};

// Port of src/components/chat/useMessages.ts: a channel's top-level messages (parentId null) or one thread, live via Realtime.
// Newest first, for an inverted FlatList.
export function useMessages(channelId: string, parentId: string | null) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // The oldest message a page fetch returned. Realtime updates never move it, so editing or reacting to a message
  // older than what is loaded can't make "load older" skip the messages in between.
  const oldest = useRef<string | null>(null);
  // One "load older" at a time: two at once fetched and appended the same page twice
  const olderRun = useRef<Promise<void> | null>(null);
  const messagesRef = useRef<Message[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const upsert = useCallback((m: Message) => setMessages((list) => merge(list, [m])), []);
  // An edit or deletion only changes messages that are already on screen
  const replace = useCallback((m: Message) => setMessages((list) => (list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? m : x)) : list)), []);

  // Fetched reactions replace what was held for those messages instead of stacking on it (counts doubled otherwise)
  const addReactions = useCallback((rx: Reaction[], forIds: Set<string>) => {
    setReactions((r) => {
      const map = new Map(r.filter((x) => !forIds.has(x.message_id)).map((x) => [reactionKey(x), x]));
      for (const x of rx) map.set(reactionKey(x), x);
      return [...map.values()];
    });
  }, []);

  const fetchPage = useCallback(
    async (before?: string) => {
      let q = supabase.from("messages").select("*").eq("channel_id", channelId);
      if (parentId) q = q.or(`id.eq.${parentId},parent_id.eq.${parentId}`).order("created_at", { ascending: false });
      else {
        q = q.or("parent_id.is.null,also_in_channel.eq.true").order("created_at", { ascending: false }).limit(PAGE);
        if (before) q = q.lt("created_at", before);
      }
      const { data, error } = await q;
      // A failed page must not look like "no more messages"
      if (error) throw error;
      const page = ((data ?? []) as Message[]).sort(byTime);
      if (page.length) {
        const ids = page.map((m) => m.id);
        const { data: rx } = await supabase.from("reactions").select("*").in("message_id", ids);
        addReactions((rx ?? []) as Reaction[], new Set(ids));
      }
      return page;
    },
    [channelId, parentId, addReactions],
  );

  useEffect(() => {
    let active = true;
    oldest.current = null;
    olderRun.current = null;
    // A failed first load tries again instead of showing an empty conversation
    const first = () =>
      fetchPage().then(
        (page) => {
          if (!active) return;
          oldest.current = page[page.length - 1]?.created_at ?? null;
          if (!parentId) setHasMore(page.length === PAGE);
          setMessages(page);
          setLoading(false);
        },
        () => active && setTimeout(() => active && first(), 3000),
      );
    first();

    // Catch up after a disconnect or a return to the foreground: fetch the newest page and merge it by id. When more
    // than a page was missed, the list starts over from the newest page so there is no hole in the middle of it.
    const resync = () => {
      fetchPage().then(
        (page) => {
          if (!active || !page.length) return;
          const have = messagesRef.current;
          const newestHave = have[0]?.created_at;
          const gap = !parentId && page.length === PAGE && newestHave && page[page.length - 1].created_at > newestHave;
          if (gap || !have.length) {
            oldest.current = page[page.length - 1].created_at;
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
    const onInsert = ({ new: m }: { new: object }) => belongs(m as Message) && upsert(m as Message);
    const onUpdate = ({ new: m }: { new: object }) => belongs(m as Message) && replace(m as Message);
    let dropped = false;
    const rt = supabase
      .channel(`msgs:${channelId}:${parentId ?? "root"}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `channel_id=eq.${channelId}` }, onInsert)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `channel_id=eq.${channelId}` }, onUpdate)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "reactions", filter: `channel_id=eq.${channelId}` }, ({ new: r }) =>
        setReactions((list) => [...list.filter((x) => !same(x, r as Reaction)), r as Reaction]),
      )
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "reactions" }, ({ old: r }) => setReactions((list) => list.filter((x) => !same(x, r as Reaction))))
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

  // Resolves once the page is in (or there was nothing to load)
  const loadOlder = useCallback(async () => {
    if (olderRun.current) return olderRun.current;
    const before = oldest.current;
    if (!hasMore || !before) return;
    const run = (async () => {
      setLoadingOlder(true);
      try {
        const page = await fetchPage(before);
        if (oldest.current !== before) return; // the conversation changed meanwhile
        if (page.length) oldest.current = page[page.length - 1].created_at;
        setHasMore(page.length === PAGE);
        setMessages((list) => merge(list, page));
      } catch {
        // Stay where we were; scrolling to the end again retries
      } finally {
        olderRun.current = null;
        setLoadingOlder(false);
      }
    })();
    olderRun.current = run;
    return run;
  }, [hasMore, fetchPage]);

  const toggleReaction = useCallback(
    async (msg: Message, emoji: string, me: string) => {
      const r: Reaction = { message_id: msg.id, user_id: me, emoji, channel_id: msg.channel_id };
      if (reactions.some((x) => same(x, r))) {
        setReactions((list) => list.filter((x) => !same(x, r)));
        await supabase.from("reactions").delete().match({ message_id: msg.id, user_id: me, emoji });
      } else {
        setReactions((list) => [...list, r]);
        await supabase.from("reactions").insert(r);
      }
    },
    [reactions],
  );

  return { messages, reactions, upsert, loading, loadingOlder, hasMore, loadOlder, toggleReaction };
}
