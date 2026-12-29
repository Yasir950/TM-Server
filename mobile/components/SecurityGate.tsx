import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, ScrollView } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Text, TextInput } from "@/components/Text";
import { supabase } from "@/lib/supabase";
import { signOut } from "@/lib/push";
import { Button, GhostButton, useColors, useField } from "./ui";

type Gate = { company_id: string; name: string; need: "2fa" | "sso"; provider: "google" | "azure" | null };

// Workspaces that want more than this sign-in had: two-step sign-in, or Google/Microsoft. The database gives no access to
// them until then; this explains it and offers the way in (port of SecurityGate in src/components/chat/Security.tsx).
export default function SecurityGate({ children, loading }: { children: React.ReactNode; loading: React.ReactNode }) {
  const C = useColors();
  const [gates, setGates] = useState<Gate[] | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const load = useCallback(() => void supabase.rpc("workspace_gates").then(({ data, error }) => setGates((g) => (error ? (g ?? []) : ((data ?? []) as Gate[])))), []);
  useEffect(() => {
    load();
    const sub = AppState.addEventListener("change", (s) => s === "active" && load());
    return () => sub.remove();
  }, [load]);
  if (!gates) return <>{loading}</>;
  const gate = gates.find((g) => !skipped.includes(g.company_id));
  if (!gate) return <>{children}</>;
  const provider = gate.provider === "azure" ? "Microsoft" : "Google";
  return (
    <ScrollView style={{ backgroundColor: C.bg }} contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 24, gap: 14 }} keyboardShouldPersistTaps="handled">
      <Text style={{ fontSize: 24, fontWeight: "800", textAlign: "center" }}>{gate.need === "2fa" ? "Two-step sign-in" : `Sign in with ${provider}`}</Text>
      <Text style={{ color: C.muted, textAlign: "center" }}>
        {gate.need === "2fa"
          ? `${gate.name} requires a code from an authenticator app.`
          : `${gate.name} requires its members to sign in with ${provider}. Sign out, then choose “Continue with ${provider}” when the browser opens.`}
      </Text>
      {gate.need === "2fa" && <TwoStep key={gate.company_id} onDone={load} />}
      <GhostButton title="Not now" onPress={() => setSkipped((s) => [...s, gate.company_id])} />
      <GhostButton title="Sign out" onPress={signOut} />
    </ScrollView>
  );
}

function TwoStep({ onDone }: { onDone: () => void }) {
  const C = useColors();
  const field = useField();
  const [factor, setFactor] = useState<{ id: string; uri?: string; secret?: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    (async () => {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (!live) return;
      if (error) return setError(error.message);
      if (data.totp[0]) return setFactor({ id: data.totp[0].id });
      // Left over from a set-up that wasn't finished
      for (const f of data.all) if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      const made = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator ${Date.now()}` });
      if (!live) return;
      if (made.error) return setError(made.error.message);
      setFactor({ id: made.data.id, uri: made.data.totp.uri, secret: made.data.totp.secret });
    })();
    return () => {
      live = false;
    };
  }, []);
  const verify = async () => {
    if (!factor) return;
    setBusy(true);
    setError("");
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    setBusy(false);
    if (!error) return onDone();
    setCode("");
    setError(/invalid|expired/i.test(error.message) ? "That code is wrong or has expired. Try the current one." : error.message);
  };
  return (
    <>
      {factor?.secret && (
        <>
          <Text>Add this key to an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password), then enter the 6-digit code it shows.</Text>
          <Text selectable style={{ fontWeight: "700" }}>{factor.secret}</Text>
          <GhostButton title="Copy key" onPress={() => Clipboard.setStringAsync(factor.secret!)} />
          <GhostButton title="Open my authenticator app" onPress={() => Linking.openURL(factor.uri!).catch(() => setError("No authenticator app was found on this phone."))} />
        </>
      )}
      <TextInput style={field} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} placeholder="123456" accessibilityLabel="6-digit code" value={code} onChangeText={(v) => setCode(v.replace(/\D/g, ""))} />
      {!!error && <Text style={{ color: C.red }}>{error}</Text>}
      <Button title={busy ? "Checking…" : "Verify"} disabled={busy || !factor || code.length !== 6} onPress={verify} />
    </>
  );
}
