import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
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
  const { me, uid, channels, channelTitle, dmMembers, meetings, companies, switchCompany } = useChat();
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
        // In another of the user's workspaces (a notification or link from there): switch this device to it. The
        // conversation then arrives with the reload, or this runs again for the new workspace.
        if (data && data.company_id !== me.current_company_id && companies.some((co) => co.id === data.company_id) && (await switchCompany(data.company_id))) return;
        if (live) setOutside(data && data.company_id === me.current_company_id ? (data as Channel) : null);
      });
    return () => {
      live = false;
    };
  }, [id, known, me.current_company_id, companies, switchCompany]);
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
                <Pressable onPress={() => router.push(`/call/${id}`)} hitSlop={10} accessibilityRole="button" accessibilityLabel={inCall > 0 ? `Join the call, ${inCall} in it` : "Start a call"} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Icon name="headphones" size={20} color="#fff" />
                  {inCall > 0 && <Text style={{ color: "#fff", fontSize: 16 }}>{inCall}</Text>}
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
          <Icon name="headphones" size={15} color={C.greenText} />
          <Text style={{ color: C.greenText, fontWeight: "700" }}>
            {inCall} {inCall === 1 ? "person is" : "people are"} in a Meet here · Join
          </Text>
        </Pressable>
      )}
      <Conversation key={id} channelId={id} parentId={null} focusId={m} channel={c} />
    </>
  );
}
