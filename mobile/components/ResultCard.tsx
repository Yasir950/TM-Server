import { Pressable, View } from "react-native";
import { Text } from "@/components/Text";
import { router } from "expo-router";
import { displayName, withMentionNames, type Message } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { dayLabel, plainText, timeOf } from "@/lib/format";
import { Avatar, Badge, useColors } from "./ui";

// Opens a message where it lives: thread replies in their thread, everything else in the conversation
export const openMessage = (m: Message) =>
  router.push(m.parent_id && !m.also_in_channel ? `/t/${m.parent_id}?c=${m.channel_id}` : `/c/${m.channel_id}?m=${m.id}`);

export const ago = (iso: string) => (dayLabel(iso) === "Today" ? timeOf(iso) : dayLabel(iso));

// A message in a list (search, saved, threads, activity), with where it was posted
export default function ResultCard({ m, label, count, onPress, names, muted }: { m: Message; label?: string; count?: number; onPress?: () => void; names?: boolean; muted?: boolean }) {
  const C = useColors();
  const { profiles, channels, channelTitle, blocked } = useChat();
  const hidden = blocked.has(m.user_id) && !m.bot_name && !m.deleted_at;
  const ch = channels[m.channel_id];
  const where = ch ? (ch.kind === "dm" ? channelTitle(ch) : `#${ch.name}`) : "a conversation";
  return (
    <Pressable onPress={onPress ?? (() => openMessage(m))} style={({ pressed }) => [{ flexDirection: "row", gap: 10, padding: 14, borderBottomWidth: 1, borderColor: C.line }, pressed && { backgroundColor: C.surface }]}>
      <Avatar p={profiles[m.user_id]} size={36} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: C.muted, fontSize: 12 }} numberOfLines={1}>
          {label ?? (m.parent_id ? "Thread in " : "")}
          {where}{muted ? " (muted)" : ""} · {ago(m.created_at)}
        </Text>
        <Text style={{ fontWeight: "700" }}>{m.bot_name ?? displayName(profiles[m.user_id])}</Text>
        <Text numberOfLines={3} style={{ color: C.text }}>
          {/* A deleted message has an empty body, which read as "Attachment" (seen in Saved) */}
          {m.deleted_at || hidden ? <Text style={{ fontStyle: "italic", color: C.muted }}>{hidden ? "Message from someone you blocked." : "This message was deleted."}</Text> : (names ? withMentionNames(plainText(m.body), profiles) : plainText(m.body)) || "Attachment"}
        </Text>
      </View>
      {!!count && <Badge n={count} />}
    </Pressable>
  );
}
