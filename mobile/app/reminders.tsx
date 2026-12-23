import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { supabase, type Reminder } from "@/lib/supabase";
import { dayLabel, plainText, timeOf } from "@/lib/format";
import Choice from "@/components/Choice";
import WhenPicker from "@/components/WhenPicker";
import { Button, Empty, Label, TapText, useColors, useField } from "@/components/ui";
import { Icon } from "@/components/Icon";

// Snooze and "Remind again" choices. Tomorrow and next week land at 9:00, as /remind me tomorrow does.
const atNine = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(9, 0, 0, 0);
  return d;
};
const REMIND_IN: [string, () => Date][] = [
  ["In 20 minutes", () => new Date(Date.now() + 20 * 60_000)],
  ["In 1 hour", () => new Date(Date.now() + 3600_000)],
  ["In 3 hours", () => new Date(Date.now() + 3 * 3600_000)],
  ["Tomorrow at 9:00", () => atNine(1)],
  ["Next week", () => atNine(((8 - new Date().getDay()) % 7) || 7)],
];

// "Today 3:04 PM", "Tomorrow 9:00 AM", "Monday, December 28 9:00 AM" (dayLabel adds the year when it isn't this one)
function reminderTime(iso: string) {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return `${new Date(iso).toDateString() === tomorrow.toDateString() ? "Tomorrow" : dayLabel(iso)} at ${timeOf(iso)}`;
}

// Reminders: the database delivers them as a message from the app (fire_reminders), also via /remind in any conversation
export default function Reminders() {
  const C = useColors();
  const field = useField();
  const [items, setItems] = useState<Reminder[] | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [at, setAt] = useState(() => new Date(Date.now() + 3600_000));

  const load = () =>
    supabase
      .from("reminders")
      .select("*")
      .order("remind_at")
      .then(({ data }) => setItems((data as Reminder[]) ?? []));
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, []);

  async function add() {
    if (at <= new Date()) return setError("Pick a time in the future.");
    setError("");
    const { error } = await supabase.from("reminders").insert({ text: text.trim(), remind_at: at.toISOString() });
    if (error) return setError(`Couldn't add the reminder: ${error.message}`);
    setText("");
    load();
  }
  // Changes show at once and are read back afterwards, which also puts a snoozed reminder in its new place
  const change = async (id: string, patch: Partial<Reminder> | null) => {
    setError("");
    setItems((r) => (patch ? r?.map((x) => (x.id === id ? { ...x, ...patch } : x)) : r?.filter((x) => x.id !== id)) ?? null);
    const { error } = patch ? await supabase.from("reminders").update(patch).eq("id", id) : await supabase.from("reminders").delete().eq("id", id);
    if (error) setError(`Couldn't update the reminder: ${error.message}`);
    load();
  };
  // A snoozed reminder, or a past one set again, is upcoming again and fires at its new time
  const snooze = (id: string, at: Date) => change(id, { remind_at: at.toISOString(), done_at: null });

  const upcoming = items?.filter((r) => !r.done_at) ?? [];
  const done = items?.filter((r) => r.done_at).reverse() ?? [];
  const row = (r: Reminder) => (
    <View key={r.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12 }}>
      <Icon name={r.done_at ? "check-circle" : "clock"} size={20} color={r.done_at ? C.green : C.muted} />
      <View style={{ flex: 1 }}>
        <Text style={[{ fontSize: 15 }, !!r.done_at && { color: C.muted, textDecorationLine: "line-through" }]}>{plainText(r.text)}</Text>
        <Text style={{ color: C.muted, fontSize: 12 }}>{reminderTime(r.remind_at)}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16, marginTop: 8 }}>
          {!r.done_at && (
            <TapText onPress={() => change(r.id, { done_at: new Date().toISOString() })} style={{ color: C.blue }}>
              Complete
            </TapText>
          )}
          <Choice
            compact
            value=""
            placeholder={r.done_at ? "Remind again…" : "Snooze…"}
            options={REMIND_IN.map(([label], i) => ({ value: String(i), label }))}
            onChange={(i) => snooze(r.id, REMIND_IN[+i][1]())}
          />
          <TapText onPress={() => change(r.id, null)} style={{ color: C.red }}>
            Delete
          </TapText>
        </View>
      </View>
    </View>
  );

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 10 }} keyboardShouldPersistTaps="handled">
      <Label>New reminder</Label>
      <TextInput style={field} placeholder="Remind me to…" value={text} onChangeText={setText} />
      <WhenPicker value={at} onChange={setAt} />
      <Button title="Add reminder" disabled={!text.trim()} onPress={add} />
      <Text style={{ color: C.muted, fontSize: 12 }}>Or type /remind me in 20m &lt;text&gt; in any conversation.</Text>
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      {items?.length === 0 && <Empty icon="clock" text="No reminders yet." />}
      {upcoming.map(row)}
      {done.length > 0 && <Label>Completed</Label>}
      {done.map(row)}
    </ScrollView>
  );
}
