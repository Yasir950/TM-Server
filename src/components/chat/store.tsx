"use client";

import { createContext, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, friendlyError, setActiveCompany, displayName, withMentionNames, inDnd, meetingEnd, meetingLive, mentionsMe, type Channel, type Company, type Meeting, type Member, type Membership, type Message, type Plan, type Profile, type Project, type AppNotification } from "@/lib/supabase";
import { APP_NAME, CALL, call } from "@/lib/brand";
import { setCustomEmoji } from "@/lib/emoji";
import { plainText, timeOf } from "@/lib/format";
import { enablePush, focusApp } from "@/lib/push";
import { appPath } from "@/lib/domains";
import { askConfirm, LoadingScreen, showAlert } from "../ui";
import { promptUpgrade } from "./Upgrade";
import { brandVars } from "@/lib/brand-color";
import { setAdminTab } from "./adminTab";
import { connectedMessage } from "./Integrations";
import { emitResync, onResync } from "./useMessages";

type Unread = Record<string, { unread: number; mentions: number }>;
// Keyed by thread parent id; only threads the user follows (started, replied to, or mentioned in)
type ThreadUnread = Record<string, { channelId: string; unread: number; mentions: number }>;
type Preview = { body: string; user_id: string; created_at: string; bot_name?: string | null };
export type View = "threads" | "saved" | "search" | "reminders" | "meetings" | "projects" | "tasks" | "reports" | "admin" | "tracking" | "members" | "company" | "platform" | null;
export type Thread = { id: string; channelId: string };
export type ChatTab = "home" | "dms" | "activity";
export type DetailsTab = "about" | "members";
type NavigationLocation = { tab: ChatTab; activeId: string | null; focusId: string | null; view: View; query: string; projectId: string | null };
type NavigationHistory = { entries: NavigationLocation[]; index: number };
// meeting: set when the ring is a scheduled meeting starting, rather than someone calling
export type Ring = { channelId: string; from: string; title: string; meeting?: string };
// In-app notification card; from is the sender's user id (absent for bots)
// ttl: how long it stays up in ms (7 s if left out); the card itself times it, pausing while hovered or focused (Chat.tsx)
export type Toast = { id: string; title: string; body: string; from?: string; onOpen: () => void; ttl?: number };

type ChatState = {
  me: Profile;
  profiles: Record<string, Profile>;
  // Null until the user creates or joins a company
  company: Company | null;
  // The current company's plan and its limits (null until there is a company)
  plan: Plan | null;
  companies: Company[];
  // Unread conversations and mentions in each of the user's other workspaces, for the switcher's badges
  companyUnread: Record<string, { unread: number; mentions: number }>;
  members: Record<string, Member>;
  // Platform operator: sees every company and is owner of each (supabase/migrations/*_super_admin.sql)
  superAdmin: boolean;
  // People this person blocked (user_blocks): their messages are hidden and they don't notify or ring
  blocked: Set<string>;
  setBlocked: (userId: string, on: boolean) => Promise<void>;
  // In-place switch, for the platform console (super admins open any company); everyone else uses enterCompany
  switchCompany: (id: string) => Promise<boolean>;
  // Several workspaces and none launched on this device since signing in: the workspace picker comes first (as in
  // Slack), and no workspace's calls, presence or notifications run until one is launched
  needsPick: boolean;
  openCompany: (id: string) => Promise<boolean>;
  // Leaves this workspace for the picker (one workspace at a time, as in Slack)
  switchWorkspace: () => Promise<void>;
  // Opens a workspace just created or joined: the app starts over in it
  enterCompany: (id: string) => Promise<boolean>;
  // The docked right pane shows one of: a thread, a member's profile, or a channel's details
  // User whose profile is open
  memberCard: string | null;
  showMember: (id: string | null) => void;
  // Channel whose details are open, and the tab they opened on (the header's member faces open Members)
  channelDetails: string | null;
  channelDetailsTab: DetailsTab;
  showChannelDetails: (id: string | null, tab?: DetailsTab) => void;
  channels: Record<string, Channel>;
  memberships: Record<string, Membership>;
  dmMembers: Record<string, string[]>;
  unread: Unread;
  threadUnread: ThreadUnread;
  previews: Record<string, Preview>;
  online: Set<string>;
  away: Set<string>;
  activeId: string | null;
  thread: Thread | null;
  focusId: string | null;
  view: View;
  query: string;
  tab: ChatTab;
  setTab: (tab: ChatTab, clearView?: boolean) => void;
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => void;
  goForward: () => void;
  exitToList: () => void;
  // Bumped by every setView("search"), so searching the same words again re-runs the search
  searchRun: number;
  huddle: string | null;
  // Set when this tab rejoined its call after a reload, with the state it had
  huddleResume: HuddleResume | null;
  // A call this user is in from another tab of this browser; only one tab holds the connection
  huddleElsewhere: string | null;
  // Moves the call from the other tab into this one, or hangs it up there
  takeHuddleHere: () => void;
  leaveHuddleElsewhere: () => void;
  // Channel id → ids of the people currently in its huddle, across the workspace
  huddles: Record<string, string[]>;
  ring: Ring | null;
  huddleNotice: string | null;
  // People rung for the current huddle in the last 30 seconds who haven't declined
  ringing: Set<string>;
  toasts: Toast[];
  dismissToast: (id: string) => void;
  // video: join with the camera on (the video call button)
  setHuddle: (channelId: string | null, video?: boolean) => void;
  huddleVideo: boolean;
  inviteToHuddle: (userIds: string[]) => void;
  dismissRing: (decline?: boolean) => void;
  huddleName: (channelId: string) => string;
  // Meetings in the current company from the last week on, that the user is invited to or can see
  meetings: Meeting[];
  reloadMeetings: () => Promise<void>;
  // Projects in the current company the user can see (they're in it, or they're a company admin)
  projects: Project[];
  reloadProjects: () => Promise<void>;
  // Project whose board the "projects" view shows; null shows the list of projects
  projectId: string | null;
  openProject: (id: string | null) => void;
  // Task open in the task dialog, over whatever view is showing
  taskId: string | null;
  openTask: (id: string | null) => void;
  // Reports, for a period when opened from a scheduled report's notification or email
  reportRange: { from: string; to: string } | null;
  openReports: (range?: { from: string; to: string }) => void;
  // Saved notifications (task assignments) in the current company, newest first
  notifications: AppNotification[];
  markNotificationsRead: (ids?: string[]) => void;
  setActive: (id: string | null, focusId?: string | null) => void;
  setThread: (t: Thread | null) => void;
  setView: (v: View, query?: string) => void;
  markRead: (channelId: string) => void;
  markUnread: (m: Message) => void;
  markThreadRead: (parentId: string) => void;
  updateMembership: (channelId: string, patch: Partial<Membership>) => Promise<void>;
  reload: () => Promise<void>;
  channelTitle: (c?: Channel) => string;
};

const Ctx = createContext<ChatState | null>(null);
export const useChat = () => useContext(Ctx)!;

// A DM this person closed, with nothing newer since: left out of the sidebar and the DM list. A new message brings it
// back on its own; opening it (ChannelView) clears hidden_at.
export const dmClosed = (mem?: Membership, preview?: Preview) =>
  !!mem?.hidden_at && !(preview && Date.parse(preview.created_at) > Date.parse(mem.hidden_at));

// Your own DM (notes to self, like Slack's and WhatsApp's "you" chat): a DM with nobody in it but you. It stays pinned
// first in the DM lists and can't be closed.
export const isSelfDm = (c: Channel | undefined, members: Record<string, string[]>) => c?.kind === "dm" && members[c.id]?.length === 1;

// Closes a DM for this person only. It is stamped with its latest message's time (the server's clock, not this
// device's, so a skewed clock can't swallow the next message); one that is open is left first.
export function useCloseDm() {
  const { activeId, previews, setActive, updateMembership } = useChat();
  return (id: string) => {
    if (id === activeId) setActive(null);
    updateMembership(id, { hidden_at: previews[id]?.created_at ?? new Date().toISOString() });
  };
}

// The company's room for huddle presence and rings (private topic huddles:<company id>, authorized by
// can_use_topic() in the database), opened by ChatProvider
const huddleChannel = () => supabase.getChannels().find((c) => c.topic.startsWith("realtime:huddles:"));
// One tab or device's entry in huddles presence; tab and at are absent from older clients
type HuddleMeta = { channel: string | null; tab?: string; at?: number };

// Answered or declined here: this user's other tabs and devices stop ringing, closed ones through Web Push
function ringHandled(uid: string, channelId: string, answered: boolean) {
  huddleChannel()?.send({ type: "broadcast", event: "ring-handled", payload: { to: uid, channelId } });
  supabase.rpc("push_ring_handled", { p_channel: channelId, p_answered: answered }).then();
}

// A reload keeps the call: Huddle saves it when the page goes away and the reloaded tab rejoins it.
// Read once per page load, so a later remount of ChatProvider doesn't rejoin again.
export type HuddleResume = { channelId: string; muted: boolean };
export const RESUME_KEY = "tm:huddle-resume";
const RESUME_WINDOW = 60_000;
let pendingResume: HuddleResume | null = (() => {
  if (typeof window === "undefined") return null;
  try {
    const r = JSON.parse(sessionStorage.getItem(RESUME_KEY) ?? "null");
    sessionStorage.removeItem(RESUME_KEY);
    if (r && typeof r.channelId === "string" && typeof r.at === "number" && Date.now() - r.at < RESUME_WINDOW) return { channelId: r.channelId, muted: !!r.muted };
  } catch {}
  return null;
})();

// One call per browser. Tabs of the same user talk over a BroadcastChannel: the tab that joins a call
// announces it, and every other tab stops ringing for it and drops any call of its own.
const TAB = Math.random().toString(36).slice(2);
type TabMessage =
  | { type: "hello" }
  | { type: "joined"; tab: string; channelId: string }
  | { type: "left"; tab: string }
  | { type: "leave"; tab: string }
  | { type: "dismiss"; channelId: string };
let tabChannel: BroadcastChannel | null = null;
const toTabs = (m: TabMessage) => tabChannel?.postMessage(m);
// Set while this tab hands its call to another tab, so leaving it doesn't log the call as ended
export const huddleHandoff = { current: false };

// True the first time it is called for a key in this browser, so reloads and other tabs don't repeat a ring
function once(key: string) {
  try {
    if (localStorage.getItem(`tm:meeting:${key}`)) return false;
    localStorage.setItem(`tm:meeting:${key}`, "1");
  } catch {}
  return true;
}

// How long after a meeting starts invitees still get rung when they come online
const RING_WINDOW = 10 * 60_000;
// sessionStorage: this tab asked for the workspace picker ("Switch workspace"), so a super admin, who otherwise opens
// straight into a company, sees it too
const PICK_AGAIN = "tm-pick-again";
const HEADS_UP = 5 * 60_000;

// Soft two-note chime, generated so no audio asset is needed
function chime() {
  try {
    const ac = new AudioContext();
    [660, 880].forEach((f, i) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.frequency.value = f;
      o.type = "sine";
      const t = ac.currentTime + i * 0.12;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.08, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      o.connect(g).connect(ac.destination);
      o.start(t);
      o.stop(t + 0.4);
    });
  } catch {}
}

export function ChatProvider({ session, children }: { session: Session; children: React.ReactNode }) {
  const uid = session.user.id;
  const [profiles, setProfiles] = useState<Record<string, Profile>>({});
  const [channels, setChannels] = useState<Record<string, Channel>>({});
  const [memberships, setMemberships] = useState<Record<string, Membership>>({});
  const [dmMembers, setDmMembers] = useState<Record<string, string[]>>({});
  const [unread, setUnread] = useState<Unread>({});
  const [allThreadUnread, setThreadUnread] = useState<ThreadUnread>({});
  // Only this workspace's threads, like the conversations: thread_unreads() may answer for all of the person's workspaces
  const threadUnread = useMemo(() => Object.fromEntries(Object.entries(allThreadUnread).filter(([, t]) => memberships[t.channelId])), [allThreadUnread, memberships]);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [away, setAway] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState<string | null>(null);
  // A conversation opened on purpose (link, search result, Browse channels, Back/Forward) is shown even when the user
  // isn't a member: ChannelView then previews a public channel with Join, or says it isn't available. One restored
  // from the last session is only shown while it is still one of the user's channels.
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [tab, setTabState] = useState<ChatTab>("home");
  const [thread, setThread] = useState<Thread | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [view, setViewState] = useState<View>(null);
  const [query, setQuery] = useState("");
  const [searchRun, setSearchRun] = useState(0);
  const [huddleResume, setHuddleResume] = useState<HuddleResume | null>(() => pendingResume);
  const [huddle, setHuddleState] = useState<string | null>(() => pendingResume?.channelId ?? null);
  const [huddleVideo, setHuddleVideo] = useState(false);
  useEffect(() => {
    pendingResume = null;
  }, []);
  // The call another tab of this browser holds: { tab, channelId }
  const [elsewhere, setElsewhere] = useState<{ tab: string; channelId: string } | null>(null);
  const [huddles, setHuddles] = useState<Record<string, string[]>>({});
  // Read by the ring timeout, which outlives the render that set it
  const huddlesRef = useRef(huddles);
  huddlesRef.current = huddles;
  const [ring, setRing] = useState<Ring | null>(null);
  // The browser notification shown for the current ring, closed when the ring ends
  const ringNote = useRef<Notification | null>(null);
  // When this tab joined its current call: of two of this user's devices in one call, the later join keeps it
  const joinedAt = useRef(0);
  const [huddleNotice, setHuddleNotice] = useState<string | null>(null);
  // User id → when they were last rung for the current huddle
  const [rung, setRung] = useState<Record<string, number>>({});
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Names of huddles this user was invited to in conversations they can't see
  const [huddleTitles, setHuddleTitles] = useState<Record<string, string>>({});
  const [company, setCompany] = useState<Company | null>(null);
  // Kept with the company it belongs to, so a switch never shows the last workspace's limits
  const [planRow, setPlanRow] = useState<{ company: string; plan: Plan } | null>(null);
  const plan = company && planRow?.company === company.id ? planRow.plan : null;
  const planEnds = plan?.trial_ends_at ?? plan?.grace_ends_at;
  // Pro: the workspace's own name and color in place of Workchime's
  const brandName = (plan?.branding && company?.name) || APP_NAME;
  const brandColor = (plan?.branding && company?.brand_color) || null;
  useEffect(() => {
    if (!brandColor) return;
    const root = document.documentElement.style;
    const vars = Object.entries(brandVars(brandColor));
    for (const [name, value] of vars) root.setProperty(name, value);
    return () => vars.forEach(([name]) => root.removeProperty(name));
  }, [brandColor]);
  const [needsPick, setNeedsPick] = useState(false);
  // Read by the realtime handlers, which outlive the render that set it
  const needsPickRef = useRef(needsPick);
  useEffect(() => {
    needsPickRef.current = needsPick;
  }, [needsPick]);
  // Presence, rings and call rooms are scoped to this company, and only once it is launched
  const realtimeCompany = needsPick ? null : (company?.id ?? null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const companiesRef = useRef(companies);
  useEffect(() => {
    companiesRef.current = companies;
  }, [companies]);
  const [companyUnread, setCompanyUnread] = useState<Record<string, { unread: number; mentions: number }>>({});
  const [members, setMembers] = useState<Record<string, Member>>({});
  const [superAdmin, setSuperAdmin] = useState(false);
  const [blocked, setBlockedIds] = useState<Set<string>>(new Set());
  const [memberCard, setMemberCard] = useState<string | null>(null);
  const [channelDetails, setChannelDetails] = useState<string | null>(null);
  const [channelDetailsTab, setChannelDetailsTab] = useState<DetailsTab>("about");
  const [allMeetings, setAllMeetings] = useState<Meeting[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [reportRange, setReportRange] = useState<{ from: string; to: string } | null>(null);
  const [allNotifications, setAllNotifications] = useState<AppNotification[]>([]);
  const [loaded, setLoaded] = useState(false);
  // A conversation marked unread keeps its read cursor until the user navigates away
  const [heldRead, setHeldRead] = useState<string | null>(null);
  const [navigation, setNavigation] = useState<NavigationHistory>({
    entries: [{ tab: "home", activeId: null, focusId: null, view: null, query: "", projectId: null }],
    index: 0,
  });
  const currentNavigation = useMemo<NavigationLocation>(
    () => ({
      tab,
      activeId,
      focusId,
      view,
      query: view === "search" ? query : "",
      projectId: view === "projects" ? projectId : null,
    }),
    [tab, activeId, focusId, view, query, projectId],
  );
  const recordNavigation = useCallback((next: NavigationLocation) => {
    setNavigation((stack) => {
      const entries = stack.entries.slice(0, stack.index + 1);
      entries[stack.index] = currentNavigation;
      const previous = entries[stack.index];
      if (
        previous.tab === next.tab &&
        previous.activeId === next.activeId &&
        previous.focusId === next.focusId &&
        previous.view === next.view &&
        previous.query === next.query &&
        previous.projectId === next.projectId
      ) return stack;
      entries.push(next);
      return { entries, index: entries.length - 1 };
    });
  }, [currentNavigation]);
  const moveTo = useCallback((index: number) => {
    const stack = navigation;
    if (index < 0 || index >= stack.entries.length || index === stack.index) return;
    setNavigation({ ...stack, index });
    const destination = stack.entries[index];
    setTabState(destination.tab);
    setHeldRead(null);
    setActiveId(destination.activeId);
    setOpenedId(destination.activeId);
    setFocusId(destination.focusId);
    setViewState(destination.view);
    setQuery(destination.query);
    setProjectId(destination.projectId);
    setThread(null);
    setChannelDetails(null);
    if (destination.view === "search") setSearchRun((n) => n + 1);
  }, [navigation]);

  // The browser's history mirrors this stack (state.tmNav is the entry's index), so a phone's system Back, the browser's
  // Back button and mouse back buttons step through screens the way the arrows do, instead of leaving the app.
  // historyIndex is the entry the browser is on; Next.js keeps its own router state on entries made with pushState.
  const historyIndex = useRef(0);
  useEffect(() => {
    if (historyIndex.current === navigation.index) return;
    // One browser entry per step: several navigations in one render (a tab switch plus opening a conversation) move
    // the index by more than one, and a single push left the browser short, so Back eventually walked out of the app
    if (navigation.index > historyIndex.current)
      for (let i = historyIndex.current + 1; i <= navigation.index; i++) window.history.pushState({ tmNav: i }, "");
    else window.history.replaceState({ tmNav: navigation.index }, "");
    historyIndex.current = navigation.index;
  }, [navigation]);
  const onPopState = useEffectEvent((e: PopStateEvent) => {
    const target = typeof e.state?.tmNav === "number" ? e.state.tmNav : 0;
    // Entries left over from before a company switch (which resets the stack) land on the nearest one that exists
    const index = Math.min(target, navigation.entries.length - 1);
    historyIndex.current = index;
    if (index !== target) window.history.replaceState({ tmNav: index }, "");
    moveTo(index);
  });
  useEffect(() => {
    const onPop = (e: PopStateEvent) => onPopState(e);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // The arrows go through the browser's history while it is in step, so both stay on the same entry
  const inStep = () => historyIndex.current === navigation.index && window.history.state?.tmNav === navigation.index;
  const goBack = useCallback(() => {
    if (navigation.index === 0) return;
    if (inStep()) window.history.back();
    else moveTo(navigation.index - 1);
    // inStep only reads the browser's history and a ref, at call time
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, moveTo]);
  const goForward = useCallback(() => {
    if (navigation.index >= navigation.entries.length - 1) return;
    if (inStep()) window.history.forward();
    else moveTo(navigation.index + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, moveTo]);
  const resetNavigation = useCallback(() => {
    const initial = { tab, activeId: null, focusId: null, view: null, query: "", projectId: null };
    setNavigation({ entries: [initial], index: 0 });
  }, [tab]);

  // Realtime callbacks read the latest state through this ref
  const live = useRef({ activeId, memberships, channels, profiles, thread, threadUnread, dmMembers, huddle, huddles, huddleTitles, ring, elsewhere, blocked });
  useEffect(() => {
    live.current = { activeId, memberships, channels, profiles, thread, threadUnread, dmMembers, huddle, huddles, huddleTitles, ring, elsewhere, blocked };
  }, [activeId, memberships, channels, profiles, thread, threadUnread, dmMembers, huddle, huddles, huddleTitles, ring, elsewhere, blocked]);

  const loadThreadUnread = useCallback(async () => {
    const { data } = await supabase.rpc("thread_unreads");
    const next: ThreadUnread = Object.fromEntries(
      (data ?? []).map((r: { message_id: string; channel_id: string; unread: number; mentions: number }) => [
        r.message_id,
        { channelId: r.channel_id, unread: Number(r.unread), mentions: Number(r.mentions) },
      ]),
    );
    setThreadUnread(next);
    return next;
  }, []);

  // Each reload takes a number; only the newest one may write state, so a slow older reload never overwrites newer data
  const reloadSeq = useRef(0);
  // Membership changes the user just made. A reload that began before the write was saved may have read the old row,
  // so these are laid over its result. `settled` is the reload number at the time the write finished (Infinity while it is still running).
  const pendingMem = useRef(new Map<string, { patch: Partial<Membership>; settled: number; token: object }>());

  const companyUnreadTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const loadCompanyUnread = useCallback(async () => {
    const { data, error } = await supabase.rpc("company_unreads");
    if (error) return;
    setCompanyUnread(
      Object.fromEntries((data ?? []).map((r: { company_id: string; unread_channels: number; mentions: number }) => [r.company_id, { unread: Number(r.unread_channels), mentions: Number(r.mentions) }])),
    );
  }, []);
  // Batched, for events that may belong to another workspace
  const refreshCompanyUnread = useCallback(() => {
    clearTimeout(companyUnreadTimer.current);
    companyUnreadTimer.current = setTimeout(loadCompanyUnread, 1500);
  }, [loadCompanyUnread]);

  // The workspace this tab shows. A person can belong to several. The one launched last on this device is remembered
  // (localStorage, and sessionStorage so each tab keeps its own); signing in or out forgets it
  // (forgetWorkspaceChoice), so after signing in someone with several workspaces picks one first, as in Slack.
  const companyKey = `tm-company:${uid}`;
  const activeCompanyRef = useRef<string | null>(null);
  // The workspace launched in this tab (null: none yet)
  const launchedRef = useRef<string | null | undefined>(undefined);
  const remember = useCallback(
    (id: string) => {
      launchedRef.current = id;
      try {
        sessionStorage.setItem(companyKey, id);
        localStorage.setItem(companyKey, id);
        sessionStorage.removeItem(PICK_AGAIN);
      } catch {}
      setNeedsPick(false);
    },
    [companyKey],
  );
  const pickCompany = useCallback(
    (cos: Company[], fallback: string | null, sa: boolean) => {
      const ids = new Set(cos.map((c) => c.id));
      if (launchedRef.current === undefined) {
        let stored: (string | null)[] = [];
        try {
          stored = [sessionStorage.getItem(companyKey), localStorage.getItem(companyKey)];
        } catch {}
        launchedRef.current = stored.find((id) => id && ids.has(id)) ?? null;
      }
      // The launched workspace went away (left, removed, deactivated, deleted): pick again
      if (launchedRef.current && !ids.has(launchedRef.current)) launchedRef.current = null;
      // One workspace (or a super admin, who can open every company, unless they asked for the picker): nothing to choose
      let again = false;
      try {
        again = !!sessionStorage.getItem(PICK_AGAIN);
      } catch {}
      if (!launchedRef.current && (cos.length === 1 || (sa && !again && cos.length > 0))) launchedRef.current = (sa && fallback && ids.has(fallback) ? fallback : cos[0].id);
      const co = launchedRef.current ?? (fallback && ids.has(fallback) ? fallback : (cos[0]?.id ?? null));
      setNeedsPick(!launchedRef.current && cos.length > 1);
      activeCompanyRef.current = co;
      setActiveCompany(co);
      return co;
    },
    [companyKey],
  );

  const reload = useCallback(async () => {
    const seq = ++reloadSeq.current;
    // First which workspace: everything after it (directory, channels) is that workspace's
    const [{ data: own }, { data: cos }, { data: sa }] = await Promise.all([
      supabase.from("profiles").select("current_company_id").eq("id", uid).maybeSingle(),
      supabase.from("companies").select("*").order("name"),
      supabase.rpc("is_super_admin"),
    ]);
    // Every company the user is active in (super admins: every company)
    const mine = cos ?? [];
    const before = activeCompanyRef.current;
    const co = pickCompany(mine, own?.current_company_id ?? null, !!sa);
    // The workspace on screen went away (left, removed, deactivated, deleted) and another one took its place:
    // nothing open belongs to it any more
    if (before && co && before !== co) {
      setActiveId(null);
      setOpenedId(null);
      setThread(null);
      setMemberCard(null);
      setChannelDetails(null);
      setViewState(null);
      setProjectId(null);
      setTaskId(null);
    }
    const [{ data: profs }, { data: allMems }, { data: counts }, { data: prev }, { data: dir }, , { data: planData }, , { data: blockRows }, { data: emojiRows }] = await Promise.all([
      supabase.from("profiles").select("*"),
      supabase.from("channel_members").select("*").eq("user_id", uid),
      supabase.rpc("unread_counts"),
      supabase.rpc("channel_previews"),
      supabase.rpc("company_directory"),
      loadThreadUnread(),
      supabase.rpc("workspace_plan"),
      loadCompanyUnread(),
      supabase.from("user_blocks").select("blocked_id"),
      supabase.from("custom_emoji").select("name, url").eq("company_id", co ?? crypto.randomUUID()).order("name"),
    ]);
    // Super admins get every conversation in the company so they can open any of them; the sidebar still lists only their own
    const chanQuery = supabase.from("channels").select("*").eq("company_id", co ?? crypto.randomUUID());
    const { data: chans } = await (sa ? chanQuery : chanQuery.in("id", (allMems ?? []).map((m) => m.channel_id)));
    const { data: dmRows } = await supabase
      .from("channel_members")
      .select("channel_id,user_id")
      .in("channel_id", (chans ?? []).filter((c) => c.kind === "dm").map((c) => c.id));
    // Only the current company's people and conversations are shown
    const inCo = new Set((chans ?? []).map((c) => c.id));
    const mems = (allMems ?? []).filter((m) => inCo.has(m.channel_id));
    const dirMap: Record<string, Member> = Object.fromEntries(((dir ?? []) as Member[]).map((m) => [m.user_id, m]));
    if (seq !== reloadSeq.current) return;
    const memMap: Record<string, Membership> = Object.fromEntries(mems.map((m) => [m.channel_id, m]));
    for (const [id, p] of pendingMem.current) {
      if (seq > p.settled) pendingMem.current.delete(id); // this reload began after the write was saved, so its data already includes it
      else if (memMap[id]) memMap[id] = { ...memMap[id], ...p.patch };
    }
    setSuperAdmin(!!sa);
    // A failed fetch keeps the blocks we have
    if (blockRows) setBlockedIds(new Set(blockRows.map((b) => b.blocked_id as string)));
    setCompanies(mine);
    setCompany(mine.find((c) => c.id === co) ?? null);
    if (emojiRows) setCustomEmoji(Object.fromEntries(emojiRows.map((e) => [e.name as string, e.url as string])));
    // A failed fetch keeps the plan we have
    if (planData && co) setPlanRow({ company: co, plan: planData as Plan });
    setMembers(dirMap);
    // The database treats super admins as owner of every company
    setProfiles(
      Object.fromEntries(
        (profs ?? [])
          .filter((p) => p.id === uid || dirMap[p.id])
          // The account's current_company_id is its last-used workspace; on this tab, the one on screen
          .map((p) => [p.id, { ...p, role: p.id === uid && sa ? "owner" : (dirMap[p.id]?.role ?? "member"), ...(p.id === uid && co ? { current_company_id: co } : {}) }]),
      ),
    );
    setMemberships(memMap);
    setChannels(Object.fromEntries((chans ?? []).map((c) => [c.id, c])));
    const dm: Record<string, string[]> = {};
    const dmIds = new Set((chans ?? []).filter((c) => c.kind === "dm").map((c) => c.id));
    for (const r of dmRows ?? []) if (dmIds.has(r.channel_id)) (dm[r.channel_id] ??= []).push(r.user_id);
    setDmMembers(dm);
    setPreviews(Object.fromEntries((prev ?? []).map((p: Preview & { channel_id: string }) => [p.channel_id, p])));
    setUnread(
      Object.fromEntries(
        (counts ?? []).map((r: { channel_id: string; unread: number; mentions: number }) => [
          r.channel_id,
          { unread: Number(r.unread), mentions: Number(r.mentions) },
        ]),
      ),
    );
    setLoaded(true);
  }, [uid, loadThreadUnread, loadCompanyUnread, pickCompany]);

  const switchCompany = useCallback(
    async (id: string) => {
      // Also the account's last-used workspace, which new devices open on; it checks membership too
      const { error } = await supabase.rpc("switch_company", { p_company: id });
      if (error) {
        showAlert(error.message);
        return false;
      }
      activeCompanyRef.current = id;
      setActiveCompany(id);
      remember(id);
      try {
        // The last conversation belongs to the workspace being left
        localStorage.removeItem("tm:active");
      } catch {}
      setActiveId(null);
      setOpenedId(null);
      setThread(null);
      setMemberCard(null);
      setChannelDetails(null);
      setViewState(null);
      setProjectId(null);
      resetNavigation();
      setTaskId(null);
      await reload();
      return true;
    },
    [reload, resetNavigation, remember],
  );

  // A trial or a payment's grace period runs out while the app is open: pick up the new limits then
  useEffect(() => {
    if (!planEnds) return;
    // setTimeout overflows past ~24.8 days
    const t = setTimeout(reload, Math.min(Math.max(Date.parse(planEnds) - Date.now(), 0) + 2000, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [planEnds, reload]);

  // One workspace at a time, as in Slack: opening another one starts the app over in it (a fresh page), so nothing of
  // the one before (realtime rooms, a call, open panes, half-loaded data) carries over. `search` is a link to open there.
  const enterCompany = useCallback(
    async (id: string, search = "") => {
      const { error } = await supabase.rpc("switch_company", { p_company: id });
      if (error) {
        showAlert(error.message);
        return false;
      }
      try {
        sessionStorage.setItem(companyKey, id);
        localStorage.setItem(companyKey, id);
        sessionStorage.removeItem(PICK_AGAIN);
        // The last conversation belongs to the workspace being left
        if (id !== activeCompanyRef.current) localStorage.removeItem("tm:active");
      } catch {}
      location.replace(appPath("/") + search);
      return true;
    },
    [companyKey],
  );

  // From the workspace picker: open this workspace, always starting the app over in it
  const openCompany = enterCompany;

  // "Switch workspace": back to the picker on a fresh page (which also leaves any call), choosing again from there
  const switchWorkspace = useCallback(async () => {
    if (live.current.huddle && !(await askConfirm(`You'll leave the ${call} you're in.`, { title: "Switch workspace?", confirmLabel: "Switch" }))) return;
    try {
      sessionStorage.removeItem(companyKey);
      localStorage.removeItem(companyKey);
      sessionStorage.setItem(PICK_AGAIN, "1");
    } catch {}
    location.replace(appPath("/"));
  }, [companyKey]);

  // A link or notification from another of the user's workspaces: ask before leaving this one (none launched yet,
  // behind the picker: just open it there)
  const offerCompany = useCallback(
    async (id: string, params: URLSearchParams) => {
      const name = companiesRef.current.find((c) => c.id === id)?.name ?? "another workspace";
      if (!needsPickRef.current && !(await askConfirm(`This is in ${name}. You can only be in one workspace at a time${live.current.huddle ? `, and you'll leave the ${call} you're in` : ""}.`, { title: `Switch to ${name}?`, confirmLabel: "Switch" }))) return;
      enterCompany(id, `?${params}`);
    },
    [enterCompany],
  );

  const markThreadRead = useCallback(
    (parentId: string) => {
      setThreadUnread((t) => {
        if (!t[parentId]) return t;
        const next = { ...t };
        delete next[parentId];
        return next;
      });
      supabase.from("thread_reads").upsert({ user_id: uid, message_id: parentId, last_read_at: new Date().toISOString() }).then();
    },
    [uid],
  );

  const markRead = useCallback(
    (channelId: string) => {
      if (heldRead === channelId) return;
      const now = new Date().toISOString();
      setUnread((u) => (u[channelId]?.unread ? { ...u, [channelId]: { unread: 0, mentions: 0 } } : u));
      setMemberships((m) => (m[channelId] ? { ...m, [channelId]: { ...m[channelId], last_read_at: now } } : m));
      supabase.from("channel_members").update({ last_read_at: now }).match({ channel_id: channelId, user_id: uid }).then();
    },
    [uid, heldRead],
  );

  // Moves the read cursor to just before this message and holds it until the user leaves the conversation
  const markUnread = useCallback(
    async (m: Message) => {
      setHeldRead(m.channel_id);
      const at = new Date(new Date(m.created_at).getTime() - 1).toISOString();
      // Straight away, not after the reload: the open conversation draws its "New" line from the moved cursor
      setMemberships((mem) => (mem[m.channel_id] ? { ...mem, [m.channel_id]: { ...mem[m.channel_id], last_read_at: at } } : mem));
      await supabase.from("channel_members").update({ last_read_at: at }).match({ channel_id: m.channel_id, user_id: uid });
      await reload();
    },
    [uid, reload],
  );

  const updateMembership = useCallback(
    async (channelId: string, patch: Partial<Membership>) => {
      const token = {};
      const prev = pendingMem.current.get(channelId);
      pendingMem.current.set(channelId, { patch: { ...prev?.patch, ...patch }, settled: Infinity, token });
      setMemberships((m) => ({ ...m, [channelId]: { ...m[channelId], ...patch } }));
      const { error } = await supabase.from("channel_members").update(patch).match({ channel_id: channelId, user_id: uid });
      const entry = pendingMem.current.get(channelId);
      if (entry?.token !== token) return; // a newer change to this conversation is still in flight
      if (error) {
        pendingMem.current.delete(channelId);
        showAlert(error.message);
        await reload();
        return;
      }
      entry.settled = reloadSeq.current;
    },
    [uid, reload],
  );

  const setActive = useCallback((id: string | null, focus: string | null = null) => {
    recordNavigation({ ...currentNavigation, activeId: id, focusId: focus, view: null, query: "", projectId: null });
    setHeldRead((h) => (h === id ? h : null));
    setActiveId(id);
    setOpenedId(id);
    setThread(null);
    setChannelDetails(null);
    setFocusId(focus);
    setViewState(null);
    if (id) localStorage.setItem("tm:active", id);
  }, [currentNavigation, recordNavigation]);

  // A screen's own back arrow on phones: back to the list it was opened from when that is the previous entry (so the
  // system Back afterwards doesn't land on the conversation again), otherwise close it to the list
  const exitToList = useCallback(() => {
    const previous = navigation.entries[navigation.index - 1];
    if (previous && !previous.activeId && !previous.view) goBack();
    else setActive(null);
  }, [navigation, goBack, setActive]);

  const setView = useCallback((v: View, q = "") => {
    recordNavigation({ ...currentNavigation, view: v, query: v === "search" ? q : "", projectId: null });
    setHeldRead(null);
    setViewState(v);
    setReportRange(null);
    setQuery(q);
    if (v === "search") setSearchRun((n) => n + 1);
    setThread(null);
    setChannelDetails(null);
    setProjectId(null);
  }, [currentNavigation, recordNavigation]);

  const openReports = useCallback((range?: { from: string; to: string }) => {
    setView("reports");
    setReportRange(range ?? null);
  }, [setView]);

  const setTab = useCallback((nextTab: ChatTab, clearView = false) => {
    const nextView = clearView ? null : currentNavigation.view;
    recordNavigation({
      ...currentNavigation,
      tab: nextTab,
      view: nextView,
      query: nextView === "search" ? currentNavigation.query : "",
      projectId: nextView === "projects" ? currentNavigation.projectId : null,
    });
    setTabState(nextTab);
    if (clearView) {
      setHeldRead(null);
      setViewState(null);
      setQuery("");
      setProjectId(null);
      setThread(null);
      setChannelDetails(null);
    }
  }, [currentNavigation, recordNavigation]);

  const openProject = useCallback((id: string | null) => {
    recordNavigation({ ...currentNavigation, view: "projects", query: "", projectId: id });
    setHeldRead(null);
    setViewState("projects");
    setProjectId(id);
    setThread(null);
    setChannelDetails(null);
  }, [currentNavigation, recordNavigation]);

  // Opening something in the right pane replaces whatever it showed
  const openThread = useCallback((t: Thread | null) => {
    setThread(t);
    if (!t) return;
    setMemberCard(null);
    setChannelDetails(null);
  }, []);
  const showMember = useCallback((id: string | null) => {
    setMemberCard(id);
    if (!id) return;
    setThread(null);
    setChannelDetails(null);
  }, []);
  const showChannelDetails = useCallback((id: string | null, tab: DetailsTab = "about") => {
    setChannelDetails(id);
    setChannelDetailsTab(tab);
    if (!id) return;
    setThread(null);
    setMemberCard(null);
  }, []);

  // Permalinks and notification clicks: ?c=channel&m=message[&t=thread] opens a conversation,
  // ?ring=channel&from=caller&where=title shows the incoming-call dialog. True when a conversation was opened.
  // An effect event: setActive changes on every navigation, and as a plain dependency it re-ran the load effect below,
  // which re-opened the last conversation (undoing a phone's Back) and reloaded everything on each move.
  const openLink = useEffectEvent(
    (params: URLSearchParams) => {
      const ringId = params.get("ring");
      const from = params.get("from");
      if (ringId && from && live.current.huddle !== ringId) {
        const where = params.get("where") ?? `a ${call}`;
        const showRing = () => {
          if (activeCompanyRef.current) remember(activeCompanyRef.current);
          setHuddleTitles((t) => ({ ...t, [ringId]: where }));
          setRing({ channelId: ringId, from, title: where });
        };
        // A call in another of the user's workspaces is answered in that workspace's call room: switch first
        if (live.current.channels[ringId]) showRing();
        else
          supabase
            .from("channels")
            .select("company_id")
            .eq("id", ringId)
            .maybeSingle()
            .then(({ data }) => {
              if (!data) return;
              if (data.company_id === activeCompanyRef.current) showRing();
              else offerCompany(data.company_id, new URLSearchParams({ ring: ringId, from, where }));
            });
      }
      const task = params.get("task");
      if (task) setTaskId(task);
      const period = params.get("reports")?.match(/^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/);
      if (period) {
        if (activeCompanyRef.current) remember(activeCompanyRef.current);
        openReports({ from: period[1], to: period[2] });
      }
      const connected = connectedMessage(params.get("connected") ?? "");
      if (connected) {
        if (connected.view === "admin") setAdminTab("integrations");
        setView(connected.view);
        showAlert(connected.text, connected.title);
      }
      const c = params.get("c");
      if (!c) return false;
      const open = () => {
        // A link or notification in the workspace behind the picker opens it straight away
        if (activeCompanyRef.current) remember(activeCompanyRef.current);
        setActive(c, params.get("m"));
        const t = params.get("t");
        if (t) setThread({ id: t, channelId: c });
      };
      if (live.current.channels[c]) return open(), true;
      // Maybe in another of the user's workspaces (a notification from there): offer to switch to it
      supabase
        .from("channels")
        .select("company_id")
        .eq("id", c)
        .maybeSingle()
        .then(({ data }) => {
          if (!data) return;
          if (data.company_id === activeCompanyRef.current) open();
          else offerCompany(data.company_id, params);
        });
      return true;
    },
  );

  useEffect(() => {
    // State is set after the async fetch resolves, not synchronously
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reload().then(() => {
      // A link wins over the last opened conversation
      const params = new URLSearchParams(location.search);
      if (params.has("c") || params.has("ring") || params.has("task") || params.has("reports") || params.has("connected")) history.replaceState(null, "", appPath("/"));
      // Wider screens reopen the last conversation beside the sidebar. Phones start on the list: a conversation
      // restored full screen there was the first history entry, so leaving it and pressing Back came straight back to it.
      if (!openLink(params) && window.matchMedia("(min-width: 768px)").matches) setActiveId((cur) => cur ?? localStorage.getItem("tm:active"));
    });
  }, [reload]);

  // Push notifications: keep this browser subscribed, and handle clicks on them (public/sw.js) while the app is open
  useEffect(() => {
    enablePush();
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "open") openLink(new URL(e.data.url, location.origin).searchParams);
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [uid]);

  const setBlocked = useCallback(
    async (userId: string, on: boolean) => {
      const { error } = await (on ? supabase.from("user_blocks").insert({ blocker_id: uid, blocked_id: userId }) : supabase.from("user_blocks").delete().match({ blocker_id: uid, blocked_id: userId }));
      // 23505: blocked already, on another device
      if (error && error.code !== "23505") return void showAlert(`Couldn't ${on ? "block" : "unblock"} this person: ${friendlyError(error)}`);
      // Also brings the unread counts, which leave out blocked people's messages
      await reload();
    },
    [uid, reload],
  );

  const dismissToast = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  // At most 3 at once. The same id again (a message seen twice over realtime) replaces its card instead of adding a
  // second one with the same React key.
  const pushToast = useCallback((toast: Toast) => setToasts((t) => [...t.filter((x) => x.id !== toast.id).slice(-2), toast]), []);

  // Global realtime: unread counts, previews, notifications, membership and profile changes
  useEffect(() => {
    // A system notification when the app is in the background and allowed to; otherwise an in-app card
    const alert = (msg: Message, title: string, onOpen: () => void) => {
      chime();
      const body = withMentionNames(plainText(msg.body), live.current.profiles).slice(0, 140) || "Sent an attachment";
      if (!document.hasFocus() && "Notification" in window && Notification.permission === "granted") {
        const n = new Notification(title, { body, tag: msg.id, icon: profilesAvatar(msg) });
        n.onclick = () => {
          focusApp();
          onOpen();
        };
        return;
      }
      pushToast({ id: msg.id, title, body, from: msg.bot_name ? undefined : msg.user_id, onOpen });
    };
    const profilesAvatar = (msg: Message) => (msg.bot_name ? undefined : live.current.profiles[msg.user_id]?.avatar_url) || "/asset/AppIcon.svg";

    // Replies in followed threads: refresh badges, and notify when the reply is new to this user
    const onThreadReply = async (msg: Message) => {
      const { thread, threadUnread: before, memberships, channels, profiles } = live.current;
      if (thread?.id === msg.parent_id && document.visibilityState === "visible") return;
      const after = await loadThreadUnread();
      const parentId = msg.parent_id!;
      const mem = memberships[msg.channel_id];
      if ((after[parentId]?.unread ?? 0) <= (before[parentId]?.unread ?? 0) || msg.also_in_channel) return;
      if (mem.muted || mem.notify === "nothing" || inDnd(profiles[uid])) return;
      const ch = channels[msg.channel_id];
      const from = msg.bot_name ?? displayName(profiles[msg.user_id]);
      alert(msg, ch?.kind === "dm" ? `${from} replied in a thread` : `${from} replied in a thread in #${ch?.name}`, () => {
        setActive(msg.channel_id, parentId);
        setThread({ id: parentId, channelId: msg.channel_id });
      });
    };

    let dropped = false;
    const db = supabase
      .channel("global")
      // An edited or deleted message that is a sidebar preview: show the new text, or fall back to the message before it
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages" }, ({ new: m }) => {
        const msg = m as Message;
        setPreviews((p) => {
          const cur = p[msg.channel_id];
          if (!cur || cur.created_at !== msg.created_at || cur.user_id !== msg.user_id) return p;
          if (msg.deleted_at) {
            supabase.rpc("channel_previews").then(({ data }) => {
              const row = (data as (Preview & { channel_id: string })[] | null)?.find((r) => r.channel_id === msg.channel_id);
              setPreviews((q) => {
                const next = { ...q };
                if (row) next[msg.channel_id] = { body: row.body, user_id: row.user_id, created_at: row.created_at, bot_name: row.bot_name };
                else delete next[msg.channel_id];
                return next;
              });
            });
            return p;
          }
          return cur.body === msg.body ? p : { ...p, [msg.channel_id]: { ...cur, body: msg.body } };
        });
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, ({ new: m }) => {
        const msg = m as Message;
        const { activeId, memberships, channels, profiles } = live.current;
        const mem = memberships[msg.channel_id];
        // Somewhere else, maybe another workspace, or nothing launched yet: refresh the badges (batched)
        if (!mem || needsPickRef.current) {
          if (msg.user_id !== uid || msg.bot_name) {
            refreshCompanyUnread();
          }
          return;
        }
        // From someone this person blocked: no preview, badge or notification
        if (!msg.bot_name && live.current.blocked.has(msg.user_id)) return;
        if (msg.parent_id && (msg.user_id !== uid || msg.bot_name)) onThreadReply(msg);
        if (msg.parent_id && !msg.also_in_channel) return;
        setPreviews((p) => ({ ...p, [msg.channel_id]: { body: msg.body, user_id: msg.user_id, created_at: msg.created_at, bot_name: msg.bot_name } }));
        // Bot posts made for you (Reminders) are news; your own Meetings posts ("Cancelled …") aren't, as unread_counts()
        if (msg.user_id === uid && (!msg.bot_name || msg.bot_name === "Meetings")) return;
        if (msg.channel_id === activeId && document.visibilityState === "visible") return;

        const ch = channels[msg.channel_id];
        const important = ch?.kind === "dm" || mentionsMe(msg, uid);
        setUnread((u) => {
          const cur = u[msg.channel_id] ?? { unread: 0, mentions: 0 };
          return { ...u, [msg.channel_id]: { unread: cur.unread + 1, mentions: cur.mentions + (important ? 1 : 0) } };
        });

        const level = mem.notify === "default" ? (ch?.kind === "dm" ? "all" : "mentions") : mem.notify;
        const notify = !mem.muted && !inDnd(profiles[uid]) && (level === "all" || (level === "mentions" && important));
        if (!notify) return;
        const from = msg.bot_name ?? displayName(profiles[msg.user_id]);
        alert(msg, ch?.kind === "dm" ? from : `${from} in #${ch?.name}`, () => setActive(msg.channel_id, msg.id));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "channel_members", filter: `user_id=eq.${uid}` }, () => reload())
      // Removed from a channel by someone else: deletions can't be filtered, so everyone's arrive here (with only their key)
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "channel_members" }, ({ old: m }) => {
        if ((m as Membership).user_id === uid) reload();
      })
      // A thread read in another tab or on another device clears its badge here too
      .on("postgres_changes", { event: "*", schema: "public", table: "thread_reads", filter: `user_id=eq.${uid}` }, ({ new: r }) => {
        const id = (r as { message_id?: string }).message_id;
        if (id) setThreadUnread((t) => (t[id] ? Object.fromEntries(Object.entries(t).filter(([k]) => k !== id)) : t));
        // It may be another workspace's thread
        refreshCompanyUnread();
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "channels" }, ({ new: c }) =>
        setChannels((cs) => (cs[(c as Channel).id] ? { ...cs, [(c as Channel).id]: c as Channel } : cs)),
      )
      // Deleted by an admin. Every deletion arrives here with only its id, so others' channels are ignored.
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "channels" }, ({ old: c }) => {
        if (live.current.channels[(c as Channel).id]) reload();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, ({ new: p }) =>
        setProfiles((ps) => {
          const id = (p as Profile).id;
          return ps[id] ? { ...ps, [id]: { ...(p as Profile), role: ps[id].role } } : ps;
        }),
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "company_members" }, () => reload())
      // Company name, logo and profile edits by an admin show up for everyone without a reload
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "companies" }, ({ new: c }) => {
        const co = c as Company;
        setCompanies((cs) => cs.map((x) => (x.id === co.id ? co : x)));
        setCompany((cur) => (cur?.id === co.id ? co : cur));
      })
      .subscribe((status) => {
        // Back after a drop: counts, previews and open conversations missed whatever arrived meanwhile
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") dropped = true;
        else if (status === "SUBSCRIBED" && dropped) {
          dropped = false;
          reload();
          emitResync();
        }
      });

    return () => {
      supabase.removeChannel(db);
    };
  }, [uid, reload, setActive, loadThreadUnread, refreshCompanyUnread, pushToast]);

  // Catch-up: anything that happened while Realtime was down (sleep, network change, server restart) is fetched
  // again once it is back, instead of waiting for a reload. The status callback above only covers that channel;
  // this covers the device going offline and a hidden tab whose socket the browser throttled.
  useEffect(() => {
    let wasHidden = 0;
    const catchUp = () => {
      reload();
      emitResync();
    };
    const onOnline = () => catchUp();
    const onVisible = () => {
      if (document.visibilityState === "hidden") wasHidden = Date.now();
      else if (wasHidden && Date.now() - wasHidden > 60_000) catchUp();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);

  // Presence, among the people of this company only: hidden tabs report as away
  useEffect(() => {
    if (!realtimeCompany) return;
    const presence = supabase.channel(`online:${realtimeCompany}`, { config: { private: true, presence: { key: uid } } });
    const track = () => presence.track({ away: document.visibilityState === "hidden" });
    presence
      .on("presence", { event: "sync" }, () => {
        const state = presence.presenceState<{ away: boolean }>();
        setOnline(new Set(Object.keys(state)));
        setAway(new Set(Object.entries(state).filter(([, metas]) => metas.every((x) => x.away)).map(([k]) => k)));
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") track();
      });
    document.addEventListener("visibilitychange", track);
    return () => {
      document.removeEventListener("visibilitychange", track);
      supabase.removeChannel(presence);
    };
  }, [uid, realtimeCompany]);

  // Leaving from a message sent by another tab or device goes through the full setHuddle (ring cancel and all)
  const setHuddleRef = useRef<(channelId: string | null) => void>(() => {});

  // Huddles: presence says who is in which huddle; broadcasts ring people and carry their replies.
  // Each of this user's tabs and devices is its own presence entry (tab, and when it joined), which is how
  // a call answered on one device stops ringing on the others, and one person never joins twice.
  useEffect(() => {
    if (!realtimeCompany) return;
    const ch = supabase.channel(`huddles:${realtimeCompany}`, { config: { private: true, presence: { key: uid }, broadcast: { self: false } } });
    ch.on("presence", { event: "sync" }, () => {
      const state = ch.presenceState<HuddleMeta>();
      const next: Record<string, string[]> = {};
      for (const [id, metas] of Object.entries(state))
        for (const c of new Set(metas.map((m) => m.channel))) if (c) (next[c] ??= []).push(id);
      setHuddles(next);

      const { huddle, ring } = live.current;
      const others = (state[uid] ?? []).filter((m) => m.channel && m.tab !== TAB);
      // Picked up on another device or tab: stop ringing here
      if (ring && others.some((m) => m.channel === ring.channelId)) setRing(null);
      // The same call joined on another device after this one: it moves there, like Slack
      const newer = others.find(
        (m) => m.channel === huddle && ((m.at ?? 0) > joinedAt.current || (m.at === joinedAt.current && (m.tab ?? "") > TAB)),
      );
      if (huddle && newer) {
        huddleHandoff.current = true;
        setHuddleState(null);
        setRung({});
        const id = `moved:${huddle}:${newer.at}`;
        pushToast({ id, title: `${CALL} moved`, body: "You joined it on another device", onOpen: () => {}, ttl: 6000 });
      }
      // A call open on another device shows here as "open elsewhere", with Move here and Leave
      const away = others.find((m) => m.channel !== huddle);
      setElsewhere((e) =>
        away ? (e?.channelId === away.channel && e.tab === away.tab ? e : { tab: away.tab ?? "", channelId: away.channel! }) : null,
      );
    })
      .on("broadcast", { event: "ring" }, ({ payload }) => {
        const r = payload as Ring & { to: string[] };
        const { huddle, huddles, profiles } = live.current;
        if (live.current.blocked.has(r.from)) return;
        // Already in it, here or on another device
        if (!r.to.includes(uid) || huddle === r.channelId || live.current.elsewhere?.channelId === r.channelId || huddles[r.channelId]?.includes(uid)) return;
        setHuddleTitles((t) => ({ ...t, [r.channelId]: r.title }));
        setRing({ channelId: r.channelId, from: r.from, title: r.title });
        if (inDnd(profiles[uid])) return;
        // The desktop app shows its incoming-call window in the middle of the screen, even from the tray
        // (older desktop builds ignore the details and bring the main window up instead)
        const caller = profiles[r.from];
        window.workchime?.ring({ caller: displayName(caller), where: r.title, avatar: caller?.avatar_url ?? null });
        if (window.workchime?.onRingAction) return;
        if (document.hasFocus() || !("Notification" in window) || Notification.permission !== "granted") return;
        const n = new Notification(`${displayName(profiles[r.from])} is calling you`, {
          icon: "/asset/AppIcon.svg",
          body: `in ${r.title} · click to answer`,
          tag: `huddle:${r.channelId}`,
          requireInteraction: true,
        });
        n.onclick = () => {
          focusApp();
          n.close();
        };
        ringNote.current?.close();
        ringNote.current = n;
        setTimeout(() => n.close(), 30_000);
      })
      .on("broadcast", { event: "decline" }, ({ payload }) => {
        const { huddle, profiles } = live.current;
        if (payload.to !== uid || payload.channelId !== huddle) return;
        setHuddleNotice(`${displayName(profiles[payload.from])} declined`);
        setRung((r) => Object.fromEntries(Object.entries(r).filter(([id]) => id !== payload.from)));
      })
      // The caller hung up before anyone answered
      .on("broadcast", { event: "cancel" }, ({ payload }) => {
        if (!Array.isArray(payload?.to) || !payload.to.includes(uid)) return;
        setRing((r) => (r && !r.meeting && r.channelId === payload.channelId && r.from === payload.from ? null : r));
      })
      // This user answered or declined on another device
      .on("broadcast", { event: "ring-handled" }, ({ payload }) => {
        if (payload?.to === uid) setRing((r) => (r?.channelId === payload.channelId ? null : r));
      })
      // "Leave" pressed on another device for the call running on this one
      .on("broadcast", { event: "leave-call" }, ({ payload }) => {
        if (payload?.to === uid && payload.tab === TAB && live.current.huddle) setHuddleRef.current(null);
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED" && live.current.huddle) ch.track({ channel: live.current.huddle, tab: TAB, at: joinedAt.current });
      });
    return () => {
      supabase.removeChannel(ch);
    };
  }, [uid, realtimeCompany, pushToast]);

  useEffect(() => {
    const ch = huddleChannel();
    if (huddle) {
      joinedAt.current = Date.now();
      ch?.track({ channel: huddle, tab: TAB, at: joinedAt.current } satisfies HuddleMeta);
    } else ch?.untrack();
  }, [huddle]);

  // Cross-tab coordination: one call per browser (see TabMessage)
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(`tm:call:${uid}`);
    tabChannel = bc;
    bc.onmessage = ({ data }: MessageEvent<TabMessage>) => {
      const { huddle } = live.current;
      if (data.type === "hello") {
        if (huddle) bc.postMessage({ type: "joined", tab: TAB, channelId: huddle } satisfies TabMessage);
      } else if (data.type === "joined") {
        setElsewhere({ tab: data.tab, channelId: data.channelId });
        setRing((r) => (r?.channelId === data.channelId ? null : r));
        if (huddle === data.channelId) {
          // The same call moved to that tab: hand it over quietly
          huddleHandoff.current = true;
          setHuddleState(null);
          setRung({});
        } else if (huddle) setHuddleRef.current(null);
      } else if (data.type === "left") setElsewhere((e) => (e?.tab === data.tab ? null : e));
      else if (data.type === "leave") {
        if (data.tab === TAB && huddle) setHuddleRef.current(null);
      } else if (data.type === "dismiss") setRing((r) => (r?.channelId === data.channelId ? null : r));
    };
    bc.postMessage({ type: "hello" } satisfies TabMessage);
    // Closing or reloading the tab ends its share of the call; a reloaded tab announces itself again
    const bye = () => live.current.huddle && bc.postMessage({ type: "left", tab: TAB } satisfies TabMessage);
    window.addEventListener("pagehide", bye);
    return () => {
      window.removeEventListener("pagehide", bye);
      bc.close();
      if (tabChannel === bc) tabChannel = null;
    };
  }, [uid]);

  useEffect(() => {
    toTabs(huddle ? { type: "joined", tab: TAB, channelId: huddle } : { type: "left", tab: TAB });
  }, [huddle]);

  // The system notification for a call goes away with the call, however it stopped ringing,
  // and so does the desktop app's incoming-call window
  useEffect(() => {
    if (ring) return;
    ringNote.current?.close();
    ringNote.current = null;
    window.workchime?.ringEnd?.();
  }, [ring]);

  useEffect(() => {
    if (!huddleNotice) return;
    const t = setTimeout(() => setHuddleNotice(null), 6000);
    return () => clearTimeout(t);
  }, [huddleNotice]);

  const reloadMeetings = useCallback(async () => {
    const { data } = await supabase
      .from("meetings")
      .select("*, meeting_invitees(user_id, response), channels(name, kind, company_id)")
      .gte("starts_at", new Date(Date.now() - 7 * 86400_000).toISOString())
      .order("starts_at");
    setAllMeetings((data as Meeting[]) ?? []);
  }, []);

  useEffect(() => {
    // State is set after the async fetch resolves, not synchronously
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reloadMeetings();
    const ch = supabase
      .channel("meetings")
      .on("postgres_changes", { event: "*", schema: "public", table: "meetings" }, () => reloadMeetings())
      .on("postgres_changes", { event: "*", schema: "public", table: "meeting_invitees" }, () => reloadMeetings())
      .subscribe();
    const off = onResync(reloadMeetings);
    return () => {
      off();
      supabase.removeChannel(ch);
    };
  }, [reloadMeetings]);

  const meetings = useMemo(() => allMeetings.filter((m) => m.channels?.company_id === company?.id), [allMeetings, company]);

  const companyId = company?.id;
  const reloadProjects = useCallback(async () => {
    if (!companyId) return setProjects([]);
    const { data } = await supabase.from("projects").select("*, project_members(*), project_labels(*), project_fields(*)").eq("company_id", companyId).order("name");
    setProjects((data as Project[]) ?? []);
  }, [companyId]);

  // Projects and their people
  useEffect(() => {
    // State is set after the async fetch resolves, not synchronously
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reloadProjects();
    const ch = supabase
      .channel("projects")
      .on("postgres_changes", { event: "*", schema: "public", table: "projects" }, () => reloadProjects())
      .on("postgres_changes", { event: "*", schema: "public", table: "project_members" }, () => reloadProjects())
      .on("postgres_changes", { event: "*", schema: "public", table: "project_labels" }, () => reloadProjects())
      .on("postgres_changes", { event: "*", schema: "public", table: "project_fields" }, () => reloadProjects())
      .subscribe();
    const off = onResync(reloadProjects);
    return () => {
      off();
      supabase.removeChannel(ch);
    };
  }, [uid, reloadProjects]);

  // An effect event, as openLink: openReports changes on every navigation
  const showReport = useEffectEvent((n: AppNotification) => openReports(n.data?.from && n.data.to ? { from: n.data.from, to: n.data.to } : undefined));

  // Saved notifications (task assignments): listed under Activity, and a toast or system notification as they arrive
  useEffect(() => {
    const loadNotifications = () =>
      supabase
        .from("notifications")
        .select("*")
        .eq("user_id", uid)
        .order("created_at", { ascending: false })
        .limit(100)
        .then(({ data, error }) => !error && setAllNotifications((data as AppNotification[]) ?? []));
    loadNotifications();
    const offResync = onResync(loadNotifications);
    const announce = (n: AppNotification) => {
      if (inDnd(live.current.profiles[uid])) return;
      const open = () => {
        if (n.task_id) setTaskId(n.task_id);
        else if (n.kind === "project_report") showReport(n);
      };
      chime();
      // Same tag as the Web Push, so a closed-app push and this don't show twice
      if (!document.hasFocus() && "Notification" in window && Notification.permission === "granted") {
        const sys = new Notification(n.title, { body: n.body, tag: n.task_id ? `task:${n.task_id}` : n.id, icon: (n.actor_id && live.current.profiles[n.actor_id]?.avatar_url) || "/asset/AppIcon.svg" });
        sys.onclick = () => {
          focusApp();
          open();
        };
        return;
      }
      pushToast({ id: n.id, title: n.title, body: n.body, from: n.actor_id ?? undefined, onOpen: open });
    };
    const ch = supabase
      .channel("notifications")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${uid}` }, ({ new: row }) => {
        const n = row as AppNotification;
        setAllNotifications((ns) => (ns.some((x) => x.id === n.id) ? ns : [n, ...ns]));
        announce(n);
        refreshCompanyUnread();
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "notifications", filter: `user_id=eq.${uid}` }, ({ new: row }) => {
        setAllNotifications((ns) => ns.map((x) => (x.id === (row as AppNotification).id ? (row as AppNotification) : x)));
        refreshCompanyUnread();
      })
      .subscribe();
    return () => {
      offResync();
      supabase.removeChannel(ch);
    };
  }, [uid, pushToast, refreshCompanyUnread]);

  const notifications = useMemo(() => allNotifications.filter((n) => !n.company_id || n.company_id === companyId), [allNotifications, companyId]);

  // Marks these (or all unread in the company) as read
  const markNotificationsRead = useCallback(
    (ids?: string[]) => {
      const target = new Set(ids ?? notifications.filter((n) => !n.read_at).map((n) => n.id));
      if (!target.size) return;
      const now = new Date().toISOString();
      setAllNotifications((ns) => ns.map((n) => (target.has(n.id) && !n.read_at ? { ...n, read_at: now } : n)));
      supabase.from("notifications").update({ read_at: now }).in("id", [...target]).is("read_at", null).then();
    },
    [notifications],
  );

  // Scheduled meetings dial in by themselves: each invitee's client gives a heads-up shortly before,
  // then rings them at the start time with the same incoming-call dialog as a direct call
  useEffect(() => {
    const check = () => {
      const now = Date.now();
      const { huddle, profiles } = live.current;
      const quiet = inDnd(profiles[uid]);
      const canNotify = "Notification" in window && Notification.permission === "granted" && !quiet;
      for (const m of meetings) {
        const mine = m.meeting_invitees.find((i) => i.user_id === uid);
        if (!mine || mine.response === "declined" || m.cancelled_at) continue;
        const start = Date.parse(m.starts_at);
        if (now >= start - HEADS_UP && now < start && once(`soon:${m.id}`)) {
          if (!quiet) chime();
          if (canNotify) new Notification(`${m.title} starts at ${timeOf(m.starts_at)}`, { icon: "/asset/AppIcon.svg", body: m.created_by === uid ? "You'll be reminded to join when it starts" : `You'll be called in when it starts`, tag: `meeting-soon:${m.id}` });
        }
        if (now >= start && now < Math.min(meetingEnd(m), start + RING_WINDOW) && once(`ring:${m.id}`)) {
          if (huddle === m.channel_id || live.current.elsewhere?.channelId === m.channel_id) continue;
          const where = m.channels?.kind === "dm" ? m.title : `#${m.channels?.name}`;
          setHuddleTitles((t) => ({ ...t, [m.channel_id]: where }));
          if (live.current.huddles[m.channel_id]?.includes(uid)) continue;
          // The organizer isn't rung by their own meeting (an incoming call "by you" with a Decline button): a
          // notice with a way into the call instead
          if (m.created_by === uid) {
            if (!quiet) chime();
            const join = () => {
              setHuddleRef.current(m.channel_id);
              if (live.current.channels[m.channel_id]) setActive(m.channel_id);
            };
            pushToast({ id: `meeting:${m.id}`, title: `${m.title} is starting`, body: "Your meeting · click to join the call", onOpen: join, ttl: 30_000 });
            continue;
          }
          setRing({ channelId: m.channel_id, from: m.created_by, title: m.title, meeting: m.id });
          if (!quiet) window.workchime?.ring({ caller: m.title, where: `Organized by ${displayName(profiles[m.created_by])}`, avatar: null, meeting: true });
          if (!canNotify || document.hasFocus() || window.workchime?.onRingAction) continue;
          const n = new Notification(`${m.title} is starting`, { icon: "/asset/AppIcon.svg", body: "Click to join the call", tag: `meeting:${m.id}`, requireInteraction: true });
          n.onclick = () => {
            focusApp();
            n.close();
          };
          setTimeout(() => n.close(), 30_000);
        }
      }
    };
    check();
    const t = setInterval(check, 5000);
    return () => clearInterval(t);
  }, [meetings, uid, pushToast, setActive]);

  const ringHuddle = useCallback(
    (channelId: string, to: string[]) => {
      if (!to.length) return;
      const c = channels[channelId];
      const title = !c ? (huddleTitles[channelId] ?? `a ${call}`) : c.kind === "dm" ? (dmMembers[channelId] ?? []).map((id) => displayName(profiles[id])).join(", ") : `#${c.name}`;
      huddleChannel()?.send({ type: "broadcast", event: "ring", payload: { to, channelId, from: uid, title } });
      // Rings people whose app is closed, through Web Push
      supabase.rpc("push_ring", { p_channel: channelId, p_to: to }).then();
      // Their phone rings for 30 seconds; a newer ring of the same person outlives this one
      const at = Date.now();
      setRung((r) => ({ ...r, ...Object.fromEntries(to.map((id) => [id, at])) }));
      setTimeout(() => {
        setRung((r) => Object.fromEntries(Object.entries(r).filter(([, t]) => t !== at)));
        // Unanswered: take the ring down on phones whose app is closed (their notification has no timer of its own)
        const missed = to.filter((id) => !(huddlesRef.current[channelId] ?? []).includes(id));
        if (missed.length) supabase.rpc("push_cancel_ring", { p_channel: channelId, p_to: missed }).then();
      }, 30_000);
    },
    [uid, channels, dmMembers, profiles, huddleTitles],
  );

  const setHuddle = useCallback(
    (channelId: string | null, video = false) => {
      // Hanging up before anyone answered stops the ringing on their end
      // Calls are capped by the plan; joining a full call is refused here (and by join_call)
      const cap = plan ? Math.min(plan.max_call_participants ?? Infinity, plan.call_capacity) : null;
      if (channelId && channelId !== huddle && cap && !(huddles[channelId] ?? []).includes(uid) && (huddles[channelId]?.length ?? 0) >= cap) {
        if (plan?.id === "free") promptUpgrade("call_size");
        else showAlert(`This call is full. Calls can hold up to ${cap} people right now.`, "This call is full");
        return;
      }
      const ringingNow = Object.keys(rung);
      if (huddle && huddle !== channelId && ringingNow.length && !(huddles[huddle] ?? []).some((id) => id !== uid)) {
        huddleChannel()?.send({ type: "broadcast", event: "cancel", payload: { to: ringingNow, channelId: huddle, from: uid } });
        supabase.rpc("push_cancel_ring", { p_channel: huddle, p_to: ringingNow }).then();
      }
      setHuddleState(channelId);
      setHuddleVideo(video);
      setHuddleResume(null);
      if (channelId) setElsewhere(null);
      setHuddleNotice(null);
      setRung({});
      if (channelId && ring?.channelId === channelId) ringHandled(uid, channelId, true);
      setRing((r) => (r?.channelId === channelId ? null : r));
      // Starting a huddle calls the other people in the conversation, unless it's already running or a meeting there is already calling everyone
      const c = channelId ? channels[channelId] : undefined;
      if (!channelId || !c || huddles[channelId]?.length || meetings.some((m) => m.channel_id === channelId && meetingLive(m))) return;
      if (c.kind === "dm") ringHuddle(channelId, (dmMembers[channelId] ?? []).filter((id) => id !== uid));
      else
        supabase
          .from("channel_members")
          .select("user_id")
          .eq("channel_id", channelId)
          .then(({ data }) => ringHuddle(channelId, (data ?? []).map((r) => r.user_id).filter((id) => id !== uid)));
    },
    [uid, huddle, rung, ring, channels, dmMembers, huddles, meetings, ringHuddle, plan],
  );

  useEffect(() => {
    setHuddleRef.current = setHuddle;
  }, [setHuddle]);

  const takeHuddleHere = useCallback(() => {
    if (elsewhere) setHuddle(elsewhere.channelId);
  }, [elsewhere, setHuddle]);

  // Another tab of this browser hears it on the tab channel, another device over realtime
  const leaveHuddleElsewhere = useCallback(() => {
    if (!elsewhere) return;
    toTabs({ type: "leave", tab: elsewhere.tab });
    huddleChannel()?.send({ type: "broadcast", event: "leave-call", payload: { to: uid, tab: elsewhere.tab } });
  }, [elsewhere, uid]);

  const inviteToHuddle = useCallback((userIds: string[]) => {
    if (huddle) ringHuddle(huddle, userIds);
  }, [huddle, ringHuddle]);

  const dismissRing = useCallback(
    (decline = false) => {
      if (decline && ring && ring.from !== uid) huddleChannel()?.send({ type: "broadcast", event: "decline", payload: { to: ring.from, from: uid, channelId: ring.channelId } });
      // Declining in one tab stops the ringing in the others, and on the user's other devices
      if (decline && ring) {
        toTabs({ type: "dismiss", channelId: ring.channelId });
        ringHandled(uid, ring.channelId, false);
      }
      setRing(null);
    },
    [uid, ring],
  );

  // Deliver due reminders and meeting announcements even where pg_cron isn't scheduled
  useEffect(() => {
    const fire = () => {
      supabase.rpc("fire_reminders").then();
      supabase.rpc("fire_meetings").then();
    };
    fire();
    const t = setInterval(fire, 30_000);
    return () => clearInterval(t);
  }, []);

  // Unread badge in the browser tab title
  useEffect(() => {
    const threads = Object.values(threadUnread).filter((t) => !memberships[t.channelId]?.muted);
    const mentions =
      Object.entries(unread).reduce((n, [id, u]) => n + (memberships[id]?.muted ? 0 : u.mentions), 0) + threads.reduce((n, t) => n + t.mentions, 0);
    const any = Object.entries(unread).some(([id, u]) => u.unread && !memberships[id]?.muted) || threads.length > 0;
    document.title = `${mentions ? `(${mentions}) ` : any ? "• " : ""}${brandName}`;
  }, [unread, threadUnread, memberships, brandName]);

  const channelTitle = useCallback(
    (c?: Channel) => {
      if (!c) return "";
      if (c.kind !== "dm") return c.name ?? "";
      const others = (dmMembers[c.id] ?? []).filter((id) => id !== uid);
      if (others.length === 0) return `${displayName(profiles[uid])} (you)`;
      return others.map((id) => displayName(profiles[id])).join(", ");
    },
    [dmMembers, profiles, uid],
  );

  const huddleName = useCallback(
    (id: string) => {
      const c = channels[id];
      if (!c) return huddleTitles[id] ?? `a ${call}`;
      return c.kind === "dm" ? channelTitle(c) : `#${c.name}`;
    },
    [channels, channelTitle, huddleTitles],
  );

  const ringing = useMemo(() => new Set(Object.keys(rung)), [rung]);

  const value = useMemo<ChatState | null>(
    () =>
      profiles[uid]
        ? {
            me: profiles[uid],
            profiles,
            company,
            plan,
            companies,
            companyUnread,
            members,
            superAdmin,
            blocked,
            setBlocked,
            switchCompany,
            needsPick,
            openCompany,
            switchWorkspace,
            enterCompany,
            memberCard,
            showMember,
            channelDetails,
            channelDetailsTab,
            showChannelDetails,
            channels,
            memberships,
            dmMembers,
            unread,
            threadUnread,
            previews,
            online,
            away,
            activeId: activeId && (channels[activeId] || activeId === openedId) ? activeId : null,
            thread,
            focusId,
            view,
            query,
            tab,
            setTab,
            canGoBack: navigation.index > 0,
            canGoForward: navigation.index < navigation.entries.length - 1,
            goBack,
            goForward,
            exitToList,
            searchRun,
            huddle,
            huddleVideo,
            huddleResume,
            huddleElsewhere: elsewhere?.channelId ?? null,
            takeHuddleHere,
            leaveHuddleElsewhere,
            huddles,
            ring,
            huddleNotice,
            ringing,
            toasts,
            dismissToast,
            setHuddle,
            inviteToHuddle,
            dismissRing,
            huddleName,
            meetings,
            reloadMeetings,
            projects,
            reloadProjects,
            projectId: projectId && projects.some((p) => p.id === projectId) ? projectId : null,
            openProject,
            taskId,
            openTask: setTaskId,
            reportRange,
            openReports,
            notifications,
            markNotificationsRead,
            setActive,
            setThread: openThread,
            setView,
            markRead,
            markUnread,
            markThreadRead,
            updateMembership,
            reload,
            channelTitle,
          }
        : null,
    [profiles, company, plan, companies, companyUnread, members, superAdmin, blocked, setBlocked, switchCompany, needsPick, openCompany, switchWorkspace, enterCompany, memberCard, showMember, channelDetails, channelDetailsTab, showChannelDetails, openThread, uid, channels, memberships, dmMembers, unread, threadUnread, previews, online, away, activeId, openedId, thread, focusId, view, query, tab, setTab, navigation, goBack, goForward, exitToList, searchRun, huddle, huddleVideo, huddleResume, elsewhere, takeHuddleHere, leaveHuddleElsewhere, huddles, ring, huddleNotice, ringing, toasts, dismissToast, setHuddle, inviteToHuddle, dismissRing, huddleName, meetings, reloadMeetings, projects, reloadProjects, projectId, openProject, taskId, reportRange, openReports, notifications, markNotificationsRead, setActive, setView, markRead, markUnread, markThreadRead, updateMembership, reload, channelTitle],
  );

  if (!loaded || !value) return <LoadingScreen />;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
