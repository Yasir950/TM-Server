import { useEffect, useState } from "react";
import { useMemo } from "react";
import { SidebarTheme, type Palette } from "@/lib/theme";
import { Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, View } from "react-native";
import { Text } from "@/components/Text";
import { router } from "expo-router";
import { dmClosed, useChat } from "@/lib/store";
import ConversationRow from "@/components/ConversationRow";
import { WorkspaceForm } from "@/components/WorkspaceForm";
import { Badge, GhostButton, useColors } from "@/components/ui";
import { supabase } from "@/lib/supabase";
import { signOut } from "@/lib/push";
import { deleteAccount } from "@/lib/safety";
import { Icon, type IconName } from "@/components/Icon";

// Slack-style Home: starred, channels, then direct messages
export default function Home() {
  const s = useStyles();
  const C = useColors();
  const { me, company } = useChat();
  // Deactivated in the company this account was using: say why instead of an empty welcome (the web does the same)
  const [deactivated, setDeactivated] = useState(false);
  const lastCompany = me.current_company_id;
  useEffect(() => {
    if (company || !lastCompany) return setDeactivated(false);
    supabase
      .from("company_members")
      .select("status")
      .eq("user_id", me.id)
      .eq("company_id", lastCompany)
      .maybeSingle()
      .then(({ data }) => setDeactivated(data?.status === "deactivated"));
  }, [company, me.id, lastCompany]);

  if (!company)
    return (
      <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 20, gap: 8 }} keyboardShouldPersistTaps="handled">
        <Text style={s.emptyTitle}>Welcome</Text>
        {deactivated ? (
          <Text style={[s.emptyText, { color: C.red }]} accessibilityRole="alert">
            Your account in your company's workspace was deactivated by an admin, so you no longer have access to it. Ask an admin to reactivate it, or sign out.
          </Text>
        ) : (
          <Text style={s.emptyText}>Create a company for your team, or join one you've been invited to.</Text>
        )}
        <WorkspaceForm />
        <GhostButton title="Sign out" onPress={signOut} />
        <GhostButton title="Delete account" danger onPress={() => deleteAccount()} />
      </ScrollView>
    );

  return (
    <SidebarTheme>
      <ChannelList />
    </SidebarTheme>
  );
}

// The navy list, like the web's sidebar
function ChannelList() {
  const s = useStyles();
  const C = useColors();
  const { channels, memberships, superAdmin, previews, channelTitle, reload } = useChat();
  const [refreshing, setRefreshing] = useState(false);
  // Super admins see every conversation of the company they opened, including those they are not a member of
  const list = Object.values(channels).filter((c) => !c.archived && (memberships[c.id] || superAdmin) && !(c.kind === "dm" && dmClosed(memberships[c.id], previews[c.id])));
  const byName = (a: (typeof list)[0], b: (typeof list)[0]) => channelTitle(a).localeCompare(channelTitle(b));
  const recent = (a: (typeof list)[0], b: (typeof list)[0]) => (previews[b.id]?.created_at ?? b.created_at).localeCompare(previews[a.id]?.created_at ?? a.created_at);
  const sections = [
    { title: "Starred", data: list.filter((c) => memberships[c.id]?.starred).sort(byName) },
    { title: "Channels", data: list.filter((c) => c.kind !== "dm" && !memberships[c.id]?.starred).sort(byName) },
    { title: "Direct messages", data: list.filter((c) => c.kind === "dm" && !memberships[c.id]?.starred).sort(recent).slice(0, 15) },
  ].filter((x) => x.data.length);

  return (
    <SectionList
      style={{ backgroundColor: C.bg }}
      sections={sections}
      keyExtractor={(c) => c.id}
      ListHeaderComponent={<Shortcuts />}
      renderSectionHeader={({ section }) => <Text style={s.header}>{section.title}</Text>}
      renderItem={({ item }) => <ConversationRow c={item} />}
      refreshControl={
        <RefreshControl
          tintColor={C.muted}
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await reload();
            setRefreshing(false);
          }}
        />
      }
    />
  );
}

// Search bar, then Threads / Saved / Reminders / Meetings / Projects / Tasks, like Slack's Home
function Shortcuts() {
  const s = useStyles();
  const C = useColors();
  const { threadUnread } = useChat();
  const threads = Object.values(threadUnread).reduce((n, t) => n + t.unread, 0);
  const items: [IconName, string, string, number?][] = [
    ["message-circle", "Threads", "/threads", threads],
    ["bookmark", "Saved", "/saved"],
    ["clock", "Reminders", "/reminders"],
    ["calendar", "Meetings", "/meetings"],
    ["trello", "Projects", "/projects"],
    ["check-square", "My tasks", "/tasks"],
  ];
  return (
    <View>
      <Pressable onPress={() => router.push("/search")} style={s.search}>
        <Icon name="search" size={16} />
        <Text style={{ color: C.muted }}>Jump to or search…</Text>
      </Pressable>
      {items.map(([icon, label, to, n]) => (
        <Pressable key={to} onPress={() => router.push(to)} style={({ pressed }) => [s.shortcut, pressed && { backgroundColor: C.surface }]}>
          <View style={{ width: 24, alignItems: "center" }}>
            <Icon name={icon} size={18} color={C.text} />
          </View>
          <Text style={[{ flex: 1, fontSize: 16 }, !!n && { fontWeight: "800" }]}>{label}</Text>
          <Badge n={n ?? 0} />
        </Pressable>
      ))}
    </View>
  );
}

const makeStyles = (C: Palette) => StyleSheet.create({
  search: { margin: 12, marginBottom: 4, padding: 10, borderRadius: 8, backgroundColor: C.surface, flexDirection: "row", alignItems: "center", gap: 8 },
  shortcut: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 9 },
  header: { backgroundColor: C.bg, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 4, fontWeight: "700", color: C.muted, fontSize: 13 },
  empty: { flex: 1, justifyContent: "center", padding: 24, gap: 12, backgroundColor: C.bg },
  emptyTitle: { fontSize: 20, fontWeight: "800", textAlign: "center" },
  emptyText: { color: C.muted, textAlign: "center" },
});
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};
