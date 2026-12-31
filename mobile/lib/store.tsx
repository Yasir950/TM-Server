import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import { emitResync, onResync } from "./resync";
import { friendlyError } from "./errors";
import { setCustomEmoji } from "./emoji";
import { supabase, setActiveCompany, displayName, mentionsMe, type AppNotification, type Meeting, type Project, type Channel, type Company, type Member, type Membership, type Message, type Plan, type Profile } from "./supabase";

type Counts = Record<string, { unread: number; mentions: number }>;
// Keyed by thread parent id; only threads the user follows
type ThreadCounts = Record<string, { channelId: string; unread: number; mentions: number }>;
type Preview = { body: string; user_id: string; created_at: string; bot_name?: string | null };

type ChatState = {
  uid: string;
  me: Profile;
  profiles: Record<string, Profile>;
  company: Company | null;
  plan: Plan | null;
  companies: Company[];
  // Unread conversations and mentions in each of the user's other workspaces, for the switcher
  companyUnread: Record<string, { unread: number; mentions: number }>;
  members: Record<string, Member>;
  superAdmin: boolean;
  // People this person blocked (user_blocks): their messages are hidden and they don't notify or ring
  blocked: Set<string>;
  setBlocked: (userId: string, on: boolean) => Promise<void>;
  channels: Record<string, Channel>;
  memberships: Record<string, Membership>;
  dmMembers: Record<string, string[]>;
  unread: Counts;
  threadUnread: ThreadCounts;
  previews: Record<string, Preview>;
  online: Set<string>;
  away: Set<string>;
  // Saved notifications (task assignments) in the current company, newest first
  notifications: AppNotification[];
  markNotificationsRead: (ids?: string[]) => void;
  // Meetings in the current company from the last week on
  meetings: Meeting[];
  reloadMeetings: () => Promise<void>;
  // Projects in the current company the user can see
  projects: Project[];
  reloadProjects: () => Promise<void>;
  // The conversation on screen: incoming messages there don't count as unread
  setOpen: (channelId: string | null) => void;
  markRead: (channelId: string) => void;
  markUnread: (m: Message) => Promise<void>;
  markThreadRead: (parentId: string) => void;
  updateMembership: (channelId: string, patch: Partial<Membership>) => Promise<void>;
  // Closes a DM for this person only (it comes back with the next message, or when opened)
  closeDm: (channelId: string) => void;
  reload: () => Promise<void>;
  // In-place switch, for the platform console (super admins open any company); everyone else uses enterCompany.
  // Resolves false when the switch was refused (not a member)
  switchCompany: (id: string) => Promise<boolean>;
  // Several workspaces and none launched on this device since signing in: the picker comes first (as in Slack), and no
  // workspace's calls or presence run until one is launched
  needsPick: boolean;
  openCompany: (id: string) => Promise<boolean>;
  // Leaves this workspace for the picker (one workspace at a time, as in Slack)
  switchWorkspace: () => Promise<void>;
  // Opens another workspace (just created or joined, or a notification's): the app remounts in it
  enterCompany: (id: string) => Promise<boolean>;
  // While enterCompany runs: no screens, presence or call rooms
  entering: boolean;
  channelTitle: (c?: Channel) => string;
};

// A DM this person closed, with nothing newer since: left out of the lists and the badge. A new message brings it back
// on its own; opening it (Conversation) clears hidden_at.
export const dmClosed = (mem?: Membership, preview?: Preview) => !!mem?.hidden_at && !(preview && Date.parse(preview.created_at) > Date.parse(mem.hidden_at));

const Ctx = createContext<ChatState | null>(null);
export const useChat = () => useContext(Ctx)!;

// Same queries as the web store (src/components/chat/store.tsx)
// `fallback` is shown until the first load works; a function gets whether the last try failed, and a way to try again
export function ChatProvider({ uid, children, fallback }: { uid: string; children: React.ReactNode; fallback: React.ReactNode | ((s: { failed: boolean; retry: () => void }) => React.ReactNode) }) {
  const [profiles, setProfiles] = useState<Record<string, Profile>>({});
  const [company, setCompany] = useState<Company | null>(null);
  // Kept with the company it belongs to, so a switch never shows the last workspace's limits
  const [planRow, setPlanRow] = useState<{ company: string; plan: Plan } | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [companyUnread, setCompanyUnread] = useState<Record<string, { unread: number; mentions: number }>>({});
  const [members, setMembers] = useState<Record<string, Member>>({});
  const [superAdmin, setSuperAdmin] = useState(false);
  const [blocked, setBlockedIds] = useState<Set<string>>(new Set());
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const [channels, setChannels] = useState<Record<string, Channel>>({});
  const [memberships, setMemberships] = useState<Record<string, Membership>>({});
  const [dmMembers, setDmMembers] = useState<Record<string, string[]>>({});
  const [unread, setUnread] = useState<Counts>({});
  const [allThreadUnread, setThreadUnread] = useState<ThreadCounts>({});
  // Only this workspace's threads, like the conversations: thread_unreads() may answer for all of the person's workspaces
  const threadUnread = useMemo(() => Object.fromEntries(Object.entries(allThreadUnread).filter(([, t]) => memberships[t.channelId])), [allThreadUnread, memberships]);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [away, setAway] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const reloadSeq = useRef(0);
  const open = useRef<string | null>(null);
  const mems = useRef(memberships);
  mems.current = memberships;

  const loadThreadUnread = useCallback(async () => {
    const { data, error } = await supabase.rpc("thread_unreads");
    // A failed fetch keeps the counts we have
    if (error) return;
    setThreadUnread(
      Object.fromEntries(
        (data ?? []).map((r: { message_id: string; channel_id: string; unread: number; mentions: number }) => [r.message_id, { channelId: r.channel_id, unread: Number(r.unread), mentions: Number(r.mentions) }]),
      ),
    );
  }, []);

  // Resolves true when everything loaded. A failed fetch (a network blip, a server error) changes nothing: the data
  // already on screen stays, and the first load shows a retry screen instead of an endless spinner.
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
  const companyUnreadTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // The workspace this device shows: the one launched last here (AsyncStorage; signing in or out forgets it, see
  // forgetWorkspaceChoice), so after signing in someone with several workspaces picks one first, as in Slack. Another
  // device switching doesn't move this one.
  const companyKey = `tm-company:${uid}`;
  const activeCompanyRef = useRef<string | null>(null);
  // The workspace launched on this device (null: none yet; undefined: not read from storage yet)
  const launchedRef = useRef<string | null | undefined>(undefined);
  // "Switch workspace" asked for the picker: a super admin, who otherwise opens straight into a company, sees it too
  const pickAgainRef = useRef(false);
  // Moving into another workspace: the app is unmounted until that workspace has loaded
  const [entering, setEntering] = useState(false);
  const [needsPick, setNeedsPick] = useState(false);
  const remember = useCallback(
    async (id: string) => {
      launchedRef.current = id;
      pickAgainRef.current = false;
      setNeedsPick(false);
      await AsyncStorage.setItem(companyKey, id).catch(() => {});
    },
    [companyKey],
  );
  const pickCompany = useCallback(
    async (cos: Company[], fallback: string | null, sa: boolean) => {
      if (launchedRef.current === undefined) launchedRef.current = await AsyncStorage.getItem(companyKey).catch(() => null);
      const ids = new Set(cos.map((c) => c.id));
      // The launched workspace went away (left, removed, deactivated, deleted): pick again
      if (launchedRef.current && !ids.has(launchedRef.current)) launchedRef.current = null;
      // One workspace (or a super admin, who can open every company): nothing to choose
      if (!launchedRef.current && (cos.length === 1 || (sa && !pickAgainRef.current && cos.length > 0))) launchedRef.current = sa && fallback && ids.has(fallback) ? fallback : cos[0].id;
      const co = launchedRef.current ?? (fallback && ids.has(fallback) ? fallback : (cos[0]?.id ?? null));
      setNeedsPick(!launchedRef.current && cos.length > 1);
      activeCompanyRef.current = co;
      setActiveCompany(co);
      return co;
    },
    [companyKey],
  );

  const reload = useCallback(async (): Promise<boolean> => {
    const seq = ++reloadSeq.current;
    try {
      // First which workspace: the directory and channels below are that workspace's
      const [rOwn, rCos, rSa] = await Promise.all([
        supabase.from("profiles").select("current_company_id").eq("id", uid).maybeSingle(),
        supabase.from("companies").select("*").order("name"),
        supabase.rpc("is_super_admin"),
      ]);
      if ([rOwn, rCos, rSa].some((r) => r.error)) throw new Error("load failed");
      const co = await pickCompany(rCos.data ?? [], rOwn.data?.current_company_id ?? null, !!rSa.data);
      const [rProfs, rMems, rCounts, rPrev, rDir, rPlan, rBlocks, rEmoji] = await Promise.all([
        supabase.from("profiles").select("*"),
        supabase.from("channel_members").select("*").eq("user_id", uid),
        supabase.rpc("unread_counts"),
        supabase.rpc("channel_previews"),
        supabase.rpc("company_directory"),
        supabase.rpc("workspace_plan"),
        supabase.from("user_blocks").select("blocked_id"),
        supabase.from("custom_emoji").select("name, url").eq("company_id", co ?? "00000000-0000-0000-0000-000000000000").order("name"),
        loadThreadUnread(),
        loadCompanyUnread(),
      ]);
      if ([rProfs, rMems, rCounts, rPrev, rDir, rPlan].some((r) => r.error) || !rProfs.data?.some((p) => p.id === uid)) throw new Error("load failed");
      const { data: profs } = rProfs;
      const allMems = rMems.data;
      const sa = rSa.data;
      // Super admins get every conversation in the company so they can open any; lists still show only their own
      const q = supabase.from("channels").select("*").eq("company_id", co ?? "00000000-0000-0000-0000-000000000000");
      const { data: chans, error: chansError } = await (sa ? q : q.in("id", (allMems ?? []).map((m) => m.channel_id)));
      if (chansError) throw chansError;
      const dmIds = (chans ?? []).filter((c) => c.kind === "dm").map((c) => c.id);
      const { data: dmRows, error: dmError } = dmIds.length ? await supabase.from("channel_members").select("channel_id,user_id").in("channel_id", dmIds) : { data: [], error: null };
      if (dmError) throw dmError;
      // A newer reload is already running: its answer wins
      if (seq !== reloadSeq.current) return true;
      const inCo = new Set((chans ?? []).map((c) => c.id));
      const dirMap: Record<string, Member> = Object.fromEntries(((rDir.data ?? []) as Member[]).map((m) => [m.user_id, m]));
      const cos = rCos.data;
      setSuperAdmin(!!sa);
      if (rEmoji.data) setCustomEmoji(Object.fromEntries(rEmoji.data.map((e) => [e.name as string, e.url as string])));
      // A failed fetch keeps the blocks we have
      if (rBlocks.data) setBlockedIds(new Set(rBlocks.data.map((b) => b.blocked_id as string)));
      setCompanies(cos ?? []);
      setCompany((cos ?? []).find((c) => c.id === co) ?? null);
      if (rPlan.data && co) setPlanRow({ company: co, plan: rPlan.data as Plan });
      setMembers(dirMap);
      setProfiles(
        Object.fromEntries(
          (profs ?? [])
            .filter((p) => p.id === uid || dirMap[p.id])
            // The account's current_company_id is its last-used workspace; on this device, the one on screen
            .map((p) => [p.id, { ...p, role: p.id === uid && sa ? "owner" : (dirMap[p.id]?.role ?? "member"), ...(p.id === uid && co ? { current_company_id: co } : {}) }]),
        ),
      );
      setMemberships(Object.fromEntries((allMems ?? []).filter((m) => inCo.has(m.channel_id)).map((m) => [m.channel_id, m])));
      setChannels(Object.fromEntries((chans ?? []).map((c) => [c.id, c])));
      const dm: Record<string, string[]> = {};
      for (const r of dmRows ?? []) (dm[r.channel_id] ??= []).push(r.user_id);
      setDmMembers(dm);
      setPreviews(Object.fromEntries((rPrev.data ?? []).map((p: Preview & { channel_id: string }) => [p.channel_id, p])));
      setUnread(Object.fromEntries((rCounts.data ?? []).map((r: { channel_id: string; unread: number; mentions: number }) => [r.channel_id, { unread: Number(r.unread), mentions: Number(r.mentions) }])));
      setLoaded(true);
      setLoadFailed(false);
      return true;
    } catch {
      if (seq === reloadSeq.current) setLoadFailed(true);
      return false;
    }
  }, [uid, loadThreadUnread, loadCompanyUnread, pickCompany]);

  const reloadAll = useCallback(async () => {
    await reload();
  }, [reload]);

  const setBlocked = useCallback(
    async (userId: string, on: boolean) => {
      const { error } = await (on ? supabase.from("user_blocks").insert({ blocker_id: uid, blocked_id: userId }) : supabase.from("user_blocks").delete().match({ blocker_id: uid, blocked_id: userId }));
      // 23505: blocked already, on another device
      if (error && error.code !== "23505") return alert(`Couldn't ${on ? "block" : "unblock"} this person: ${friendlyError(error)}`);
      // Also brings the unread counts, which leave out blocked people's messages
      await reload();
    },
    [uid, reload],
  );

  const markRead = useCallback(
    (channelId: string) => {
      const now = new Date().toISOString();
      setUnread((u) => (u[channelId]?.unread ? { ...u, [channelId]: { unread: 0, mentions: 0 } } : u));
      setMemberships((m) => (m[channelId] ? { ...m, [channelId]: { ...m[channelId], last_read_at: now } } : m));
      supabase.from("channel_members").update({ last_read_at: now }).match({ channel_id: channelId, user_id: uid }).then();
    },
    [uid],
  );

  // Moves the read cursor to just before this message (as the web app does)
  const markUnread = useCallback(
    async (m: Message) => {
      const at = new Date(Date.parse(m.created_at) - 1).toISOString();
      await supabase.from("channel_members").update({ last_read_at: at }).match({ channel_id: m.channel_id, user_id: uid });
      await reload();
    },
    [uid, reload],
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

  const updateMembership = useCallback(
    async (channelId: string, patch: Partial<Membership>) => {
      setMemberships((m) => ({ ...m, [channelId]: { ...m[channelId], ...patch } }));
      const { error } = await supabase.from("channel_members").update(patch).match({ channel_id: channelId, user_id: uid });
      // The change didn't save: show what the server has
      if (error) await reload();
    },
    [uid, reload],
  );

  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  // Stamped with the latest message's time (the server's clock, so a skewed phone clock can't swallow the next message)
  const closeDm = useCallback(
    (channelId: string) => {
      updateMembership(channelId, { hidden_at: previewsRef.current[channelId]?.created_at ?? new Date().toISOString() });
    },
    [updateMembership],
  );

  // Also records it as the account's last-used workspace (what a new device opens on); that RPC checks membership
  const switchCompany = useCallback(
    async (id: string) => {
      const { error } = await supabase.rpc("switch_company", { p_company: id });
      if (error) {
        alert(error.message);
        return false;
      }
      activeCompanyRef.current = id;
      setActiveCompany(id);
      await remember(id);
      await reload();
      return true;
    },
    [reload, remember],
  );

  // One workspace at a time, as in Slack: another workspace opens with the app unmounted (every screen, and this
  // workspace's presence and call rooms) until it has loaded, then everything mounts fresh in it
  const enterCompany = useCallback(
    async (id: string) => {
      setEntering(true);
      try {
        return await switchCompany(id);
      } finally {
        setEntering(false);
      }
    },
    [switchCompany],
  );

  // From the picker (or a notification or call that belongs to a workspace): open it on this device, always
  // remounting the app in it
  const openCompany = enterCompany;

  // "Switch workspace": back to the picker (which leaves this workspace's presence and call rooms), choosing again there
  const switchWorkspace = useCallback(async () => {
    launchedRef.current = null;
    pickAgainRef.current = true;
    setNeedsPick(true);
    await AsyncStorage.removeItem(companyKey).catch(() => {});
  }, [companyKey]);

  useEffect(() => {
    reload();
    // Back from the background: catch up on anything missed while the socket slept (counts, lists, and whatever
    // conversation is open)
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        reload();
        emitResync();
      }
    });
    let dropped = false;

    const db = supabase
      .channel("global")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, ({ new: row }) => {
        const msg = row as Message;
        // Somewhere else, maybe another workspace: refresh the switcher's badges (batched)
        if (!mems.current[msg.channel_id]) {
          if (msg.user_id !== uid || msg.bot_name) {
            refreshCompanyUnread();
          }
          return;
        }
        // From someone this person blocked: no preview or badge
        if (!msg.bot_name && blockedRef.current.has(msg.user_id)) return;
        if (msg.parent_id && (msg.user_id !== uid || msg.bot_name)) loadThreadUnread();
        if (msg.parent_id && !msg.also_in_channel) return;
        setPreviews((p) => ({ ...p, [msg.channel_id]: { body: msg.body, user_id: msg.user_id, created_at: msg.created_at, bot_name: msg.bot_name } }));
        // Bot posts made for you (Reminders) are news; your own messages and your own Meetings posts ("Cancelled …")
        // aren't, as unread_counts() decides on the server
        if ((msg.user_id === uid && (!msg.bot_name || msg.bot_name === "Meetings")) || msg.channel_id === open.current) return;
        setUnread((u) => {
          const cur = u[msg.channel_id] ?? { unread: 0, mentions: 0 };
          return { ...u, [msg.channel_id]: { unread: cur.unread + 1, mentions: cur.mentions + (mentionsMe(msg, uid) ? 1 : 0) } };
        });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "channel_members", filter: `user_id=eq.${uid}` }, () => reload())
      // Removed from a channel by someone else: deletions can't be filtered, so everyone's arrive here (with only their key)
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "channel_members" }, ({ old: m }) => {
        if ((m as Membership).user_id === uid) reload();
      })
      // A thread read on another device clears its badge here too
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
        if (mems.current[(c as Channel).id]) reload();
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

    // Due reminders and meeting announcements are delivered by whichever client is open (as on the web)
    const fire = () => {
      supabase.rpc("fire_reminders").then();
      supabase.rpc("fire_meetings").then();
    };
    fire();
    const t = setInterval(fire, 30_000);

    return () => {
      clearInterval(t);
      sub.remove();
      supabase.removeChannel(db);
    };
  }, [uid, reload, loadThreadUnread, refreshCompanyUnread]);

  // The first load failed: try again with growing pauses (the retry screen has a button too)
  const attempts = useRef(0);
  useEffect(() => {
    if (loaded || !loadFailed) return;
    const t = setTimeout(reload, Math.min(2000 * 2 ** attempts.current++, 20_000));
    return () => clearTimeout(t);
  }, [loaded, loadFailed, reload]);

  // Presence among this company's people only (private topic online:<company>, see can_use_topic in the database)
  const presenceCompany = needsPick || entering ? null : (company?.id ?? null);
  useEffect(() => {
    if (!presenceCompany) return;
    const presence = supabase.channel(`online:${presenceCompany}`, { config: { private: true, presence: { key: uid } } });
    presence
      .on("presence", { event: "sync" }, () => {
        const state = presence.presenceState<{ away: boolean }>();
        setOnline(new Set(Object.keys(state)));
        setAway(new Set(Object.entries(state).filter(([, metas]) => metas.every((x) => x.away)).map(([k]) => k)));
      })
      .subscribe((s) => s === "SUBSCRIBED" && presence.track({ away: AppState.currentState !== "active" }));
    const sub = AppState.addEventListener("change", (s) => presence.track({ away: s !== "active" }));
    return () => {
      sub.remove();
      supabase.removeChannel(presence);
    };
  }, [uid, presenceCompany]);

  const [allNotifications, setAllNotifications] = useState<AppNotification[]>([]);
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
    const ch = supabase
      .channel("notifications")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${uid}` }, ({ new: row }) => {
        setAllNotifications((ns) => (ns.some((x) => x.id === (row as AppNotification).id) ? ns : [row as AppNotification, ...ns]));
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
  }, [uid, refreshCompanyUnread]);
  const companyId = company?.id;
  const notifications = useMemo(() => allNotifications.filter((n) => !n.company_id || n.company_id === companyId), [allNotifications, companyId]);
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

  const [allMeetings, setAllMeetings] = useState<Meeting[]>([]);
  const reloadMeetings = useCallback(async () => {
    const { data, error } = await supabase
      .from("meetings")
      .select("*, meeting_invitees(user_id, response), channels(name, kind, company_id)")
      .gte("starts_at", new Date(Date.now() - 7 * 86400_000).toISOString())
      .order("starts_at");
    if (!error) setAllMeetings((data as Meeting[]) ?? []);
  }, []);
  useEffect(() => {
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
  const meetings = useMemo(() => allMeetings.filter((m) => m.channels?.company_id === companyId), [allMeetings, companyId]);

  const [projects, setProjects] = useState<Project[]>([]);
  const reloadProjects = useCallback(async () => {
    if (!companyId) return setProjects([]);
    const { data, error } = await supabase.from("projects").select("*, project_members(*), project_labels(*), project_fields(*)").eq("company_id", companyId).order("name");
    if (!error) setProjects((data as Project[]) ?? []);
  }, [companyId]);
  useEffect(() => {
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
  }, [reloadProjects]);

  // App icon badge: unread DMs and mentions, like the web tab title
  useEffect(() => {
    const n =
      Object.entries(unread).reduce((sum, [id, u]) => sum + (memberships[id]?.muted ? 0 : channels[id]?.kind === "dm" ? (dmClosed(memberships[id], previews[id]) ? 0 : u.unread) : u.mentions), 0) +
      Object.values(threadUnread).reduce((sum, t) => sum + t.mentions, 0);
    Notifications.setBadgeCountAsync(n).catch(() => {});
  }, [unread, threadUnread, memberships, channels, previews]);

  const channelTitle = useCallback(
    (c?: Channel) => {
      if (!c) return "";
      if (c.kind !== "dm") return c.name ?? "";
      const others = (dmMembers[c.id] ?? []).filter((id) => id !== uid);
      return others.length ? others.map((id) => displayName(profiles[id])).join(", ") : `${displayName(profiles[uid])} (you)`;
    },
    [dmMembers, profiles, uid],
  );

  const setOpen = useCallback((id: string | null) => {
    open.current = id;
  }, []);

  const plan = company && planRow?.company === company.id ? planRow.plan : null;
  // A trial or a payment's grace period runs out while the app is open: pick up the new limits then
  const planEnds = plan?.trial_ends_at ?? plan?.grace_ends_at;
  useEffect(() => {
    if (!planEnds) return;
    // Longer timers overflow (~24.8 days) and Android warns about them; an hour at most, and the app reloads on return anyway
    const wait = Date.parse(planEnds) - Date.now() + 2000;
    if (wait > 3600_000) return;
    const t = setTimeout(() => void reload(), Math.max(wait, 2000));
    return () => clearTimeout(t);
  }, [planEnds, reload]);
  const value = useMemo<ChatState | null>(
    () =>
      profiles[uid]
        ? {
            uid,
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
            channels,
            memberships,
            dmMembers,
            unread,
            threadUnread,
            previews,
            online,
            away,
            notifications,
            markNotificationsRead,
            meetings,
            reloadMeetings,
            projects,
            reloadProjects,
            setOpen,
            markRead,
            markUnread,
            markThreadRead,
            updateMembership,
            closeDm,
            reload: reloadAll,
            switchCompany,
            needsPick,
            openCompany,
            switchWorkspace,
            enterCompany,
            entering,
            channelTitle,
          }
        : null,
    [uid, profiles, company, plan, companies, companyUnread, members, superAdmin, blocked, setBlocked, channels, memberships, dmMembers, unread, threadUnread, previews, online, away, notifications, markNotificationsRead, meetings, reloadMeetings, projects, reloadProjects, setOpen, markRead, markUnread, markThreadRead, updateMembership, closeDm, reloadAll, switchCompany, needsPick, openCompany, switchWorkspace, enterCompany, entering, channelTitle],
  );

  if (!loaded || !value) return <>{typeof fallback === "function" ? fallback({ failed: loadFailed, retry: () => void reload() }) : fallback}</>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
