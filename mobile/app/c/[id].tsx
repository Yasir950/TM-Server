import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, View } from "react-native";
import { Text } from "@/components/Text";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useChat } from "@/lib/store";
import { supabase, meetingLive, type Channel } from "@/lib/supabase";
import { useNow } from "@/lib/useNow";
import { Empty, useColors } from "@/components/ui";
import { useCall } from "@/lib/calls";
import Conversation from "@/components/Conversation";
import { ChannelTitle, Icon } from "@/components/Icon";
import { isExpoGo } from "@/lib/runtime";

// ?m= scrolls to a message (permalinks, notifications)
export default function ChannelScreen() {
  const C = useColors();
  const { id, m } = useLocalSearchParams<{ id: string; m?: string }>();
  const { me, uid, channels, memberships, channelTitle, dmMembers, meetings, companies, enterCompany } = useChat();
  const now = useNow(15_000);
  const { huddles } = useCall();
  // A permalink, search result or archived channel can open a channel this person isn't in, which the store doesn't
  // hold: it is fetched here (undefined: loading; null: missing or not readable, such as private or another company)
  const known = channels[id];
  const [outside, setOutside] = useState<Channel | null | undefined>(undefined);
  useEffect(() => {
    if (known) return;
    let live = true;
    supabase
      .from("channels")
      .select("*")
      .eq("id", id)
      .maybeSingle()
      .then(async ({ data }) => {
        if (!live) return;
        // In another of the user's workspaces (a link from there): one workspace at a time, so ask before moving this
        // device to it. The app then remounts in that workspace, where the conversation is the user's own.
        const other = data && data.company_id !== me.current_company_id ? companies.find((co) => co.id === data.company_id) : undefined;
        if (other) {
          const go = await new Promise<boolean>((resolve) =>
            Alert.alert(`Switch to ${other.name}?`, `This is in ${other.name}. You can only be in one workspace at a time.`, [
              { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
              { text: "Switch", onPress: () => resolve(true) },
            ], { cancelable: true, onDismiss: () => resolve(false) }),
          );
          if (!go) {
            if (live) router.canGoBack() ? router.back() : router.replace("/");
            return;
          }
          const to = `/c/${id}${m ? `?m=${m}` : ""}`;
          if (await enterCompany(other.id)) setTimeout(() => router.push(to as never), 300);
          return;
        }
        if (live) setOutside(data && data.company_id === me.current_company_id ? (data as Channel) : null);
      });
    return () => {
      live = false;
    };
    // m is read once, when the link opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, known, me.current_company_id, companies, enterCompany]);
  const c = known ?? outside ?? undefined;
  const inCall = huddles[id]?.length ?? 0;
  // A live meeting here already has its own banner with a Join button: no second "Join" strip under it
  const meetingLiveHere = meetings.some((x) => x.channel_id === id && meetingLive(x, now));
  // Your DM with yourself is a notepad, and an archived channel is read-only: no call button in either
  const selfDM = c?.kind === "dm" && !!dmMembers[id]?.length && !(dmMembers[id] ?? []).some((u) => u !== uid);
  const canCall = !isExpoGo && !c?.archived && !selfDM;
  if (!c)
    return outside === null ? (
      <>
        <Stack.Screen options={{ title: "" }} />
        <View style={{ flex: 1, backgroundColor: C.bg, justifyContent: "center" }}>
          <Empty icon="lock" text="This conversation isn't available. It may be private, in another workspace, or no longer exist. Ask someone in it to add you." />
        </View>
      </>
    ) : (
      <>
        <Stack.Screen options={{ title: "" }} />
        <ActivityIndicator style={{ flex: 1 }} />
      </>
    );
  return (
    <>
      <Stack.Screen
        options={{
          title: c.kind === "dm" ? channelTitle(c) : (c.name ?? ""),
          headerTitle: ({ tintColor }) => <ChannelTitle kind={c.kind} text={c.kind === "dm" ? channelTitle(c) : (c.name ?? "")} color={typeof tintColor === "string" ? tintColor : "#fff"} />,
          headerRight: () => (
            <View style={{ flexDirection: "row", gap: 18, alignItems: "center" }}>
              {canCall && (
                <Pressable onPress={() => router.push(`/call/${id}`)} hitSlop={8} accessibilityRole="button" accessibilityLabel={inCall > 0 ? `Join the call, ${inCall} in it` : "Start a voice call"} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Icon name="phone" size={20} color="#fff" />
                  {inCall > 0 && <Text style={{ color: "#fff", fontSize: 16 }}>{inCall}</Text>}
                </Pressable>
              )}
              {canCall && (
                <Pressable onPress={() => router.push(`/call/${id}?video=1`)} hitSlop={8} accessibilityRole="button" accessibilityLabel={inCall > 0 ? "Join the call with video" : "Start a video call"}>
                  <Icon name="video" size={21} color="#fff" />
                </Pressable>
              )}
              {known && !c.archived && c.kind !== "dm" && memberships[id] && (
                <Pressable onPress={() => router.push(`/details/${id}?add=1`)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Add people">
                  <Icon name="user-plus" size={20} color="#fff" />
                </Pressable>
              )}
              {known && (
                <Pressable onPress={() => router.push(`/details/${id}`)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Conversation details">
                  <Icon name="info" size={21} color="#fff" />
                </Pressable>
              )}
            </View>
          ),
        }}
      />
      {canCall && inCall > 0 && !meetingLiveHere && (
        <Pressable onPress={() => router.push(`/call/${id}`)} style={{ backgroundColor: C.greenBg, padding: 8, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 6 }}>
          <Icon name="phone" size={15} color={C.greenText} />
          <Text style={{ color: C.greenText, fontWeight: "700" }}>
            {inCall} {inCall === 1 ? "person is" : "people are"} in a Meet here · Join
          </Text>
        </Pressable>
      )}
      <Conversation key={id} channelId={id} parentId={null} focusId={m} channel={c} />
    </>
  );
}
