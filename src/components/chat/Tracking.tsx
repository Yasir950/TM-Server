"use client";

// Activity tracker (Pro): the desktop app screenshots tracked members' screens every few minutes while they are active.
// Owners and admins choose who is tracked (Admin > Activity tracking) and look at the screenshots here; members see
// only their own. Screenshots are never emailed. Database: supabase/migrations/20261217000000_employee_tracking.sql.
// Capture: desktop/main.js (configureTracker, takeScreenshot), bridged by desktop/preload.js as window.workchime.tracker.
// In a browser on a computer, the member shares their entire screen once per session (startWebCapture below); the
// browser shows its own "sharing your screen" indicator while it runs. Phones' browsers can't capture the screen.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, displayName, isAdmin, type Profile } from "@/lib/supabase";
import { Avatar, Modal, Skeleton, btn, btnGhost, input } from "../ui";
import { Icon } from "../icons";
import { useChat } from "./store";
import { EmptyState, ViewShell } from "./Views";
import { Locked } from "./Plan";

type MyTracking = { company_id: string | null; tracked: boolean; interval_min: number; retention_days: number };
type Settings = { company_id: string; enabled: boolean; interval_min: number; retention_days: number; daily_email: boolean };
type Shot = { id: string; user_id: string; taken_at: string; paths: string[]; active_seconds: number; idle_seconds: number };
type Overview = { user_id: string; shots: number; active_seconds: number; idle_seconds: number; last_at: string | null };

const SYNC_EVERY = 5 * 60_000;
const INTERVALS = [5, 10, 15, 20, 30, 60];
const RETENTIONS = [7, 14, 30, 60, 90, 180, 365];

const hm = (secs: number) => {
  const m = Math.round(secs / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
// A local calendar day as [start, end) in UTC
const dayRange = (day: string) => {
  const start = new Date(`${day}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return [start.toISOString(), end.toISOString()] as const;
};
const activePct = (s: { active_seconds: number; idle_seconds: number }) => {
  const total = s.active_seconds + s.idle_seconds;
  return total ? Math.round((s.active_seconds / total) * 100) : 0;
};

// Uploads one capture (one JPEG per display) and saves its row; shared by the desktop app and the browser
async function uploadShot(t: MyTracking | null, uid: string, images: Blob[], active: number, idle: number) {
  if (!t?.tracked || !t.company_id || !images.length) return;
  const stamp = Date.now();
  const paths: string[] = [];
  for (const [i, img] of images.entries()) {
    const path = `${t.company_id}/${uid}/${stamp}-${i}.jpg`;
    const { error } = await supabase.storage.from("screenshots").upload(path, img, { contentType: "image/jpeg" });
    if (error) return console.warn("tracker: upload failed", error.message);
    paths.push(path);
  }
  const { error } = await supabase.rpc("record_screenshot", { p_paths: paths, p_active_seconds: active, p_idle_seconds: idle });
  if (error) console.warn("tracker: record failed", error.message);
}

const SAMPLE_EVERY = 60_000;
const webCaptureSupported = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;

type FrameSource = ImageBitmap | HTMLVideoElement;
type ImageCaptureLike = { grabFrame: () => Promise<ImageBitmap> };

// Browser capture from a shared screen. A browser can't read system idle time, so activity is measured by sampling a
// tiny frame every minute: a minute counts as active when the screen changed or the member used this page. As on the
// desktop, an interval with under 30 active seconds is skipped. Returns a stop function; onEnd runs when sharing stops.
function startWebCapture(stream: MediaStream, getInterval: () => number, upload: (images: Blob[], active: number, idle: number) => Promise<void>, onEnd: () => void) {
  const track = stream.getVideoTracks()[0];
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  video.play().catch(() => {});
  const Capture = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => ImageCaptureLike }).ImageCapture;
  const grabber = Capture ? new Capture(track) : null;

  let active = 0;
  let idle = 0;
  let used = false;
  let prev: Uint8ClampedArray | null = null;
  let stopped = false;
  let shooter: ReturnType<typeof setTimeout> | undefined;

  const grab = async (): Promise<FrameSource | null> => {
    if (track.readyState !== "live") return null;
    try {
      if (grabber) return await grabber.grabFrame();
    } catch {}
    return video.videoWidth ? video : null;
  };
  const size = (f: FrameSource) => (f instanceof HTMLVideoElement ? [f.videoWidth, f.videoHeight] : [f.width, f.height]);
  const draw = (f: FrameSource, maxW: number, maxH: number) => {
    const [w, h] = size(f);
    const scale = Math.min(1, maxW / w, maxH / h);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    c.getContext("2d")!.drawImage(f, 0, 0, c.width, c.height);
    if (!(f instanceof HTMLVideoElement)) f.close();
    return c;
  };

  const markUsed = () => (used = true);
  const events = ["mousemove", "mousedown", "keydown", "wheel", "touchstart"] as const;
  events.forEach((e) => window.addEventListener(e, markUsed, { passive: true }));

  const sample = async () => {
    const f = await grab();
    let changed = false;
    if (f) {
      const c = draw(f, 32, 18);
      const px = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      if (prev && prev.length === px.length) {
        let diff = 0;
        for (let i = 0; i < px.length; i += 4) diff += Math.abs(px[i] + px[i + 1] + px[i + 2] - prev[i] - prev[i + 1] - prev[i + 2]) / 3;
        changed = diff / (px.length / 4) > 2;
      }
      prev = px;
    }
    if (changed || used) active += SAMPLE_EVERY / 1000;
    else idle += SAMPLE_EVERY / 1000;
    used = false;
  };
  const sampler = setInterval(sample, SAMPLE_EVERY);
  sample();

  const shoot = async () => {
    const a = active;
    const i = idle;
    active = idle = 0;
    if (a >= 30) {
      const f = await grab();
      if (f) {
        const blob = await new Promise<Blob | null>((r) => draw(f, 1600, 1000).toBlob(r, "image/jpeg", 0.6));
        if (blob) await upload([blob], a, i);
      }
    }
    if (!stopped) shooter = setTimeout(shoot, getInterval() * 60_000);
  };
  shooter = setTimeout(shoot, getInterval() * 60_000);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(sampler);
    clearTimeout(shooter);
    events.forEach((e) => window.removeEventListener(e, markUsed));
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  track.addEventListener("ended", () => {
    stop();
    onEnd();
  });
  return stop;
}

// Mounted once in Chat: asks the server whether this member is tracked, keeps the desktop app's timer in step,
// uploads what it captures, and tells the member plainly that they are being tracked.
export function ActivityTracker({ onTracked }: { onTracked: (tracked: boolean) => void }) {
  const { company, me, setView } = useChat();
  const [mine, setMine] = useState<MyTracking | null>(null);
  const [permission, setPermission] = useState("granted");
  // The notice key acknowledged during this session; earlier ones are read from localStorage
  const [ackedNow, setAckedNow] = useState("");
  const current = useRef<MyTracking | null>(null);
  const uid = me.id;
  // Browser capture: the stop function while the member is sharing their screen
  const webStop = useRef<(() => void) | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState("");

  useEffect(() => {
    const bridge = window.workchime?.tracker;
    let alive = true;
    const sync = async () => {
      const { data } = await supabase.rpc("my_tracking");
      if (!alive) return;
      const t = (data as MyTracking | null) ?? null;
      current.current = t;
      setMine(t);
      const on = !!t?.tracked && !!t.company_id;
      const res = await bridge?.configure(on ? { on, intervalMin: t!.interval_min, company: t!.company_id! } : { on: false }).catch(() => null);
      if (alive && res) setPermission(res.permission);
    };
    sync();
    const timer = setInterval(sync, SYNC_EVERY);
    const onFocus = () => sync();
    window.addEventListener("focus", onFocus);

    const off = bridge?.onShot(({ images, active, idle }) =>
      uploadShot(current.current, uid, (images ?? []).map((img) => new Blob([img as BlobPart], { type: "image/jpeg" })), active, idle),
    );

    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      off?.();
      // Signed out or left the company: stop capturing
      bridge?.configure({ on: false }).catch(() => {});
    };
  }, [company?.id, uid]);

  const tracked = !!mine?.tracked;
  useEffect(() => onTracked(tracked), [tracked, onTracked]);

  // Stop browser capture when tracking is turned off for this member, or on sign-out / company switch
  useEffect(() => {
    if (!tracked) return;
    return () => {
      webStop.current?.();
      webStop.current = null;
      setSharing(false);
    };
  }, [tracked, company?.id, uid]);

  const desktop = !!window.workchime?.tracker;
  const web = !desktop && webCaptureSupported();

  const share = async () => {
    setShareError("");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "monitor", frameRate: 1 },
        audio: false,
        // Chromium hints: offer whole screens, and not this tab or switching mid-share
        ...({ monitorTypeSurfaces: "include", selfBrowserSurface: "exclude", surfaceSwitching: "exclude" } as object),
      } as DisplayMediaStreamOptions);
    } catch {
      return setShareError("Screen sharing was cancelled. Tracking needs it while you use Workchime in a browser.");
    }
    const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
    if (surface && surface !== "monitor") {
      stream.getTracks().forEach((t) => t.stop());
      return setShareError("Choose \u201cEntire screen\u201d, not a window or tab.");
    }
    webStop.current?.();
    webStop.current = startWebCapture(
      stream,
      () => current.current?.interval_min ?? 10,
      (images, active, idle) => uploadShot(current.current, uid, images, active, idle),
      () => {
        webStop.current = null;
        setSharing(false);
      },
    );
    setSharing(true);
  };

  if (!tracked) return null;

  // In a browser that can capture, the notice stays until the member shares their screen
  if (web && !sharing)
    return (
      <div className="flex flex-wrap items-center gap-3 bg-amber-50 px-4 py-2 text-sm text-amber-950">
        <Icon name="eye" size={16} className="shrink-0" />
        <span className="min-w-0 flex-1">
          {company?.name ?? "Your company"} has turned on activity tracking for you. Share your entire screen so Workchime can take a screenshot every{" "}
          {mine!.interval_min} minutes while you&apos;re active. Owners and admins can see them; they&apos;re deleted after {mine!.retention_days} days.
          {shareError && <span className="mt-0.5 block font-medium text-red-700">{shareError}</span>}
        </span>
        <button onClick={share} className="rounded-lg bg-amber-900 px-3 py-1 font-medium text-white hover:bg-amber-800">
          Share screen
        </button>
        <button onClick={() => setView("tracking")} className="rounded-lg px-2 py-1 font-medium hover:bg-amber-100">
          See my screenshots
        </button>
      </div>
    );

  // The notice is shown again whenever tracking starts or its interval changes
  const ackKey = `tm:tracking-ack:${mine!.company_id}:${mine!.interval_min}`;
  let ack = ackedNow === ackKey;
  try {
    ack ||= localStorage.getItem(ackKey) === "1";
  } catch {}
  const denied = desktop && (permission === "denied" || permission === "restricted");
  if (ack && !denied) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(ackKey, "1");
    } catch {}
    setAckedNow(ackKey);
  };
  return (
    <div className="flex flex-wrap items-center gap-3 bg-sky-50 px-4 py-2 text-sm text-sky-950">
      <Icon name="eye" size={16} className="shrink-0" />
      <span className="min-w-0 flex-1">
        {denied
          ? "Activity tracking is on for you, but Workchime can't capture your screen. Allow it in System Settings > Privacy & Security > Screen Recording, then restart Workchime."
          : `${company?.name ?? "Your company"} has turned on activity tracking for you: while ${desktop ? "this app is running" : web ? "this tab is sharing your screen" : "the Workchime desktop app or a computer browser is open"} and you're active, it takes a screenshot of your screen every ${mine!.interval_min} minutes. Owners and admins can see them; they're deleted after ${mine!.retention_days} days.`}
      </span>
      <button onClick={() => setView("tracking")} className="rounded-lg bg-sky-900 px-3 py-1 font-medium text-white hover:bg-sky-800">
        See my screenshots
      </button>
      {!denied && (
        <button onClick={dismiss} className="rounded-lg p-1 hover:bg-sky-100" aria-label="Got it">
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}

async function fetchTracking(cid: string): Promise<[Settings | null, string[]]> {
  const [{ data: s }, { data: t }] = await Promise.all([
    supabase.from("tracking_settings").select("*").eq("company_id", cid).maybeSingle(),
    supabase.from("tracked_members").select("user_id").eq("company_id", cid),
  ]);
  return [(s as Settings | null) ?? null, (t ?? []).map((r) => r.user_id as string)];
}

// Admin > Activity tracking: on/off, how often, how long screenshots are kept, the daily email, and who is tracked
export function TrackingSettingsCard({ notify }: { notify: (s: string) => void }) {
  const { company, plan, profiles, members } = useChat();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tracked, setTracked] = useState<Set<string> | null>(null);
  const cid = company?.id;

  const apply = useCallback(
    ([s, t]: [Settings | null, string[]]) => {
      setSettings(s ?? (cid ? { company_id: cid, enabled: false, interval_min: 10, retention_days: 30, daily_email: true } : null));
      setTracked(new Set(t));
    },
    [cid],
  );
  const load = useCallback(() => (cid ? fetchTracking(cid).then(apply) : undefined), [cid, apply]);

  useEffect(() => {
    if (!plan?.employee_tracking || !cid) return;
    let alive = true;
    fetchTracking(cid).then((r) => alive && apply(r));
    return () => {
      alive = false;
    };
  }, [plan?.employee_tracking, cid, apply]);

  if (!plan?.employee_tracking)
    return (
      <Locked title="Activity tracking">
        Take screenshots of chosen members&apos; screens from the desktop app every few minutes, with active time per person. Available on Pro.
      </Locked>
    );

  const save = async (patch: Partial<Settings>, message: string) => {
    if (!settings || !cid) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("tracking_settings")
      .upsert({ company_id: cid, enabled: next.enabled, interval_min: next.interval_min, retention_days: next.retention_days, daily_email: next.daily_email, updated_by: u.user?.id, updated_at: new Date().toISOString() });
    notify(error ? error.message : message);
    if (error) load();
  };

  const toggle = async (p: Profile, on: boolean) => {
    if (!cid || !tracked) return;
    const next = new Set(tracked);
    if (on) next.add(p.id);
    else next.delete(p.id);
    setTracked(next);
    const { data: u } = await supabase.auth.getUser();
    const { error } = on
      ? await supabase.from("tracked_members").insert({ company_id: cid, user_id: p.id, added_by: u.user?.id })
      : await supabase.from("tracked_members").delete().eq("company_id", cid).eq("user_id", p.id);
    notify(error ? error.message : on ? `${displayName(p)} will be tracked` : `${displayName(p)} is no longer tracked`);
    if (error) load();
  };

  const people = Object.values(profiles)
    .filter((p) => members[p.id]?.status !== "deactivated")
    .sort((a, b) => displayName(a).localeCompare(displayName(b)));
  const untracked = people.filter((p) => !tracked?.has(p.id));
  const trackAll = async () => {
    if (!cid || !untracked.length) return;
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase.from("tracked_members").insert(untracked.map((p) => ({ company_id: cid, user_id: p.id, added_by: u.user?.id })));
    notify(error ? error.message : `${untracked.length} members will be tracked`);
    load();
  };

  return (
    <section className="rounded-2xl border border-tm-line bg-white p-5">
      <h2 className="mb-1 text-sm font-semibold text-zinc-500">Activity tracking</h2>
      <p className="mb-4 text-xs text-zinc-400">
        The Workchime desktop app takes a screenshot of each tracked member&apos;s screens while they&apos;re active. They&apos;re told, and the app shows it in the tray. Only owners and
        admins see the screenshots; members can see their own. Screenshots are never emailed. Check that tracking is allowed where your team works, and tell them before turning it on.
      </p>
      {!settings || !tracked ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
            <label className="flex items-center gap-2 font-medium">
              <input type="checkbox" checked={settings.enabled} onChange={(e) => save({ enabled: e.target.checked }, e.target.checked ? "Activity tracking is on" : "Activity tracking is off")} />
              Tracking on
            </label>
            <label className="flex items-center gap-2">
              Every
              <select className="rounded-lg border border-tm-line bg-white px-2 py-1" value={settings.interval_min} onChange={(e) => save({ interval_min: Number(e.target.value) }, "Interval saved")}>
                {INTERVALS.map((m) => (
                  <option key={m} value={m}>
                    {m} minutes
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              Keep for
              <select className="rounded-lg border border-tm-line bg-white px-2 py-1" value={settings.retention_days} onChange={(e) => save({ retention_days: Number(e.target.value) }, "Retention saved")}>
                {RETENTIONS.map((d) => (
                  <option key={d} value={d}>
                    {d} days
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={settings.daily_email} onChange={(e) => save({ daily_email: e.target.checked }, e.target.checked ? "Daily summary email on" : "Daily summary email off")} />
              Daily summary email to owners and admins (hours only)
            </label>
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-500">
                Tracked members · {tracked.size} of {people.length}
              </span>
              {!!untracked.length && (
                <button className="text-xs font-medium text-tm-blue hover:underline" onClick={trackAll}>
                  Track everyone
                </button>
              )}
            </div>
            <ul className="max-h-72 divide-y divide-tm-line overflow-y-auto rounded-xl border border-tm-line">
              {people.map((p) => (
                <li key={p.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-tm-surface">
                    <input type="checkbox" checked={tracked.has(p.id)} onChange={(e) => toggle(p, e.target.checked)} />
                    <Avatar profile={p} size={24} />
                    <span className="min-w-0 flex-1 truncate text-sm">
                      <span className="font-medium">{displayName(p)}</span> <span className="text-zinc-400">@{p.username}</span>
                    </span>
                    <span className="text-xs text-zinc-400 capitalize">{p.role}</span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

// Activity tracker view: admins pick a member and a day; members see their own day
export default function TrackingView() {
  const { me, company, plan, profiles, setView } = useChat();
  const admin = isAdmin(me);
  const [day, setDay] = useState(today);
  const [overview, setOverview] = useState<Overview[] | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [who, setWho] = useState<string | null>(admin ? null : me.id);
  const [intervalMin, setIntervalMin] = useState(10);
  // Bumped once per capture interval (and when the window regains focus) while today is shown, so new screenshots appear
  const [tick, setTick] = useState(0);
  const live = day === today();

  useEffect(() => {
    if (!company) return;
    supabase
      .from("tracking_settings")
      .select("enabled,interval_min")
      .eq("company_id", company.id)
      .maybeSingle()
      .then(({ data }) => {
        setEnabled(!!data?.enabled);
        if (data?.interval_min) setIntervalMin(data.interval_min);
      });
  }, [company, tick]);

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setTick((t) => t + 1), intervalMin * 60_000);
    const onFocus = () => setTick((t) => t + 1);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [live, intervalMin]);

  useEffect(() => {
    if (!admin) return;
    let alive = true;
    const [from, to] = dayRange(day);
    supabase.rpc("tracking_overview", { p_from: from, p_to: to }).then(({ data }) => {
      if (!alive) return;
      const rows = ((data ?? []) as Overview[]).map((r) => ({ ...r, shots: Number(r.shots), active_seconds: Number(r.active_seconds), idle_seconds: Number(r.idle_seconds) }));
      rows.sort((a, b) => b.active_seconds - a.active_seconds || displayName(profiles[a.user_id]).localeCompare(displayName(profiles[b.user_id])));
      setOverview(rows);
      setWho((w) => w ?? rows[0]?.user_id ?? null);
    });
    return () => {
      alive = false;
    };
  }, [admin, day, profiles, tick]);

  const dayPicker = (
    <span className="flex items-center gap-2">
      {live && <span className="hidden text-xs text-zinc-400 md:inline">Updates every {intervalMin} min</span>}
      <button className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-tm-surface hover:text-zinc-800" onClick={() => setTick((t) => t + 1)} title="Refresh" aria-label="Refresh">
        ↻
      </button>
      <input type="date" className={`${input} w-40 py-1.5`} value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} />
    </span>
  );

  if (!plan?.employee_tracking)
    return (
      <ViewShell icon="eye" title="Activity tracker">
        <Locked title="Activity tracker">Screenshots and active time from the desktop app are available on Pro.</Locked>
      </ViewShell>
    );

  return (
    <ViewShell icon="eye" title="Activity tracker" subtitle={admin ? "Screenshots and active time of tracked members" : "Your screenshots"} action={dayPicker}>
      {admin && enabled === false && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <span className="flex-1">Tracking is off for your company. Turn it on and choose who is tracked in Admin.</span>
          <button className={btnGhost} onClick={() => setView("admin")}>
            Open Admin
          </button>
        </div>
      )}
      {admin ? (
        <div className="grid gap-2 lg:grid-cols-[18rem_1fr]">
          <section className="rounded-2xl border border-tm-line bg-white p-2">
            {!overview ? (
              <div className="space-y-2 p-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            ) : !overview.length ? (
              <p className="p-3 text-sm text-zinc-400">Nobody is tracked yet. Choose members in Admin &gt; Activity tracking.</p>
            ) : (
              <ul>
                {overview.map((o) => (
                  <li key={o.user_id}>
                    <button
                      onClick={() => setWho(o.user_id)}
                      className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition ${who === o.user_id ? "bg-tm-blue-light" : "hover:bg-tm-surface"}`}
                    >
                      <Avatar profile={profiles[o.user_id]} size={30} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{displayName(profiles[o.user_id])}</span>
                        <span className="block truncate text-xs text-zinc-500">
                          {o.shots ? `${hm(o.active_seconds)} active · ${o.shots} shots` : "No activity"}
                          {o.last_at && ` · last ${new Date(o.last_at).toLocaleDateString() === new Date().toLocaleDateString() ? clock(o.last_at) : new Date(o.last_at).toLocaleDateString()}`}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {who ? <MemberDay key={`${who}:${day}`} userId={who} day={day} refresh={tick} canDelete /> : <div />}
        </div>
      ) : (
        <MemberDay key={day} userId={me.id} day={day} refresh={tick} canDelete={false} />
      )}
    </ViewShell>
  );
}

// One member's screenshots on one day, by hour, with a full-size viewer
function MemberDay({ userId, day, refresh, canDelete }: { userId: string; day: string; refresh: number; canDelete: boolean }) {
  const { company, profiles } = useChat();
  const [shots, setShots] = useState<Shot[] | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<number | null>(null);
  // Signed URLs last an hour: on a refresh only new screenshots are signed, unless the earlier ones are about to expire
  const signedRef = useRef<{ urls: Record<string, string>; at: number }>({ urls: {}, at: 0 });

  useEffect(() => {
    if (!company) return;
    let alive = true;
    const [from, to] = dayRange(day);
    supabase
      .from("screenshots")
      .select("id,user_id,taken_at,paths,active_seconds,idle_seconds")
      .eq("company_id", company.id)
      .eq("user_id", userId)
      .gte("taken_at", from)
      .lt("taken_at", to)
      .order("taken_at")
      .then(async ({ data, error }) => {
        if (!alive || error) return;
        const list = (data ?? []) as Shot[];
        setShots(list);
        const fresh = Date.now() - signedRef.current.at < 45 * 60_000;
        const known = fresh ? signedRef.current.urls : {};
        const paths = list.flatMap((s) => s.paths).filter((p) => !known[p]);
        const signed: Record<string, string> = { ...known };
        for (let i = 0; i < paths.length; i += 200) {
          const { data: batch } = await supabase.storage.from("screenshots").createSignedUrls(paths.slice(i, i + 200), 3600);
          for (const b of batch ?? []) if (b.path && b.signedUrl) signed[b.path] = b.signedUrl;
        }
        if (!alive) return;
        signedRef.current = { urls: signed, at: fresh ? signedRef.current.at : Date.now() };
        setUrls(signed);
      });
    return () => {
      alive = false;
    };
  }, [company, userId, day, refresh]);

  const byHour = useMemo(() => {
    const groups: { hour: string; items: { shot: Shot; index: number }[] }[] = [];
    (shots ?? []).forEach((shot, index) => {
      const d = new Date(shot.taken_at);
      d.setMinutes(0, 0, 0);
      const hour = d.toLocaleTimeString([], { hour: "numeric" });
      if (groups.at(-1)?.hour !== hour) groups.push({ hour, items: [] });
      groups.at(-1)!.items.push({ shot, index });
    });
    return groups;
  }, [shots]);

  const remove = async (shot: Shot) => {
    const { error: rmErr } = await supabase.storage.from("screenshots").remove(shot.paths);
    const { error } = rmErr ? { error: rmErr } : await supabase.from("screenshots").delete().eq("id", shot.id);
    if (error) return window.alert(error.message);
    setOpen(null);
    setShots((s) => s?.filter((x) => x.id !== shot.id) ?? null);
  };

  const total = (shots ?? []).reduce((n, s) => n + s.active_seconds, 0);
  const current = open !== null ? shots?.[open] : undefined;

  return (
    <section className="min-w-0 rounded-2xl border border-tm-line bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <Avatar profile={profiles[userId]} size={24} />
        <span className="font-semibold">{displayName(profiles[userId])}</span>
        {shots && <span className="text-sm text-zinc-500">· {hm(total)} active · {shots.length} screenshots</span>}
      </div>
      {!shots ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="aspect-video w-full" />)}</div>
      ) : !shots.length ? (
        <EmptyState icon="eye" text="No screenshots on this day" />
      ) : (
        <div className="space-y-4">
          {byHour.map((g) => (
            <div key={g.hour}>
              <div className="mb-1.5 text-xs font-semibold text-zinc-500">{g.hour}</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
                {g.items.map(({ shot, index }) => (
                  <button key={shot.id} onClick={() => setOpen(index)} className="group overflow-hidden rounded-xl border border-tm-line text-left transition hover:border-tm-blue">
                    <div className="relative aspect-video bg-tm-surface">
                      {urls[shot.paths[0]] ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={urls[shot.paths[0]]} alt={`Screenshot at ${clock(shot.taken_at)}`} className="h-full w-full object-cover" loading="lazy" />
                      ) : (
                        <Skeleton className="h-full w-full" />
                      )}
                      {shot.paths.length > 1 && <span className="absolute top-1 right-1 rounded-md bg-black/60 px-1.5 text-[10px] text-white">{shot.paths.length} screens</span>}
                    </div>
                    <div className="flex items-center justify-between px-2 py-1 text-xs">
                      <span className="font-medium">{clock(shot.taken_at)}</span>
                      <span className={activePct(shot) >= 50 ? "text-tm-green" : "text-amber-600"}>{activePct(shot)}% active</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {current && open !== null && (
        <Modal title={`${displayName(profiles[userId])} · ${new Date(current.taken_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`} onClose={() => setOpen(null)} wide="xl">
          <div className="space-y-2">
            {current.paths.map((p) =>
              urls[p] ? (
                <a key={p} href={urls[p]} target="_blank" rel="noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={urls[p]} alt="Screenshot" className="w-full rounded-lg border border-tm-line" />
                </a>
              ) : (
                <Skeleton key={p} className="aspect-video w-full" />
              ),
            )}
          </div>
          <div className="mt-3 flex items-center gap-2 text-sm">
            <span className="text-zinc-500">
              {hm(current.active_seconds)} active, {hm(current.idle_seconds)} idle since the previous screenshot
            </span>
            <span className="flex-1" />
            {canDelete && (
              <button className={`${btnGhost} text-red-600`} onClick={() => window.confirm("Delete this screenshot?") && remove(current)}>
                Delete
              </button>
            )}
            <button className={btnGhost} disabled={open === 0} onClick={() => setOpen(open - 1)} aria-label="Previous">
              ‹
            </button>
            <button className={btn} disabled={open === (shots?.length ?? 0) - 1} onClick={() => setOpen(open + 1)} aria-label="Next">
              ›
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
