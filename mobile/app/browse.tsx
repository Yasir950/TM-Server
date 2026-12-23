import { useEffect, useState } from "react";
import { FlatList, Pressable, Switch, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { router } from "expo-router";
import { supabase, type Channel } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { Empty, useColors, useField } from "@/components/ui";
import { friendlyError } from "@/lib/errors";
import { Icon, channelIcon } from "@/components/Icon";

const count = (n: number) => `${n} ${n === 1 ? "member" : "members"}`;

type Row = Channel & { channel_members: { count: number }[] };

// Every public channel in the workspace (and private ones the user is in); tapping joins and opens it
export default function Browse() {
  const C = useColors();
  const field = useField();
  const { me, memberships, reload } = useChat();
  const [all, setAll] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  // Archived channels are listed on their own, so they can still be found, read and (by members) unarchived
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState("");
  // The channel being joined: a second tap while it runs would be a second insert
  const [joining, setJoining] = useState<string | null>(null);

  useEffect(() => {
    setAll(null);
    supabase
      .from("channels")
      .select("*, channel_members(count)")
      .neq("kind", "dm")
      .eq("archived", archived)
      .eq("company_id", me.current_company_id)
      .order("name")
      .then(({ data }) => setAll((data as Row[]) ?? []));
  }, [me.current_company_id, archived]);

  async function open(c: Channel) {
    if (joining) return;
    // An archived channel opens read-only; joining it would add nothing but an entry that stays hidden
    if (!memberships[c.id] && !c.archived) {
      setError("");
      setJoining(c.id);
      const { error } = await supabase.from("channel_members").insert({ channel_id: c.id, user_id: me.id });
      if (error) {
        setJoining(null);
        return setError(friendlyError(error));
      }
      await reload();
    }
    router.replace(`/c/${c.id}`);
  }

  const list = (all ?? []).filter((c) => `${c.name} ${c.topic}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <View style={{ flex: 1, backgroundColor: C.bg, padding: 12, gap: 8 }}>
      <TextInput style={field} placeholder="Search channels" value={q} onChangeText={setQ} autoCapitalize="none" />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Switch value={archived} onValueChange={setArchived} />
        <Text style={{ color: C.muted }}>Show archived channels</Text>
      </View>
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      <FlatList
        data={list}
        keyExtractor={(c) => c.id}
        ListEmptyComponent={all ? <Empty icon="hash" text={archived ? "No archived channels found." : "No channels match."} /> : undefined}
        renderItem={({ item: c }) => (
          <Pressable onPress={() => open(c)} disabled={!!joining} style={{ paddingVertical: 12, borderBottomWidth: 1, borderColor: C.line, opacity: joining && joining !== c.id ? 0.5 : 1 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name={channelIcon(c.kind)} size={15} color={C.text} />
              <Text style={{ fontSize: 16, fontWeight: "700" }}>{c.name}</Text>
            </View>
            <Text style={{ color: C.muted, marginTop: 2 }} numberOfLines={1}>
              {joining === c.id ? "Joining… · " : memberships[c.id] ? "✓ Joined · " : c.archived ? "Archived · " : ""}
              {count(c.channel_members[0]?.count ?? 0)}{c.topic ? ` · ${c.topic}` : ""}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}
