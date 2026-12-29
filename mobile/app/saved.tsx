import { useEffect, useState } from "react";
import { FlatList, View } from "react-native";
import { Text } from "@/components/Text";
import { supabase, type Message } from "@/lib/supabase";
import { toggleSaved, useSavedIds } from "@/lib/saved";
import { useChat } from "@/lib/store";
import ResultCard from "@/components/ResultCard";
import { Empty, TapText, useColors } from "@/components/ui";
import { Icon } from "@/components/Icon";

export default function Saved() {
  const C = useColors();
  const { me } = useChat();
  const savedIds = useSavedIds();
  // message is null when it can no longer be read (left a private channel, past the plan's history window)
  const [items, setItems] = useState<{ message_id: string; message: Message | null }[] | null>(null);
  useEffect(() => {
    supabase
      .from("saved_items")
      .select("message_id, created_at, messages(*, channels(company_id, name))")
      .order("created_at", { ascending: false })
      .then(({ data }) =>
        setItems(
          ((data ?? []) as unknown as { message_id: string; messages: (Message & { channels: { company_id: string | null } | null }) | null }[])
            // Only the current workspace. One that can't be read has no workspace to go by, so it stays, to be removed
            .filter((r) => !r.messages || r.messages.channels?.company_id === me.current_company_id)
            .map((r) => ({ message_id: r.message_id, message: r.messages })),
        ),
      );
  }, [me.current_company_id]);
  // Unsaving from a message's menu removes it here right away
  const shown = items?.filter((r) => savedIds?.has(r.message_id) ?? true);
  return (
    <FlatList
      style={{ backgroundColor: C.bg }}
      data={shown ?? []}
      keyExtractor={(r) => r.message_id}
      ListEmptyComponent={shown ? <Empty icon="bookmark" text="Nothing saved yet. Long-press a message → Save for later." /> : undefined}
      renderItem={({ item: { message_id, message: m } }) =>
        // A deleted message has no row to open, so it shows a placeholder with its own Remove (it used to be stuck here)
        m && (!m.deleted_at || m.reply_count > 0) ? (
          <ResultCard m={m} />
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 14, borderBottomWidth: 1, borderColor: C.line }}>
            <Icon name="bookmark" size={20} color={C.muted} />
            <Text style={{ flex: 1, color: C.muted, fontStyle: "italic" }}>{m ? "This message was deleted." : "This message is no longer available."}</Text>
            <TapText onPress={() => toggleSaved(message_id)} label="Remove from saved" style={{ color: C.blue }}>
              Remove
            </TapText>
          </View>
        )
      }
    />
  );
}
