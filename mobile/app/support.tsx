import { useState } from "react";
import { Linking, ScrollView } from "react-native";
import { router } from "expo-router";
import { Text, TextInput } from "@/components/Text";
import { supabase, companyHeaders, WEB_URL } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { Button, GhostButton, useColors, useField } from "@/components/ui";

// The same number as SUPPORT_WHATSAPP_URL in src/lib/brand.ts
const WHATSAPP_URL = "https://wa.me/13152773691";

// A question for the Workchime team, answered by email (port of SupportModal in src/components/chat/Security.tsx)
export default function Support() {
  const C = useColors();
  const field = useField();
  const { plan } = useChat();
  const [text, setText] = useState("");
  const [state, setState] = useState<"" | "busy" | "sent">("");
  const [error, setError] = useState("");
  const target = plan?.priority_support ? "within 4 business hours" : "within 2 business days";

  async function send() {
    setState("busy");
    setError("");
    const { data: s } = await supabase.auth.getSession();
    const res = await fetch(`${WEB_URL}/api/contact`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
      body: JSON.stringify({ kind: "support", message: text }),
    }).catch(() => null);
    if (res?.ok) return setState("sent");
    setError(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Your message couldn't be sent. Try again.");
    setState("");
  }

  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
      {state === "sent" ? (
        <>
          <Text style={{ fontSize: 16 }}>Thanks. We&apos;ll reply by email; we aim to answer {target}.</Text>
          <Button title="Done" onPress={() => router.back()} />
        </>
      ) : (
        <>
          <Text style={{ color: C.muted }}>Tell us what&apos;s going on. We reply by email and aim to answer {target}.</Text>
          <TextInput style={[field, { minHeight: 140, textAlignVertical: "top" }]} multiline maxLength={5000} accessibilityLabel="Message" value={text} onChangeText={setText} />
          {!!error && <Text style={{ color: C.red }}>{error}</Text>}
          <Button title={state === "busy" ? "Sending…" : "Send"} disabled={state === "busy" || !text.trim()} onPress={send} />
          {plan?.priority_support && <GhostButton title="Message us on WhatsApp" onPress={() => Linking.openURL(WHATSAPP_URL)} />}
        </>
      )}
    </ScrollView>
  );
}
