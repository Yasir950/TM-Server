import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { Stack, router, useLocalSearchParams } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { supabase, displayName, fmtBytes, can, isAdmin, isGeneral, WEB_URL, type Membership, type Message } from "@/lib/supabase";
import { friendlyError } from "@/lib/errors";
import { useChat } from "@/lib/store";
import { onResync } from "@/lib/resync";
import { slug, timeOf } from "@/lib/format";
import PeoplePicker from "@/components/PeoplePicker";
import { SavingInput } from "@/components/TaskDetails";
import { Avatar, Button, Empty, GhostButton, Label, Segmented, useColors, useField } from "@/components/ui";
import { ChannelTitle } from "@/components/Icon";

type Tab = "about" | "members" | "pinned" | "files" | "integrations";
type Webhook = { id: string; name: string; token: string; created_by: string };

// Port of ChannelDetails (src/components/chat/Modals.tsx)
export default function Details() {
  const C = useColors();
  const field = useField();
  // add=1 (the channel header's Add people button) opens straight on the people picker
  const { id, add } = useLocalSearchParams<{ id: string; add?: string }>();
  const { me, uid, company, channels, memberships, profiles, online, reload, updateMembership, closeDm, channelTitle, superAdmin } = useChat();
  const channel = channels[id];
  const [tab, setTab] = useState<Tab>(add ? "members" : "about");
  const [members, setMembers] = useState<string[]>([]);
  // Only what this person is editing is held here (null: show the live value). Each field saves on its own, so a stale
  // copy of the other field can never be written back over someone else's change.
  const [nameEdit, setName] = useState<string | null>(null);
  const [topicEdit, setTopic] = useState<string | null>(null);
  const name = nameEdit ?? channel?.name ?? "";
  const topic = topicEdit ?? channel?.topic ?? "";
  const [adding, setAdding] = useState<string[] | null>(add ? [] : null);
  const [error, setError] = useState("");
  const [newName, setNewName] = useState("");

  // Refetched when anyone joins or leaves, so the list doesn't go stale while the details stay open.
  // DELETE can't be filtered by channel (the old row only carries its key), so every removal triggers a refetch.
  useEffect(() => {
    const load = () =>
      supabase
        .from("channel_members")
        .select("user_id")
        .eq("channel_id", id)
        .then(({ data, error }) => !error && setMembers((data ?? []).map((r) => r.user_id)));
    load();
    const ch = supabase
      .channel(`details-members:${id}:${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "channel_members", filter: `channel_id=eq.${id}` }, load)
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "channel_members" }, load)
      .subscribe();
    const off = onResync(load);
    return () => {
      off();
      supabase.removeChannel(ch);
    };
  }, [id]);

  if (!channel) return null;
  const mem = memberships[id];
  const isDM = channel.kind === "dm";
  const general = isGeneral(channel);
  // Database errors about a channel's name, in words
  const nameError = (e: { message: string; code?: string }) =>
    e.message.includes("channels_name_key")
      ? "That name is already taken."
      : e.message.includes("channels_name_not_blank") || e.message.includes("channel name is required")
        ? "Give the channel a name."
        : e.message.includes("channel name is too long")
          ? "Channel names can be at most 80 characters."
          : friendlyError(e);

  async function saveField(which: "name" | "topic") {
    setError("");
    const patch: Record<string, string> = {};
    if (which === "topic") {
      if (topicEdit === null) return;
      if (topicEdit !== channel.topic) patch.topic = topicEdit;
    } else {
      if (nameEdit === null || isDM || general) return;
      const next = slug(nameEdit).slice(0, 80);
      if (!next) {
        setName(null);
        return setError("Channel names can't be empty.");
      }
      if (next !== channel.name) patch.name = next;
    }
    if (!Object.keys(patch).length) return which === "topic" ? setTopic(null) : setName(null);
    const { error } = await supabase.from("channels").update(patch).eq("id", id);
    if (error) return setError(nameError(error));
    if (which === "topic") setTopic(null);
    else setName(null);
  }
  async function addPeople() {
    if (adding?.length) {
      const { error } = await supabase.from("channel_members").insert(adding.map((user_id) => ({ channel_id: id, user_id })));
      if (error) return Alert.alert("Couldn't add", friendlyError(error));
      setMembers([...members, ...adding]);
    }
    setAdding(null);
  }
  const leave = () =>
    Alert.alert(`Leave #${channel.name}?`, undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Leave",
        style: "destructive",
        onPress: async () => {
          const { error } = await supabase.from("channel_members").delete().match({ channel_id: id, user_id: uid });
          if (error) return setError(friendlyError(error));
          await reload();
          router.dismissAll();
        },
      },
    ]);
  // As the server has it: only while in the channel, and not as a guest
  const isCreator = !!mem && channel.created_by === uid && me.role === "member";
  // The channel's creator, unless the owner turned that off, and the owner and admins. The owner can only be
  // removed from public channels, if they allowed it (remove_channel_member() checks all of it too).
  const manages = isAdmin(me) || (isCreator && can(me, company, "remove_from_channels"));
  const canRemove = (m: string) => !isDM && !general && manages && m !== uid && (profiles[m]?.role !== "owner" || (channel.kind === "public" && can(me, company, "remove_owner")));
  const removePerson = (m: string) =>
    Alert.alert(
      `Remove ${displayName(profiles[m])} from #${channel.name}?`,
      channel.kind === "private" ? "They'll lose access to it and its history until a member adds them back." : "The channel is public, so they can join it again.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: async () => {
            const { error } = await supabase.rpc("remove_channel_member", { p_channel: id, p_user: m });
            if (error) return Alert.alert("Couldn't remove", friendlyError(error));
            setMembers((ms) => ms.filter((x) => x !== m));
          },
        },
      ],
    );
  const archive = () =>
    Alert.alert(channel.archived ? `Unarchive #${channel.name}?` : `Archive #${channel.name}?`, channel.archived ? undefined : "Its history stays readable but nobody can post.", [
      { text: "Cancel", style: "cancel" },
      {
        text: channel.archived ? "Unarchive" : "Archive",
        onPress: async () => {
          setError("");
          const { error } = await supabase.from("channels").update({ archived: !channel.archived }).eq("id", id);
          if (error) return setError(friendlyError(error));
          await reload();
        },
      },
    ]);
  // The channel's creator, and the owner and admins (delete_channel() checks too)
  const remove = () =>
    Alert.alert(`Delete #${channel.name}?`, "This permanently deletes the channel for everyone, with every message and file in it. This can't be undone. Archive it instead to keep the history.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          setError("");
          const { error } = await supabase.rpc("delete_channel", { p_id: id });
          if (error) return setError(friendlyError(error));
          router.dismissAll();
          await reload();
        },
      },
    ]);
  // One way only: making a private channel public would open its history to the whole company
  const makePrivate = () =>
    Alert.alert(`Make #${channel.name} private?`, "Only its current members will see it and its history, and new people have to be added by a member. You can't make it public again.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Make private",
        onPress: async () => {
          setError("");
          const { error } = await supabase.from("channels").update({ kind: "private" }).eq("id", id);
          if (error) return setError(friendlyError(error));
          await reload();
        },
      },
    ]);
  async function convert() {
    if (!slug(newName)) return;
    const { error } = await supabase.rpc("convert_dm_to_channel", { p_id: id, p_name: slug(newName) });
    if (error) return setError(nameError(error));
    setNewName("");
    await reload();
  }

  const tabs: [Tab, string][] = [
    ["about", "About"],
    ["members", `Members ${members.length || ""}`],
    ["pinned", "Pinned"],
    ["files", "Files"],
  ];
  if (!isDM && superAdmin) tabs.push(["integrations", "Hooks"]);

  if (adding)
    return (
      <View style={{ flex: 1, backgroundColor: C.bg, padding: 12, gap: 10 }}>
        <Stack.Screen options={{ title: "Add people" }} />
        <PeoplePicker exclude={members} picked={adding} setPicked={setAdding} />
        <Button title="Add" disabled={!adding.length} onPress={addPeople} />
        <GhostButton title="Cancel" onPress={() => setAdding(null)} />
      </View>
    );

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <Stack.Screen
        options={{
          title: isDM ? channelTitle(channel) : (channel.name ?? ""),
          headerTitle: ({ tintColor }) => <ChannelTitle kind={channel.kind} text={isDM ? channelTitle(channel) : (channel.name ?? "")} color={typeof tintColor === "string" ? tintColor : "#fff"} />,
        }}
      />
      <Segmented tabs={tabs} value={tab} onChange={setTab} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 0, gap: 16 }} keyboardShouldPersistTaps="handled">
        {tab === "about" && (
          <>
            {!isDM && (
              <View>
                <Label>Channel name</Label>
                <SavingInput style={field} value={name} onChangeText={setName} onBlur={() => saveField("name")} editable={!general && !!mem} autoCapitalize="none" />
                {general && <Text style={{ color: C.muted, fontSize: 12, marginTop: 4 }}>#general is the channel everyone is in. It can't be renamed, archived, deleted or left.</Text>}
              </View>
            )}
            {!isDM && (
              <View>
                <Label>Topic</Label>
                <SavingInput style={field} value={topic} onChangeText={setTopic} onBlur={() => saveField("topic")} placeholder="Add a topic" />
              </View>
            )}
            <View>
              <Label>Notifications</Label>
              <Segmented
                tabs={[
                  ["default", "Default"],
                  ["all", "All"],
                  ["mentions", "Mentions"],
                  ["nothing", "Off"],
                ]}
                value={mem?.notify ?? "default"}
                onChange={(n: Membership["notify"]) => updateMembership(id, { notify: n })}
              />
              <Text style={{ color: C.muted, fontSize: 12 }}>Default: every message in DMs, only mentions in channels.</Text>
            </View>
            {!!error && <Text style={{ color: C.red }}>{error}</Text>}
            {!isDM && <GhostButton icon="file-text" title="Canvas" onPress={() => router.push(`/canvas/${id}`)} />}
            <GhostButton icon="calendar" title="Schedule a meeting" onPress={() => router.push(`/schedule?c=${id}`)} />
            {mem && <GhostButton icon="star" title={mem.starred ? "Unstar" : "Star"} onPress={() => updateMembership(id, { starred: !mem.starred })} />}
            {mem && <GhostButton icon={mem.muted ? "bell" : "bell-off"} title={mem.muted ? "Unmute" : "Mute"} onPress={() => updateMembership(id, { muted: !mem.muted })} />}
            {isDM && members.length > 2 && (
              <View style={{ gap: 8 }}>
                <Label>Convert to private channel</Label>
                <TextInput style={field} placeholder="New channel name" autoCapitalize="none" value={newName} onChangeText={setNewName} />
                <GhostButton title="Convert" onPress={convert} />
              </View>
            )}
            {isDM && mem && <GhostButton icon="x" title="Close conversation" onPress={() => { closeDm(id); router.dismissAll(); }} />}
            {channel.kind === "public" && !general && mem && <GhostButton icon="lock" title="Make private" onPress={makePrivate} />}
            {!isDM && !general && <GhostButton icon="archive" title={channel.archived ? "Unarchive" : "Archive"} onPress={archive} />}
            {!isDM && !general && mem && <GhostButton title="Leave channel" danger onPress={leave} />}
            {!isDM && !general && (isAdmin(me) || isCreator) && <GhostButton icon="trash-2" title="Delete channel" danger onPress={remove} />}
          </>
        )}
        {tab === "members" && (
          <>
            {channel.kind !== "dm" && (
              <Pressable onPress={() => setAdding([])}>
                <Text style={{ color: C.blue, fontWeight: "700" }}>+ Add people</Text>
              </Pressable>
            )}
            {!members.length && <Text style={{ color: C.muted }}>No members to show.</Text>}
            {members.map((m) => (
              <Pressable key={m} onPress={() => router.push(`/member/${m}`)} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <Avatar p={profiles[m]} size={32} online={online.has(m)} />
                <Text style={{ fontSize: 16, flex: 1 }}>
                  {displayName(profiles[m])}
                  {m === uid && <Text style={{ color: C.muted }}> (you)</Text>}
                </Text>
                {canRemove(m) && (
                  <Pressable onPress={() => removePerson(m)} hitSlop={{ top: 10, bottom: 10, left: 12, right: 12 }} accessibilityRole="button" accessibilityLabel={`Remove ${displayName(profiles[m])} from channel`}>
                    <Text style={{ color: C.red, fontWeight: "600" }}>Remove</Text>
                  </Pressable>
                )}
              </Pressable>
            ))}
          </>
        )}
        {tab === "pinned" && <Pinned channelId={id} />}
        {tab === "files" && <Files channelId={id} />}
        {tab === "integrations" && superAdmin && <Webhooks channelId={id} />}
      </ScrollView>
    </View>
  );
}

function Pinned({ channelId }: { channelId: string }) {
  const C = useColors();
  const { profiles } = useChat();
  const [pins, setPins] = useState<Message[] | null>(null);
  useEffect(() => {
    supabase
      .from("messages")
      .select("*")
      .eq("channel_id", channelId)
      .not("pinned_at", "is", null)
      .is("deleted_at", null)
      .order("pinned_at", { ascending: false })
      .then(({ data }) => setPins((data as Message[]) ?? []));
  }, [channelId]);
  if (pins && !pins.length) return <Empty icon="pin" text="No pinned messages yet. Long-press a message → Pin." />;
  return (
    <>
      {pins?.map((m) => (
        <Pressable key={m.id} onPress={() => router.push(`/c/${channelId}?m=${m.id}`)} style={{ backgroundColor: C.surface, borderRadius: 10, padding: 12 }}>
          <Text style={{ color: C.muted, fontSize: 12 }}>
            {m.bot_name ?? displayName(profiles[m.user_id])} · {timeOf(m.created_at)}
          </Text>
          <Text numberOfLines={3} style={m.deleted_at ? { fontStyle: "italic", color: C.muted } : undefined}>{m.deleted_at ? "This message was deleted." : m.body || "Attachment"}</Text>
        </Pressable>
      ))}
    </>
  );
}

function Files({ channelId }: { channelId: string }) {
  const C = useColors();
  const { profiles } = useChat();
  const [msgs, setMsgs] = useState<Message[] | null>(null);
  useEffect(() => {
    supabase
      .from("messages")
      .select("*")
      .eq("channel_id", channelId)
      .neq("attachments", "[]")
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(100)
      .then(({ data }) => setMsgs((data as Message[]) ?? []));
  }, [channelId]);
  const files = (msgs ?? []).flatMap((m) => m.attachments.map((a) => ({ a, m })));
  if (msgs && !files.length) return <Empty icon="folder" text="No files shared here yet." />;
  return (
    <>
      {files.map(({ a, m }) => (
        <Pressable key={a.path} onPress={() => router.push(`/c/${channelId}?m=${m.id}`)} style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
          <View style={{ width: 40, height: 40, borderRadius: 8, backgroundColor: C.blueLight, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ fontSize: 10, fontWeight: "800", color: C.blue }}>{a.name.split(".").pop()?.slice(0, 4).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ fontWeight: "600" }}>
              {a.name}
            </Text>
            <Text style={{ color: C.muted, fontSize: 12 }}>
              {a.size ? fmtBytes(a.size) : ""} · {displayName(profiles[m.user_id])}
            </Text>
          </View>
        </Pressable>
      ))}
    </>
  );
}

// Incoming webhooks: anything that POSTs to the URL posts into the channel
function Webhooks({ channelId }: { channelId: string }) {
  const C = useColors();
  const field = useField();
  const { profiles } = useChat();
  const [hooks, setHooks] = useState<Webhook[]>([]);
  const [name, setName] = useState("");
  const url = (h: Webhook) => `${WEB_URL}/api/webhooks/${h.token}`;

  useEffect(() => {
    supabase
      .from("channel_webhooks")
      .select("*")
      .eq("channel_id", channelId)
      .order("created_at")
      .then(({ data }) => setHooks((data as Webhook[]) ?? []));
  }, [channelId]);

  async function add() {
    const { data, error } = await supabase.from("channel_webhooks").insert({ channel_id: channelId, name: name.trim() }).select().single();
    if (error) return Alert.alert("Couldn't add webhook", error.message);
    setHooks([...hooks, data as Webhook]);
    setName("");
  }
  const remove = (h: Webhook) =>
    Alert.alert("Delete this webhook?", "Anything using its URL will stop posting.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          await supabase.from("channel_webhooks").delete().eq("id", h.id);
          setHooks(hooks.filter((x) => x.id !== h.id));
        },
      },
    ]);

  return (
    <>
      <Text style={{ color: C.muted }}>POST JSON like {'{"text": "Hello"}'} to a webhook URL to post here.</Text>
      {hooks.map((h) => (
        <View key={h.id} style={{ borderWidth: 1, borderColor: C.line, borderRadius: 10, padding: 12, gap: 6 }}>
          <Text style={{ fontWeight: "700" }}>{h.name}</Text>
          <Text style={{ color: C.muted, fontSize: 12 }} numberOfLines={1}>
            {url(h)} · by {displayName(profiles[h.created_by])}
          </Text>
          <View style={{ flexDirection: "row", gap: 16 }}>
            <Text style={{ color: C.blue, fontWeight: "600" }} onPress={() => Clipboard.setStringAsync(url(h))}>
              Copy URL
            </Text>
            <Text style={{ color: C.red, fontWeight: "600" }} onPress={() => remove(h)}>
              Delete
            </Text>
          </View>
        </View>
      ))}
      <TextInput style={field} placeholder="Webhook name, e.g. GitHub" value={name} onChangeText={setName} />
      <Button title="Add webhook" disabled={!name.trim()} onPress={add} />
    </>
  );
}
