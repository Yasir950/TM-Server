import { ActionSheetIOS, Alert, Platform, Pressable, View, type ColorValue } from "react-native";
import { Tabs, router } from "expo-router";
import { dmClosed, useChat } from "@/lib/store";
import { can } from "@/lib/supabase";
import { useSwitchWorkspace } from "@/lib/switchWorkspace";
import { useColors } from "@/components/ui";
import { FONT, Text } from "@/components/Text";
import { Icon, type IconName } from "@/components/Icon";

const ALL: [string, string][] = [
  ["New message", "/new-dm"],
  ["Create a channel", "/new-channel"],
  ["Browse channels", "/browse"],
];
function newMenu(createChannels: boolean) {
  const NEW = ALL.filter(([, to]) => createChannels || to !== "/new-channel");
  if (Platform.OS === "ios")
    ActionSheetIOS.showActionSheetWithOptions({ options: [...NEW.map(([t]) => t), "Cancel"], cancelButtonIndex: NEW.length }, (i) => NEW[i] && router.push(NEW[i][1]));
  // Android's Alert shows at most three buttons (a Cancel after them was dropped): back or a tap outside cancels
  else Alert.alert("New", undefined, NEW.map(([text, to]) => ({ text, onPress: () => router.push(to) })), { cancelable: true });
}

const icon = (name: IconName) => ({ color }: { color: ColorValue }) => <Icon name={name} size={22} color={typeof color === "string" ? color : undefined} />;

export default function TabsLayout() {
  const C = useColors();
  const { unread, threadUnread, channels, memberships, previews, me, company, companies, companyUnread, notifications } = useChat();
  const switchWorkspace = useSwitchWorkspace();
  // Something new in another workspace: a dot beside the workspace name, which opens the switcher
  const elsewhere = companies.some((c) => c.id !== company?.id && (companyUnread[c.id]?.unread || companyUnread[c.id]?.mentions));
  const activity =
    Object.entries(unread).reduce((n, [id, u]) => n + (memberships[id]?.muted || channels[id]?.kind === "dm" ? 0 : u.mentions), 0) +
    Object.values(threadUnread).reduce((n, t) => n + t.mentions, 0) +
    notifications.filter((x) => !x.read_at).length;
  const dmUnread = Object.entries(unread).filter(([id, u]) => channels[id]?.kind === "dm" && u.unread && !memberships[id]?.muted && !dmClosed(memberships[id], previews[id])).length;
  // The tab bar steps aside for the keyboard: on Android it would otherwise sit on top of it, padded by an inset that
  // grows to the keyboard's height
  return (
    <Tabs screenOptions={{ tabBarHideOnKeyboard: true, headerStyle: { backgroundColor: C.rail }, headerTintColor: C.onRail, headerTitleStyle: { fontFamily: FONT.semibold }, tabBarStyle: { backgroundColor: C.rail, borderTopColor: "rgba(255,255,255,0.14)" }, tabBarLabelStyle: { fontFamily: FONT.medium }, tabBarBadgeStyle: { fontFamily: FONT.semibold, fontSize: 11, backgroundColor: C.redFill, color: "#ffffff" }, tabBarActiveTintColor: "#ffffff", tabBarInactiveTintColor: "#c7cbf0" }}>
      <Tabs.Screen
        name="index"
        options={{
          title: company?.name ?? "Home",
          // Tapping the workspace name switches workspace (back to the picker), as in Slack; one workspace: just the name
          headerTitle: ({ children, tintColor }) => (
            <Pressable onPress={switchWorkspace ?? undefined} disabled={!switchWorkspace} hitSlop={8} accessibilityRole={switchWorkspace ? "button" : "header"} accessibilityLabel={`${children}. Switch workspace${elsewhere ? ", new activity in another workspace" : ""}`} style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 240 }}>
              <Text style={{ color: tintColor, fontSize: 17, fontFamily: FONT.semibold, flexShrink: 1 }} numberOfLines={1}>
                {children}
              </Text>
              {switchWorkspace && <Icon name="chevron-down" size={16} color={typeof tintColor === "string" ? tintColor : "#fff"} />}
              {elsewhere && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: C.redFill }} />}
            </Pressable>
          ),
          tabBarLabel: "Home",
          tabBarIcon: icon("home"),
          headerRight: () => (
            <Pressable onPress={() => newMenu(can(me, company, "create_channels"))} hitSlop={10} style={{ marginRight: 16 }} accessibilityRole="button" accessibilityLabel="New message or channel">
              <Icon name="plus" size={24} color="#fff" />
            </Pressable>
          ),
        }}
      />
      <Tabs.Screen name="dms" options={{ title: "Direct messages", tabBarLabel: "DMs", tabBarIcon: icon("message-square"), tabBarBadge: dmUnread || undefined }} />
      <Tabs.Screen name="activity" options={{ title: "Activity", tabBarIcon: icon("bell"), tabBarBadge: activity || undefined }} />
      <Tabs.Screen name="you" options={{ title: "You", tabBarIcon: icon("user") }} />
    </Tabs>
  );
}
