import { Alert, Pressable, StyleSheet, View } from "react-native";
import { useMemo } from "react";
import { type Palette } from "@/lib/theme";
import { Text } from "@/components/Text";
import { router } from "expo-router";
import { useChat } from "@/lib/store";
import { plainText, timeOf } from "@/lib/format";
import { useDraftChannels } from "@/lib/drafts";
import { displayName, withMentionNames, type Channel } from "@/lib/supabase";
import { Avatar, Badge, useColors } from "./ui";
import { Icon, channelIcon } from "./Icon";

// One channel or DM in a list: bold when unread, mention count badge, last message preview
export default function ConversationRow({ c, preview }: { c: Channel; preview?: boolean }) {
  const s = useStyles();
  const C = useColors();
  const { uid, unread, memberships, previews, profiles, dmMembers, online, channelTitle, closeDm } = useChat();
  const hasDraft = useDraftChannels(uid).has(c.id);
  const u = unread[c.id];
  const muted = memberships[c.id]?.muted;
  const bold = !!u?.unread && !muted;
  const p = previews[c.id];
  const other = c.kind === "dm" ? ((dmMembers[c.id] ?? []).find((id) => id !== uid) ?? uid) : null;
  // Your own DM stays pinned in the DM list, so it can't be closed
  const self = c.kind === "dm" && dmMembers[c.id]?.length === 1;
  const closable = c.kind === "dm" && !self && !!memberships[c.id];
  return (
    <Pressable
      onPress={() => router.push(`/c/${c.id}`)}
      // A DM can be closed from the list (it comes back with the next message)
      onLongPress={closable ? () => Alert.alert(channelTitle(c), undefined, [{ text: "Close conversation", onPress: () => closeDm(c.id) }, { text: "Cancel", style: "cancel" }]) : undefined}
      accessibilityActions={closable ? [{ name: "longpress", label: "Close conversation" }] : undefined}
      onAccessibilityAction={(e) => e.nativeEvent.actionName === "longpress" && closeDm(c.id)}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: C.surface }]}>
      {other ? (
        <Avatar p={profiles[other]} size={preview ? 40 : 24} online={online.has(other)} />
      ) : (
        <View style={s.hash}>
          <Icon name={channelIcon(c.kind)} size={16} />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Text style={[s.title, bold && s.bold, muted && { color: C.faint }]} numberOfLines={1}>
          {channelTitle(c)}
        </Text>
        {preview && p && (
          <Text style={s.preview} numberOfLines={1}>
            {self && !p.bot_name ? "" : `${p.bot_name ?? (p.user_id === uid ? "You" : displayName(profiles[p.user_id]))}: `}
            {withMentionNames(plainText(p.body), profiles) || "Sent an attachment"}
          </Text>
        )}
        {preview && !p && self && (
          <Text style={s.preview} numberOfLines={1}>
            Notes, links and drafts, just for you
          </Text>
        )}
      </View>
      {hasDraft && (
        <View accessible accessibilityLabel="Unsent draft">
          <Icon name="edit-2" size={13} color={C.muted} />
        </View>
      )}
      {preview && p && <Text style={s.time}>{timeOf(p.created_at)}</Text>}
      <Badge n={muted ? 0 : (c.kind === "dm" ? u?.unread : u?.mentions) ?? 0} />
    </Pressable>
  );
}

const makeStyles = (C: Palette) => StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  hash: { width: 24, alignItems: "center" },
  title: { fontSize: 16, color: C.text },
  bold: { fontWeight: "800" },
  preview: { color: C.muted, fontSize: 14, marginTop: 2 },
  time: { color: C.muted, fontSize: 12 },
});
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};
