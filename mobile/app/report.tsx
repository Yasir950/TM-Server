import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { Text, TextInput } from "@/components/Text";
import { supabase, displayName } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { friendlyError } from "@/lib/errors";
import { REPORT_REASONS, type ReportReason } from "@/lib/safety";
import { Button, useColors, useField } from "@/components/ui";

// Reports a message (?m=<id>) or a person (?u=<id>)
export default function Report() {
  const C = useColors();
  const field = useField();
  const { m, u } = useLocalSearchParams<{ m?: string; u?: string }>();
  const { profiles } = useChat();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  async function send() {
    if (!reason) return setError("Choose a reason.");
    setBusy(true);
    setError("");
    const { error } = await supabase.rpc("report_content", { p_reason: reason, p_message: m ?? null, p_user: m ? null : (u ?? null), p_details: details });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    setSent(true);
  }

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: sent ? "Report sent" : m ? "Report message" : `Report ${displayName(profiles[u ?? ""])}` }} />
      {sent ? (
        <>
          <Text style={{ fontSize: 16 }}>Thanks. Your admins and the Workchime team will look at it. You can also block this person from their profile.</Text>
          <Button title="Done" onPress={() => router.back()} />
        </>
      ) : (
        <>
          <Text style={{ color: C.muted }}>
            Your admins and the Workchime team will see {m ? "this message, " : ""}your name and what you write here. The person you report won't be told.
          </Text>
          <View accessibilityRole="radiogroup">
            {REPORT_REASONS.map(([id, label]) => (
              <Pressable
                key={id}
                onPress={() => (setReason(id), setError(""))}
                accessibilityRole="radio"
                accessibilityState={{ checked: reason === id }}
                style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderColor: C.line }}
              >
                <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: reason === id ? C.blue : C.lineStrong, alignItems: "center", justifyContent: "center" }}>
                  {reason === id && <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: C.blue }} />}
                </View>
                <Text style={{ fontSize: 16 }}>{label}</Text>
              </Pressable>
            ))}
          </View>
          <TextInput style={[field, { minHeight: 80, textAlignVertical: "top" }]} multiline maxLength={2000} placeholder="Anything else we should know? (optional)" value={details} onChangeText={setDetails} />
          {!!error && <Text style={{ color: C.red }} accessibilityRole="alert">{error}</Text>}
          <Button title={busy ? "Sending…" : "Send report"} disabled={busy} onPress={send} />
        </>
      )}
    </ScrollView>
  );
}
