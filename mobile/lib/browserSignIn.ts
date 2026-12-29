import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { forgetWorkspaceChoice, supabase, WEB_URL } from "./supabase";

// Sign-in through the browser, as Slack and the desktop app do (desktop/main.js): the app opens the web app's
// desktop-auth page with a random state; the person signs in there (email and an emailed code) and the page sends
// back workchime://auth?state=…&token_hash=…, a one-time token minted for this app (src/app/api/desktop-auth). The
// app takes it only with the state it sent, within 15 minutes, once.
//
// The state is kept on the device, not just in memory: Android may close the app while the browser is open, and the
// link then cold-starts it (components/SignIn.tsx picks the link up).

const STATE_KEY = "tm-sign-in-state";
const WINDOW_MS = 15 * 60_000;
export const AUTH_REDIRECT = "workchime://auth";

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export type SignInResult = { ok: true } | { cancelled: true } | { error: string };

// Opens the browser sheet (ASWebAuthenticationSession on iOS, a Custom Tab on Android). `signup` opens the page on
// "Create an account".
export async function signInWithBrowser(signup = false): Promise<SignInResult> {
  const state = hex(Crypto.getRandomBytes(24));
  await AsyncStorage.setItem(STATE_KEY, JSON.stringify({ state, at: Date.now() }));
  const url = `${WEB_URL}/desktop-auth?state=${state}&app=mobile${signup ? "&signup" : ""}`;
  const res = await WebBrowser.openAuthSessionAsync(url, AUTH_REDIRECT);
  if (res.type === "success") return finishBrowserSignIn(res.url);
  // Closed without signing in; on Android the link may still arrive on its own (it is handled where it lands)
  return { cancelled: true };
}

// The same link can arrive twice (the auth sheet's result and the app's link listener): the second is a no-op
let finishing: { url: string; result: Promise<SignInResult> } | null = null;

// Takes a workchime://auth link. Anything else, or a link whose state this device didn't send, is refused.
export function finishBrowserSignIn(url: string): Promise<SignInResult> {
  if (finishing?.url === url) return finishing.result;
  const result = (async (): Promise<SignInResult> => {
    let link: URL;
    try {
      link = new URL(url);
    } catch {
      return { error: "That sign-in link isn't valid. Try again." };
    }
    if (link.protocol !== "workchime:" || link.hostname !== "auth") return { error: "That sign-in link isn't valid. Try again." };
    const state = link.searchParams.get("state");
    const tokenHash = link.searchParams.get("token_hash");
    const saved = await AsyncStorage.getItem(STATE_KEY)
      .then((s) => (s ? (JSON.parse(s) as { state: string; at: number }) : null))
      .catch(() => null);
    // One use: a replayed or late link can't sign in
    await AsyncStorage.removeItem(STATE_KEY).catch(() => {});
    if (!saved || !state || !tokenHash || saved.state !== state || Date.now() - saved.at > WINDOW_MS)
      return { error: "That sign-in link has expired or was started somewhere else. Tap Sign in to try again." };
    // A fresh sign-in starts at the workspace picker (when there are several)
    await forgetWorkspaceChoice();
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
    // A Google or Microsoft sign-in in the browser counts for this app too (workspaces can require one)
    if (!error) await supabase.rpc("claim_sign_in", { p_token: tokenHash });
    return error ? { error: `${error.message}. Try signing in again.` } : { ok: true };
  })();
  finishing = { url, result };
  return result;
}

export const isAuthLink = (url: string | null | undefined): url is string => !!url && /^workchime:\/\/auth\b/i.test(url);
