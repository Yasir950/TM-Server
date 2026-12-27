import { Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase, displayName, WEB_URL, type Profile } from "./supabase";
import { signOut } from "./push";

// Reporting, blocking and deleting your account (ports src/components/chat/Safety.tsx)

export const REPORT_REASONS = [
  ["spam", "Spam or scam"],
  ["harassment", "Harassment or bullying"],
  ["hate", "Hate speech"],
  ["sexual", "Sexual content"],
  ["violence", "Violence or threats"],
  ["other", "Something else"],
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number][0];

export const confirmBlock = (p: Profile | undefined, block: () => void) =>
  Alert.alert(
    `Block ${displayName(p)}?`,
    "You won't see their messages or get their notifications and calls, and neither of you can send direct messages to the other. They won't be told. You can unblock them from their profile.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Block", style: "destructive", onPress: block },
    ],
  );

const ask = (title: string, message: string, confirm: string, destructive = true) =>
  new Promise<boolean>((resolve) =>
    Alert.alert(
      title,
      message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: confirm, style: destructive ? "destructive" : "default", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );

// Before the first AI summary, asks this person's permission to send messages to Google, as the App Store requires.
// Remembered per person on this device; a "no" isn't, so the next /summarize asks again.
export async function allowsAi(userId: string) {
  const key = `tm-ai-consent:${userId}`;
  if ((await AsyncStorage.getItem(key).catch(() => null)) === "google") return true;
  const yes = await ask(
    "Send messages to Google?",
    "To write the summary, Workchime sends the recent messages in this conversation, with people's names, to Google's Gemini AI. Google doesn't use them to train its models. This happens only when you ask for a summary.",
    "Allow",
    false,
  );
  if (yes) await AsyncStorage.setItem(key, "google").catch(() => {});
  return yes;
}

// Asks twice, deletes the account on the server and signs out here. Works without a workspace too. `onBusy` follows the
// request itself, which can take a while when there are many files.
export async function deleteAccount(onBusy?: (busy: boolean) => void) {
  const sure = await ask(
    "Delete your account?",
    "This permanently deletes your profile, messages, files, and the threads and meetings you started, including other people's replies in those threads. A company only you are in is deleted too.",
    "Continue",
  );
  if (!sure || !(await ask("Delete it for good?", "This can't be undone.", "Delete account"))) return;
  onBusy?.(true);
  try {
    const { data } = await supabase.auth.getSession();
    const problem = await fetch(`${WEB_URL}/api/account/delete`, { method: "POST", headers: { Authorization: `Bearer ${data.session?.access_token}` } })
      .then(async (res) => (res.ok ? null : (((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Your account couldn't be deleted. Please try again.")))
      .catch(() => "Couldn't reach the server. Check your connection and try again.");
    if (problem) return Alert.alert("Your account wasn't deleted", problem);
    await signOut();
  } finally {
    onBusy?.(false);
  }
}
