import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useMemo } from "react";
import { type Palette } from "@/lib/theme";
import { Alert, Image, Linking, Modal, Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { router } from "expo-router";
import * as Clipboard from "expo-clipboard";
import * as WebBrowser from "expo-web-browser";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { supabase, displayName, type Attachment, type Message, type Reaction, webAppUrl } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { toggleSaved, useSavedIds } from "@/lib/saved";
import { friendlyError } from "@/lib/errors";
import { showsPlans } from "@/lib/runtime";
import { nameMentions, resolveMentions, timeOf } from "@/lib/format";
import { useCustomEmoji } from "@/lib/emoji";
import Body from "./Body";
import BlockKit, { Unfurl } from "./BlockKit";
import EmojiPicker from "./EmojiPicker";
import ImageViewer from "./ImageViewer";
import { Avatar, Button, useColors } from "./ui";
import { Icon } from "./Icon";
import { KeyboardArea } from "@/lib/keyboard";

const QUICK = ["👍", "❤️", "😂", "🎉", "👀", "✅"];

type Props = { msg: Message; grouped: boolean; inThread: boolean; reactions: Reaction[]; onReact: (emoji: string) => void };

export const callLength = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
};

function MessageRow({ msg, grouped, inThread, reactions, onReact }: Props) {
  const s = useStyles();
  const C = useColors();
  const { uid, profiles, markUnread, blocked, plan } = useChat();
  // On Free, your own messages can be changed for a short while only (the database refuses it later too)
  const tooLate = () => {
    const mins = plan?.edit_window_minutes;
    if (!mins || Date.now() - Date.parse(msg.created_at) < mins * 60_000) return false;
    Alert.alert("Too late to change this message", `In this workspace, messages can be edited or deleted for ${mins} minutes after sending${showsPlans ? ". Pro has no time limit" : ""}.`);
    return true;
  };
  // A blocked person's message, opened anyway
  const [revealed, setRevealed] = useState(false);
  const saved = useSavedIds()?.has(msg.id);
  const customEmoji = useCustomEmoji();
  const [sheet, setSheet] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [editing, setEditing] = useState(false);
  const mine = msg.user_id === uid && !msg.bot_name;
  // Old rows can hold blocks that aren't the expected shape: never assume an array of objects
  const callLog = Array.isArray(msg.blocks) ? msg.blocks.find((b) => b && typeof b === "object" && b.type === "call") : undefined;
  const firstLink = msg.body.match(/https?:\/\/[^\s<>)]+/)?.[0];
  const openThread = () => router.push(`/t/${msg.id}?c=${msg.channel_id}`);

  const act = (fn: () => void) => () => {
    setSheet(false);
    fn();
  };
  const remove = () =>
    !tooLate() &&
    Alert.alert("Delete message?", "This can't be undone.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => softDelete(msg.id) },
    ]);
  const pin = async () => {
    const { error } = await supabase.rpc("toggle_pin", { p_id: msg.id });
    if (error) Alert.alert(`Couldn't ${msg.pinned_at ? "unpin" : "pin"}`, error.message);
  };
  const link = () => Clipboard.setStringAsync(webAppUrl(`?c=${msg.channel_id}&m=${msg.parent_id && !msg.also_in_channel ? msg.parent_id : msg.id}`));

  // Each person counts once per emoji. Pills stay in the order the emojis were first used: the list's own order moved a
  // pill to the end whenever someone toggled their reaction on it, so the pills jumped around under the finger.
  const groups = (() => {
    const m = new Map<string, { users: string[]; first: string }>();
    for (const r of reactions) {
      const g = m.get(r.emoji) ?? { users: [], first: r.created_at ?? "" };
      if (!g.users.includes(r.user_id)) g.users.push(r.user_id);
      if (r.created_at && (!g.first || r.created_at < g.first)) g.first = r.created_at;
      m.set(r.emoji, g);
    }
    // A reaction not saved yet has no time: it sorts last
    return [...m.entries()].sort(([, a], [, b]) => (a.first || "~").localeCompare(b.first || "~")).map(([emoji, g]) => [emoji, g.users] as const);
  })();

  if (blocked.has(msg.user_id) && !msg.bot_name && !msg.deleted_at && !revealed)
    return (
      <View style={s.row}>
        <View style={{ width: 36 }} />
        <View style={{ flex: 1 }}>
          <Text style={s.deleted}>
            Message from someone you blocked.{" "}
            <Text style={{ color: C.blue, fontWeight: "600" }} onPress={() => setRevealed(true)} accessibilityRole="button">
              Show
            </Text>
          </Text>
          {!inThread && msg.reply_count > 0 && (
            <Pressable onPress={openThread} accessibilityRole="button">
              <Text style={s.replies}>
                {msg.reply_count} {msg.reply_count === 1 ? "reply" : "replies"}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    );

  return (
    <Pressable
      onLongPress={() => !msg.deleted_at && setSheet(true)}
      delayLongPress={300}
      role="article"
      // Holding a message is not possible with a screen reader running: the actions are offered through its actions menu
      accessibilityActions={msg.deleted_at ? undefined : [{ name: "actions", label: "Message actions" }, ...(inThread ? [] : [{ name: "thread", label: "Reply in thread" }])]}
      onAccessibilityAction={(e) => (e.nativeEvent.actionName === "thread" ? openThread() : setSheet(true))}
      style={[s.row, grouped && { paddingTop: 2 }, msg.pinned_at && s.pinned]}
    >
      <Pressable style={{ width: 36 }} disabled={grouped || !!msg.bot_name} onPress={() => router.push(`/member/${msg.user_id}`)} accessibilityRole="button" accessibilityLabel={`${displayName(profiles[msg.user_id])}'s profile`}>
        {!grouped && <Avatar p={profiles[msg.user_id]} />}
      </Pressable>
      <View style={{ flex: 1 }}>
        {msg.pinned_at && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Icon name="pin" size={12} color={C.amberText} />
            <Text style={s.pinLabel}>Pinned</Text>
          </View>
        )}
        {!grouped && (
          <Text style={s.name}>
            {msg.bot_name ?? displayName(profiles[msg.user_id])}
            {msg.bot_name && <Text style={s.app}> APP</Text>} <Text style={s.time}>{timeOf(msg.created_at)}</Text>
          </Text>
        )}
        {msg.deleted_at ? (
          <Text style={s.deleted}>This message was deleted.</Text>
        ) : callLog ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Icon name="phone" size={13} />
            <Text style={s.time}>Meet ended · {callLength(typeof callLog.duration === "number" ? callLog.duration : 0)}</Text>
          </View>
        ) : (
          <>
            {!!msg.body && <Body text={msg.body} />}
            {msg.edited_at && <Text style={s.time}>(edited)</Text>}
            {!!msg.blocks && !!msg.bot_name && <BlockKit blocks={msg.blocks} />}
            {firstLink && <Unfurl url={firstLink} />}
            {msg.attachments?.map((a, i) =>
              a.expired ? (
                <Text key={i} style={s.time}>{a.name} was deleted by the workspace&apos;s file retention.</Text>
              ) : (
                <View key={a.path}>
                  <AttachmentView a={a} />
                  {a.versions?.map((v, j) => (
                    <Text key={v.path} style={[s.time, { color: C.blue, paddingVertical: 4 }]} accessibilityRole="button" onPress={() => openFile(v.path, v.name)}>
                      Version {a.versions!.length - j}: {v.name}
                    </Text>
                  ))}
                </View>
              ),
            )}
          </>
        )}
        {!!reactions.length && !msg.deleted_at && (
          <View style={s.chips}>
            {groups.map(([e, users]) => (
              <Pressable
                key={e}
                onPress={() => onReact(e)}
                accessibilityRole="button"
                accessibilityLabel={`${e} ${users.length} ${users.length === 1 ? "reaction" : "reactions"}${users.includes(uid) ? ", including yours. Double tap to remove" : ". Double tap to add yours"}`}
                style={[s.chip, users.includes(uid) && s.chipMine]}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  {/^:.+:$/.test(e) && customEmoji[e.slice(1, -1)] ? <Image source={{ uri: customEmoji[e.slice(1, -1)] }} style={{ width: 16, height: 16 }} /> : <Text>{e}</Text>}
                  <Text>{users.length}</Text>
                </View>
              </Pressable>
            ))}
          </View>
        )}
        {!inThread && msg.reply_count > 0 && (
          <Pressable onPress={openThread} accessibilityRole="button" accessibilityLabel={`${msg.reply_count} ${msg.reply_count === 1 ? "reply" : "replies"}. Open thread`}>
            <Text style={s.replies}>
              {msg.reply_count} {msg.reply_count === 1 ? "reply" : "replies"}
            </Text>
          </Pressable>
        )}
      </View>

      <Modal visible={sheet} transparent animationType="slide" onRequestClose={() => setSheet(false)}>
        <Pressable style={s.backdrop} onPress={() => setSheet(false)} />
        <View style={s.sheet}>
          <View style={s.quick}>
            {QUICK.map((e) => (
              <Pressable key={e} onPress={act(() => onReact(e))} style={s.quickBtn} accessibilityRole="button" accessibilityLabel={`React with ${e}`}>
                <Text style={{ fontSize: 26 }}>{e}</Text>
              </Pressable>
            ))}
            <Pressable onPress={act(() => setEmoji(true))} style={s.quickBtn} accessibilityRole="button" accessibilityLabel="More reactions">
              <Icon name="plus" size={22} color={C.text} />
            </Pressable>
          </View>
          {!inThread && <Item text="Reply in thread" onPress={act(openThread)} />}
          <Item text="Copy text" onPress={act(() => Clipboard.setStringAsync(msg.body))} />
          <Item text="Copy link" onPress={act(link)} />
          <Item text={saved ? "Remove from saved" : "Save for later"} onPress={act(() => toggleSaved(msg.id))} />
          <Item text={msg.pinned_at ? "Unpin from conversation" : "Pin to conversation"} onPress={act(pin)} />
          {!callLog && <Item text="Create task" onPress={act(() => router.push(`/new-task?m=${msg.id}`))} />}
          {!inThread && <Item text="Mark unread" onPress={act(() => markUnread(msg))} />}
          {!mine && !msg.bot_name && <Item text="Report message" danger onPress={act(() => router.push(`/report?m=${msg.id}`))} />}
          {mine && <Item text="Edit message" onPress={act(() => !tooLate() && setEditing(true))} />}
          {mine && <Item text="Delete message" danger onPress={act(remove)} />}
        </View>
      </Modal>
      <EmojiPicker visible={emoji} onClose={() => setEmoji(false)} onPick={onReact} />
      {editing && <EditMessage msg={msg} onClose={() => setEditing(false)} />}
    </Pressable>
  );
}

export default memo(MessageRow);

// The files go with the message (the database also removes them when a message is deleted)
async function softDelete(id: string) {
  const { error } = await supabase.from("messages").update({ deleted_at: new Date().toISOString(), body: "", attachments: [] }).eq("id", id);
  if (error) Alert.alert("Couldn't delete this message", friendlyError(error));
  return !error;
}

const Item = ({ text, onPress, danger }: { text: string; onPress: () => void; danger?: boolean }) => {
  const s = useStyles();
  const C = useColors();
  return (
  <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [s.item, pressed && { backgroundColor: C.surface }]}>
    <Text style={{ fontSize: 16, color: danger ? C.red : C.text }}>{text}</Text>
  </Pressable>
);
};

function EditMessage({ msg, onClose }: { msg: Message; onClose: () => void }) {
  const s = useStyles();
  const C = useColors();
  const { profiles } = useChat();
  const [text, setText] = useState(() => nameMentions(msg.body, Object.values(profiles)));
  const hasFiles = (msg.attachments?.length ?? 0) > 0;
  const save = async () => {
    const { body } = resolveMentions(text.trim(), Object.values(profiles));
    // Saving an emptied message used to do nothing at all. One with files keeps them and loses its text; one without
    // is offered deletion instead.
    if (!body && !hasFiles) {
      Alert.alert("Delete this message?", "This message is empty now. Delete it instead? This can't be undone.", [
        { text: "Keep editing", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: async () => (await softDelete(msg.id)) && onClose() },
      ]);
      return;
    }
    if (body !== msg.body) {
      const { error } = await supabase.from("messages").update({ body, edited_at: new Date().toISOString() }).eq("id", msg.id);
      if (error) return Alert.alert("Couldn't save the edit", friendlyError(error));
    }
    onClose();
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      {/* A Modal is its own window: keep the dialog centred in the space above the keyboard */}
      <KeyboardArea style={s.center}>
        <View style={s.dialog}>
          <Text style={{ fontWeight: "800", fontSize: 17 }}>Edit message</Text>
          <TextInput style={s.input} multiline autoFocus value={text} onChangeText={setText} />
          <Button title="Save" onPress={save} />
          <Pressable onPress={onClose}>
            <Text style={{ textAlign: "center", color: C.muted, padding: 6 }}>Cancel</Text>
          </Pressable>
        </View>
      </KeyboardArea>
    </Modal>
  );
}

// PDFs, documents, videos and other files open in the in-app browser, over the conversation, with a link signed at the
// tap. iOS previews PDF and Office files there; Android shows PDFs, and downloads what the browser can't display.
async function openFile(path: string, name: string) {
  const { data, error } = await supabase.storage.from("attachments").createSignedUrl(path, 3600);
  if (error) return Alert.alert(`Couldn't open ${name}`, friendlyError(error));
  // createTask: false keeps it in this app on Android, so Back returns to the conversation
  await WebBrowser.openBrowserAsync(data.signedUrl, { createTask: false, presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() =>
    // A phone with no browser that can open inside an app
    Linking.openURL(data.signedUrl).catch(() => Alert.alert(`Couldn't open ${name}`)),
  );
}

// Images show inline and open over the conversation, voice clips play inline, other files open with openFile. All go
// through a short-lived signed URL (private bucket).
function AttachmentView({ a }: { a: Attachment }) {
  const s = useStyles();
  const C = useColors();
  const [url, setUrl] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const signedAt = useRef(0);
  const image = a.type.startsWith("image/");
  const sign = useCallback(() => {
    signedAt.current = Date.now();
    supabase.storage.from("attachments").createSignedUrl(a.path, 3600).then(({ data }) => setUrl(data?.signedUrl ?? null));
  }, [a.path]);
  useEffect(sign, [sign]);
  // The link lasts an hour: an image that fails after that gets a new one. One that fails sooner is not an expired link.
  const resign = () => {
    if (Date.now() - signedAt.current > 55 * 60_000) sign();
  };
  if (image && url)
    return (
      <>
        <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`Open image ${a.name}`}>
          <Image source={{ uri: url }} style={s.image} resizeMode="cover" onError={resign} />
        </Pressable>
        {open && <ImageViewer key={url} url={url} path={a.path} name={a.name} onError={resign} onClose={close} />}
      </>
    );
  if (a.type.startsWith("audio/") && url) return <AudioClip url={url} a={a} />;
  return (
    <Pressable onPress={() => openFile(a.path, a.name)} accessibilityRole="button" accessibilityLabel={`Open ${a.name}`} style={[s.file, { flexDirection: "row", alignItems: "center", gap: 6 }]}>
      <Icon name={a.type.startsWith("video/") ? "film" : "paperclip"} size={15} color={C.blue} />
      <Text style={{ color: C.blue, flexShrink: 1 }} numberOfLines={1}>
        {a.name}
      </Text>
    </Pressable>
  );
}

// Voice clips play inline
function AudioClip({ url, a }: { url: string; a: Attachment & { duration?: number } }) {
  const s = useStyles();
  const C = useColors();
  const player = useAudioPlayer(url);
  const st = useAudioPlayerStatus(player);
  const total = st.duration || a.duration || 0;
  const toggle = () => {
    if (st.playing) return player.pause();
    if (total && st.currentTime >= total - 0.1) player.seekTo(0);
    player.play();
  };
  return (
    <Pressable onPress={toggle} style={[s.file, { flexDirection: "row", alignItems: "center", gap: 10, alignSelf: "flex-start" }]}>
      <Icon name={st.playing ? "pause" : "play"} size={18} color={C.text} />
      <Icon name="mic" size={14} />
      <Text style={{ color: C.text }}>{clockOf(st.playing || st.currentTime ? st.currentTime : total)}</Text>
    </Pressable>
  );
}

const clockOf = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

const makeStyles = (C: Palette) => StyleSheet.create({
  row: { flexDirection: "row", gap: 10, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 2 },
  pinned: { backgroundColor: C.amberBg },
  pinLabel: { fontSize: 12, color: C.amberText, fontWeight: "600" },
  name: { fontWeight: "800", color: C.text, fontSize: 15 },
  app: { fontSize: 10, color: C.muted, fontWeight: "700" },
  time: { fontWeight: "400", color: C.muted, fontSize: 12 },
  deleted: { fontStyle: "italic", color: C.muted },
  replies: { color: C.blue, fontWeight: "700", marginTop: 4 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 },
  chip: { borderWidth: 1, borderColor: C.line, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: C.surface },
  chipMine: { borderColor: C.blue, backgroundColor: C.blueLight },
  image: { width: 220, height: 160, borderRadius: 8, marginTop: 4, backgroundColor: C.surface },
  file: { marginTop: 4, padding: 8, borderWidth: 1, borderColor: C.line, borderRadius: 8 },
  backdrop: { flex: 1, backgroundColor: C.scrim },
  sheet: { backgroundColor: C.bg, borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingBottom: 30 },
  quick: { flexDirection: "row", justifyContent: "space-around", padding: 12, borderBottomWidth: 1, borderColor: C.line },
  quickBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.surface, alignItems: "center", justifyContent: "center" },
  item: { paddingHorizontal: 20, paddingVertical: 14 },
  center: { flex: 1, justifyContent: "center", padding: 20, backgroundColor: C.scrim },
  dialog: { backgroundColor: C.bg, borderRadius: 12, padding: 16, gap: 12 },
  input: { borderWidth: 1, borderColor: C.lineStrong, borderRadius: 8, padding: 10, fontSize: 15, minHeight: 80, maxHeight: 200, textAlignVertical: "top" },
});
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};
