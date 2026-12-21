import { View } from "react-native";
import type { ComponentType } from "react";
import { Stack } from "expo-router";
import { Text } from "@/components/Text";
import { supportsNativeCalls } from "@/lib/runtime";

export default function CallRoute() {
  if (!supportsNativeCalls) {
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 24 }}>
        <Stack.Screen options={{ headerShown: false }} />
        <Text style={{ textAlign: "center" }}>Calls are unavailable in Expo Go. Use a development build to join calls.</Text>
      </View>
    );
  }

  const NativeCallScreen = require("../../components/NativeCallScreen").default as ComponentType;
  return <NativeCallScreen />;
}
