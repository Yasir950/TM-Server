// Loaded through calls.tsx only when the native call modules are available.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, PermissionsAndroid, Platform } from "react-native";
import { router } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { RTCPeerConnection, RTCSessionDescription, RTCIceCandidate, MediaStream, mediaDevices, type MediaStreamTrack } from "react-native-webrtc";
import InCallManager from "react-native-incall-manager";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { showsPlans } from "@/lib/runtime";
import { supabase, displayName, inDnd, keepAuthForCall, meetingEnd, meetingLive, WEB_URL } from "./supabase";
import { useChat } from "./store";
import { friendlyError, PRO_LIFTS_IT } from "./errors";
import { answerSystemCall, endSystemCall, onSystemAnswer, onSystemHangup, startOngoingCall, stopOngoingCall, systemRinging } from "./callkit";

// Meet calls, compatible with the web and desktop apps (src/components/chat/Huddle.tsx and store.tsx):
// mesh WebRTC over Supabase Realtime. Room huddle:<channel>, one presence entry per device, the lower key offers,
// three fixed transceivers [mic, screen, camera] swapped with replaceTrack. Rings travel on the company's private "huddles:<company>" room.

// recording: someone's desktop or web app is recording the call; phones can't, but show it
type State = { muted: boolean; sharing: boolean; camera: boolean; hand: boolean; recording?: boolean };
// cid names the sender's connection, so a fresh one (after a drop) is told apart from the old one; reset asks the
// other side to drop its connection and call again (same signals as the web app's Huddle.tsx)
type Signal = { from: string; to: string; sdp?: { type: string; sdp: string }; ice?: object; cid?: string; reset?: boolean };
type Peer = { pc: RTCPeerConnection; chain: Promise<void>; cid: string; remote?: string; restarted?: number };
export type Ring = { channelId: string; from: string; title: string; meeting?: string };
export type Person = { key: string; user: string; state: State; streams: (MediaStream | null | undefined)[]; self?: boolean; reaction?: string };

const MIC = 0;
const SCREEN = 1;
const CAMERA = 2;
const SLOTS = ["audio", "video", "video"] as const;
export const REACTIONS = ["👍", "❤️", "😂", "🎉", "👏", "😮", "🙏", "🔥"];
const STATIC_ICE = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
const TAB = Math.random().toString(36).slice(2, 8);
let joins = 0;
const RING_WINDOW = 10 * 60_000;

async function iceServers() {
  try {
    const { data } = await supabase.auth.getSession();
    const res = await fetch(`${WEB_URL}/api/turn`, { headers: { Authorization: `Bearer ${data.session?.access_token}` } });
    const body = await res.json();
    if (Array.isArray(body.iceServers) && body.iceServers.length) return [...STATIC_ICE, ...body.iceServers];
  } catch {}
  return STATIC_ICE;
}

const callLength = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
};

// The last one out posts the call summary (same message shape as the web app)
function logCall(channelId: string, userId: string, seconds: number, people: string[]) {
  const body = people.length > 1 ? `Call ended · ${callLength(seconds)}` : "Missed call";
  supabase.from("messages").insert({ channel_id: channelId, user_id: userId, body, blocks: [{ type: "call", duration: Math.round(seconds), people }], attachments: [], mentions: [] }).then();
}

export type CallStatus = "calling" | "declined" | "unanswered" | "reconnecting" | "connected" | "waiting";

export type CallState = {
  huddle: string | null;
  // Channel id → ids of the people currently in its call, across the workspace
  huddles: Record<string, string[]>;
  ring: Ring | null;
  setRing: (r: Ring | null) => void;
  notice: string | null;
  // video: join with the camera on
  join: (channelId: string | null, video?: boolean) => void;
  dismissRing: (decline?: boolean) => void;
  invite: (userIds: string[]) => void;
  callName: (channelId: string) => string;
  // The live call
  status: CallStatus;
  linkDown: boolean;
  peerLost: boolean;
  people: Person[];
  connectedAt: number | null;
  error: string;
  me: State;
  speaker: boolean;
  toggle: (what: "muted" | "camera" | "hand") => void;
  setSpeaker: (on: boolean) => void;
  flipCamera: () => void;
  react: (emoji: string) => void;
  // Starts or stops sharing this phone's screen; on iOS showPicker opens the system broadcast picker first
  shareScreen: (showPicker?: () => void) => void;
};

const Ctx = createContext<CallState | null>(null);
export const useCall = () => useContext(Ctx)!;

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { uid, profiles, channels, dmMembers, meetings, plan, channelTitle, company, companies, openCompany, needsPick, entering, blocked } = useChat();
  // Rings, call presence and call rooms are private topics scoped to the company (can_use_topic in the database), and
  // only the launched one: none while the workspace picker is up
  const companyId = needsPick || entering ? null : (company?.id ?? null);
  const [huddle, setHuddle] = useState<string | null>(null);
  const [huddles, setHuddles] = useState<Record<string, string[]>>({});
  const [ring, setRing] = useState<Ring | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [rung, setRung] = useState<Record<string, number>>({});
  // Whether the current call was joined with the video button; read by the engine as the call starts
  const startVideo = useRef(false);
  const live = useRef({ huddle, huddles, ring, profiles, blocked });
  live.current = { huddle, huddles, ring, profiles, blocked };

  const room = () => supabase.getChannels().find((c) => c.topic.startsWith("realtime:huddles:"));

  // Answered or hung up on the phone's own call screen (CallKit on iOS, the full-screen notification on Android)
  const joinRef = useRef<(id: string | null) => void>(() => {});
  // A call answered on the phone's call screen belongs to a workspace; its room is that workspace's. Launch it first
  // when it isn't the one running (another workspace, or none yet because the picker is up). True when it launched
  // something (the provider then re-renders onto the new room).
  const toCallCompany = useRef(async (_channel: string) => false);
  toCallCompany.current = async (channel: string) => {
    if (channels[channel] && companyId) return false;
    const co = channels[channel]?.company_id ?? (await supabase.from("channels").select("company_id").eq("id", channel).maybeSingle()).data?.company_id;
    if (!co || co === companyId || !companies.some((c) => c.id === co)) return false;
    return openCompany(co);
  };
  useEffect(() => {
    const offAnswer = onSystemAnswer(async (a) => {
      const switched = await toCallCompany.current(a.channel).catch(() => false);
      // After a switch, join once the provider has moved to the new workspace's room
      if (a.answered) setTimeout(() => joinRef.current(a.channel), switched ? 300 : 0);
      // Navigation may still be mounting after a cold start
      setTimeout(() => router.push(a.answered ? `/call/${a.channel}` : `/call/${a.channel}?from=${a.from ?? ""}`), 300);
    });
    const offHangup = onSystemHangup((channel) => live.current.huddle === channel && joinRef.current(null));
    return () => {
      offAnswer();
      offHangup();
    };
  }, []);

  // A ring that stops without being answered here takes the system call screen down too
  const lastRing = useRef<Ring | null>(null);
  useEffect(() => {
    const before = lastRing.current;
    lastRing.current = ring;
    if (before && before.channelId !== ring?.channelId && live.current.huddle !== before.channelId) endSystemCall(before.channelId);
  }, [ring]);

  // Workspace room: who is in which call, and rings
  useEffect(() => {
    if (!companyId) return;
    const ch = supabase.channel(`huddles:${companyId}`, { config: { private: true, presence: { key: uid }, broadcast: { self: false } } });
    ch.on("presence", { event: "sync" }, () => {
      const state = ch.presenceState<{ channel: string | null; tab?: string }>();
      const next: Record<string, string[]> = {};
      for (const [id, metas] of Object.entries(state)) for (const c of new Set(metas.map((m) => m.channel))) if (c) (next[c] ??= []).push(id);
      setHuddles(next);
      // Picked up on another device: stop ringing here
      const r = live.current.ring;
      if (r && (state[uid] ?? []).some((m) => m.channel === r.channelId && m.tab !== TAB)) setRing(null);
    })
      .on("broadcast", { event: "ring" }, ({ payload }) => {
        const r = payload as Ring & { to: string[] };
        const { huddle: h, huddles: hs, profiles: ps } = live.current;
        if (live.current.blocked.has(r.from) || !r.to.includes(uid) || h === r.channelId || hs[r.channelId]?.includes(uid)) return;
        setTitles((t) => ({ ...t, [r.channelId]: r.title }));
        if (inDnd(ps[uid])) return;
        setRing({ channelId: r.channelId, from: r.from, title: r.title });
      })
      .on("broadcast", { event: "decline" }, ({ payload }) => {
        if (payload.to !== uid || payload.channelId !== live.current.huddle) return;
        setNotice(`${displayName(live.current.profiles[payload.from])} declined`);
        setRung((r) => Object.fromEntries(Object.entries(r).filter(([id]) => id !== payload.from)));
      })
      .on("broadcast", { event: "cancel" }, ({ payload }) => {
        if (Array.isArray(payload?.to) && payload.to.includes(uid)) setRing((r) => (r && !r.meeting && r.channelId === payload.channelId && r.from === payload.from ? null : r));
      })
      .on("broadcast", { event: "ring-handled" }, ({ payload }) => payload?.to === uid && setRing((r) => (r?.channelId === payload.channelId ? null : r)))
      .on("broadcast", { event: "leave-call" }, ({ payload }) => payload?.to === uid && payload.tab === TAB && setHuddle(null))
      .subscribe((s) => s === "SUBSCRIBED" && live.current.huddle && ch.track({ channel: live.current.huddle, tab: TAB, at: Date.now() }));
    return () => {
      supabase.removeChannel(ch);
    };
  }, [uid, companyId]);

  useEffect(() => {
    if (huddle) room()?.track({ channel: huddle, tab: TAB, at: Date.now() });
    else room()?.untrack();
  }, [huddle]);

  // Incoming ring: system ringtone until answered, declined or 30 seconds pass
  useEffect(() => {
    if (!ring) return;
    // CallKit is already ringing for it
    if (!systemRinging(ring.channelId)) InCallManager.startRingtone("_DEFAULT_", [0, 800, 800], "playback", 30);
    const t = setTimeout(() => setRing((r) => (r === ring ? null : r)), 30_000);
    return () => {
      clearTimeout(t);
      InCallManager.stopRingtone();
    };
  }, [ring]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  const callName = useCallback((id: string) => {
    const c = channels[id];
    if (!c) return titles[id] ?? "a meet";
    return c.kind === "dm" ? channelTitle(c) : `#${c.name}`;
  }, [channels, channelTitle, titles]);

  const ringPeople = useCallback(
    (channelId: string, to: string[]) => {
      if (!to.length) return;
      room()?.send({ type: "broadcast", event: "ring", payload: { to, channelId, from: uid, title: callName(channelId) } });
      // Rings people whose app is closed, through push
      supabase.rpc("push_ring", { p_channel: channelId, p_to: to }).then();
      const at = Date.now();
      setRung((r) => ({ ...r, ...Object.fromEntries(to.map((id) => [id, at])) }));
      setTimeout(() => {
        setRung((r) => Object.fromEntries(Object.entries(r).filter(([, t]) => t !== at)));
        // Unanswered: take the ring down on phones whose app is closed (their notification has no timer of its own)
        const missed = to.filter((id) => !(live.current.huddles[channelId] ?? []).includes(id));
        if (missed.length) supabase.rpc("push_cancel_ring", { p_channel: channelId, p_to: missed }).then();
      }, 30_000);
    },
    [uid, callName],
  );

  const ringHandled = (channelId: string, answered: boolean) => {
    room()?.send({ type: "broadcast", event: "ring-handled", payload: { to: uid, channelId } });
    supabase.rpc("push_ring_handled", { p_channel: channelId, p_answered: answered }).then();
  };

  const join = useCallback(
    (channelId: string | null, video = false) => {
      // Calls are capped by the plan (and by what a call can carry); join_call refuses too
      const cap = plan ? Math.min(plan.max_call_participants ?? Infinity, plan.call_capacity) : null;
      if (channelId && channelId !== huddle && cap && !(huddles[channelId] ?? []).includes(uid) && (huddles[channelId]?.length ?? 0) >= cap) {
        Alert.alert("This call is full", `Calls in this workspace can hold up to ${cap} people${plan?.id === "free" && showsPlans ? ` on the Free plan. ${PRO_LIFTS_IT}` : "."}`);
        return;
      }
      // Hanging up before anyone answered stops the ringing on their end
      const ringingNow = Object.keys(rung);
      if (huddle && huddle !== channelId && ringingNow.length && !(huddles[huddle] ?? []).some((id) => id !== uid)) {
        room()?.send({ type: "broadcast", event: "cancel", payload: { to: ringingNow, channelId: huddle, from: uid } });
        supabase.rpc("push_cancel_ring", { p_channel: huddle, p_to: ringingNow }).then();
      }
      // The system call screen follows: picked up here, or the call it ran has ended
      if (channelId) answerSystemCall(channelId);
      if (huddle && huddle !== channelId) endSystemCall(huddle);
      if (huddle !== channelId) startVideo.current = video;
      setHuddle(channelId);
      setRung({});
      setNotice(null);
      if (channelId && ring?.channelId === channelId) ringHandled(channelId, true);
      setRing((r) => (r?.channelId === channelId ? null : r));
      // Starting a call rings the others in the conversation, unless it's running or a meeting there is calling everyone
      const c = channelId ? channels[channelId] : undefined;
      if (!channelId || !c || huddles[channelId]?.length || meetings.some((m) => m.channel_id === channelId && meetingLive(m))) return;
      if (c.kind === "dm") ringPeople(channelId, (dmMembers[channelId] ?? []).filter((id) => id !== uid));
      else
        supabase
          .from("channel_members")
          .select("user_id")
          .eq("channel_id", channelId)
          .then(({ data }) => ringPeople(channelId, (data ?? []).map((r) => r.user_id).filter((id) => id !== uid)));
    },
    [uid, plan, huddle, huddles, rung, ring, channels, dmMembers, meetings, ringPeople], // eslint-disable-line react-hooks/exhaustive-deps
  );

  joinRef.current = join;

  const dismissRing = useCallback(
    (decline = false) => {
      if (decline && ring) {
        if (ring.from !== uid) room()?.send({ type: "broadcast", event: "decline", payload: { to: ring.from, from: uid, channelId: ring.channelId } });
        ringHandled(ring.channelId, false);
      }
      setRing(null);
    },
    [uid, ring], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const invite = useCallback((ids: string[]) => huddle && ringPeople(huddle, ids), [huddle, ringPeople]);

  // Scheduled meetings ring their invitees at the start time, once per device
  useEffect(() => {
    const check = async () => {
      const now = Date.now();
      for (const m of meetings) {
        const mine = m.meeting_invitees.find((i) => i.user_id === uid);
        if (!mine || mine.response === "declined" || m.cancelled_at) continue;
        const start = Date.parse(m.starts_at);
        if (now < start || now >= Math.min(meetingEnd(m), start + RING_WINDOW)) continue;
        const key = `tm:meeting:ring:${m.id}`;
        if (await AsyncStorage.getItem(key)) continue;
        await AsyncStorage.setItem(key, "1");
        const { huddle: h, huddles: hs, profiles: ps } = live.current;
        if (h === m.channel_id || hs[m.channel_id]?.includes(uid)) continue;
        setTitles((t) => ({ ...t, [m.channel_id]: m.title }));
        // The organizer isn't rung by their own meeting (an incoming call "by you" with a Decline button): a notice
        // with a way into the call instead
        if (m.created_by === uid) {
          Alert.alert(`${m.title} is starting`, "Your meeting. Join the call?", [
            { text: "Later", style: "cancel" },
            {
              text: "Join",
              onPress: () => {
                joinRef.current(m.channel_id);
                router.push(`/call/${m.channel_id}`);
              },
            },
          ]);
          continue;
        }
        if (inDnd(ps[uid])) continue;
        setRing({ channelId: m.channel_id, from: m.created_by, title: m.title, meeting: m.id });
      }
    };
    check();
    const t = setInterval(check, 5000);
    return () => clearInterval(t);
  }, [meetings, uid]);

  // How many people are still being rung, and whether the last one to leave the ringing said no (each decline takes
  // someone off `rung` and sets the "X declined" notice)
  const engine = useEngine(huddle, uid, () => setHuddle(null), Object.keys(rung).length, !!notice?.endsWith(" declined"), plan?.group_screen_share !== false, startVideo);

  const value = useMemo<CallState>(
    () => ({ huddle, huddles, ring, setRing, notice, join, dismissRing, invite, callName, ...engine }),
    [huddle, huddles, ring, notice, join, dismissRing, invite, callName, engine],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const FRONT_CAMERA = { audio: false, video: { facingMode: "user", width: 640, height: 480, frameRate: 24 } };

// The WebRTC side of the current call
function useEngine(channelId: string | null, uid: string, end: () => void, ringing: number, declinedNotice: boolean, groupShare: boolean, startVideo: { current: boolean }) {
  const [present, setPresent] = useState<Record<string, State>>({});
  const [remotes, setRemotes] = useState<Record<string, (MediaStream | null)[]>>({});
  const [local, setLocal] = useState<(MediaStream | null)[]>([null, null, null]);
  const [mine, setMine] = useState<State>({ muted: false, sharing: false, camera: false, hand: false });
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [speaker, setSpeakerState] = useState(false);
  const [reactions, setReactions] = useState<Record<string, string>>({});
  const [selfKey, setSelfKey] = useState("");
  const tracks = useRef<(MediaStreamTrack | null)[]>([null, null, null]);
  const peers = useRef(new Map<string, Peer>());
  const endRef = useRef(end);
  endRef.current = end;
  // Lost the realtime connection (signalling): shown until the room is joined again
  const [linkDown, setLinkDown] = useState(false);
  // Someone else's connection dropped; they stay in the call for a moment in case they come back
  const [peerLost, setPeerLost] = useState(false);
  // Everyone called declined, or nobody answered, before anyone joined
  const [declined, setDeclined] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  // The conversation whose first call out has rung (not a boolean: switching straight to another call must not carry
  // the last one's "rang" over and show a false "No answer")
  const [rang, setRang] = useState<string | null>(null);
  const roomRef = useRef<RealtimeChannel | null>(null);
  const state = useRef(mine);
  state.current = mine;
  const extra = useRef<{ since: number; people: Set<string> }>({ since: 0, people: new Set() });

  const flash = (key: string, emoji: string) => {
    setReactions((r) => ({ ...r, [key]: emoji }));
    setTimeout(() => setReactions((r) => (r[key] === emoji ? Object.fromEntries(Object.entries(r).filter(([k]) => k !== key)) : r)), 3000);
  };

  useEffect(() => {
    if (!channelId) return;
    let closed = false;
    const self = `${uid}:${TAB}${++joins}`;
    setSelfKey(self);
    const since = Date.now();
    let start = since;
    let joined = false;
    const attended = new Set([uid]);
    extra.current = { since, people: attended };
    const conns = peers.current;
    const sending = tracks.current;
    const ch = supabase.channel(`huddle:${channelId}`, { config: { private: true, presence: { key: self }, broadcast: { self: false } } });
    roomRef.current = ch;
    const send = (s: Omit<Signal, "from">) => ch.send({ type: "broadcast", event: "signal", payload: { ...s, from: self } });

    // The server keeps a list of who is in the call (join_call): it enforces the plan's call size and logs the call
    // if the last person is cut off. Re-sent every 20 s; there is no page unload on a phone, so a killed app simply
    // stops sending and the server's close_stale_calls cleans up. A deliberate leave (cleanup below) calls leave_call.
    const heartbeat = async () => {
      const r = await supabase.rpc("join_call", { p_channel: channelId, p_key: self });
      // Free: group calls have a time limit, kept by the server so everyone leaves together
      if (!closed && (r.data as { over?: boolean } | null)?.over) {
        Alert.alert("This call has ended", `Group calls in this workspace last up to 30 minutes${showsPlans ? " on the Free plan" : ""}. One-to-one calls are never cut off.`);
        endRef.current();
      }
      return r;
    };
    const admitted = heartbeat();
    let beat: ReturnType<typeof setInterval> | undefined;
    let appBeat: { remove: () => void } | undefined;

    const run = (key: string, step: (pc: RTCPeerConnection) => Promise<void>) => {
      const p = conns.get(key);
      if (p) p.chain = p.chain.then(() => step(p.pc)).catch((e) => console.warn("call", e));
    };
    const offer = (key: string, iceRestart = false) =>
      run(key, async (pc) => {
        await pc.setLocalDescription(await pc.createOffer({ iceRestart } as never));
        send({ to: key, sdp: pc.localDescription!.toJSON() as Signal["sdp"], cid: conns.get(key)?.cid });
      });
    // A new ICE negotiation over the same connection, at most every 5 seconds
    const restart = (key: string) => {
      const peer = conns.get(key);
      if (!peer || Date.now() - (peer.restarted ?? 0) < 5000) return;
      peer.restarted = Date.now();
      offer(key, true);
    };
    const attach = (pc: RTCPeerConnection) =>
      pc.getTransceivers().forEach((t, i) => {
        t.direction = "sendrecv";
        t.sender.replaceTrack(sending[i] ?? null).catch(() => {});
      });

    let ice: object[] = STATIC_ICE;
    const connect = (key: string) => {
      const pc = new RTCPeerConnection({ iceServers: ice as never });
      const cid = Math.random().toString(36).slice(2, 10);
      conns.set(key, { pc, chain: Promise.resolve(), cid });
      pc.onicecandidate = (event: unknown) => {
        const candidate = (event as { candidate: RTCIceCandidate | null }).candidate;
        if (candidate) send({ to: key, ice: candidate.toJSON(), cid });
      };
      pc.ontrack = (event: unknown) => {
        const { track, transceiver } = event as { track: MediaStreamTrack | null; transceiver?: unknown };
        // Which of the three slots this arrived on: mic, screen or camera
        const slot = pc.getTransceivers().findIndex((t) => t === transceiver || t.receiver.track?.id === track?.id);
        if (slot < 0 || !track) return;
        setRemotes((r) => {
          const streams = [...(r[key] ?? [null, null, null])];
          streams[slot] = new MediaStream([track]);
          return { ...r, [key]: streams };
        });
      };
      // The side that made the offer restarts ICE when the network path breaks
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" && self < key) restart(key);
      };
      return pc;
    };
    // A fresh connection to someone, offered by us
    const dial = (key: string) => {
      const pc = connect(key);
      SLOTS.forEach((kind) => pc.addTransceiver(kind, { direction: "sendrecv" }));
      attach(pc);
      offer(key);
    };
    const drop = (key: string) => {
      conns.get(key)?.pc.close();
      conns.delete(key);
      setRemotes((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== key)));
    };

    // Their connections seen so far: an ICE restart for one we no longer have means they kept theirs through a drop
    const theirs = new Set<string>();
    const onSignal = ({ from, to, sdp, ice: cand, cid, reset }: Signal) => {
      if (to !== self || closed) return;
      // They want to start over: drop ours, and the lower key calls again
      if (reset) {
        drop(from);
        if (self < from && ch.presenceState()[from]?.length) dial(from);
        return;
      }
      let peer = conns.get(from);
      // A new connection from them (they dropped the old one): replace ours
      if (peer && cid && peer.remote && cid !== peer.remote) {
        if (sdp?.type !== "offer") return;
        drop(from);
        peer = undefined;
      }
      if (!peer) {
        if (sdp?.type !== "offer") return;
        if (cid && theirs.has(cid)) return void send({ to: from, reset: true });
        connect(from);
        peer = conns.get(from)!;
      }
      if (cid) {
        peer.remote = cid;
        theirs.add(cid);
      }
      const mineCid = peer.cid;
      run(from, async (pc) => {
        if (sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp as never));
          if (sdp.type !== "offer") return;
          attach(pc);
          await pc.setLocalDescription(await pc.createAnswer());
          send({ to: from, sdp: pc.localDescription!.toJSON() as Signal["sdp"], cid: mineCid });
        } else if (cand && pc.remoteDescription) await pc.addIceCandidate(new RTCIceCandidate(cand as never));
      });
    };

    // Whoever's presence went away without saying goodbye: kept for a moment, since a short realtime outage looks
    // the same as leaving and the media connection may well have survived it
    const lost = new Map<string, ReturnType<typeof setTimeout>>();
    let shown: Record<string, State> = {};
    const sync = () => {
      if (closed) return;
      const others: Record<string, State> = {};
      const before = attended.size;
      for (const [key, [m]] of Object.entries(ch.presenceState<State & { since?: number; people?: string[] }>())) {
        if (typeof m?.since === "number") start = Math.min(start, m.since);
        attended.add(key.split(":")[0]);
        if (Array.isArray(m?.people)) for (const id of m.people) if (typeof id === "string") attended.add(id);
        if (key !== self) others[key] = { muted: !!m?.muted, sharing: !!m?.sharing, camera: !!m?.camera, hand: !!m?.hand, recording: !!m?.recording };
      }
      for (const [key, t] of lost) {
        if (others[key]) {
          clearTimeout(t);
          lost.delete(key);
        } else if (shown[key]) others[key] = shown[key];
      }
      shown = others;
      setPeerLost(lost.size > 0);
      if (attended.size > before) ch.track({ ...state.current, since, people: [...attended] });
      setPresent(others);
      if (Object.keys(others).length) {
        // The shared start (the earliest join anyone published), so the timer matches on every device
        setConnectedAt((t) => (t === null ? start : Math.min(t, start)));
        InCallManager.stopRingback();
      }
      // Only the lower key offers, so two peers never offer to each other at once. A connection that broke while
      // signalling was down (or someone back from a drop) gets a new ICE negotiation.
      for (const key of Object.keys(others)) {
        if (self > key || lost.has(key)) continue;
        const peer = conns.get(key);
        if (!peer) dial(key);
        else if (peer.pc.connectionState === "failed" || peer.pc.connectionState === "disconnected") restart(key);
      }
    };
    const gone = (key: string) => {
      clearTimeout(lost.get(key));
      lost.delete(key);
      drop(key);
      sync();
    };
    // A person whose presence went quiet is kept while the media between you still flows: only their realtime link is
    // down. They go once the media connection is lost too, or after 3 minutes with no presence at all.
    const recheck = (key: string, since0 = Date.now()) => {
      if (closed) return;
      if (ch.presenceState()[key]?.length) return void lost.delete(key);
      const st = conns.get(key)?.pc.connectionState;
      if ((st === "connected" || st === "connecting") && Date.now() - since0 < 180_000) {
        lost.set(key, setTimeout(() => recheck(key, since0), 10_000));
        return;
      }
      gone(key);
    };

    InCallManager.start({ media: "audio" });
    keepAuthForCall(true);
    (async () => {
      const servers = iceServers().then((s) => (ice = s));
      try {
        const mic = await mediaDevices.getUserMedia({ audio: true, video: false });
        if (closed) return mic.getTracks().forEach((t) => t.stop());
        sending[MIC] = mic.getAudioTracks()[0];
        sending[MIC]!.enabled = !state.current.muted;
        setLocal((l) => [mic, l[1], l[2]]);
        // Android: keeps the microphone and the app running when the person leaves the app
        startOngoingCall(channelId);
        // Bluetooth headsets: "Nearby devices" is asked here, in a call, never at launch
        if (Platform.OS === "android" && Number(Platform.Version) >= 31) {
          const bt = PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT;
          PermissionsAndroid.check(bt).then((ok) => { if (!ok) return PermissionsAndroid.request(bt); }).catch(() => {});
        }
      } catch {
        setError("Microphone unavailable. You can still listen.");
      }
      if (closed) return;
      // The video call button: the camera is on before the room is joined, so it is there from the first connection
      if (startVideo.current) {
        try {
          const cam = await mediaDevices.getUserMedia(FRONT_CAMERA);
          // Left the call, or turned the camera on by hand, while the permission prompt was up
          if (closed || sending[CAMERA]) cam.getTracks().forEach((t) => t.stop());
          else {
            sending[CAMERA] = cam.getVideoTracks()[0];
            setLocal((l) => [l[0], l[1], cam]);
            state.current = { ...state.current, camera: true };
            setMine(state.current);
            setSpeakerState(true);
            InCallManager.setForceSpeakerphoneOn(true);
          }
        } catch {
          if (!closed) Alert.alert("Camera unavailable", "Allow camera access in Settings to turn on video.");
        }
      }
      await servers;
      if (closed) return;
      // The server refuses a call that is already full for the plan
      const { error: refused } = await admitted;
      if (closed) return;
      if (refused?.message.startsWith("This call is full")) {
        Alert.alert("This call is full", friendlyError(refused));
        return endRef.current();
      }
      beat = setInterval(() => heartbeat().then(), 20_000);
      // Timers can be held back while the phone is locked; check in as soon as the app is back, before the server's
      // 45 s staleness window would end the call for everyone else
      appBeat = AppState.addEventListener("change", (s) => {
        if (s === "active" && !closed) heartbeat().then();
      });
      ch.on("presence", { event: "sync" }, sync)
        // Re-tracking (mute, camera, share, hand, a new attendee) arrives as a leave of the old entry alongside a join of
        // the new one; only a key with no entries left has gone
        .on("presence", { event: "leave" }, ({ key, currentPresences }) => {
          if (currentPresences?.length || lost.has(key)) return;
          // Clients that don't say goodbye (older ones: no cid) are dropped at once, as before
          if (!conns.get(key)?.remote) return drop(key);
          lost.set(key, setTimeout(() => recheck(key), 15_000));
        })
        // Left on purpose: no need to wait for them
        .on("broadcast", { event: "bye" }, ({ payload }) => {
          if (typeof payload?.from === "string" && payload.from !== self) gone(payload.from);
        })
        .on("broadcast", { event: "signal" }, ({ payload }) => onSignal(payload as Signal))
        .on("broadcast", { event: "react" }, ({ payload }) => typeof payload?.from === "string" && REACTIONS.includes(payload.emoji) && flash(payload.from, payload.emoji))
        // Realtime rejoins by itself after a drop (SUBSCRIBED again); until then this side is warned
        .subscribe((status) => {
          if (closed) return;
          if (status !== "SUBSCRIBED") return setLinkDown(true);
          setLinkDown(false);
          joined = true;
          ch.track({ ...state.current, since, people: [...attended] });
        });
    })();

    return () => {
      closed = true;
      clearInterval(beat);
      appBeat?.remove();
      lost.forEach((t) => clearTimeout(t));
      const alone = Object.keys(ch.presenceState()).every((k) => k === self);
      // The last one out logs the call (the server de-dupes, so a killed app is logged once, by close_stale_calls)
      if (joined && alone) logCall(channelId, uid, (Date.now() - start) / 1000, [...attended]);
      if (joined) ch.send({ type: "broadcast", event: "bye", payload: { from: self } });
      supabase.rpc("leave_call", { p_channel: channelId, p_key: self, p_alone: false }).then();
      conns.forEach((p) => p.pc.close());
      conns.clear();
      sending.forEach((t) => t?.stop());
      sending.fill(null);
      roomRef.current = null;
      supabase.removeChannel(ch);
      InCallManager.stop();
      stopOngoingCall();
      keepAuthForCall(false);
      setPresent({});
      setRemotes({});
      setLocal([null, null, null]);
      setConnectedAt(null);
      setError("");
      setLinkDown(false);
      setPeerLost(false);
      setMine({ muted: false, sharing: false, camera: false, hand: false });
    };
  }, [channelId, uid]);

  // Calling the conversation: ringback until someone picks up, for up to 30 seconds. Only while someone is actually
  // being rung (a channel with nobody else in it, or a meeting already calling everyone, has no one to call), and only
  // before anyone has answered: someone leaving later doesn't start the ringback again.
  const calling = !!channelId && ringing > 0 && !Object.keys(present).length && !unanswered && !declined && !connectedAt;
  useEffect(() => {
    if (!calling) return;
    InCallManager.startRingback("_DTMF_");
    return () => InCallManager.stopRingback();
  }, [calling]);
  // The state of the first call out, followed as the rings change: everyone rung said no ("Declined"), or the rings ran
  // out (30 s) with nobody answering ("No answer"). A call someone joined never shows either.
  useEffect(() => {
    setRang(null);
    setDeclined(false);
    setUnanswered(false);
  }, [channelId]);
  useEffect(() => {
    if (!channelId) return;
    if (ringing > 0) return setRang(channelId);
    if (rang === channelId && !connectedAt && !declined && !unanswered) {
      if (declinedNotice) setDeclined(true);
      else setUnanswered(true);
    }
  }, [channelId, ringing, rang, connectedAt, declined, unanswered, declinedNotice]);
  // Someone joined after all: neither message applies any more
  useEffect(() => {
    if (!connectedAt) return;
    setDeclined(false);
    setUnanswered(false);
  }, [connectedAt]);

  const publish = (next: State) => {
    setMine(next);
    roomRef.current?.track({ ...next, since: extra.current.since, people: [...extra.current.people] });
  };
  // A new track goes out on its slot to everyone already connected
  const swap = (slot: number, track: MediaStreamTrack | null) => {
    tracks.current[slot] = track;
    peers.current.forEach(({ pc }) => pc.getTransceivers()[slot]?.sender.replaceTrack(track).catch(() => {}));
  };

  const toggle = useCallback(
    async (what: "muted" | "camera" | "hand") => {
      const cur = state.current;
      if (what === "muted") {
        if (tracks.current[MIC]) tracks.current[MIC]!.enabled = cur.muted;
        return publish({ ...cur, muted: !cur.muted });
      }
      if (what === "hand") return publish({ ...cur, hand: !cur.hand });
      if (cur.camera) {
        tracks.current[CAMERA]?.stop();
        swap(CAMERA, null);
        setLocal((l) => [l[0], l[1], null]);
        return publish({ ...cur, camera: false });
      }
      try {
        const cam = await mediaDevices.getUserMedia(FRONT_CAMERA);
        swap(CAMERA, cam.getVideoTracks()[0]);
        setLocal((l) => [l[0], l[1], cam]);
        publish({ ...cur, camera: true });
        setSpeakerState(true);
        InCallManager.setForceSpeakerphoneOn(true);
      } catch {
        Alert.alert("Camera unavailable", "Allow camera access in Settings to turn on video.");
      }
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Phones block the camera in the background: turn it off there so others see the avatar instead of a frozen
  // frame, and back on when the person returns. Audio keeps running (startOngoingCall, iOS background modes).
  const cameraPaused = useRef(false);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (!channelId) return;
      if (s === "background" && state.current.camera) {
        cameraPaused.current = true;
        toggle("camera");
      } else if (s === "active" && cameraPaused.current) {
        cameraPaused.current = false;
        if (!state.current.camera) toggle("camera");
      }
    });
    return () => sub.remove();
  }, [channelId, toggle]);
  useEffect(() => {
    cameraPaused.current = false;
  }, [channelId]);

  const noShareRef = useRef(false);
  const stopShare = useCallback(() => {
    if (!state.current.sharing && !tracks.current[SCREEN]) return;
    tracks.current[SCREEN]?.stop();
    swap(SCREEN, null);
    setLocal((l) => [l[0], null, l[2]]);
    publish({ ...state.current, sharing: false });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The screen goes out on the screen slot, like a desktop share: Android through MediaProjection (react-native-webrtc
  // starts its foreground service once screen recording is allowed), iOS through the ReplayKit broadcast extension in targets/broadcast
  const shareScreen = useCallback(
    async (showPicker?: () => void) => {
      if (state.current.sharing) return stopShare();
      if (noShareRef.current) return Alert.alert("Screen sharing", `In this workspace screens can be shared in one-to-one calls${showsPlans ? ". Group calls need Pro" : ""}.`);
      try {
        if (Platform.OS === "ios") showPicker?.();
        const screen = await mediaDevices.getDisplayMedia({});
        const track = screen.getVideoTracks()[0];
        // Stopped from the system (iOS Control Center, Android's cast notification)
        (track as unknown as { addEventListener: (e: string, cb: () => void) => void }).addEventListener("ended", stopShare);
        swap(SCREEN, track);
        setLocal((l) => [l[0], screen, l[2]]);
        publish({ ...state.current, sharing: true });
      } catch {
        Alert.alert("Screen sharing didn't start", "Allow screen recording when asked, then try again.");
      }
    },
    [stopShare], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const flipCamera = useCallback(() => {
    const t = tracks.current[CAMERA] as unknown as { _switchCamera?: () => void } | null;
    t?._switchCamera?.();
  }, []);

  const setSpeaker = useCallback((on: boolean) => {
    setSpeakerState(on);
    InCallManager.setForceSpeakerphoneOn(on);
  }, []);

  const react = useCallback(
    (emoji: string) => {
      roomRef.current?.send({ type: "broadcast", event: "react", payload: { from: selfKey, emoji } });
      flash(selfKey, emoji);
    },
    [selfKey],
  );

  const people: Person[] = useMemo(
    () =>
      channelId
        ? [
            { key: selfKey, user: uid, state: mine, streams: local, self: true, reaction: reactions[selfKey] },
            ...Object.entries(present).map(([key, st]) => ({ key, user: key.split(":")[0], state: st, streams: remotes[key] ?? [], reaction: reactions[key] })),
          ]
        : [],
    [channelId, selfKey, uid, mine, local, present, remotes, reactions],
  );

  // Without screen sharing in group calls (Free): your own share stops when a third person joins, and others' aren't shown
  const noShare = !groupShare && new Set(people.map((p) => p.user)).size > 2;
  useEffect(() => {
    noShareRef.current = noShare;
    if (noShare) stopShare();
  }, [noShare, stopShare]);
  const shown = useMemo(() => (noShare ? people.map((p) => (p.state.sharing ? { ...p, state: { ...p.state, sharing: false } } : p)) : people), [noShare, people]);

  // What the call screen says under the title; "Declined" and "No answer" are about the first call out only
  const status: CallStatus = calling
    ? "calling"
    : declined && !connectedAt
      ? "declined"
      : unanswered && !connectedAt
        ? "unanswered"
        : linkDown || peerLost
          ? "reconnecting"
          : people.length > 1 ? "connected" : "waiting";

  return useMemo(
    () => ({ people: shown, connectedAt, error, me: mine, speaker, toggle, setSpeaker, flipCamera, react, shareScreen, status, linkDown, peerLost }),
    [shown, connectedAt, error, mine, speaker, toggle, setSpeaker, flipCamera, react, shareScreen, status, linkDown, peerLost],
  );
}
