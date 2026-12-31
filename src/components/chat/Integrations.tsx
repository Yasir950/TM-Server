"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, companyHeaders, displayName, friendlyError, isAdmin, type TaskLink } from "@/lib/supabase";
import { calendarDate, dayLabel, plural, timeOf } from "@/lib/format";
import { askConfirm, btn, btnGhost, showAlert } from "../ui";
import { Icon } from "../icons";
import { useChat } from "./store";

// Google Calendar, Google Drive and GitHub (docs/integrations.md): the Admin card, each person's calendar in Meetings,
// the composer's Drive picker and a task's development links

type Provider = "google_calendar" | "google_drive" | "github";
type Setting = { company_id: string; provider: Provider; enabled: boolean; who_can_connect: "admins" | "members" };
type Account = { id: string; user_id: string; email: string; status: "active" | "error"; last_sync_at: string | null };
type Repo = { id: string; full_name: string; enabled: boolean; channel_id: string | null; connected_by: string | null };
type Status = { google_calendar: boolean; github: boolean; github_install: string | null };

const PICKER_KEY = process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY;
const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
const driveReady = !!(PICKER_KEY && CLIENT_ID);

const PROVIDERS: { id: Provider; name: string; hint: string }[] = [
  { id: "google_calendar", name: "Google Calendar", hint: "People connect their own calendar. Meetings they're invited to are copied to it, and their Google events show in Meetings, only to them." },
  { id: "google_drive", name: "Google Drive", hint: "People can pick a Drive file and share its link in a message. Who can open the file is still decided in Drive." },
  { id: "github", name: "GitHub", hint: "Pull requests, issues and commits that mention a task's key, like WEB-12, show on that task to everyone in its project." },
];

// One request per workspace, shared by every composer on the page
const cache = new Map<string, Promise<Setting[]>>();
const listeners = new Set<() => void>();
const loadSettings = (company: string) => {
  let p = cache.get(company);
  if (!p) {
    p = Promise.resolve(supabase.from("integration_settings").select("*").eq("company_id", company)).then(({ data, error }) => {
      if (error) cache.delete(company);
      return (data as Setting[]) ?? [];
    });
    cache.set(company, p);
  }
  return p;
};
const settingsChanged = () => {
  cache.clear();
  listeners.forEach((f) => f());
};

function useSettings() {
  const { company } = useChat();
  const id = company?.id;
  const [state, setState] = useState<{ id: string; rows: Setting[] } | null>(null);
  useEffect(() => {
    if (!id) return;
    let alive = true;
    const load = () => loadSettings(id).then((rows) => alive && setState({ id, rows }));
    load();
    listeners.add(load);
    return () => {
      alive = false;
      listeners.delete(load);
    };
  }, [id]);
  return state?.id === id ? (state?.rows ?? null) : null;
}

function useStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    fetch("/api/integrations/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => s && setStatus(s))
      .catch(() => {});
  }, []);
  return status;
}

const authed = async (path: string, init: RequestInit = {}) => {
  const { data } = await supabase.auth.getSession();
  return fetch(path, { ...init, headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${data.session?.access_token}`, ...companyHeaders() } });
};
const mayUse = (settings: Setting[] | null, provider: Provider, admin: boolean) => {
  const s = settings?.find((x) => x.provider === provider);
  return !!s?.enabled && (admin || s.who_can_connect === "members");
};
// The desktop app opens other sites in the browser, where the sign-in it started isn't known
const inDesktopApp = () => /electron/i.test(navigator.userAgent);

// Starting again cancels the sign-in already started, so a second click is ignored while the first is on its way
let connecting = false;
async function connect(provider: "calendar" | "github") {
  if (inDesktopApp()) return showAlert("Open Workchime in your web browser and connect there. The connection then works in this app too.", "Connect in your browser");
  if (connecting) return;
  connecting = true;
  const res = await authed(`/api/integrations/${provider}/start`, { method: "POST" }).catch(() => null);
  const out = await res?.json().catch(() => null);
  if (!out?.url) {
    connecting = false;
    return showAlert(out?.error ?? "Couldn't reach the server. Check your connection.", "Couldn't connect");
  }
  location.assign(out.url);
  // The page can stay: the visit was cancelled, or the browser's Back brought it back as it was
  setTimeout(() => (connecting = false), 5000);
}

async function disconnect(account: Account, whose?: string) {
  const ok = await askConfirm(`Coming meetings Workchime added are removed from ${whose ? `${whose}'s` : "your"} Google Calendar, and Workchime loses access to it.`, {
    title: "Disconnect Google Calendar",
    confirmLabel: "Disconnect",
    danger: true,
  });
  if (!ok) return false;
  const res = await authed("/api/integrations/calendar/disconnect", { method: "POST", body: JSON.stringify({ account: account.id }) }).catch(() => null);
  if (!res?.ok && res?.status !== 404) {
    showAlert(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? "Couldn't reach the server. Check your connection.", "Couldn't disconnect");
    return false;
  }
  return true;
}

// Back from Google or GitHub: ?connected=<provider>:<outcome>
export function connectedMessage(value: string): { view: "meetings" | "admin"; title: string; text: string } | null {
  const [provider, outcome] = value.split(":");
  if (provider !== "google_calendar" && provider !== "github") return null;
  const google = provider === "google_calendar";
  const name = google ? "Google Calendar" : "GitHub";
  const text: Record<string, string> = {
    ok: google ? "Meetings you're invited to are now copied to your calendar." : "Choose the repositories to follow under Integrations.",
    scope: "Workchime wasn't given permission to use your calendar. Connect again and leave the calendar box ticked.",
    none: "No repository found. Install the GitHub app on a repository you administer, then choose repositories again.",
    failed: "The connection wasn't completed. Try again.",
  };
  if (!Object.hasOwn(text, outcome)) return null;
  return { view: google ? "meetings" : "admin", title: outcome === "ok" ? `${name} connected` : `${name} isn't connected`, text: text[outcome] };
}

// Admin > Integrations ----------------------------------------------------------------------------------------------

export function IntegrationsCard({ notify }: { notify: (s: string, error?: boolean) => void }) {
  const { company, profiles, channels, memberships } = useChat();
  const settings = useSettings();
  const status = useStatus();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [repos, setRepos] = useState<Repo[]>([]);
  const companyId = company?.id;

  const load = useCallback(async () => {
    if (!companyId) return;
    const [a, r] = await Promise.all([
      supabase.from("calendar_accounts").select("*").eq("company_id", companyId).order("created_at"),
      supabase.from("github_repos").select("*").eq("company_id", companyId).order("full_name"),
    ]);
    if (!a.error) setAccounts(a.data as Account[]);
    if (!r.error) setRepos(r.data as Repo[]);
  }, [companyId]);
  useEffect(() => {
    // State is set after the async fetch resolves, not synchronously
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const save = async (provider: Provider, patch: Partial<Setting>) => {
    const { error } = await supabase.from("integration_settings").upsert({ company_id: companyId, provider, ...patch }, { onConflict: "company_id,provider" });
    if (error) notify(friendlyError(error), true);
    settingsChanged();
  };
  const saveRepo = async (r: Repo, patch: Partial<Repo>) => {
    setRepos((all) => all.map((x) => (x.id === r.id ? { ...x, ...patch } : x)));
    const { error } = await supabase.from("github_repos").update(patch).eq("id", r.id);
    if (error) {
      notify(friendlyError(error), true);
      load();
    }
  };
  // Channels this admin belongs to: posting to another one is refused
  const mine = Object.values(channels)
    .filter((c) => c.kind !== "dm" && !c.archived && memberships[c.id])
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));

  return (
    <section className="rounded-2xl border border-tm-line bg-tm-card p-5">
      <h2 className="text-sm font-semibold text-zinc-500">Integrations</h2>
      <div className="divide-y divide-tm-line">
        {settings &&
          PROVIDERS.map((p) => {
            const s = settings.find((x) => x.provider === p.id);
            const on = !!s?.enabled;
            const ready = p.id === "google_drive" ? driveReady : status?.[p.id];
            return (
              <div key={p.id} className="space-y-2 py-4 text-sm last:pb-0">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex min-w-0 flex-1 items-center gap-2 font-medium">
                    <input type="checkbox" checked={on} disabled={!on && !ready} onChange={() => save(p.id, { enabled: !on })} />
                    {p.name}
                  </label>
                  {on && p.id !== "github" && (
                    <select
                      aria-label={`Who can use ${p.name}`}
                      className="rounded-lg border border-tm-line bg-tm-card px-2 py-1.5 text-sm"
                      value={s?.who_can_connect}
                      onChange={(e) => save(p.id, { who_can_connect: e.target.value as Setting["who_can_connect"] })}
                    >
                      <option value="members">Everyone except guests</option>
                      <option value="admins">Admins only</option>
                    </select>
                  )}
                </div>
                <p className="text-xs text-zinc-500">{p.hint}</p>
                {ready === false && <p className="text-xs text-zinc-400">Not set up on this server yet.</p>}
                {p.id === "google_calendar" && accounts.length > 0 && (
                  <ul className="divide-y divide-tm-line rounded-xl bg-tm-surface px-3">
                    {accounts.map((a) => (
                      <li key={a.id} className="flex items-center gap-2 py-2">
                        <span className="min-w-0 flex-1 truncate">
                          {displayName(profiles[a.user_id])} <span className="text-zinc-500">{a.email}</span>
                          {a.status === "error" && <span className="font-semibold text-amber-700"> · needs to connect again</span>}
                        </span>
                        <button className="text-xs font-medium text-red-600 hover:underline" onClick={async () => (await disconnect(a, displayName(profiles[a.user_id]))) && load()}>
                          Disconnect
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {p.id === "github" && on && ready && (
                  <>
                    {repos.length > 0 && (
                      <ul className="max-h-80 divide-y divide-tm-line overflow-y-auto rounded-xl bg-tm-surface px-3">
                        {repos.map((r) => (
                          <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                            <label className="flex min-w-0 flex-1 items-center gap-2">
                              <input type="checkbox" checked={r.enabled} onChange={() => saveRepo(r, { enabled: !r.enabled })} />
                              <span className="truncate">{r.full_name}</span>
                            </label>
                            {r.enabled && (
                              <select aria-label={`Channel for ${r.full_name}`} className="max-w-48 rounded-lg border border-tm-line bg-tm-card px-2 py-1 text-xs" value={r.channel_id ?? ""} onChange={(e) => saveRepo(r, { channel_id: e.target.value || null })}>
                                <option value="">Don&apos;t post to a channel</option>
                                {r.channel_id && !mine.some((c) => c.id === r.channel_id) && <option value={r.channel_id}>{channels[r.channel_id] ? `#${channels[r.channel_id].name}` : "A channel you're not in"}</option>}
                                {mine.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    #{c.name}
                                  </option>
                                ))}
                              </select>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="flex flex-wrap items-center gap-3">
                      <button className={`${btnGhost} !px-3 !py-1.5 text-xs`} onClick={() => connect("github")}>
                        {repos.length ? "Update repository list" : "Choose repositories"}
                      </button>
                      {status?.github_install && (
                        <a href={status.github_install} target="_blank" rel="noreferrer" className="text-xs font-medium text-tm-blue hover:underline">
                          Install the app on GitHub
                        </a>
                      )}
                      <span className="text-xs text-zinc-400">Install it on a repository first. You can add ones you administer.</span>
                    </div>
                  </>
                )}
              </div>
            );
          })}
      </div>
    </section>
  );
}

// Meetings > Google Calendar ----------------------------------------------------------------------------------------

type GoogleEvent = { id: string; title: string; start: string; end: string | null; all_day: boolean; url: string | null; call: string | null };

export function CalendarPanel() {
  const { me, company } = useChat();
  const settings = useSettings();
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [events, setEvents] = useState<GoogleEvent[] | null>(null);
  const [error, setError] = useState("");
  const companyId = company?.id;
  const on = !!settings?.find((s) => s.provider === "google_calendar")?.enabled;

  const load = useCallback(async () => {
    if (!on || !companyId) return;
    const { data, error } = await supabase.from("calendar_accounts").select("*").eq("company_id", companyId).eq("user_id", me.id).maybeSingle();
    if (error) return;
    setAccount(data as Account | null);
    if (!data || data.status !== "active") return;
    const res = await authed("/api/integrations/calendar/events").catch(() => null);
    const out = await res?.json().catch(() => null);
    if (out?.error === "reconnect") return setAccount({ ...(data as Account), status: "error" });
    setError(out?.events ? "" : (out?.error ?? "Couldn't load your Google events."));
    if (out?.events) setEvents(out.events);
  }, [on, companyId, me.id]);
  useEffect(() => {
    // State is set after the async fetch resolves, not synchronously
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (!on || account === undefined) return null;
  if (!account) {
    if (!mayUse(settings, "google_calendar", isAdmin(me))) return null;
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-tm-line bg-tm-card p-4 text-sm">
        <Icon name="calendar" size={18} className="shrink-0 text-tm-blue" />
        <span className="min-w-48 flex-1">Copy your Workchime meetings to Google Calendar, and see your Google events here.</span>
        <button className={`${btnGhost} !py-1.5`} onClick={() => connect("calendar")}>
          Connect Google Calendar
        </button>
      </div>
    );
  }
  return (
    <section className="rounded-2xl border border-tm-line bg-tm-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name="calendar" size={18} className="shrink-0 text-tm-blue" />
        <h2 className="min-w-0 flex-1 truncate font-semibold">
          Google Calendar <span className="font-normal text-zinc-500">{account.email}</span>
        </h2>
        {account.status === "error" && (
          <button className={`${btn} !py-1.5`} onClick={() => connect("calendar")}>
            Connect again
          </button>
        )}
        <button
          className="text-xs font-medium text-zinc-500 hover:text-red-600 hover:underline"
          onClick={async () => {
            if (!(await disconnect(account))) return;
            setAccount(null);
            setEvents(null);
          }}
        >
          Disconnect
        </button>
      </div>
      {account.status === "error" && <p className="mt-2 text-amber-700">Google stopped accepting this connection, so meetings aren&apos;t copied. Connect again to continue.</p>}
      {error && account.status === "active" && <p className="mt-2 text-zinc-500">{error}</p>}
      {events && account.status === "active" && (
        <>
          <p className="mt-1 text-xs text-zinc-400">{events.length ? `${plural(events.length, "event")} in the next 14 days. Only you can see these.` : "No other events in the next 14 days."}</p>
          <ul className="mt-2 max-h-72 divide-y divide-tm-line overflow-y-auto">
            {events.map((e) => (
              <li key={e.id} className="flex items-center gap-3 py-2">
                <span className="w-32 shrink-0 text-xs text-zinc-500">{e.all_day ? `${calendarDate(e.start)}, all day` : `${dayLabel(e.start)} ${timeOf(e.start)}`}</span>
                <span className="min-w-0 flex-1 truncate">
                  {e.url ? (
                    <a href={e.url} target="_blank" rel="noreferrer" className="hover:text-tm-blue hover:underline">
                      {e.title}
                    </a>
                  ) : (
                    e.title
                  )}
                </span>
                {e.call && (
                  <a href={e.call} target="_blank" rel="noreferrer" className="text-xs font-medium text-tm-blue hover:underline">
                    Join
                  </a>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// Composer > Google Drive -------------------------------------------------------------------------------------------

export function useDrive() {
  const { me } = useChat();
  return mayUse(useSettings(), "google_drive", isAdmin(me)) && driveReady;
}

type Doc = { name: string; url: string };
type TokenClient = { requestAccessToken: () => void };
type PickerBuilder = Record<"addView" | "setOAuthToken" | "setDeveloperKey" | "setAppId" | "setCallback" | "enableFeature", (v: unknown) => PickerBuilder> & { build: () => { setVisible: (v: boolean) => void } };
type GoogleGlobals = {
  gapi: { load: (name: string, o: { callback: () => void; onerror: () => void }) => void };
  google: {
    accounts: { oauth2: { initTokenClient: (o: object) => TokenClient } };
    picker: {
      PickerBuilder: new () => PickerBuilder;
      DocsView: new () => { setIncludeFolders: (v: boolean) => { setMode: (m: unknown) => unknown } };
      DocsViewMode: { LIST: unknown };
      Feature: { MULTISELECT_ENABLED: unknown };
    };
  };
};

const scripts = new Map<string, Promise<void>>();
const loadScript = (src: string) => {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = Object.assign(document.createElement("script"), { src, async: true, onload: () => resolve(), onerror: () => reject(new Error("load")) });
      document.head.append(s);
    });
    // Offline now doesn't mean offline next time
    p.catch(() => scripts.delete(src));
    scripts.set(src, p);
  }
  return p;
};

// Google's scripts load only once someone opens the picker. Its access covers just the files picked in it, stays in this
// page for an hour at most, and is never sent to Workchime.
let token: { value: string; until: number } | null = null;
export async function pickFromDrive(): Promise<Doc[]> {
  if (inDesktopApp()) {
    showAlert("Open Workchime in your web browser to share from Google Drive, or paste a Drive link here.", "Use your browser");
    return [];
  }
  const w = window as unknown as GoogleGlobals;
  try {
    await Promise.all([loadScript("https://accounts.google.com/gsi/client"), loadScript("https://apis.google.com/js/api.js")]);
    await new Promise<void>((resolve, reject) => w.gapi.load("picker", { callback: resolve, onerror: () => reject(new Error("load")) }));
    if (!token || token.until < Date.now())
      token = await new Promise((resolve, reject) =>
        w.google.accounts.oauth2
          .initTokenClient({
            client_id: CLIENT_ID,
            scope: "https://www.googleapis.com/auth/drive.file",
            callback: (r: { access_token?: string; expires_in?: number | string }) => (r.access_token ? resolve({ value: r.access_token, until: Date.now() + (Number(r.expires_in) || 3600) * 1000 - 60_000 }) : reject(new Error("denied"))),
            error_callback: (e: { type?: string }) => reject(new Error(e.type === "popup_failed_to_open" ? "popup" : "denied")),
          })
          .requestAccessToken(),
      );
  } catch (e) {
    const why = (e as Error).message;
    if (why === "popup") showAlert("Your browser blocked Google's window. Allow pop-ups for this site and try again.", "Couldn't open Google Drive");
    else if (why !== "denied") showAlert("Google couldn't be reached. Check your connection or ad blocker and try again.", "Couldn't open Google Drive");
    return [];
  }
  return new Promise((resolve) => {
    const p = w.google.picker;
    const view = new p.DocsView().setIncludeFolders(true).setMode(p.DocsViewMode.LIST);
    new p.PickerBuilder()
      .addView(view)
      .setOAuthToken(token!.value)
      .setDeveloperKey(PICKER_KEY)
      // The Cloud project's number, which every client ID starts with
      .setAppId(CLIENT_ID!.split("-")[0])
      .enableFeature(p.Feature.MULTISELECT_ENABLED)
      .setCallback((r: { action: string; docs?: Doc[] }) => {
        if (r.action === "picked") resolve((r.docs ?? []).filter((d) => /^https:\/\/[^\s)]+$/.test(d.url)));
        else if (r.action === "cancel") resolve([]);
      })
      .build()
      .setVisible(true);
  });
}

// A task's pull requests, issues and commits ------------------------------------------------------------------------

const STATE: Record<TaskLink["state"], [string, string] | null> = {
  "": null,
  open: ["Open", "bg-green-50 text-green-700"],
  draft: ["Draft", "bg-zinc-100 text-zinc-600"],
  merged: ["Merged", "bg-tm-blue-light text-tm-blue"],
  closed: ["Closed", "bg-red-50 text-red-700"],
};
const KIND = { pull_request: "Pull request", issue: "Issue", commit: "Commit" };

export function TaskLinks({ links }: { links: TaskLink[] }) {
  if (!links.length) return null;
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold">Development</h3>
      <ul className="max-h-56 divide-y divide-tm-line overflow-y-auto text-sm">
        {links.map((l) => {
          const state = STATE[l.state];
          return (
            <li key={l.id} className="flex items-center gap-2 py-1.5">
              <a href={l.url} target="_blank" rel="noreferrer" title={`${KIND[l.kind]} in ${l.repo}${l.author && ` by ${l.author}`}`} className="min-w-0 flex-1 truncate hover:text-tm-blue hover:underline">
                <span className="sr-only">{KIND[l.kind]} </span>
                <span className="font-mono text-xs text-zinc-500">{l.ref}</span> {l.title}
              </a>
              {state && <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-semibold ${state[1]}`}>{state[0]}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
