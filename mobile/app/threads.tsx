import { useEffect, useState } from "react";
import { FlatList } from "react-native";
import { router } from "expo-router";
import { supabase, type Message } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import ResultCard from "@/components/ResultCard";
import { Empty, useColors } from "@/components/ui";

// Threads the user started, replied to or was mentioned in, with unread reply counts
export default function Threads() {
  const C = useColors();
  const { me, threadUnread } = useChat();
  const [threads, setThreads] = useState<Message[] | null>(null);
  // Refetch when a followed thread gets a new reply so counts and order stay current
  const unreadKey = Object.entries(threadUnread)
    .map(([id, t]) => `${id}:${t.unread}`)
    .join();
  useEffect(() => {
    // Only the current workspace, as in Search
    supabase
      .rpc("my_threads")
      .select("*, channels!inner(company_id, name)")
      .eq("channels.company_id", me.current_company_id ?? "00000000-0000-0000-0000-000000000000")
      .then(({ data }) => setThreads((data as unknown as Message[]) ?? []));
  }, [unreadKey, me.current_company_id]);
  return (
    <FlatList
      style={{ backgroundColor: C.bg }}
      data={threads ?? []}
      keyExtractor={(m) => m.id}
      ListEmptyComponent={threads ? <Empty icon="message-circle" text="No threads yet. Reply to a message to start one." /> : undefined}
      renderItem={({ item }) => <ResultCard m={{ ...item, parent_id: null }} label={`${item.reply_count} ${item.reply_count === 1 ? "reply" : "replies"} · `} count={threadUnread[item.id]?.unread} onPress={() => router.push(`/t/${item.id}?c=${item.channel_id}`)} />}
    />
  );
}
