import { useEffect, useState } from "react";
import { FlatList, Linking, Pressable, View } from "react-native";
import { Text } from "@/components/Text";
import { router } from "expo-router";
import { supabase, mentionsMe, withMentionNames, webAppUrl, NOTIFICATION_LABEL, type AppNotification, type Message } from "@/lib/supabase";
import { onResync } from "@/lib/resync";
import { useChat } from "@/lib/store";
import ResultCard, { ago } from "@/components/ResultCard";
import { Avatar, Empty, useColors } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { SidebarTheme } from "@/lib/theme";

// Mentions and task notifications in one timeline, newest first (port of ActivityList in src/components/chat/Chat.tsx)
export default function Activity() {
  return (
    <SidebarTheme>
      <ActivityList />
    </SidebarTheme>
  );
}

// The navy list, as Activity sits in the web's sidebar
function ActivityList() {
  const C = useColors();
  const { uid, me, profiles, channels, memberships, unread, threadUnread, notifications, markNotificationsRead } = useChat();
  const [items, setItems] = useState<Message[] | null>(null);
  // Refetch when a new mention arrives
  const mentionKey = Object.values(unread).reduce((n, u) => n + u.mentions, 0) + Object.values(threadUnread).reduce((n, t) => n + t.mentions, 0);

  const [tick, setTick] = useState(0);
  // Back from a dropped connection or the background: mentions that arrived meanwhile
  useEffect(() => onResync(() => setTick((n) => n + 1)), []);

  useEffect(() => {
    supabase
      .from("messages")
      // Only this company's conversations, filtered in the database: the 50 newest across every company left this
      // list short or empty when another company was busy
      .select("*, channels!inner(company_id)")
      .eq("channels.company_id", me.current_company_id ?? "00000000-0000-0000-0000-000000000000")
      .is("deleted_at", null)
      .neq("user_id", uid)
      // Same test as notifications (`(^|\s)@(everyone|channel|here)\M`), so "me@everyone.io" or "@everyones" isn't a mention (@channel is the old name of @everyone)
      .or(`mentions.cs.{${uid}},body.imatch."(^|[[:space:]])@(everyone|channel|here)([^[:alnum:]_]|$)"`)
      .order("created_at", { ascending: false })
      .limit(50)
      .then(({ data, error }) => !error && setItems((data as Message[]) ?? []));
  }, [uid, me.current_company_id, mentionKey, tick]);

  // @everyone/@here only mean something in channels
  const shown = items?.filter((m) => memberships[m.channel_id] && (m.mentions.includes(uid) || (channels[m.channel_id]?.kind !== "dm" && mentionsMe(m, uid))));

  type Row = { at: string; m: Message | null; n: AppNotification | null };
  const feed: Row[] | null = shown
    ? [...shown.map((m) => ({ at: m.created_at, m, n: null })), ...notifications.map((n) => ({ at: n.created_at, m: null, n }))].sort((a, b) =>
        b.at.localeCompare(a.at),
      )
    : null;
  const unreadCount = notifications.filter((n) => !n.read_at).length;

  return (
    <FlatList
        style={{ backgroundColor: C.bg }}
        data={feed ?? []}
        keyExtractor={(r) => r.m?.id ?? r.n!.id}
        ListHeaderComponent={
          unreadCount > 0 ? (
            <Text onPress={() => markNotificationsRead()} style={{ color: C.blue, fontWeight: "600", textAlign: "right", padding: 12 }}>
              Mark all read
            </Text>
          ) : undefined
        }
        ListEmptyComponent={feed ? <Empty icon="bell" text="Nothing yet. Mentions and task updates show up here." /> : undefined}
        renderItem={({ item: { m, n } }) =>
          m ? (
            <ResultCard m={m} label={m.parent_id ? "Thread in " : "Mention in "} muted={memberships[m.channel_id]?.muted} />
          ) : (
            <Pressable
              onPress={() => {
                markNotificationsRead([n!.id]);
                if (n!.task_id) router.push(`/task/${n!.task_id}`);
                // Reports are on the web only
                else if (n!.kind === "project_report" && n!.data?.from) Linking.openURL(webAppUrl(`?reports=${n!.data.from}_${n!.data.to}`));
              }}
              style={{ flexDirection: "row", gap: 10, padding: 14, borderBottomWidth: 1, borderColor: C.line, backgroundColor: n!.read_at ? C.bg : C.blueLight }}
            >
              <Avatar p={n!.actor_id ? profiles[n!.actor_id] : undefined} size={36} />
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Icon name={n!.kind === "project_report" ? "bar-chart-2" : "check-square"} size={12} />
                  <Text style={{ color: C.muted, fontSize: 12 }}>{NOTIFICATION_LABEL[n!.kind] ?? "Task"} · {ago(n!.created_at)}</Text>
                </View>
                <Text style={{ fontWeight: n!.read_at ? "600" : "800" }}>{n!.title}</Text>
                <Text numberOfLines={2}>{withMentionNames(n!.body, profiles)}</Text>
              </View>
            </Pressable>
          )
        }
      />
  );
}
