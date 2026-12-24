import { Alert } from "react-native";
import { router } from "expo-router";
import { useChat } from "@/lib/store";
import { useCall } from "@/lib/calls";

// "Switch workspace" (Home header, You tab): one workspace at a time, as in Slack, so this goes back to the workspace
// picker, which leaves this workspace's presence and call rooms; opening one from there remounts the app in it.
// Changes this device only; other devices stay where they are.
export function useSwitchWorkspace() {
  const { companies, switchWorkspace } = useChat();
  const { huddle } = useCall();
  if (companies.length < 2) return null;
  return () =>
    Alert.alert("Switch workspace?", huddle ? "You'll leave the call you're in." : "You'll choose from your workspaces.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Switch",
        onPress: () => {
          if (router.canDismiss()) router.dismissAll();
          switchWorkspace();
        },
      },
    ]);
}
