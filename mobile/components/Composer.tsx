import { useEffect, useRef, useState } from "react";
import { useMemo } from "react";
import { type Palette } from "@/lib/theme";
import { ActionSheetIOS, Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import { randomUUID } from "expo-crypto";
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from "expo-audio";
import { showsPlans } from "@/lib/runtime";
import { supabase, displayName, fmtBytes, type Attachment, type Message } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { mentionText, resolveMentions } from "@/lib/format";
import { CHANNEL_ONLY, COMMANDS, runCommand } from "@/lib/commands";
import { draftKey as draftKeyFor, writeDraft } from "@/lib/drafts";
import { friendlyError } from "@/lib/errors";
import { Avatar, Button, useColors } from "./ui";
import WhenPicker from "./WhenPicker";
import { Icon } from "./Icon";

type Pending = { uri: string; name: string; type: string; size: number; duration?: number };
type Props = { channelId: string; parentId: string | null; onSent: (m: Message) => void; onTyping: () => void };

// A camera clip's size depends on the phone's encoder, which Expo's picker can't tune on Android (iOS can pick a low
// quality). This is a conservative guess at bits per second, used only to cap how long a clip may record so a full-length
// clip has a fair chance of fitting the plan's file limit; the real size is checked when it is attached.
const CLIP_BPS = Platform.OS === "ios" ? 1_500_000 : 4_000_000;
const MAX_CLIP_SECONDS = 300;
const clipSeconds = (maxBytes?: number | null) => (maxBytes ? Math.max(10, Math.min(MAX_CLIP_SECONDS, Math.floor((maxBytes * 8 * 0.85) / CLIP_BPS))) : MAX_CLIP_SECONDS);

// What went wrong, in words: our own messages are already plain; network and database errors are translated
const problem = (e: unknown) => (e instanceof Error && e.constructor === Error ? e.message : friendlyError(e as { message?: string }));

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

export default function Composer({ channelId, parentId, onSent, onTyping }: Props) {
  const s = useStyles();
  const C = useColors();
  const { me, profiles, channels, channelTitle, reload, plan } = useChat();
  const c = channels[channelId];
  // Scoped to the person, as on the web: a shared device showed one person's draft to the next. Drafts saved under the
  // old unscoped key are left unread.
  const draftKey = draftKeyFor(me.id, channelId, parentId);
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [commandsHiddenFor, setCommandsHiddenFor] = useState<string | null>(null);
  const [files, setFiles] = useState<Pending[]>([]);
  const [alsoSend, setAlsoSend] = useState(false);
  const [sending, setSending] = useState(false);
  const [attachSheet, setAttachSheet] = useState(false);
  const [sendAt, setSendAt] = useState<Date | null>(null);
  const [notice, setNotice] = useState("");
  // Why a file couldn't be attached; cleared when the attachments change
  const [error, setError] = useState("");
  // The stored draft has been read, so the box being empty no longer means "nothing saved"
  const [draftReady, setDraftReady] = useState(false);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const rec = useAudioRecorderState(recorder, 200);
  // Drafts survive leaving the conversation, like the web app's
  useEffect(() => {
    setDraftReady(false);
    AsyncStorage.getItem(draftKey).then(
      (d) => {
        if (d) setText(d);
        setDraftReady(true);
      },
      () => setDraftReady(true),
    );
  }, [draftKey]);
  // The conversation lists mark conversations with a draft, so writes go through lib/drafts
  useEffect(() => {
    if (draftReady) writeDraft(draftKey, text);
  }, [text, draftKey, draftReady]);

  // @mention autocomplete from the word being typed at the caret
  const before = text.slice(0, caret);
  const m = /(^|\s)@([\w.-]*)$/.exec(before);
  const q = m?.[2].toLowerCase() ?? "";
  // Picking a person writes their name (sending turns it into the username). The username shows only when it is needed
  // to tell apart people with the same name.
  const people = Object.values(profiles);
  const suggestions = m
    ? [
        ...(c?.kind === "dm" ? [] : [{ username: "everyone", label: "Notify everyone in this channel", id: "", insert: "everyone", handle: true }]).filter((g) => g.username.startsWith(q)),
        ...people
          .filter((p) => `${p.username} ${p.full_name}`.toLowerCase().includes(q))
          .slice(0, 6)
          .map((p) => {
            const insert = mentionText(p, people);
            return { username: p.username, label: displayName(p), id: p.id, insert, handle: !!p.full_name?.trim() && insert === p.username };
          }),
      ].slice(0, 6)
    : [];
  // Channel-only commands aren't offered in DMs; the list stays closed for text a command just failed on
  const commands =
    /^\/\w*$/.test(text) && text !== commandsHiddenFor ? COMMANDS.filter(([cmd]) => cmd.startsWith(text.toLowerCase()) && !(c?.kind === "dm" && CHANNEL_ONLY.has(cmd))) : [];
  // Summaries are a paid feature: say so in the list rather than fail after it is picked
  const aiLocked = plan?.ai_summaries === false;

  const pickMention = (name: string) => {
    const start = before.length - q.length;
    const next = `${text.slice(0, start)}${name} ${text.slice(caret)}`;
    setText(next);
    setCaret(start + name.length + 1);
  };

  // Files that can't be sent are refused as they're added, not after the rest of the message is written: anything over
  // the plan's size limit would only fail at Send. `label` names camera clips (their file names are temp names).
  const add = (
    assets: { uri: string; name?: string | null; fileName?: string | null; mimeType?: string | null; size?: number; fileSize?: number; duration?: number | null }[],
    label?: string,
  ) => {
    const next = assets.map((a, i) => ({
      uri: a.uri,
      name: label ? `${label}${assets.length > 1 ? ` ${i + 1}` : ""}` : (a.name ?? a.fileName ?? a.uri.split("/").pop() ?? "file"),
      type: a.mimeType ?? (label === "Video clip" ? "video/mp4" : "application/octet-stream"),
      size: a.size ?? a.fileSize ?? 0,
      // Video length from the picker comes in milliseconds
      duration: a.duration ? a.duration / 1000 : undefined,
    }));
    const max = plan?.max_file_bytes;
    const tooBig = max ? next.filter((f) => f.size > max) : [];
    if (tooBig.length && max) {
      setError(
        `${tooBig.map((f) => `${f.name} (${fmtBytes(f.size)})`).join(", ")} ${tooBig.length === 1 ? "is" : "are"} too large. Files on the ${plan.name} plan can be up to ${fmtBytes(max)}.${tooBig.some((f) => f.type.startsWith("video/")) ? " Try a shorter clip." : ""}`,
      );
    } else setError("");
    const ok = next.filter((f) => !tooBig.includes(f));
    if (ok.length) setFiles((f) => [...f, ...ok]);
  };

  const ATTACH_OPTIONS = ["Photo or video library", "Take photo", "Record video clip", "File"];
  async function pick(i: number) {
    if (i === 0) {
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: true, quality: 0.85 });
      if (!r.canceled) add(r.assets);
    } else if (i === 1 || i === 2) {
      if (!(await ImagePicker.requestCameraPermissionsAsync()).granted) return Alert.alert("Camera access is off", "Allow it in Settings to take photos.");
      // A clip is cut off at the length that should fit the plan's file limit (Free: 10 MB), and recorded at low quality
      // on iOS, where the picker allows it. Without this a clip over about 80 seconds could never be sent on Free.
      const secs = clipSeconds(plan?.max_file_bytes);
      if (i === 2 && secs < MAX_CLIP_SECONDS) setNotice(`Clips on the ${plan?.name ?? "current"} plan record up to about ${secs} seconds so they fit the ${fmtBytes(plan!.max_file_bytes!)} file limit.`);
      const r = await ImagePicker.launchCameraAsync({
        mediaTypes: i === 1 ? ["images"] : ["videos"],
        quality: 0.85,
        videoMaxDuration: secs,
        ...(i === 2 && plan?.max_file_bytes ? { videoQuality: ImagePicker.UIImagePickerControllerQualityType.Low } : {}),
      });
      if (!r.canceled) add(r.assets, i === 2 ? "Video clip" : undefined);
    } else if (i === 3) {
      const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
      if (!r.canceled) add(r.assets);
    }
  }
  function attach() {
    // Android's Alert shows at most three buttons, which dropped "File" and "Cancel": use a sheet there
    if (Platform.OS === "ios") ActionSheetIOS.showActionSheetWithOptions({ options: [...ATTACH_OPTIONS, "Cancel"], cancelButtonIndex: 4 }, pick);
    else setAttachSheet(true);
  }

  // Voice clip: tap to record, tap again to attach it (the web app's Clips use the same attachment fields)
  async function toggleRecording() {
    if (rec.isRecording) {
      await recorder.stop();
      const secs = (rec.durationMillis ?? 0) / 1000;
      if (recorder.uri && secs >= 1) setFiles((f) => [...f, { uri: recorder.uri!, name: `Voice clip ${new Date().toLocaleString()}.m4a`, type: "audio/mp4", size: 0, duration: secs }]);
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      return;
    }
    if (!(await AudioModule.requestRecordingPermissionsAsync()).granted) return Alert.alert("Microphone access is off", "Allow it in Settings to record voice clips.");
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
  }

  async function send() {
    let body = text.trim();
    if ((!body && !files.length) || sending) return;
    // Per-file limit comes from the company's plan; the bucket only knows the largest plan's
    const tooBig = plan?.max_file_bytes ? files.find((f) => f.size > plan.max_file_bytes!) : undefined;
    if (tooBig && plan?.max_file_bytes) return setError(`${tooBig.name} is ${fmtBytes(tooBig.size)}. Files on the ${plan.name} plan can be up to ${fmtBytes(plan.max_file_bytes)}.`);
    // The box empties as soon as the message is on its way, so whatever is typed while it sends is the next message's
    // draft and is never wiped. A failed send puts the message back in front of it.
    const sentText = text;
    const sentFiles = files;
    const sentAlso = alsoSend;
    setText("");
    setFiles([]);
    setAlsoSend(false);
    setSending(true);
    setNotice("");
    setError("");
    try {
      if (body.startsWith("/") && !sentFiles.length) {
        const r = await runCommand(body, { me, channel: c, profiles, reload });
        if (r && !r.body) {
          setNotice(r.notice ?? "");
          return;
        }
        if (r?.body) body = r.body;
      }
      const attachments: Attachment[] = [];
      for (const f of sentFiles) {
        const data = await (await fetch(f.uri)).arrayBuffer();
        const size = f.size || data.byteLength;
        if (plan?.max_file_bytes && size > plan.max_file_bytes)
          throw new Error(`${f.name} is ${fmtBytes(size)}. Files on the ${plan.name} plan can be up to ${fmtBytes(plan.max_file_bytes)}.`);
        const path = `${channelId}/${randomUUID()}/${storageName(f.name)}`;
        const { error } = await supabase.storage.from("attachments").upload(path, data, { contentType: f.type });
        // Within the file size limit, so a refusal is the workspace's storage (Storage passes on only the code)
        if (error && /row-level security|policy|storage_full|code: 22023/i.test(error.message))
          throw new Error(`This workspace has used all of its file storage${showsPlans && plan?.id === "free" ? ". Pro has 100 GB per member for $5 per user a month, and the workspace owner can upgrade in the web app" : ""}.`);
        if (error) throw error;
        attachments.push({ name: f.name, path, size, type: f.type, ...(f.duration ? { duration: f.duration } : {}) });
      }
      const resolved = resolveMentions(body, Object.values(profiles));
      body = resolved.body;
      const { data, error } = await supabase
        .from("messages")
        .insert({ channel_id: channelId, user_id: me.id, parent_id: parentId, also_in_channel: !!parentId && sentAlso, body, attachments, mentions: resolved.ids.filter((id) => id !== me.id) })
        .select()
        .single();
      if (error) throw error;
      onSent(data as Message);
    } catch (e) {
      // Put the message back in front of anything typed meanwhile
      setText((t) => (t.trim() ? `${sentText}\n${t}` : sentText));
      setFiles((f) => [...sentFiles, ...f]);
      if (sentAlso) setAlsoSend(true);
      if (sentText.trim().startsWith("/")) setCommandsHiddenFor(sentText);
      Alert.alert("Couldn't send", problem(e));
    } finally {
      setSending(false);
    }
  }

  // Hold Send to pick a time (Pro)
  const schedule = () => {
    if (parentId || !text.trim() || text.trim().startsWith("/")) return;
    if (plan?.scheduled_messages === false) return setError(showsPlans ? "Scheduled messages are part of Pro." : "Scheduled messages aren't available in this workspace.");
    if (files.length) return setError("Files can't be scheduled yet. Remove them, or send the message now.");
    setSendAt(new Date(Date.now() + 3600_000));
  };
  const saveScheduled = async () => {
    const r = resolveMentions(text.trim(), Object.values(profiles));
    const { error } = await supabase
      .from("scheduled_messages")
      .insert({ channel_id: channelId, user_id: me.id, body: r.body, mentions: r.ids.filter((id) => id !== me.id), send_at: sendAt!.toISOString() });
    if (error) return Alert.alert("Couldn't schedule", friendlyError(error));
    setNotice(`Scheduled for ${sendAt!.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. Change it under Reminders.`);
    setSendAt(null);
    setText("");
  };

  const canSend = !!text.trim() || files.length > 0;
  return (
    <View style={s.wrap}>
      {!!notice && (
        <Pressable onPress={() => setNotice("")} style={s.notice}>
          <Text style={{ color: C.text }}>{notice}</Text>
          <Text style={{ color: C.muted, fontSize: 11, marginTop: 2 }}>Only visible to you · tap to dismiss</Text>
        </Pressable>
      )}
      {!!error && (
        <Pressable onPress={() => setError("")} style={s.error}>
          <Text style={{ color: C.redText }}>{error}</Text>
          <Text style={{ color: C.muted, fontSize: 11, marginTop: 2 }}>Tap to dismiss</Text>
        </Pressable>
      )}
      {(suggestions.length > 0 || commands.length > 0) && (
        <View style={s.popup}>
          {suggestions.map((x) => (
            <Pressable key={x.username} onPress={() => pickMention(x.insert)} style={s.option} accessibilityRole="button" accessibilityLabel={`Mention ${x.label}`}>
              {x.id ? (
                <Avatar p={profiles[x.id]} size={24} />
              ) : (
                <View style={{ width: 24, alignItems: "center" }}>
                  <Icon name="volume-2" size={16} />
                </View>
              )}
              <Text style={{ fontWeight: "700" }}>{x.label}</Text>
              {x.handle && <Text style={{ color: C.muted }}>@{x.username}</Text>}
            </Pressable>
          ))}
          {commands.map(([cmd, hint]) => (
            <Pressable key={cmd} onPress={() => setText(`${cmd} `)} style={s.option}>
              <Text style={{ fontWeight: "700" }}>{cmd}</Text>
              <Text style={{ color: C.muted, flex: 1 }} numberOfLines={1}>
                {cmd === "/summarize" && aiLocked ? (showsPlans ? "Pro plan only" : "Not available for your company") : hint}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {files.length > 0 && (
        <ScrollView horizontal style={{ maxHeight: 44 }} contentContainerStyle={{ gap: 6, paddingBottom: 6 }}>
          {files.map((f, i) => (
            <Pressable key={f.uri + i} onPress={() => {
                setFiles((all) => all.filter((_, j) => j !== i));
                setError("");
              }}
              style={s.file}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${f.name}`}
            >
              <Icon name={f.type.startsWith("image/") ? "image" : f.type.startsWith("audio/") ? "mic" : f.type.startsWith("video/") ? "film" : "paperclip"} size={14} style={{ marginRight: 4 }} />
              <Text numberOfLines={1} style={{ maxWidth: 160 }}>
                {f.name}
              </Text>
              <Text style={{ color: C.muted }}> ✕</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {parentId && (
        <View style={s.also}>
          <Switch value={alsoSend} onValueChange={setAlsoSend} />
          <Text style={{ color: C.muted }}>Also send to {c?.kind === "dm" ? "direct message" : `#${c?.name}`}</Text>
        </View>
      )}
      <View style={s.row}>
        <Pressable onPress={attach} style={s.icon} hitSlop={8} accessibilityRole="button" accessibilityLabel="Attach a file, photo or video">
          <Icon name="plus" size={22} />
        </Pressable>
        <TextInput
          ref={input}
          accessibilityLabel={parentId ? "Reply" : `Message ${c?.kind === "dm" ? channelTitle(c) : `#${c?.name ?? ""}`}`}
          style={s.input}
          multiline
          placeholder={rec.isRecording ? `Recording ${clock((rec.durationMillis ?? 0) / 1000)}…` : parentId ? "Reply…" : `Message ${c?.kind === "dm" ? channelTitle(c) : `#${c?.name ?? ""}`}`}
          value={text}
          editable={!rec.isRecording}
          onChangeText={(t) => {
            // Deleting text isn't typing: the indicator used to stay up for seconds after the box was emptied
            if (t.trim() && t.length > text.length) onTyping();
            setText(t);
          }}
          onSelectionChange={(e) => setCaret(e.nativeEvent.selection.end)}
        />
        {(canSend || sending) && !rec.isRecording ? (
          <Pressable onPress={send} onLongPress={schedule} accessibilityHint="Hold to schedule" disabled={sending} style={[s.send, sending && { opacity: 0.5 }]} accessibilityRole="button" accessibilityLabel={sending ? "Sending" : "Send message"} accessibilityState={{ disabled: sending, busy: sending }}>
            <Text style={{ color: "#fff", fontWeight: "700" }}>{sending ? "…" : "Send"}</Text>
          </Pressable>
        ) : (
          <Pressable onPress={toggleRecording} style={[s.icon, rec.isRecording && s.recording]} hitSlop={8} accessibilityRole="button" accessibilityLabel={rec.isRecording ? "Stop and attach voice clip" : "Record a voice clip"}>
            <Icon name={rec.isRecording ? "square" : "mic"} size={20} color={rec.isRecording ? C.red : C.muted} />
          </Pressable>
        )}
      </View>
      <Modal visible={!!sendAt} transparent animationType="slide" onRequestClose={() => setSendAt(null)}>
        <Pressable style={s.backdrop} onPress={() => setSendAt(null)} accessibilityLabel="Cancel" />
        <View style={[s.sheet, { paddingHorizontal: 20, gap: 12 }]}>
          <Text style={{ fontSize: 17, fontWeight: "800", paddingTop: 8 }}>Schedule message</Text>
          {sendAt && <WhenPicker value={sendAt} onChange={setSendAt} />}
          <Button title="Schedule" onPress={saveScheduled} />
        </View>
      </Modal>
      <Modal visible={attachSheet} transparent animationType="slide" onRequestClose={() => setAttachSheet(false)}>
        <Pressable style={s.backdrop} onPress={() => setAttachSheet(false)} accessibilityLabel="Cancel" />
        <View style={s.sheet}>
          <Text style={s.sheetTitle}>Attach</Text>
          {ATTACH_OPTIONS.map((text, i) => (
            <Pressable key={text} style={s.sheetItem} accessibilityRole="button" onPress={() => { setAttachSheet(false); pick(i); }}>
              <Text style={{ fontSize: 16, color: C.text }}>{text}</Text>
            </Pressable>
          ))}
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (C: Palette) => StyleSheet.create({
  wrap: { padding: 10, borderTopWidth: 1, borderColor: C.line, backgroundColor: C.bg },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  input: { flex: 1, maxHeight: 140, borderWidth: 1, borderColor: C.lineStrong, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15 },
  icon: { width: 38, height: 38, alignItems: "center", justifyContent: "center", borderRadius: 19 },
  recording: { backgroundColor: C.redBg },
  send: { backgroundColor: C.greenFill, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10 },
  popup: { borderWidth: 1, borderColor: C.line, borderRadius: 8, marginBottom: 8, backgroundColor: C.bg },
  option: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  file: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderColor: C.line, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6 },
  also: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  notice: { backgroundColor: C.blueLight, borderRadius: 8, padding: 10, marginBottom: 8 },
  error: { backgroundColor: C.redBg, borderRadius: 8, padding: 10, marginBottom: 8 },
  backdrop: { flex: 1, backgroundColor: C.scrim },
  sheet: { backgroundColor: C.bg, borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingBottom: 30, paddingTop: 8 },
  sheetTitle: { fontSize: 13, fontWeight: "700", color: C.muted, paddingHorizontal: 20, paddingVertical: 10 },
  sheetItem: { paddingHorizontal: 20, paddingVertical: 14 },
});
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};

// Storage object keys only take a safe subset of ASCII, so names like "Résumé.pdf" or "報告.docx" were refused.
// The key gets a sanitized name; the attachment keeps the real one for display and download (same as the web app).
function storageName(name: string) {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot + 1)] : [name, ""];
  const clean = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^[_.]+|[_.]+$/g, "");
  const safeExt = clean(ext).slice(0, 16);
  const safeStem = clean(stem).slice(0, 100) || "file";
  return safeExt ? `${safeStem}.${safeExt}` : safeStem;
}
