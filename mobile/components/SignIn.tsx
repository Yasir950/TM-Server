import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import * as Linking from "expo-linking";
import { type Palette } from "@/lib/theme";
import { Text } from "@/components/Text";
import { finishBrowserSignIn, isAuthLink, signInWithBrowser, type SignInResult } from "@/lib/browserSignIn";
import { Button, GhostButton, useColors } from "./ui";

// Signed out: sign in (or create an account) in the browser, like Slack and the desktop app (lib/browserSignIn).
// The web page asks for an email address and the code emailed to it; there are no passwords.
export default function SignIn() {
  const s = useStyles();
  const C = useColors();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const settle = (r: SignInResult) => {
    // On success the session arrives through onAuthStateChange and the app replaces this screen
    if ("error" in r) setError(r.error);
    if (!("ok" in r)) setBusy(false);
  };

  // The sign-in link can also arrive outside the browser sheet: Android may have closed the app meanwhile, so the
  // link cold-starts it, or the person tapped "Open Workchime" on the page
  const url = Linking.useURL();
  useEffect(() => {
    if (!isAuthLink(url)) return;
    setBusy(true);
    setError("");
    finishBrowserSignIn(url).then(settle);
  }, [url]);

  const start = async (signup: boolean) => {
    setError("");
    setBusy(true);
    settle(await signInWithBrowser(signup).catch((e: unknown) => ({ error: e instanceof Error ? e.message : "Couldn't open the browser." })));
  };

  return (
    <View style={s.wrap}>
      <Text style={s.logo}>Workchime</Text>
      <Text style={s.title}>Welcome to Workchime</Text>
      <Text style={s.subtitle}>{busy ? "Finish signing in in the browser. You'll come straight back here." : "We'll open a secure browser page where you sign in with your email. No password needed."}</Text>
      <View style={{ gap: 12, marginTop: 28 }}>
        <Button title={busy ? "Waiting for the browser…" : "Sign in with your browser"} disabled={busy} onPress={() => start(false)} />
        <GhostButton title="Create an account" onPress={() => !busy && start(true)} />
        {busy && <ActivityIndicator color={C.blue} />}
        {busy && <GhostButton title="Start again" onPress={() => setBusy(false)} />}
        {!!error && (
          <Text style={{ color: C.red, textAlign: "center" }} accessibilityRole="alert">
            {error}
          </Text>
        )}
      </View>
    </View>
  );
}

const makeStyles = (C: Palette) =>
  StyleSheet.create({
    wrap: { flex: 1, justifyContent: "center", padding: 24, backgroundColor: C.bg },
    logo: { fontSize: 32, fontWeight: "800", color: C.navy, textAlign: "center" },
    title: { fontSize: 20, fontWeight: "700", textAlign: "center", marginTop: 16, color: C.text },
    subtitle: { fontSize: 15, textAlign: "center", marginTop: 8, color: C.muted, lineHeight: 21 },
  });
const useStyles = () => {
  const C = useColors();
  return useMemo(() => makeStyles(C), [C]);
};
