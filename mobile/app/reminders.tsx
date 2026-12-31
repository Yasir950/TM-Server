import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "@/components/Text";
import { supabase, withMentionNames, type Reminder } from "@/lib/supabase";
import { dayLabel, plainText, timeOf } from "@/lib/format";
import { useChat } from "@/lib/store";
import { friendlyError } from "@/lib/errors";
import { showsPlans } from "@/lib/runtime";
import Choice from "@/components/Choice";
import WhenPicker from "@/components/WhenPicker";
import { Button, Empty, Label, TapText, useColors, useField } from "@/components/ui";
import { Icon } from "@/components/Icon";

type Scheduled = { id: string; channel_id: string; body: string; send_at: string; error: string | null };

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
  const { plan, channels, channelTitle, profiles } = useChat();
  const [waiting, setWaiting] = useState<Scheduled[]>([]);
  const scheduled = waiting.filter((r) => channels[r.channel_id]);
  const changeScheduled = async (q: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await q;
    setError(friendlyError(error));
    load();
  };
  const [items, setItems] = useState<Reminder[] | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [at, setAt] = useState(() => new Date(Date.now() + 3600_000));

  const load = () => {
    supabase.from("scheduled_messages").select("id, channel_id, body, send_at, error").order("send_at").then(({ data }) => setWaiting((data as Scheduled[]) ?? []));
    supabase
      .from("reminders")
      .select("*")
      .order("remind_at")
      .then(({ data }) => setItems((data as Reminder[]) ?? []));
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, []);

  async function add() {
    if (at <= new Date()) return setError("Pick a time in the future.");
    setError("");
    const { error } = await supabase.from("reminders").insert({ text: text.trim(), remind_at: at.toISOString() });
    if (error) return setError(friendlyError(error));
    setText("");
    load();
  }
  // Changes show at once and are read back afterwards, which also puts a snoozed reminder in its new place
  const change = async (id: string, patch: Partial<Reminder> | null) => {
    setError("");
    setItems((r) => (patch ? r?.map((x) => (x.id === id ? { ...x, ...patch } : x)) : r?.filter((x) => x.id !== id)) ?? null);
    const { error } = patch ? await supabase.from("reminders").update(patch).eq("id", id) : await supabase.from("reminders").delete().eq("id", id);
    if (error) setError(friendlyError(error));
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
      {plan && !plan.reminders ? (
        <Text style={{ color: C.muted }}>{showsPlans ? "New reminders are part of Pro." : "New reminders aren't available in this workspace."}</Text>
      ) : (
        <>
          <Label>New reminder</Label>
          <TextInput style={field} placeholder="Remind me to…" value={text} onChangeText={setText} />
          <WhenPicker value={at} onChange={setAt} />
          <Button title="Add reminder" disabled={!text.trim()} onPress={add} />
          <Text style={{ color: C.muted, fontSize: 12 }}>Or type /remind me in 20m &lt;text&gt; in any conversation.</Text>
        </>
      )}
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      {scheduled.length > 0 && <Label>Scheduled messages</Label>}
      {scheduled.map((r) => (
        <View key={r.id} style={{ borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12, gap: 4 }}>
          <Text style={{ fontSize: 15 }} numberOfLines={2}>{withMentionNames(plainText(r.body), profiles)}</Text>
          <Text style={{ color: r.error ? C.red : C.muted, fontSize: 12 }}>
            {channelTitle(channels[r.channel_id])} · {r.error ? "Not sent. Try again, or delete it." : reminderTime(r.send_at)}
          </Text>
          <View style={{ flexDirection: "row", gap: 16, marginTop: 4 }}>
            <TapText onPress={() => changeScheduled(supabase.from("scheduled_messages").update({ send_at: new Date(Date.now() + 60_000).toISOString() }).eq("id", r.id))} style={{ color: C.blue }}>
              {r.error ? "Try again" : "Send in a minute"}
            </TapText>
            <TapText onPress={() => changeScheduled(supabase.from("scheduled_messages").delete().eq("id", r.id))} style={{ color: C.red }}>
              Delete
            </TapText>
          </View>
        </View>
      ))}
      {items?.length === 0 && <Empty icon="clock" text="No reminders yet." />}
      {upcoming.map(row)}
      {done.length > 0 && <Label>Completed</Label>}
      {done.map(row)}
    </ScrollView>
  );
}
