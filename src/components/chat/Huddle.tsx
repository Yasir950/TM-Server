"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { friendlyError, supabase, displayName, inDnd, type Profile } from "@/lib/supabase";
import { canRecord, recordCall, sendRecording, type RecordingInput } from "./recorder";
import { CALL, call } from "@/lib/brand";
import { callLength } from "@/lib/format";
import { askConfirm, Avatar, Modal, input, showAlert } from "../ui";
import { Icon } from "../icons";
import { capOf, promptUpgrade } from "./Upgrade";
import { useChat, huddleHandoff, RESUME_KEY, type Ring } from "./store";

// In the desktop app, like a Slack huddle, the call gets its own window: an ordinary one, so it can go
// to any screen, be maximized or go full screen (desktop/main.js gives it no address bar)
const POPUP = { width: 520, height: 420 };

function openCallWindow(): Window | null {
  // Opens near the top right of the app, from where it can be dragged anywhere
  const left = Math.max(
    0,
    Math.round(window.screenX + window.outerWidth - POPUP.width - 32),
  );
  const top = Math.round(window.screenY + 96);
  // A page of the app's own (public/call.html), so the window shows the app's address, not about:blank
  return window.open(
    "/call",
    "tm-call",
    `popup,width=${POPUP.width},height=${POPUP.height},left=${left},top=${top}`,
  );
}

// Calls back once the window has loaded call.html (and not a page it showed before)
function whenCallWindowReady(w: Window, ready: () => void, failed: () => void) {
  const started = Date.now();
  const t = setInterval(() => {
    if (w.closed || Date.now() - started > 15_000) {
      clearInterval(t);
      return failed();
    }
    try {
      const body = w.document.body;
      if (
        w.document.readyState !== "complete" ||
        !body?.hasAttribute("data-call-window") ||
        body.hasAttribute("data-dressed")
      )
        return;
    } catch {
      return;
    }
    clearInterval(t);
    ready();
  }, 50);
  return () => clearInterval(t);
}

// The window's page is bare: give it this page's stylesheets and root classes (fonts, theme)
function dressCallWindow(w: Window, title: string) {
  const d = w.document;
  d.head.replaceChildren();
  d.body.replaceChildren();
  d.body.setAttribute("data-dressed", "");
  d.title = title;
  const icon = d.createElement("link");
  icon.rel = "icon";
  icon.href = "/asset/AppIcon.svg";
  d.head.append(icon);
  for (const el of document.querySelectorAll<HTMLElement>(
    'link[rel="stylesheet"], style',
  )) {
    if (el instanceof HTMLLinkElement) {
      const link = d.createElement("link");
      link.rel = "stylesheet";
      link.href = el.href;
      d.head.append(link);
    } else d.head.append(el.cloneNode(true));
  }
  d.documentElement.className = document.documentElement.className;
  d.documentElement.style.cssText = `${document.documentElement.style.cssText};height:100%`;
  d.body.className = document.body.className;
  d.body.style.cssText =
    "margin:0;height:100%;overflow:hidden;background:#fff;color:#18181b";
}

// Mesh WebRTC: every participant connects to every other; Supabase Realtime carries the signaling.
// People behind strict NATs or firewalls can only connect through a TURN relay: /api/turn hands out
// short-lived relay credentials, and NEXT_PUBLIC_TURN_* still works for a self-hosted relay.
const turn = process.env.NEXT_PUBLIC_TURN_URL;
const STATIC_ICE: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  ...(turn ? [{ urls: turn.split(","), username: process.env.NEXT_PUBLIC_TURN_USERNAME, credential: process.env.NEXT_PUBLIC_TURN_CREDENTIAL }] : []),
];

async function iceServers(): Promise<RTCIceServer[]> {
  try {
    const { data } = await supabase.auth.getSession();
    const res = await fetch("/api/turn", { headers: { Authorization: `Bearer ${data.session?.access_token}` }, cache: "no-store" });
    const body = (await res.json()) as { iceServers?: RTCIceServer[] };
    if (Array.isArray(body.iceServers) && body.iceServers.length) return [...STATIC_ICE, ...body.iceServers];
  } catch {}
  return STATIC_ICE;
}

// Every connection carries three fixed slots. Muting, sharing or turning on the camera swaps a
// track in or out with replaceTrack, so a call is negotiated once and never mid-call.
const SLOTS = ["audio", "video", "video"] as const;
const MIC = 0;
const SCREEN = 1;
const CAMERA = 2;

type State = { muted: boolean; sharing: boolean; camera: boolean; hand: boolean; recording?: boolean };
// cid names the sender's connection, so a fresh one (after a drop) is told apart from the old one; reset asks the
// other side to drop its connection and call again. Older clients and the mobile app send neither.
type Signal = { from: string; to: string; sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit; cid?: string; reset?: boolean };
type Peer = { pc: RTCPeerConnection; chain: Promise<void>; cid: string; remote?: string; restarted?: number };
type Reaction = { emoji: string; id: number };
type Person = { key: string; user: string; state: State; streams: (MediaStream | null | undefined)[]; self?: boolean; reaction?: Reaction };
// What the call shows: a person, or (with screen set) the screen they share
type Tile = { key: string; person: Person; screen?: MediaStream };
const screenKey = (key: string) => `${key}:screen`;

const REACTIONS = ["👍", "❤️", "😂", "🎉", "👏", "😮", "🙏", "🔥"];

// Shows a reaction over someone for three seconds; a newer one replaces it
function flash(set: React.Dispatch<React.SetStateAction<Record<string, Reaction>>>, key: string, emoji: string) {
  const id = Math.random();
  set((r) => ({ ...r, [key]: { emoji, id } }));
  setTimeout(() => set((r) => (r[key]?.id === id ? Object.fromEntries(Object.entries(r).filter(([k]) => k !== key)) : r)), 3000);
}

// Each join gets its own presence key, so a reload or a second tab is a fresh peer
const tab = Math.random().toString(36).slice(2, 8);
let joins = 0;

// One shared audio context, unlocked by the first click or key press so rings can play later
// from a realtime event (browsers block audio that starts without a user gesture)
let ac: AudioContext | null = null;
const audio = () => (ac ??= new AudioContext());
if (typeof window !== "undefined") {
  const unlock = () => audio().resume().catch(() => {});
  window.addEventListener("pointerdown", unlock, { once: true });
  window.addEventListener("keydown", unlock, { once: true });
}

// Plays [frequency, start, length] notes; notes sharing a start sound together
function tone(notes: [number, number, number][], volume: number) {
  try {
    const ctx = audio();
    ctx.resume().catch(() => {});
    for (const [f, at, len] of notes) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      const t = ctx.currentTime + at;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(volume, t + 0.02);
      g.gain.setValueAtTime(volume, t + len - 0.05);
      g.gain.exponentialRampToValueAtTime(0.001, t + len);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + len + 0.05);
    }
  } catch {}
}

// Incoming call: a bright rising arpeggio, played twice
const ringtone = () =>
  tone([[659, 0, 0.15], [784, 0.15, 0.15], [988, 0.3, 0.3], [659, 0.8, 0.15], [784, 0.95, 0.15], [988, 1.1, 0.3]], 0.16);
// Outgoing call: the classic two-tone ringback while waiting for an answer
const ringback = () => tone([[440, 0, 1.2], [480, 0, 1.2]], 0.04);
const joinSound = () => tone([[523, 0, 0.12], [784, 0.1, 0.2]], 0.08);
const leaveSound = () => tone([[784, 0, 0.12], [523, 0.1, 0.2]], 0.08);
const handSound = () => tone([[880, 0, 0.12], [1175, 0.1, 0.18]], 0.06);

// Leaves a "Call happened" card in the conversation; the body is the notification and search fallback
function logCall(channelId: string, userId: string, seconds: number, people: string[]) {
  const body = people.length > 1 ? `Call ended · ${callLength(seconds)}` : "Missed call";
  supabase
    .from("messages")
    .insert({ channel_id: channelId, user_id: userId, body, blocks: [{ type: "call", duration: Math.round(seconds), people }], attachments: [], mentions: [] })
    .then(({ error }) => error && console.warn("huddle", error));
}

// True while the stream is carrying voice
function useSpeaking(stream: MediaStream | null | undefined, live: boolean) {
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    if (!stream?.getAudioTracks().length || !live) return;
    const meter = audio();
    meter.resume().catch(() => {});
    const source = meter.createMediaStreamSource(stream);
    const analyser = meter.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    const t = setInterval(() => {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += (v - 128) ** 2;
      setSpeaking(Math.sqrt(sum / buf.length) > 4);
    }, 150);
    return () => {
      clearInterval(t);
      source.disconnect();
    };
  }, [stream, live]);
  return live && speaking;
}

function Video({ stream, mirror, contain }: { stream: MediaStream; mirror?: boolean; contain?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted className={`h-full w-full bg-black ${contain ? "object-contain" : "object-cover"} ${mirror ? "-scale-x-100" : ""}`} />;
}

function Sound({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <audio ref={ref} autoPlay />;
}

// Keeps someone (or their screen) on the main stage until unpinned
function PinButton({ pinned, light, small, onClick }: { pinned: boolean; light?: boolean; small?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      title={pinned ? "Unpin" : "Pin"}
      aria-label={pinned ? "Unpin" : "Pin"}
      aria-pressed={pinned}
      className={`flex shrink-0 items-center justify-center rounded-full shadow-sm backdrop-blur transition active:scale-95 ${small ? "h-6 w-6" : "h-7 w-7"} ${pinned ? "bg-tm-blue text-tm-on-blue" : light ? "bg-white/90 text-zinc-700 ring-1 ring-zinc-200/80 hover:bg-tm-card" : "bg-black/50 text-white hover:bg-black/70"}`}
    >
      <Icon name="pin" size={small ? 12 : 14} />
    </button>
  );
}

// Call window: a person filling their grid cell, avatar centered with a glow while they talk
function WindowTile({
  p,
  profile,
  compact,
  pinned = false,
  onPin,
}: {
  p: Person;
  profile?: Profile;
  compact?: boolean;
  pinned?: boolean;
  onPin?: () => void;
}) {
  const speaking = useSpeaking(p.streams[MIC], !p.state.muted);
  const cam = p.state.camera ? p.streams[CAMERA] : null;
  return (
    <div
      className={`group relative flex h-full min-h-0 w-full items-center justify-center overflow-hidden rounded-2xl ring-2 transition ${speaking ? "ring-tm-green" : p.state.hand ? "ring-amber-400" : "ring-tm-blue/25"}`}
      style={{
        background: "linear-gradient(160deg, #ecfdf5 0%, #eff6ff 100%)",
      }}
    >
      {cam ? (
        <Video stream={cam} mirror={p.self} />
      ) : (
        // Small tiles keep the avatar clear of the name below it; the speaking glow moves with it
        <span
          className={`block rounded-[30%] transition-shadow duration-300 ${compact ? "-translate-y-2.5" : ""} ${speaking ? "shadow-[0_0_0_6px_rgba(34,197,94,0.35)]" : ""}`}
        >
          <Avatar profile={profile} size={compact ? 36 : 96} />
        </span>
      )}
      {p.state.hand && (
        <span className="absolute top-2.5 left-2.5 flex items-center gap-1 rounded-full bg-amber-400 px-2 py-0.5 text-xs font-semibold text-slate-900">
          <Icon name="hand" size={12} />
          {!compact && "Hand raised"}
        </span>
      )}
      {/* Shown on hover, always while pinned or on touch screens (no hover there) */}
      {onPin && (
        <span
          className={`absolute ${compact ? "top-1.5 right-1.5" : "top-2.5 right-2.5"} transition-opacity ${pinned ? "" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100"}`}
        >
          <PinButton pinned={pinned} light={!cam} small={compact} onClick={onPin} />
        </span>
      )}
      {p.reaction && (
        <span
          key={p.reaction.id}
          className={`tm-rise pointer-events-none absolute inset-x-0 bottom-10 text-center leading-none ${compact ? "text-3xl" : "text-5xl"}`}
        >
          {p.reaction.emoji}
        </span>
      )}
      <span
        className={`absolute flex max-w-[calc(100%-12px)] items-center gap-1 rounded-full font-medium shadow-sm backdrop-blur ${compact ? "bottom-1.5 left-1.5 px-2 py-0.5 text-[11px]" : "bottom-2.5 left-2.5 px-2.5 py-1 text-xs"} ${cam ? "bg-black/45 text-white" : "bg-white/90 text-zinc-800 ring-1 ring-zinc-200/80"}`}
      >
        {p.state.muted && (
          <Icon name="micOff" size={compact ? 11 : 12} className="shrink-0 text-red-500" />
        )}
        {p.state.sharing && (
          <Icon name="monitor" size={compact ? 11 : 12} className="shrink-0 text-tm-blue" />
        )}
        <span className="truncate">
          {displayName(profile)}
          {p.self && <span className="opacity-60"> (you)</span>}
        </span>
      </span>
    </div>
  );
}

// A shared screen: on stage, or small in the strip beside it
function ScreenTile({
  stream,
  label,
  self,
  compact,
  pinned,
  onPin,
  onStop,
}: {
  stream: MediaStream;
  label: string;
  self?: boolean;
  compact?: boolean;
  pinned: boolean;
  onPin: () => void;
  onStop?: () => void;
}) {
  return (
    <div className="group relative h-full min-h-0 w-full min-w-0 overflow-hidden rounded-2xl bg-[#0f172a] ring-2 ring-tm-blue/30">
      <div className="absolute inset-0">
        <Video stream={stream} contain />
      </div>
      <span
        className={`absolute flex items-center rounded-full text-white backdrop-blur ${compact ? "bottom-1.5 left-1.5 max-w-[calc(100%-12px)] gap-1 px-2 py-0.5 text-[11px]" : "top-2.5 left-2.5 max-w-[60%] gap-1.5 px-2.5 py-1 text-xs"} ${self ? "bg-tm-green/85" : "bg-black/60"}`}
      >
        <Icon name={self ? "monitorUp" : "monitor"} size={compact ? 11 : 13} className="shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <div className={`absolute flex items-center gap-1.5 ${compact ? "top-1.5 right-1.5" : "top-2.5 right-2.5"}`}>
        {onStop && (
          <button
            onClick={onStop}
            className="rounded-full bg-red-500 px-3 py-1 text-xs font-semibold text-white shadow-sm transition hover:bg-red-600 active:scale-95"
          >
            Stop sharing
          </button>
        )}
        <span
          className={`transition-opacity ${pinned ? "" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100"}`}
        >
          <PinButton pinned={pinned} small={compact} onClick={onPin} />
        </span>
      </div>
    </div>
  );
}

// m:ss (or h:mm:ss) since the call connected, ticking
// Counts down the last minutes of a group call that has a time limit
function EndsIn({ at }: { at: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const mins = Math.ceil((Date.parse(at) - now) / 60_000);
  if (mins > 5) return null;
  return (
    <p role="status" className="text-center text-xs font-medium text-amber-600">
      {mins <= 0 ? "This group call is about to end" : `This group call ends in ${mins} ${mins === 1 ? "minute" : "minutes"}`}. Pro has no time limit.
    </p>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return (
    <span className="tabular-nums">
      {h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`}
    </span>
  );
}

function Btn({ dark, on, danger, disabled, title, onClick, children }: { dark?: boolean; on?: boolean; danger?: boolean; disabled?: boolean; title: string; onClick: () => void; children: React.ReactNode }) {
  const tone = danger
    ? "bg-red-500 px-3.5 font-semibold text-white hover:bg-red-600"
    : on
      ? dark ? "bg-white text-slate-900" : "bg-tm-ink text-tm-card"
      : dark ? "bg-white/10 hover:bg-white/20" : "border border-tm-line text-zinc-600 hover:bg-tm-surface";
  return (
    <button onClick={onClick} disabled={disabled} title={title} aria-label={title} className={`flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-xl text-sm transition active:scale-95 disabled:opacity-40 ${tone}`}>
      {children}
    </button>
  );
}

export default function Huddle({
  channelId,
  onLeave,
}: {
  channelId: string;
  onLeave: () => void;
}) {
  const {
    me,
    profiles,
    channels,
    dmMembers,
    huddleName,
    huddleNotice,
    huddleResume,
    huddleVideo,
    ringing,
    plan,
  } = useChat();
  const leave = useRef(onLeave);
  useEffect(() => {
    leave.current = onLeave;
  });
  // Lost the realtime connection (signalling): shown until the room is joined again
  const [linkDown, setLinkDown] = useState(false);
  // Someone else's connection dropped; they stay in the call for a moment in case they come back
  const [peerLost, setPeerLost] = useState(false);
  // Everyone called declined before anyone answered
  const [declined, setDeclined] = useState(false);
  // When someone else first joined, for the call timer
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  // Rejoining after a reload: keep the mute, and don't play ringback as if calling anew
  const [resumed] = useState(() => (huddleResume?.channelId === channelId ? huddleResume : null));
  // Started or joined with the video call button: the camera comes on with the call
  const [startVideo] = useState(huddleVideo);
  const [present, setPresent] = useState<Record<string, State>>({});
  const [remotes, setRemotes] = useState<Record<string, MediaStream[]>>({});
  const [mine, setMine] = useState<State>({ muted: !!resumed?.muted, sharing: false, camera: false, hand: false });
  // The separate call window, while the call is popped out of the app
  const [popout, setPopout] = useState<Window | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [reactions, setReactions] = useState<Record<string, Reaction>>({});
  const [picking, setPicking] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const selfKey = useRef("");
  const [local, setLocal] = useState<(MediaStream | null)[]>([null, null, null]);
  const [error, setError] = useState("");
  // Phones and tablets: no separate window, and no screen sharing where the browser can't (iOS)
  const [phone] = useState(() => window.matchMedia("(pointer: coarse)").matches);
  // iOS defines getDisplayMedia but can't share a screen, and phone browsers can't go full screen usefully
  const [canShare] = useState(() => !phone && typeof navigator.mediaDevices?.getDisplayMedia === "function");
  const [fullscreenSupported] = useState(() => !phone && !!document.fullscreenEnabled);
  // A tall screen (a phone held upright) stacks people instead of squeezing them side by side
  const [portrait, setPortrait] = useState(() => window.innerHeight > window.innerWidth);
  // The call gets its own window only in the desktop app (see the auto-open effect)
  const [windowed] = useState(() => !!window.workchime && !phone);
  // Everywhere else the call opens on the full call screen; "Chats" shrinks it to the floating panel
  const [expanded, setExpanded] = useState(!windowed);
  // While the call window is loading, so the small box doesn't flash up in the app meanwhile.
  // True from the start when the window is about to open (see the auto-open effect).
  const [launching, setLaunching] = useState(() => windowed);
  const [focus, setFocus] = useState<string | null>(null);
  // Someone pinned to the main stage: their screen if they share one, else them
  const [pinned, setPinned] = useState<string | null>(null);
  const togglePin = (key: string) => setPinned((k) => (k === key ? null : key));
  const [inviting, setInviting] = useState(false);
  // When the plan's time for group calls runs out (null in one-to-one calls and on Pro)
  const [endsAt, setEndsAt] = useState<string | null>(null);
  const [unanswered, setUnanswered] = useState(false);
  // Where the minimized box was dragged to; null keeps it docked bottom-left
  const [pos, setPos] = useState<{ x: number; y: number } | null>(() => {
    try {
      return JSON.parse(localStorage.getItem("tm:huddle-pos") ?? "null");
    } catch {
      return null;
    }
  });
  const box = useRef<HTMLDivElement>(null);
  // Docked bottom-left, the box sat over the left end of the composer (attach, formatting, clips) and on a short
  // window covered most of it. Where they'd overlap it now docks just above the composer, shorter if the window
  // is short; null keeps the usual bottom-left place.
  const [dock, setDock] = useState<{ bottom: number; height: number } | null>(null);
  const tracks = useRef<(MediaStreamTrack | null)[]>([null, null, null]);
  const state = useRef(mine);
  const peers = useRef(new Map<string, Peer>());
  const room = useRef<RealtimeChannel | null>(null);
  // People of this company. A presence entry or signal from anyone else is ignored: no connection is ever made to them.
  const known = useRef(profiles);
  useEffect(() => {
    known.current = profiles;
  }, [profiles]);
  const joinedAt = useRef(0);
  const attendees = useRef(new Set<string>());

  useEffect(() => {
    let closed = false;
    const self = `${me.id}:${tab}${++joins}`;
    // Everyone publishes when they joined; the earliest join anyone has seen is when the call began
    const since = Date.now();
    joinedAt.current = since;
    let start = since;
    let joined = false;
    // Everyone who has been in the call, shared in presence so the last one out knows all of them
    const attended = new Set([me.id]);
    attendees.current = attended;
    selfKey.current = self;
    const conns = peers.current;
    const sending = tracks.current;
    // A private topic: the database only lets people who can read this conversation join it (can_use_topic),
    // and only while the call has room for them under the plan (call_has_room)
    const ch = supabase.channel(`huddle:${channelId}`, { config: { private: true, presence: { key: self }, broadcast: { self: false } } });
    const trusted = (key: unknown): key is string => typeof key === "string" && !!known.current[key.split(":")[0]];
    room.current = ch;
    const send = (s: Omit<Signal, "from">) => ch.send({ type: "broadcast", event: "signal", payload: { ...s, from: self } });

    // The server keeps a list of who is in the call (join_call): it enforces the plan's call size and logs
    // the call if the last person closes the tab. The access token is kept for leaving as the page unloads.
    let token: string | undefined;
    const heartbeat = async () => {
      supabase.auth.getSession().then(({ data }) => (token = data.session?.access_token));
      const r = await supabase.rpc("join_call", { p_channel: channelId, p_key: self });
      if (closed || !r.data) return r;
      // Free: group calls have a time limit, kept by the server so everyone leaves together
      const { group_ends_at, over } = r.data as { group_ends_at: string | null; over: boolean };
      setEndsAt(group_ends_at);
      if (over) {
        showAlert("Group calls on the Free plan last up to 30 minutes, so this one has ended. Pro has no time limit. One-to-one calls are never cut off.", "This call has ended");
        leave.current();
      }
      return r;
    };
    const admitted = heartbeat();
    let beat: ReturnType<typeof setInterval> | undefined;

    // Signaling steps for one peer run strictly in order
    const run = (key: string, step: (pc: RTCPeerConnection) => Promise<void>) => {
      const peer = conns.get(key);
      if (peer) peer.chain = peer.chain.then(() => step(peer.pc)).catch((e) => console.warn("huddle", e));
    };

    const offer = (key: string, iceRestart = false) =>
      run(key, async (pc) => {
        await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
        send({ to: key, sdp: pc.localDescription!.toJSON(), cid: conns.get(key)?.cid });
      });

    // A new ICE negotiation over the same connection, at most every 5 seconds
    const restart = (key: string) => {
      const peer = conns.get(key);
      if (!peer || Date.now() - (peer.restarted ?? 0) < 5000) return;
      peer.restarted = Date.now();
      offer(key, true);
    };

    // Our current mic, screen and camera go out on their slots; theirs come back on the same ones
    const attach = (pc: RTCPeerConnection) =>
      pc.getTransceivers().forEach((t, i) => {
        t.direction = "sendrecv";
        t.sender.replaceTrack(sending[i]).catch(() => {});
      });

    let ice = STATIC_ICE;
    const connect = (key: string) => {
      const pc = new RTCPeerConnection({ iceServers: ice });
      const cid = Math.random().toString(36).slice(2, 10);
      conns.set(key, { pc, chain: Promise.resolve(), cid });
      pc.onicecandidate = (e) => e.candidate && send({ to: key, ice: e.candidate.toJSON(), cid });
      pc.ontrack = ({ track, transceiver }) => {
        const slot = pc.getTransceivers().indexOf(transceiver);
        setRemotes((r) => {
          const streams = [...(r[key] ?? [])];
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
      SLOTS.forEach((kind) => pc.addTransceiver(kind));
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
    const onSignal = ({ from, to, sdp, ice, cid, reset }: Signal) => {
      if (to !== self || closed || !trusted(from)) return;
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
        if (cid && theirs.has(cid)) return send({ to: from, reset: true });
        connect(from);
        peer = conns.get(from)!;
      }
      if (cid) {
        peer.remote = cid;
        theirs.add(cid);
      }
      const mine = peer.cid;
      run(from, async (pc) => {
        if (sdp) {
          await pc.setRemoteDescription(sdp);
          if (sdp.type !== "offer") return;
          attach(pc);
          await pc.setLocalDescription(await pc.createAnswer());
          send({ to: from, sdp: pc.localDescription!.toJSON(), cid: mine });
        } else if (ice && pc.remoteDescription) await pc.addIceCandidate(ice);
      });
    };

    let sharers = new Set<string>();
    let hands = new Set<string>();
    let seen = new Set<string>();
    // Whoever's presence went away without saying goodbye: kept for a moment, since a short realtime outage
    // looks the same as leaving and the media connection may well have survived it
    const lost = new Map<string, ReturnType<typeof setTimeout>>();
    let shown: Record<string, State> = {};
    const sync = () => {
      if (closed) return;
      const others: Record<string, State> = {};
      const before = attended.size;
      for (const [key, [m]] of Object.entries(ch.presenceState<State & { since?: number; people?: string[] }>())) {
        if (key !== self && !trusted(key)) continue;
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
      // The shared start (the earliest join anyone published), so a tab that took the call over with "Move here"
      // carries on the timer instead of starting again at 0:00
      if (Object.keys(others).length) setConnectedAt((t) => (t === null ? start : Math.min(t, start)));
      const keys = Object.keys(others);
      if (keys.some((k) => !seen.has(k))) joinSound();
      else if ([...seen].some((k) => !others[k])) leaveSound();
      else if (keys.some((k) => others[k].hand && !hands.has(k))) handSound();
      seen = new Set(keys);
      hands = new Set(keys.filter((k) => others[k].hand));
      // Bring the stage up when someone starts sharing their screen
      const started = Object.keys(others).find((k) => others[k].sharing && !sharers.has(k));
      sharers = new Set(Object.keys(others).filter((k) => others[k].sharing));
      if (started) {
        setExpanded(true);
        setFocus(screenKey(started));
      }
      // Only the lower key offers, so two peers never offer to each other at once. A connection that broke
      // while signalling was down (or someone back from a drop) gets a new ICE negotiation.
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
    // A person whose presence went quiet is kept while the media between you still flows: only their realtime link
    // is down (audit 08b F5 re-test: the other side emptied the call after 15 s though audio was fine). They go
    // once the media connection is lost too, or after 3 minutes with no presence at all.
    const recheck = (key: string, since = Date.now()) => {
      if (ch.presenceState()[key]?.length) return void lost.delete(key);
      const state = conns.get(key)?.pc.connectionState;
      if ((state === "connected" || state === "connecting") && Date.now() - since < 180_000) {
        lost.set(key, setTimeout(() => recheck(key, since), 10_000));
        return;
      }
      gone(key);
    };

    const offline = () => setLinkDown(true);
    const online = () => ch.state === "joined" && setLinkDown(false);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);

    (async () => {
      // Relay credentials load while the mic permission prompt is up
      const servers = iceServers().then((s) => (ice = s));
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        if (closed) return mic.getTracks().forEach((t) => t.stop());
        sending[MIC] = mic.getAudioTracks()[0];
        sending[MIC].enabled = !state.current.muted;
        setLocal((l) => [mic, l[SCREEN], l[CAMERA]]);
      } catch {
        setError("Microphone unavailable. You can still listen and share your screen.");
      }
      if (closed) return;
      // Before the room is joined, so the camera is there from the first connection
      if (startVideo) {
        try {
          const cam = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 360 } });
          // Left the call, or turned the camera on by hand, while the permission prompt was up
          if (closed || sending[CAMERA]) cam.getTracks().forEach((t) => t.stop());
          else {
            sending[CAMERA] = cam.getVideoTracks()[0];
            setLocal((l) => [l[MIC], l[SCREEN], cam]);
            state.current = { ...state.current, camera: true };
            setMine(state.current);
          }
        } catch {
          if (!closed) setError("Camera unavailable.");
        }
      }
      await servers;
      if (closed) return;
      // The server refuses a call that is already full for the plan
      const { error: refused } = await admitted;
      if (closed) return;
      if (refused?.message.startsWith("This call is full")) {
        // The 4th person on Free; a group call that is past its time says so instead
        if (capOf(refused) === "call_size" && refused.message.includes("Free plan")) promptUpgrade("call_size");
        else showAlert(refused.message, "This call is full");
        return leave.current();
      }
      beat = setInterval(() => heartbeat().then(), 20_000);
      ch.on("presence", { event: "sync" }, sync)
        // Re-tracking (mute, camera, share, hand, a new attendee) arrives as a leave of the old entry
        // alongside a join of the new one; only a key with no entries left has gone
        .on("presence", { event: "leave" }, ({ key, currentPresences }) => {
          if (currentPresences?.length || lost.has(key)) return;
          // Clients that don't say goodbye (older ones, the mobile app: no cid) are dropped at once, as before
          if (!conns.get(key)?.remote) return drop(key);
          lost.set(key, setTimeout(() => recheck(key), 15_000));
        })
        // Left on purpose: no need to wait for them
        .on("broadcast", { event: "bye" }, ({ payload }) => {
          if (trusted(payload?.from) && payload.from !== self) gone(payload.from);
        })
        .on("broadcast", { event: "signal" }, ({ payload }) => onSignal(payload as Signal))
        .on("broadcast", { event: "react" }, ({ payload }) => {
          if (typeof payload?.from === "string" && REACTIONS.includes(payload.emoji)) flash(setReactions, payload.from, payload.emoji);
        })
        // Realtime rejoins by itself after a drop (SUBSCRIBED again); until then this side is warned
        .subscribe((status) => {
          if (closed) return;
          if (status !== "SUBSCRIBED") return setLinkDown(true);
          setLinkDown(false);
          joined = true;
          ch.track({ ...state.current, since, people: [...attended] });
        });
    })();

    const alone = () => Object.keys(ch.presenceState()).every((k) => k === self);
    const bye = () => ch.send({ type: "broadcast", event: "bye", payload: { from: self } });

    // A reload rejoins the call (see RESUME_KEY in store); tab close leaves it for good after the window.
    // Either way the server hears it (keepalive outlives the page): if this was the last person in the call,
    // the server posts the call card unless they are back within the minute.
    const unload = () => {
      try {
        sessionStorage.setItem(RESUME_KEY, JSON.stringify({ channelId, muted: state.current.muted, at: Date.now() }));
      } catch {}
      if (closed) return;
      if (joined) bye();
      fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/leave_call`, {
        method: "POST",
        keepalive: true,
        headers: {
          apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          Authorization: `Bearer ${token ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_channel: channelId, p_key: self, p_alone: joined && alone() }),
      }).catch(() => {});
    };
    window.addEventListener("pagehide", unload);

    return () => {
      closed = true;
      window.removeEventListener("pagehide", unload);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      clearInterval(beat);
      lost.forEach((t) => clearTimeout(t));
      // Handing the call to another tab of this browser isn't the call ending
      const handoff = huddleHandoff.current;
      huddleHandoff.current = false;
      // The last one out logs the call, whether or not anyone picked up
      if (!handoff && joined && alone()) logCall(channelId, me.id, (Date.now() - start) / 1000, [...attended]);
      if (joined) bye();
      supabase.rpc("leave_call", { p_channel: channelId, p_key: self, p_alone: false }).then();
      conns.forEach((p) => p.pc.close());
      conns.clear();
      sending.forEach((t) => t?.stop());
      sending.fill(null);
      room.current = null;
      supabase.removeChannel(ch);
    };
  }, [channelId, me.id, startVideo]);

  // Calling the conversation: ringback until someone picks up, for up to 30 seconds
  // Only before anyone has answered: someone leaving later doesn't start the ringback again
  // and only while someone is actually being rung: a channel with nobody else in it (or a meeting already calling
  // everyone) has no one to call, and showed "Calling…" with ringback for 30 seconds anyway
  const calling = ringing.size > 0 && !!channels[channelId] && Object.keys(present).length === 0 && !unanswered && !declined && !resumed && !connectedAt;
  // Everyone rung declined (each decline takes them off `ringing` and sets the "X declined" notice): stop at once.
  // The rings ran out (30 seconds) with no answer: "No answer".
  // (Worked out while rendering, React's pattern for state that follows other values, rather than in an effect.)
  const [rang, setRang] = useState(false);
  if (ringing.size && !rang) setRang(true);
  if (rang && !ringing.size && !connectedAt && !declined && !unanswered) {
    if (huddleNotice?.endsWith(" declined")) setDeclined(true);
    else setUnanswered(true);
  }
  useEffect(() => {
    if (!calling) return;
    ringback();
    const t = setInterval(ringback, 3000);
    const giveUp = setTimeout(() => setUnanswered(true), 30_000);
    return () => {
      clearInterval(t);
      clearTimeout(giveUp);
    };
  }, [calling]);

  // The reaction picker closes on any click outside it
  useEffect(() => {
    if (!picking) return;
    const close = (e: PointerEvent) => {
      if (!picker.current?.contains(e.target as Node)) setPicking(false);
    };
    const win = popout ?? window;
    win.addEventListener("pointerdown", close);
    return () => win.removeEventListener("pointerdown", close);
  }, [picking, popout]);

  const startDrag = (e: React.PointerEvent) => {
    if (e.button !== 0 || !box.current) return;
    e.preventDefault();
    // Captured, so the drag keeps reporting the pointer after it leaves the browser window
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const rect = box.current.getBoundingClientRect();
    const dx = e.clientX - rect.left;
    const dy = e.clientY - rect.top;
    let last: { x: number; y: number } | null = null;
    const move = (ev: PointerEvent) => {
      // A box in the page can't leave the browser window: dragging it off the edge pops the call
      // out into its own window, which can then go to another screen
      if (
        windowed &&
        (ev.clientX <= 0 ||
        ev.clientY <= 0 ||
        ev.clientX >= window.innerWidth - 1 ||
        ev.clientY >= window.innerHeight - 1)
      ) {
        up();
        openWindow();
        return;
      }
      last = {
        x: Math.round(Math.min(Math.max(8, ev.clientX - dx), window.innerWidth - rect.width - 8)),
        y: Math.round(Math.min(Math.max(8, ev.clientY - dy), window.innerHeight - rect.height - 8)),
      };
      setPos(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      try {
        if (last) localStorage.setItem("tm:huddle-pos", JSON.stringify(last));
      } catch {}
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const resetPos = () => {
    setPos(null);
    try {
      localStorage.removeItem("tm:huddle-pos");
    } catch {}
  };

  // Keeps the docked box clear of the composer (see `dock`). The composer grows as you type and changes with the
  // conversation, so this is checked twice a second while the box is docked, as well as on resize.
  const docked = !pos && !popout && !launching && !expanded;
  useEffect(() => {
    if (!docked) return;
    const fit = () => {
      const el = box.current;
      if (!el) return;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const full = 20 * rem;
      const least = 14 * rem;
      const left = rem;
      const right = left + el.offsetWidth;
      // The lowest top edge among composers the box would cover horizontally
      let top = Infinity;
      document.querySelectorAll<HTMLElement>("[data-composer]").forEach((c) => {
        const r = c.getBoundingClientRect();
        if (r.width && r.height && r.left < right && r.right > left) top = Math.min(top, r.top);
      });
      let next: { bottom: number; height: number } | null = null;
      if (top < window.innerHeight) {
        const bottom = Math.max(rem, window.innerHeight - top + 8);
        const height = Math.min(full, window.innerHeight - bottom - 8);
        // Too short to fit above it at a usable size: as low as it can go at that size, over the composer's top
        next = height >= least ? { bottom, height } : { bottom: Math.max(8, window.innerHeight - least - 8), height: least };
      }
      setDock((d) => (d?.bottom === next?.bottom && d?.height === next?.height ? d : next));
    };
    const t = setInterval(fit, 500);
    const first = requestAnimationFrame(fit);
    window.addEventListener("resize", fit);
    return () => {
      clearInterval(t);
      cancelAnimationFrame(first);
      window.removeEventListener("resize", fit);
    };
  }, [docked]);

  // The window being opened, until its page has loaded; closed with the call if it ends first.
  // Checked a moment after unmount, since React's development double mount unmounts and remounts at once.
  const opening = useRef<{ w: Window; cancel: () => void } | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      setTimeout(() => {
        if (mounted.current) return;
        opening.current?.cancel();
        opening.current?.w.close();
        opening.current = null;
      }, 0);
    };
  }, []);

  const openWindow = () => {
    if (opening.current) return opening.current.w.focus();
    const w = openCallWindow();
    if (!w) return setLaunching(false);
    setLaunching(true);
    const cancel = whenCallWindowReady(
      w,
      () => {
        opening.current = null;
        dressCallWindow(w, `${CALL} · ${huddleName(channelId)}`);
        setPopout(w);
        setLaunching(false);
      },
      // Closed, or never loaded: the call stays in the app
      () => {
        if (opening.current?.w === w) opening.current = null;
        setLaunching(false);
      },
    );
    opening.current = { w, cancel };
  };

  // Like Slack: in the desktop app the call opens in its own window by itself, one with no address bar
  // that can go to any screen. In a browser it stays in the tab, since any window a website opens
  // gets Chrome's address bar.
  const autoOpened = useRef(false);
  useEffect(() => {
    if (autoOpened.current || !windowed) return;
    autoOpened.current = true;
    openWindow();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the call opens
  }, []);

  // However the window closes (its close button, popping back in, the call ending), the call comes back
  useEffect(() => {
    if (!popout) return;
    const back = () => setPopout(null);
    const fs = () => setFullscreen(!!popout.document.fullscreenElement);
    popout.addEventListener("pagehide", back);
    popout.document.addEventListener("fullscreenchange", fs);
    const t = setInterval(() => popout.closed && back(), 500);
    return () => {
      clearInterval(t);
      popout.removeEventListener("pagehide", back);
      popout.document.removeEventListener("fullscreenchange", fs);
      popout.close();
    };
  }, [popout]);

  // Full screen for the call window, or for the expanded call in the app
  useEffect(() => {
    const fs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", fs);
    return () => document.removeEventListener("fullscreenchange", fs);
  }, []);
  const toggleFullscreen = () => {
    const d = (popout ?? window).document;
    if (d.fullscreenElement) d.exitFullscreen().catch(() => {});
    else d.documentElement.requestFullscreen().catch(() => {});
  };

  useEffect(() => {
    const w = popout ?? window;
    const measure = () => setPortrait(w.innerHeight > w.innerWidth);
    const frame = requestAnimationFrame(measure);
    w.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      w.removeEventListener("resize", measure);
    };
  }, [popout]);

  const toggleExpanded = () => {
    if (expanded && document.fullscreenElement)
      document.exitFullscreen().catch(() => {});
    setExpanded(!expanded);
  };

  const publish = (patch: Partial<State>) => {
    state.current = { ...state.current, ...patch };
    setMine(state.current);
    room.current?.track({ ...state.current, since: joinedAt.current, people: [...attendees.current] });
  };

  const setSlot = (slot: number, stream: MediaStream | null) => {
    const track = stream?.getVideoTracks()[0] ?? null;
    tracks.current[slot]?.stop();
    tracks.current[slot] = track;
    peers.current.forEach(({ pc }) => pc.getTransceivers()[slot]?.sender.replaceTrack(track).catch(() => {}));
    setLocal((l) => l.map((s, i) => (i === slot ? stream : s)));
  };

  const react = (emoji: string) => {
    setPicking(false);
    flash(setReactions, "me", emoji);
    room.current?.send({ type: "broadcast", event: "react", payload: { from: selfKey.current, emoji } });
  };

  const toggleMute = () => {
    const muted = !state.current.muted;
    const mic = tracks.current[MIC];
    if (mic) mic.enabled = !muted;
    publish({ muted });
  };

  const stopShare = () => {
    setSlot(SCREEN, null);
    publish({ sharing: false });
  };

  const share = async () => {
    if (tracks.current[SCREEN]) return stopShare();
    if (noShare) return void showAlert("On the Free plan, screens can be shared in one-to-one calls. Pro adds screen sharing to group calls.", "Screen sharing");
    try {
      // Asked from the window that was clicked, since the browser requires a click there
      const s = await (popout ?? window).navigator.mediaDevices.getDisplayMedia(
        // displaySurface opens Chrome's picker on the "Entire Screen" tab; the cast covers the Chrome-only options
        { video: { frameRate: { ideal: 15, max: 30 }, displaySurface: "monitor" }, audio: false, selfBrowserSurface: "exclude", monitorTypeSurfaces: "include" } as DisplayMediaStreamOptions,
      );
      const t = s.getVideoTracks()[0];
      t.contentHint = "detail";
      t.onended = stopShare;
      setSlot(SCREEN, s);
      publish({ sharing: true });
    } catch {}
  };

  const toggleCamera = async () => {
    if (tracks.current[CAMERA]) {
      setSlot(CAMERA, null);
      return publish({ camera: false });
    }
    try {
      setSlot(CAMERA, await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 360 } }));
      publish({ camera: true });
    } catch {
      setError("Camera unavailable.");
    }
  };

  const people: Person[] = [
    { key: "me", user: me.id, state: mine, streams: local, self: true, reaction: reactions.me },
    ...Object.entries(present).map(([key, s]) => ({ key, user: key.split(":")[0], state: s, streams: remotes[key] ?? [], reaction: reactions[key] })),
  ];
  // Recording: in this app, with everyone told. The recorder reads the streams as they are at each moment.
  const recorder = useRef<{ stop: () => void } | null>(null);
  const recorded = useRef<RecordingInput>({ audio: [], video: [] });
  useEffect(() => {
    const live = people.map((p) => p.streams);
    recorded.current = {
      audio: [...Object.values(remotes).map((s) => s[MIC]), tracks.current[MIC] ? new MediaStream([tracks.current[MIC]!]) : null].filter((s): s is MediaStream => !!s),
      video: [...live.map((s) => s[SCREEN]), ...live.map((s) => s[CAMERA])].filter((s): s is MediaStream => !!s),
    };
  });
  const record = async () => {
    if (recorder.current) return recorder.current.stop();
    const { data } = await supabase.rpc("call_permissions", { p_channel: channelId });
    if (!(data as { record?: boolean } | null)?.record) return void showAlert("Call recording is part of Pro.", "Record call");
    if (!(await askConfirm("Everyone in the call will see that it's being recorded. The recording is posted in this conversation when it stops, and counts toward your storage.", { title: "Record this call?", confirmLabel: "Start recording" }))) return;
    if (!room.current || recorder.current) return;
    recorder.current = recordCall(() => recorded.current, plan?.max_file_bytes ?? 1024 ** 3, (file, seconds) => {
      recorder.current = null;
      if (room.current) publish({ recording: false });
      sendRecording(channelId, me.id, file, seconds).catch((e) => {
        // The recording can't be made again: hand it to the person instead of losing it
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: file.name });
        a.click();
        showAlert(`${friendlyError(e as Error)} The recording was saved to your downloads instead.`, "Couldn't post the recording");
      });
    });
    publish({ recording: true });
  };
  // Leaving the call ends the recording; it is still posted
  useEffect(() => () => recorder.current?.stop(), []);
  const recordingBy = people.filter((p) => p.state.recording).map((p) => (p.self ? "You" : displayName(profiles[p.user])));
  const noShare = plan?.group_screen_share === false && new Set(people.map((p) => p.user)).size > 2;
  // A third person joined: a screen shared one-to-one stops
  const stopRef = useRef(stopShare);
  useEffect(() => {
    stopRef.current = stopShare;
  });
  useEffect(() => {
    if (noShare && tracks.current[SCREEN]) stopRef.current();
  }, [noShare]);
  // Every tile: each person, plus each shared screen as a tile of its own, so either can be pinned
  const tiles: Tile[] = people.flatMap((p) => {
    // Where the plan has no screen sharing in group calls, a screen isn't shown even if someone's app still sends it
    const s = p.state.sharing && !noShare ? p.streams[SCREEN] : null;
    return s ? [{ key: p.key, person: p }, { key: screenKey(p.key), person: p, screen: s }] : [{ key: p.key, person: p }];
  });
  // Other people's screens come before your own
  const screens = tiles.filter((t) => t.screen).sort((a, b) => Number(!!a.person.self) - Number(!!b.person.self));
  const alone = people.length === 1;
  // A pin wins over whoever is sharing; with no one else here there's nothing to pin against
  const main = (alone ? undefined : tiles.find((t) => t.key === pinned)) ?? screens.find((t) => t.key === focus) ?? screens[0];
  const title = huddleName(channelId);
  const cols = people.length === 1 ? 1 : portrait ? (people.length <= 3 ? 1 : 2) : people.length <= 4 ? 2 : 3;
  const rows = Math.ceil(people.length / cols);
  // "Declined" and "No answer" are about the first call out; a call that was connected never shows them
  const status = calling
    ? "Calling…"
    : declined && people.length === 1 && !connectedAt
      ? "Declined"
      : unanswered && people.length === 1 && !connectedAt
        ? "No answer"
        : linkDown || peerLost
          ? "Reconnecting…"
          : `${people.length} ${people.length === 1 ? "person" : "people"}`;

  // mini: the floating panel, whose header holds expand, with an icon-only Leave
  const controls = (mini: boolean, dark = false) => (
    <div className="flex flex-wrap items-center justify-center gap-1.5">
      <Btn dark={dark} on={mine.muted} disabled={!local[MIC]} onClick={toggleMute} title={mine.muted ? "Unmute" : "Mute"}>
        <Icon name={mine.muted ? "micOff" : "mic"} />
      </Btn>
      <Btn dark={dark} on={mine.camera} onClick={toggleCamera} title={mine.camera ? "Turn off video" : "Turn on video"}>
        <Icon name={mine.camera ? "video" : "videoOff"} />
      </Btn>
      {canShare && (
        <Btn dark={dark} on={mine.sharing} onClick={share} title={mine.sharing ? "Stop sharing" : "Share screen"}>
          <Icon name={mine.sharing ? "monitorOff" : "monitorUp"} />
        </Btn>
      )}
      <Btn dark={dark} on={mine.hand} onClick={() => publish({ hand: !mine.hand })} title={mine.hand ? "Lower hand" : "Raise hand"}>
        <Icon name="hand" />
      </Btn>
      <div ref={picker} className="relative">
        <Btn dark={dark} on={picking} onClick={() => setPicking(!picking)} title="React">
          <Icon name="smile" />
        </Btn>
        {picking && (
          <div className={`tm-pop absolute bottom-full left-1/2 z-10 mb-2 flex -translate-x-1/2 gap-0.5 rounded-xl p-1 ${dark ? "bg-slate-800" : "tm-float bg-tm-card"}`}>
            {REACTIONS.map((e) => (
              <button key={e} onClick={() => react(e)} title={`React ${e}`} className={`flex h-9 w-9 items-center justify-center rounded-lg text-xl transition hover:scale-110 active:scale-95 ${dark ? "hover:bg-white/10" : "hover:bg-tm-surface"}`}>
                {e}
              </button>
            ))}
          </div>
        )}
      </div>
      {plan?.call_recording && !phone && canRecord() && !alone && (
        <Btn dark={dark} on={!!mine.recording} onClick={record} title={mine.recording ? "Stop recording" : "Record"}>
          <span className={`h-3.5 w-3.5 rounded-full ${mine.recording ? "animate-pulse bg-red-600" : "border-2 border-current"}`} />
        </Btn>
      )}
      <Btn dark={dark} onClick={() => setInviting(true)} title="Add people">
        <Icon name="userPlus" />
      </Btn>
      {/* A phone goes back to the chats with the arrow at the top of the call screen instead */}
      {!popout && !mini && !(phone && expanded) && (
        <Btn
          dark={dark}
          onClick={toggleExpanded}
          title={expanded ? "Minimize" : "Expand"}
        >
          <Icon name={expanded ? "minimize" : "maximize"} />
        </Btn>
      )}
      {(popout || expanded) && fullscreenSupported && (
        <Btn
          dark={dark}
          on={fullscreen}
          onClick={toggleFullscreen}
          title={fullscreen ? "Exit full screen" : "Full screen"}
        >
          <Icon name={fullscreen ? "fullscreenExit" : "fullscreen"} />
        </Btn>
      )}
      <Btn danger onClick={onLeave} title={`Leave ${call}`}>
        <Icon name="phoneOff" size={16} />
        {!phone && !mini && "Leave"}
      </Btn>
    </div>
  );

  // One tile, on stage (large) or in the strip (compact); its pin is its own, so a person and their screen pin apart
  const tile = (t: Tile, compact: boolean) => {
    const p = t.person;
    const isPinned = pinned === t.key;
    const onPin = () => togglePin(t.key);
    if (!t.screen)
      return <WindowTile p={p} profile={profiles[p.user]} compact={compact} pinned={isPinned} onPin={onPin} />;
    const label = p.self
      ? compact
        ? "Your screen"
        : `You're sharing your screen · everyone in the ${call} can see it`
      : `${displayName(profiles[p.user])}'s screen`;
    return (
      <ScreenTile
        stream={t.screen}
        label={label}
        self={p.self}
        compact={compact}
        pinned={isPinned}
        onPin={onPin}
        onStop={p.self && !compact ? stopShare : undefined}
      />
    );
  };

  // The call screen, Slack-huddle style: a calling screen until someone joins, then everyone's tiles.
  // It fills the call's own window, or the whole app when expanded (always on a phone).
  const dm = channels[channelId]?.kind === "dm";
  const callee = dm
    ? profiles[(dmMembers[channelId] ?? []).find((id) => id !== me.id) ?? ""]
    : undefined;
  // mini: the small panel floating over the app (Slack's huddle panel), dragged by its header
  const screen = (mini: boolean) => (
    // Framed in the app's colors: a green-to-blue header band and a green border round the window
    <div className={`flex h-full flex-col bg-tm-card text-zinc-900 ${mini ? "" : "border-[3px] border-tm-green"}`}>
      <header
        onPointerDown={mini ? startDrag : undefined}
        onDoubleClick={mini ? resetPos : undefined}
        title={mini ? (windowed ? "Drag to move · drag off the edge to open it in its own window · double-click to reset" : "Drag to move · double-click to reset") : undefined}
        className={`flex items-center bg-linear-to-r from-tm-green to-tm-blue text-white ${mini ? "cursor-grab touch-none gap-2 px-3 py-2 select-none active:cursor-grabbing" : "gap-2.5 px-3.5 py-2.5"}`}
      >
        {/* Back to the chats, with the call carrying on in the small panel */}
        {!popout && !mini && (
          <button
            onClick={toggleExpanded}
            title="Back to chats"
            aria-label="Back to chats"
            className="-my-1 -ml-1.5 flex shrink-0 items-center gap-0.5 rounded-lg py-1 pr-2 pl-1 text-sm font-medium text-white transition hover:bg-white/15 active:scale-95"
          >
            <Icon name="chevronLeft" size={18} />
            Chats
          </button>
        )}
        <span
          className={`h-2 w-2 shrink-0 rounded-full ring-2 ring-white/40 ${alone ? "bg-amber-300" : "bg-tm-card"} ${calling ? "animate-pulse" : ""}`}
        />
        <Icon name="phone" size={16} className="shrink-0 text-white/90" />
        <span className="min-w-0 flex-1 truncate text-sm">
          <span className="font-semibold">{title}</span>
          <span className="text-white/75"> · {CALL}</span>
        </span>
        {huddleNotice && (
          <span className="truncate text-xs text-white/85">{huddleNotice}</span>
        )}
        <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-white/20 px-2.5 py-1 text-xs font-medium text-white">
          {connectedAt && !alone ? (
            <>
              <Elapsed since={connectedAt} />
              <span className="text-white/50">·</span>
              <Icon name="users" size={12} />
              {people.length}
            </>
          ) : (
            status
          )}
        </span>
        {mini && (
          <button
            onClick={toggleExpanded}
            onPointerDown={(e) => e.stopPropagation()}
            title="Expand"
            aria-label="Expand"
            className="-mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white transition hover:bg-white/20 active:scale-95"
          >
            <Icon name="maximize" size={15} />
          </button>
        )}
      </header>

      <div
        className={`flex min-h-0 flex-1 flex-col ${mini ? "gap-2 p-2.5" : "gap-3 p-3"}`}
        style={{
          background:
            "linear-gradient(180deg, #f0fdf4 0%, #ffffff 35%, #eff6ff 100%)",
        }}
      >
        {main ? (
          // Screen on top with people in a strip below on a phone; side by side when there's room
          <div className={`grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] gap-2 ${mini ? "" : "sm:grid-cols-[minmax(0,1fr)_11rem] sm:grid-rows-1 sm:gap-3"}`}>
            {tile(main, mini)}
            {/* Everything not on stage, screens included; padded so the scroller doesn't clip the tiles' rings */}
            <div className={`-m-1 flex min-h-0 gap-2 overflow-x-auto p-1 ${mini ? "" : "sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto"}`}>
              {tiles
                .filter((t) => t.key !== main.key)
                .map((t) => (
                  <div key={t.key} className={`aspect-video shrink-0 ${mini ? "w-20" : "w-28 sm:w-full"}`}>
                    {tile(t, true)}
                  </div>
                ))}
            </div>
          </div>
        ) : alone ? (
          <div className={`relative flex min-h-0 flex-1 flex-col items-center justify-center rounded-2xl ${mini ? "gap-3" : "gap-5"}`}>
            <div className="relative">
              {calling && (
                <span
                  className={`absolute animate-ping rounded-[34%] bg-tm-green/25 ${mini ? "-inset-2" : "-inset-3"}`}
                  style={{ animationDuration: "1.8s" }}
                />
              )}
              {callee ? (
                <span className={`relative block rounded-[30%] ring-tm-green/40 ${mini ? "ring-[3px] ring-offset-2" : "ring-4 ring-offset-4"}`}>
                  <Avatar profile={callee} size={mini ? 60 : 104} />
                </span>
              ) : (
                <span
                  className={`relative flex items-center justify-center rounded-[30%] bg-tm-blue/10 ring-tm-green/40 ${mini ? "ring-[3px] ring-offset-2" : "ring-4 ring-offset-4"}`}
                  style={{ width: mini ? 60 : 104, height: mini ? 60 : 104 }}
                >
                  <Icon name="phone" size={mini ? 26 : 44} className="text-tm-blue" />
                </span>
              )}
            </div>
            <div className="text-center">
              <div className={`font-semibold ${mini ? "text-sm" : "text-lg"}`}>
                {callee ? displayName(callee) : title}
              </div>
              <div className={`mt-0.5 text-zinc-500 ${mini ? "text-xs" : "text-sm"}`}>
                {calling
                  ? "Calling…"
                  : declined && !connectedAt
                    ? "Declined"
                    : unanswered && !connectedAt
                      ? "No answer"
                      : linkDown
                        ? "Reconnecting…"
                        : "Waiting for others to join"}
              </div>
            </div>
            {/* Your camera, while there's no one else to show */}
            {mine.camera && local[CAMERA] && (
              <div className={`absolute right-0 bottom-0 aspect-video overflow-hidden rounded-xl shadow-md ring-1 ring-zinc-200 ${mini ? "w-20" : "w-36"}`}>
                <Video stream={local[CAMERA]!} mirror />
              </div>
            )}
          </div>
        ) : (
          <div
            className="grid min-h-0 flex-1 gap-2"
            style={{
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
            }}
          >
            {people.map((p) => (
              <WindowTile
                key={p.key}
                p={p}
                profile={profiles[p.user]}
                compact={mini || people.length > 2}
                onPin={() => togglePin(p.key)}
              />
            ))}
          </div>
        )}

        {error && <p className="text-center text-xs text-amber-600">{error}</p>}
        {endsAt && <EndsIn at={endsAt} />}
        {recordingBy.length > 0 && (
          <p role="status" className="flex items-center justify-center gap-1.5 text-xs font-medium text-red-600">
            <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" /> {recordingBy.join(", ")} {recordingBy.length === 1 && recordingBy[0] !== "You" ? "is" : "are"} recording this {call}
          </p>
        )}
        {(linkDown || peerLost) && (
          <p role="status" className="text-center text-xs font-medium text-amber-600">
            {linkDown ? "Connection lost. Reconnecting…" : "Someone's connection dropped. Reconnecting…"}
          </p>
        )}
        <div className="flex justify-center">
          <div className={`rounded-2xl bg-tm-card shadow-md ring-2 ring-tm-green/35 ${mini ? "p-1" : "p-1.5"}`}>
            {controls(mini)}
          </div>
        </div>
      </div>
    </div>
  );

  // The small panel floating over the app, like Slack's huddle panel: the same design, scaled down
  const card = (
    <div
      ref={box}
      className={`tm-pop fixed z-40 h-[20rem] w-[24rem] max-w-[calc(100vw-16px)] overflow-hidden rounded-2xl shadow-[0_12px_40px_rgba(15,23,42,0.22)] ring-2 ring-tm-green ${pos ? "" : "bottom-4 left-4"}`}
      style={
        pos
          ? {
              left: `max(8px, min(${pos.x}px, calc(100vw - 392px)))`,
              top: `max(8px, min(${pos.y}px, calc(100vh - 328px)))`,
            }
          : dock
            ? { bottom: dock.bottom, height: dock.height }
            : undefined
      }
    >
      {screen(true)}
    </div>
  );

  return (
    <>
      {/* Voices play from the app's page either way, so they keep going whatever the call window does */}
      {Object.entries(remotes).map(([k, s]) => s[MIC] && <Sound key={k} stream={s[MIC]} />)}

      {popout ? (
        createPortal(screen(false), popout.document.body)
      ) : launching ? null : expanded ? (
        <div className="tm-fade fixed inset-0 z-50 bg-tm-card pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">{screen(false)}</div>
      ) : (
        card
      )}

      {/* In its own call window (desktop app) the dialog opens there, not behind it in the main window */}
      {inviting &&
        (popout
          ? createPortal(<InvitePeople inHuddle={people.map((p) => p.user)} onClose={() => setInviting(false)} />, popout.document.body)
          : <InvitePeople inHuddle={people.map((p) => p.user)} onClose={() => setInviting(false)} />)}
    </>
  );
}

// Shown in the other tabs while a call runs in one of them: the call has one connection per browser
export function HuddleElsewhere() {
  const { huddle, huddleElsewhere, huddleName, takeHuddleHere, leaveHuddleElsewhere } = useChat();
  const shown = !huddle && !!huddleElsewhere;
  const bar = useRef<HTMLDivElement>(null);
  // How far up it sits: bottom-left covered the composer's attach/format buttons, so like the docked call box it
  // moves just above any composer it would overlap (checked twice a second, since the composer grows as you type)
  const [bottom, setBottom] = useState<number | null>(null);
  useEffect(() => {
    if (!shown) return;
    const fit = () => {
      const el = bar.current;
      if (!el) return;
      const own = el.getBoundingClientRect();
      let top = Infinity;
      document.querySelectorAll<HTMLElement>("[data-composer]").forEach((c) => {
        const r = c.getBoundingClientRect();
        if (r.width && r.height && r.left < own.right && r.right > own.left) top = Math.min(top, r.top);
      });
      const next = top < window.innerHeight ? Math.max(16, Math.round(window.innerHeight - top + 8)) : null;
      setBottom((b) => (b === next ? b : next));
    };
    const t = setInterval(fit, 500);
    const first = requestAnimationFrame(fit);
    window.addEventListener("resize", fit);
    return () => {
      clearInterval(t);
      cancelAnimationFrame(first);
      window.removeEventListener("resize", fit);
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <div
      ref={bar}
      style={bottom === null ? undefined : { bottom }}
      className="tm-pop tm-float fixed bottom-4 left-4 z-40 flex max-w-[calc(100vw-32px)] items-center gap-2 rounded-2xl bg-tm-card py-2 pr-2 pl-3"
    >
      <Icon name="phone" size={18} className="shrink-0 text-tm-green" />
      <span className="min-w-0 flex-1 truncate text-sm">
        <span className="font-semibold">{CALL}</span>
        <span className="text-zinc-500"> · {huddleName(huddleElsewhere)} · open in another tab or device</span>
      </span>
      <Btn onClick={takeHuddleHere} title="Move the call to this tab">
        <Icon name="popIn" />
        <span className="pr-1.5">Move here</span>
      </Btn>
      <Btn danger onClick={leaveHuddleElsewhere} title={`Leave ${call}`}>
        <Icon name="phoneOff" size={16} />
      </Btn>
    </div>
  );
}

function InvitePeople({ inHuddle, onClose }: { inHuddle: string[]; onClose: () => void }) {
  const { me, profiles, online, ringing, inviteToHuddle } = useChat();
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const list = Object.values(profiles)
    .filter((p) => p.id !== me.id && !inHuddle.includes(p.id) && `${displayName(p)} ${p.username}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(online.has(b.id)) - Number(online.has(a.id)) || displayName(a).localeCompare(displayName(b)));
  return (
    <Modal title={`Add people to the ${call}`} onClose={onClose}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" className={input} />
      <div className="mt-3 max-h-80 space-y-0.5 overflow-y-auto">
        {list.map((p) => (
          <div key={p.id} className="flex items-center gap-3 rounded-xl px-2 py-1.5 transition hover:bg-tm-surface">
            <Avatar profile={p} size={32} online={online.has(p.id)} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{displayName(p)}</div>
              <div className="truncate text-xs text-zinc-400">@{p.username}</div>
            </div>
            <button
              disabled={ringing.has(p.id)}
              onClick={() => inviteToHuddle([p.id])}
              className="rounded-xl bg-tm-green px-3 py-1 text-sm font-semibold text-white transition hover:brightness-95 disabled:bg-zinc-200 disabled:text-zinc-500"
            >
              {ringing.has(p.id) ? "Ringing…" : "Invite"}
            </button>
          </div>
        ))}
        {list.length === 0 && <p className="py-6 text-center text-sm text-zinc-400">No one else to add</p>}
      </div>
    </Modal>
  );
}

// Incoming call: rings until answered, declined, 30 seconds pass, or the huddle empties.
// A scheduled meeting rings the same way, but keeps ringing while no one has joined yet.
export function IncomingHuddle() {
  const { me, ring, profiles, huddles, channels, huddleName, setHuddle, setActive, dismissRing } = useChat();
  const silent = inDnd(me);
  const live = !!ring && (!!ring.meeting || !!huddles[ring.channelId]?.length);

  const flashText = ring ? (ring.meeting ? `${ring.title} is starting…` : `${displayName(profiles[ring.from])} is calling…`) : "";
  useEffect(() => {
    if (!ring) return;
    if (!silent) ringtone();
    const sound = silent ? undefined : setInterval(ringtone, 2500);
    const expire = setTimeout(() => dismissRing(), 30_000);
    // Flash the tab title so the call is noticed from another tab
    const title = document.title;
    let flip = false;
    const flash = setInterval(() => (document.title = (flip = !flip) ? flashText : title), 1000);
    return () => {
      clearInterval(sound);
      clearInterval(flash);
      clearTimeout(expire);
      document.title = title;
    };
  }, [ring, silent, dismissRing, flashText]);

  // Once the call has been seen running, it emptying means the caller left: stop ringing at once.
  // Before that, give presence a moment to catch up with the ring.
  const seenLive = useRef<Ring | null>(null);
  useEffect(() => {
    if (!ring) return;
    if (live) {
      seenLive.current = ring;
      return;
    }
    const t = setTimeout(() => dismissRing(), seenLive.current === ring ? 0 : 5000);
    return () => clearTimeout(t);
  }, [ring, live, dismissRing]);

  // Answer and Decline from the desktop app's incoming-call window
  const onRingAction = useRef<(action: "answer" | "decline") => void>(() => {});
  useEffect(() => {
    onRingAction.current = (action) => {
      if (!ring) return;
      if (action === "decline") return dismissRing(true);
      setHuddle(ring.channelId);
      if (channels[ring.channelId]) setActive(ring.channelId);
    };
  });
  useEffect(() => window.workchime?.onRingAction?.((a) => onRingAction.current(a)), []);

  if (!ring) return null;
  const caller = profiles[ring.from];
  const others = (huddles[ring.channelId] ?? []).filter((id) => id !== ring.from);
  const join = () => {
    setHuddle(ring.channelId);
    if (channels[ring.channelId]) setActive(ring.channelId);
  };

  // A DM call is "calling you"; a channel call names the channel; a meeting names itself
  const direct = channels[ring.channelId]?.kind === "dm";
  const withOthers = others.length > 0 ? ` with ${others.length} other${others.length > 1 ? "s" : ""}` : "";
  const joined = huddles[ring.channelId]?.length ?? 0;

  return (
    <div className="tm-fade fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/25 p-4 backdrop-blur-[2px]">
      <div
        role="alertdialog"
        aria-label={ring.meeting ? `${ring.title} is starting` : `${displayName(caller)} is calling you`}
        className="tm-pop tm-float flex w-full max-w-sm flex-col items-center rounded-3xl bg-tm-card px-8 pt-10 pb-8 text-center"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-zinc-400 uppercase">
          <Icon name={ring.meeting ? "calendar" : "phone"} size={14} />
          {ring.meeting ? `Scheduled ${call} starting` : `Incoming ${call}`}
        </div>
        <div className="mt-6 rounded-[30%] ring-4 ring-tm-line ring-offset-4">
          <Avatar profile={caller} size={88} />
        </div>
        <div className="mt-6 w-full truncate text-xl font-semibold text-zinc-900">{ring.meeting ? ring.title : displayName(caller)}</div>
        <div className="mt-1 w-full truncate text-sm text-zinc-500">
          {ring.meeting ? (
            <>
              {direct ? "Organized by" : <>In <span className="font-medium text-zinc-700">{huddleName(ring.channelId)}</span> · by</>} {ring.from === me.id ? "you" : displayName(caller)}
              {joined > 0 && ` · ${joined} joined`}
            </>
          ) : direct ? (
            `is calling you${withOthers}`
          ) : (
            <>{CALL} in <span className="font-medium text-zinc-700">{huddleName(ring.channelId)}</span>{withOthers}</>
          )}
        </div>
        <div className="mt-3 flex items-center gap-1.5 text-xs text-zinc-400">
          <span className="inline-flex gap-0.5">
            <span className="tm-dot">●</span>
            <span className="tm-dot" style={{ animationDelay: "0.15s" }}>●</span>
            <span className="tm-dot" style={{ animationDelay: "0.3s" }}>●</span>
          </span>
          {silent ? "Ringing silently · notifications paused" : "Ringing"}
        </div>
        <div className="mt-8 grid w-full grid-cols-2 gap-3">
          <button onClick={() => dismissRing(true)} className="flex items-center justify-center gap-2 rounded-xl border border-tm-line py-3 text-sm font-medium text-zinc-700 transition hover:bg-tm-surface active:scale-[0.98]">
            <Icon name="phoneOff" size={18} />
            Decline
          </button>
          <button onClick={join} autoFocus className="flex items-center justify-center gap-2 rounded-xl bg-tm-blue py-3 text-sm font-semibold text-tm-on-blue transition hover:bg-tm-blue-dark active:scale-[0.98]">
            <Icon name="phone" size={18} />
            Join
          </button>
        </div>
      </div>
    </div>
  );
}
