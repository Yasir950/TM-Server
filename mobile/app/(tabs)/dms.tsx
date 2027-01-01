import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useMemo } from "react";
import { SidebarTheme, type Palette } from "@/lib/theme";
import { Text } from "@/components/Text";
import { router } from "expo-router";
import { dmClosed, useChat } from "@/lib/store";
import { supabase, displayName } from "@/lib/supabase";
import ConversationRow from "@/components/ConversationRow";
import { Avatar, useColors } from "@/components/ui";

// Recent DMs with previews, and everyone else in the workspace to start one with
export default function DMs() {
  return (
    <SidebarTheme>
      <DMList />
    </SidebarTheme>
  );
}

// The navy list, like the web's sidebar
function DMList() {
  const s = useStyles();
  const C = useColors();
  const { uid, superAdmin, channels, memberships, previews, profiles, dmMembers, online, reload } = useChat();
  // Your own DM (notes to self), pinned first like Slack's and WhatsApp's "you" chat. It can't be closed.
  const self = Object.values(channels).find((c) => c.kind === "dm" && memberships[c.id] && dmMembers[c.id]?.length === 1);
  const dms = Object.values(channels)
    .filter((c) => c.kind === "dm" && c.id !== self?.id && (memberships[c.id] || superAdmin) && !dmClosed(memberships[c.id], previews[c.id]))
    .sort((a, b) => (previews[b.id]?.created_at ?? b.created_at).localeCompare(previews[a.id]?.created_at ?? a.created_at));
  if (self) dms.unshift(self);
  // People without a 1:1 DM yet (a closed one doesn't count, so starting it again is one tap away)
  const talked = new Set(dms.filter((c) => memberships[c.id] && (dmMembers[c.id] ?? []).length === 2).flatMap((c) => dmMembers[c.id]));
  const others = Object.values(profiles).filter((p) => p.id !== uid && !talked.has(p.id)).sort((a, b) => displayName(a).localeCompare(displayName(b)));

  async function start(userId: string) {
    const { data, error } = await supabase.rpc("get_or_create_dm", { p_user_ids: [userId] });
    if (error) return alert(error.message);
    await reload();
    router.push(`/c/${data}`);
  }

  return (
    <FlatList
      style={{ backgroundColor: C.bg }}
      data={dms}
      keyExtractor={(c) => c.id}
      renderItem={({ item }) => <ConversationRow c={item} preview />}
      // Not made until first opened: a stand-in row that creates it
      ListHeaderComponent={
        self || !profiles[uid] ? undefined : (
          <Pressable onPress={() => start(uid)} style={s.row} accessibilityRole="button">
            <Avatar p={profiles[uid]} size={40} online={online.has(uid)} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 16 }} numberOfLines={1}>{displayName(profiles[uid])} (you)</Text>
              <Text style={{ fontSize: 14, color: C.muted, marginTop: 2 }} numberOfLines={1}>Notes, links and drafts, just for you</Text>
            </View>
          </Pressable>
        )
      }
      ListFooterComponent={
        others.length ? (
          <View>
            <Text style={s.header}>Start a conversation</Text>
            {others.map((p) => (
              <Pressable key={p.id} onPress={() => start(p.id)} style={s.row}>
                <Avatar p={p} size={32} online={online.has(p.id)} />
                <Text style={{ fontSize: 16 }}>{displayName(p)}</Text>
              </Pressable>
            ))}
          </View>
        ) : undefined
      }
    />
  );
}

const makeStyles = (C: Palette) => StyleSheet.create({
  header: { paddingHorizontal: 16, paddingTop: 20, paddingBottom: 4, fontWeight: "700", color: C.muted, fontSize: 13 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
});
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};
