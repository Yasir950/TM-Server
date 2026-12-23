import AsyncStorage from "@react-native-async-storage/async-storage";
import { requireOptionalNativeModule } from "expo";
import { Alert, Platform } from "react-native";

// modules/full-screen-intent (Android only; absent in Expo Go and on iOS)
const native = requireOptionalNativeModule<{ canUse(): boolean; openSettings(): void }>("FullScreenIntent");
const ASKED = "fullScreenCallsAsked";

// Android 14+ may not allow full-screen call alerts, so a call on a locked phone only shows a heads-up
// notification. Ask once, after notifications are granted, to turn the setting on.
export async function askFullScreenCallsOnce() {
  if (Platform.OS !== "android" || !native) return;
  try {
    if (native.canUse() || (await AsyncStorage.getItem(ASKED))) return;
    await AsyncStorage.setItem(ASKED, "1");
    Alert.alert(
      "Show calls on the lock screen?",
      "Allow full-screen notifications so incoming calls ring full screen when your phone is locked.",
      [
        { text: "Not now", style: "cancel" },
        { text: "Open settings", onPress: () => native.openSettings() },
      ],
      { cancelable: true },
    );
  } catch {}
}
