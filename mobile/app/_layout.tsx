import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import * as Linking from "expo-linking";
import { DefaultTheme, Stack, ThemeProvider as NavThemeProvider, router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import { isAuthRetryableFetchError, type Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { ChatProvider, useChat } from "@/lib/store";
import { friendlyError } from "@/lib/errors";
import { enablePush, routeFor } from "@/lib/push";
import { CallProvider } from "@/lib/calls";
import CallOverlays from "@/components/CallOverlays";
import SignIn from "@/components/SignIn";
import SecurityGate from "@/components/SecurityGate";
import { WorkspacePicker } from "@/components/WorkspacePicker";
import { Button, useColors } from "@/components/ui";
import { useFonts } from "@expo-google-fonts/inter";
import { FONT, INTER_FONTS, Text } from "@/components/Text";
import { isExpoGo } from "@/lib/runtime";
import { ThemeProvider, useThemePref } from "@/lib/theme";
import { KeyboardArea, KeyboardProvider, useKeyboardHeight } from "@/lib/keyboard";
import { useSafeAreaInsets } from "react-native-safe-area-context";

// The branded splash (app.json) stays up until Inter and the saved session are ready, so text never flashes in the system font
SplashScreen.preventAutoHideAsync().catch(() => {});
SplashScreen.setOptions({ fade: true, duration: 200 });

// Clock and signal icons for a page without the navy header: dark on the light page, white on the dark one
const PageStatusBar = () => <StatusBar style={useColors().dark ? "light" : "dark"} />;

const Loading = () => {
  const C = useColors();
  return (
  <View style={{ flex: 1, justifyContent: "center" }}>
    <PageStatusBar />
    <ActivityIndicator color={C.blue} />
  </View>
);
};

// The first load failed (no connection, server error): say so, with a button, instead of spinning forever.
// The store keeps retrying on its own and again when the app returns to the foreground.
// Without retry: the saved sign-in can't be renewed yet, and the auth client tries again by itself.
const LoadFailed = ({ retry }: { retry?: () => void }) => {
  const C = useColors();
  return (
  <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 24, gap: 12 }}>
    <PageStatusBar />
    <Text style={{ fontSize: 17, fontWeight: "700", textAlign: "center" }}>{retry ? "Couldn't load your workspace" : "Can't connect to Workchime"}</Text>
    <Text style={{ color: C.muted, textAlign: "center" }}>Check your connection. We'll keep trying.</Text>
    {retry && <Button title="Try again" onPress={retry} />}
    <ActivityIndicator color={C.blue} />
  </View>
);
};

// The theme (Light / Dark / System, saved on this device) wraps everything, the sign-in screen included. So does the
// keyboard area: on Android every screen shrinks to the space above an open keyboard (see lib/keyboard).
export default function Root() {
  return (
    <ThemeProvider>
      <KeyboardProvider>
        <Page>
          <App />
        </Page>
      </KeyboardProvider>
    </ThemeProvider>
  );
}

const Page = ({ children }: { children: React.ReactNode }) => {
  const C = useColors();
  return <KeyboardArea style={{ backgroundColor: C.bg }}>{children}</KeyboardArea>;
};

function App() {
  const C = useColors();
  const { ready: themeReady } = useThemePref();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // Signed in on this device, but the expired token can't be renewed: no connection, or the server is down
  const [offline, setOffline] = useState(false);
  // Inter (the brand typeface) ships inside the app, so this resolves almost at once; on an error the system font is used
  const [fontsLoaded, fontError] = useFonts(INTER_FONTS);
  // Edge to edge: screens draw under the gesture bar, so the last thing on a page (a Create button, a comment's Edit /
  // Delete) sat on it. Every stack screen is padded by the bottom inset; not while the keyboard is open, since its
  // height (KeyboardArea's padding) already covers the bar. Screens that handle the inset themselves opt out below.
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const ownInsets = { contentStyle: { backgroundColor: C.bg } };

  useEffect(() => {
    // Renewing the token can take half a minute to give up: don't hold the splash screen that long
    const slow = setTimeout(() => setOffline(true), 6000);
    supabase.auth.getSession().then(({ data, error }) => {
      // The session is still saved then, and a later renewal brings it in through the listener below
      if (isAuthRetryableFetchError(error)) setOffline(true);
      else setSession(data.session);
    });
    // INITIAL_SESSION is null both when signed out and when offline; getSession above tells them apart
    const { data } = supabase.auth.onAuthStateChange((e, s) => {
      if (e !== "INITIAL_SESSION") setSession(s);
    });
    return () => {
      clearTimeout(slow);
      data.subscription.unsubscribe();
    };
  }, []);

  const ready = (session !== undefined || offline) && themeReady && (fontsLoaded || !!fontError);
  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => {});
  }, [ready]);

  if (!ready) return null;
  if (session === undefined) return <LoadFailed />;
  // Screens and navigation chrome follow the theme: headers stay navy (deeper in dark, as on the web), the page, tab bar and borders switch
  const navTheme = { ...DefaultTheme, dark: C.dark, colors: { primary: C.blue, background: C.bg, card: C.bg, text: C.text, border: C.line, notification: C.redFill } };
  if (!session)
    return (
      <>
        <PageStatusBar />
        <SignIn />
      </>
    );
  return (
    <NavThemeProvider value={navTheme}>
    <SecurityGate key={session.user.id} loading={<Loading />}>
    <ChatProvider uid={session.user.id} fallback={({ failed, retry }) => (failed ? <LoadFailed retry={retry} /> : <Loading />)}>
      <CallProvider>
      <StatusBar style="light" />
      {isExpoGo && (
        <View style={{ backgroundColor: C.amberBg, padding: 8 }}>
          <Text style={{ color: C.amberText, textAlign: "center", fontSize: 12 }}>
            Expo Go preview: calls and push notifications are disabled.
          </Text>
        </View>
      )}
      <Signals />
      <InWorkspace>
      {/* statusBarStyle: on iOS each stack screen decides this itself, over the <StatusBar> above, and the default is
          black icons in light mode: unreadable on the tabs' navy header */}
      <Stack screenOptions={{ statusBarStyle: "light", headerStyle: { backgroundColor: C.rail }, headerTintColor: C.onRail, contentStyle: { backgroundColor: C.bg, paddingBottom: keyboard > 0 ? 0 : insets.bottom }, headerTitleStyle: { fontFamily: FONT.semibold }, headerBackTitle: "Back", headerBackTitleStyle: { fontFamily: FONT.regular } }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false, ...ownInsets }} />
        <Stack.Screen name="c/[id]" options={ownInsets} />
        <Stack.Screen name="t/[id]" options={{ title: "Thread", ...ownInsets }} />
        <Stack.Screen name="details/[id]" options={{ title: "Details" }} />
        <Stack.Screen name="member/[id]" options={{ title: "Profile" }} />
        <Stack.Screen name="report" options={{ title: "Report" }} />
        <Stack.Screen name="support" options={{ title: "Contact support" }} />
        <Stack.Screen name="browse" options={{ title: "Browse channels" }} />
        <Stack.Screen name="new-channel" options={{ title: "Create a channel", presentation: "modal" }} />
        <Stack.Screen name="new-dm" options={{ title: "New message", presentation: "modal" }} />
        <Stack.Screen name="search" options={{ title: "Search" }} />
        <Stack.Screen name="saved" options={{ title: "Saved" }} />
        <Stack.Screen name="threads" options={{ title: "Threads" }} />
        <Stack.Screen name="status" options={{ title: "Set a status", presentation: "modal" }} />
        <Stack.Screen name="profile" options={{ title: "Edit profile" }} />
        <Stack.Screen name="reminders" options={{ title: "Reminders" }} />
        <Stack.Screen name="meetings" options={{ title: "Meetings" }} />
        <Stack.Screen name="schedule" options={{ title: "Schedule a meeting", presentation: "modal" }} />
        <Stack.Screen name="projects" options={{ title: "Projects" }} />
        <Stack.Screen name="new-project" options={{ title: "Create a project", presentation: "modal" }} />
        <Stack.Screen name="project/[id]" options={{ title: "Project" }} />
        <Stack.Screen name="project-settings/[id]" options={{ title: "Project settings" }} />
        <Stack.Screen name="new-task" options={{ title: "Create a task", presentation: "modal" }} />
        <Stack.Screen name="task/[id]" options={{ title: "Task" }} />
        <Stack.Screen name="tasks" options={{ title: "My tasks" }} />
        <Stack.Screen name="call/[id]" options={{ headerShown: false, presentation: "fullScreenModal", ...ownInsets }} />
        <Stack.Screen name="workspace" options={{ title: "Add a company", presentation: "modal" }} />
        <Stack.Screen name="company" options={{ title: "Company" }} />
        <Stack.Screen name="invite" options={{ title: "Invite people", presentation: "modal" }} />
        <Stack.Screen name="admin" options={{ title: "Admin" }} />
        <Stack.Screen name="super-admin" options={{ title: "Super admin" }} />
        <Stack.Screen name="canvas/[id]" options={{ title: "Canvas" }} />
      </Stack>
      {!isExpoGo && <CallOverlays />}
      </InWorkspace>
      </CallProvider>
    </ChatProvider>
    </SecurityGate>
    </NavThemeProvider>
  );
}

// The app proper only once a workspace is launched: with several and none launched since signing in, the picker
// comes first (as in Slack). One workspace at a time: moving to another unmounts every screen until it has loaded, so
// nothing of the old one carries over. Signals and the call layer stay mounted, so a notification or a call answered on
// the phone's call screen can launch its workspace.
function InWorkspace({ children }: { children: React.ReactNode }) {
  const { needsPick, entering } = useChat();
  return entering ? <Loading /> : needsPick ? <><PageStatusBar /><WorkspacePicker /></> : <>{children}</>;
}

// Registers for push once signed in, and opens the conversation a tapped notification points at
function Signals() {
  const { uid, reload, enterCompany } = useChat();
  const url = Linking.useURL();

  // Invite links opened in the app (workchime://app?invite=…) join the company right away
  useEffect(() => {
    const token = url && new URLSearchParams(url.split("?")[1] ?? "").get("invite");
    if (!token) return;
    supabase.rpc("accept_invite", { p_token: token }).then(async ({ data, error }) => {
      if (error) Alert.alert("Couldn't join", friendlyError(error));
      else if (!data || !(await enterCompany(data))) reload();
    });
  }, [url, reload, enterCompany]);

  useEffect(() => {
    if (!isExpoGo) enablePush();
  }, [uid]);

  return isExpoGo ? null : <PushSignals />;
}

// One workspace at a time: leaving this one for another's notification is asked first
const askSwitch = (name: string) =>
  new Promise<boolean>((resolve) =>
    Alert.alert(`Switch to ${name}?`, `This is in ${name}. You can only be in one workspace at a time.`, [
      { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
      { text: "Switch", onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );

// The workspace a notification belongs to, from its conversation or task: null when it can't be told
async function companyOf(channel: string | null, task: string | null): Promise<string | null> {
  if (channel) return (await supabase.from("channels").select("company_id").eq("id", channel).maybeSingle()).data?.company_id ?? null;
  if (!task) return null;
  const { data } = await supabase.from("tasks").select("projects(company_id)").eq("id", task).maybeSingle();
  const project = data?.projects as { company_id: string } | { company_id: string }[] | null | undefined;
  return (Array.isArray(project) ? project[0] : project)?.company_id ?? null;
}

function PushSignals() {
  const { me, companies, openCompany, needsPick } = useChat();
  const last = Notifications.useLastNotificationResponse();
  // Read when a notification is opened, not as dependencies: a switch changes them and must not reopen it
  const here = useRef({ current: me.current_company_id, companies, openCompany, needsPick });
  here.current = { current: me.current_company_id, companies, openCompany, needsPick };
  useEffect(() => {
    const data = (last?.notification.request.content.data ?? {}) as { url?: string; kind?: string; channel?: string; from?: string; expires?: number };
    if (!last) return;
    // Opens the notification's workspace first: this one when the picker is still up, or (once asked: one workspace
    // at a time) another. The screen then opens with its people and conversations, and a call joins that workspace's
    // call room.
    const go = async (to: string, channel: string | null, task: string | null) => {
      const { current, companies, openCompany, needsPick } = here.current;
      const co = await companyOf(channel, task).catch(() => null);
      const target = co ? companies.find((c) => c.id === co) : undefined;
      const launch = !!target && (co !== current || needsPick);
      if (target && co !== current && !needsPick && !(await askSwitch(target.name))) return;
      if (launch && target && !(await openCompany(target.id))) return;
      // After a launch from the picker the screens mount first
      setTimeout(() => router.push(to), launch ? 300 : 0);
    };
    // An incoming-call push opens the ring screen while the ring is still live; later it's just the conversation
    if (data.kind === "call" && data.channel) {
      if (!data.expires || Date.now() < data.expires) go(`/call/${data.channel}?from=${data.from ?? ""}`, data.channel, null);
      else go(`/c/${data.channel}`, data.channel, null);
      return;
    }
    const to = routeFor(data.url);
    const q = new URLSearchParams((data.url ?? "").split("?")[1] ?? "");
    if (to) go(to, q.get("c") ?? q.get("ring"), q.get("task"));
  }, [last]);

  return null;
}
