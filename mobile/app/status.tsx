import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { router } from "expo-router";
import { supabase, activeStatus } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { friendlyError } from "@/lib/errors";
import Choice from "@/components/Choice";
import EmojiPicker from "@/components/EmojiPicker";
import { Button, GhostButton, Label, useColors, useField } from "@/components/ui";
import { Icon } from "@/components/Icon";

// Same presets and clear-after choices as StatusModal (src/components/chat/Views.tsx). Each preset's "Clear after" is
// one of the choices below ("today" ends at midnight), and its hint shows that choice's own label, so the list and the
// dropdown it fills in always agree.
type Clear = "never" | "0.5" | "1" | "4" | "8" | "24" | "today" | "keep";
const PRESETS: [string, string, Clear][] = [
  ["📅", "In a meeting", "1"],
  ["🚌", "Commuting", "0.5"],
  ["🤒", "Out sick", "today"],
  ["🌴", "Vacationing", "never"],
  ["🏠", "Working remotely", "today"],
];
const CLEAR: [Exclude<Clear, "keep">, string][] = [
  ["never", "Don't clear"],
  ["0.5", "30 minutes"],
  ["1", "1 hour"],
  ["4", "4 hours"],
  ["8", "8 hours"],
  ["24", "24 hours"],
  ["today", "Today"],
];

// "Keep: until 3:30 PM", or with the weekday when it ends on another day
const keepLabel = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString()
    ? `Keep: until ${new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : `Keep: until ${new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`;

export default function Status() {
  const C = useColors();
  const field = useField();
  const { me } = useChat();
  const current = activeStatus(me);
  const [emoji, setEmoji] = useState(current?.emoji ?? "");
  const [text, setText] = useState(current?.text ?? "");
  // An expiring status opens with its own expiry selected, so saving (say, a new emoji) doesn't make it permanent
  const savedExpiry = current && me.status_expires_at ? me.status_expires_at : null;
  const [clear, setClear] = useState<Clear>(savedExpiry ? "keep" : "never");
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(reset = false) {
    if (busy) return;
    setBusy(true);
    let expires: string | null = null;
    if (clear === "keep") expires = savedExpiry;
    else if (clear === "today") {
      const d = new Date();
      d.setHours(23, 59, 59, 999);
      expires = d.toISOString();
    } else if (clear !== "never") expires = new Date(Date.now() + Number(clear) * 3600_000).toISOString();
    const { error } = await supabase
      .from("profiles")
      .update(reset ? { status_emoji: "", status_text: "", status_expires_at: null } : { status_emoji: emoji, status_text: text.trim(), status_expires_at: expires })
      .eq("id", me.id);
    setBusy(false);
    if (error) return setError(friendlyError(error));
    router.back();
  }

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Pressable onPress={() => setPicker(true)} style={[field, { width: 50, alignItems: "center" }]}>
          {emoji ? <Text style={{ fontSize: 20 }}>{emoji}</Text> : <Icon name="smile" size={20} />}
        </Pressable>
        <TextInput style={[field, { flex: 1 }]} placeholder="What's your status?" maxLength={100} value={text} onChangeText={setText} autoFocus />
      </View>
      {!text &&
        PRESETS.map(([e, t, h]) => (
          <Pressable
            key={t}
            onPress={() => {
              setEmoji(e);
              setText(t);
              setClear(h);
            }}
            style={{ flexDirection: "row", gap: 12, alignItems: "center" }}
          >
            <Text style={{ fontSize: 20 }}>{e}</Text>
            <Text style={{ flex: 1, fontSize: 16 }}>{t}</Text>
            <Text style={{ color: C.muted, fontSize: 12 }}>{CLEAR.find(([v]) => v === h)?.[1]}</Text>
          </Pressable>
        ))}
      <View>
        <Label>Clear after</Label>
        <Choice value={clear} options={[...(savedExpiry ? [["keep", keepLabel(savedExpiry)] as [Clear, string]] : []), ...CLEAR].map(([value, label]) => ({ value, label }))} onChange={setClear} />
      </View>
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      <Button title={busy ? "Saving…" : "Save"} disabled={busy} onPress={() => save()} />
      {current && <GhostButton title="Clear status" onPress={() => save(true)} />}
      <EmojiPicker plain visible={picker} onClose={() => setPicker(false)} onPick={setEmoji} />
    </ScrollView>
  );
}
