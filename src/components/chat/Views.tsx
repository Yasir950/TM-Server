"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { supabase, displayName, activeStatus, friendlyError, type Message, type Reminder } from "@/lib/supabase";
import { dayLabel, fullDate, plainText, plural, timeOf } from "@/lib/format";
import { Avatar, CardSkeleton, EmojiPopover, Modal, btn, btnGhost, input, useDialogFocus } from "../ui";
import { UpgradeNote } from "./Upgrade";
import { useChat } from "./store";
import { toggleSaved, useSavedIds } from "./useMessages";
import { ChannelIcon, Icon, type IconName } from "../icons";
import { Locked } from "./Locked";
import { ScheduledList } from "./Schedule";

// Phones show one pane at a time; this returns from a conversation or view to the sidebar list
export function MobileBack({ onClick }: { onClick?: () => void }) {
  const { exitToList } = useChat();
  return (
    <button onClick={onClick ?? exitToList} className="tm-hit -ml-1 shrink-0 rounded-lg p-1 text-zinc-600 transition hover:bg-tm-surface md:hidden" aria-label="Back">
      <Icon name="chevronLeft" size={24} />
    </button>
  );
}

// nav: a bar that stays under the header while the page scrolls; page: which of its pages is open, each starting at the top
export function ViewShell({ icon, title, subtitle, action, nav, page, children }: { icon: IconName; title: string; subtitle?: string; action?: React.ReactNode; nav?: React.ReactNode; page?: string; children: React.ReactNode }) {
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-tm-line px-3 md:px-6">
        <MobileBack />
        <Icon name={icon} size={20} className="text-zinc-500" />
        <span className="truncate text-lg font-semibold">{title}</span>
        {subtitle && <span className="hidden truncate text-sm text-zinc-400 sm:inline">{subtitle}</span>}
        {action && <span className="ml-auto shrink-0">{action}</span>}
      </header>
      {nav}
      <div key={page} className={`tm-fade flex-1 space-y-2 overflow-y-auto p-3 md:p-6 ${nav ? "bg-tm-page" : ""}`}>{children}</div>
    </>
  );
}

export const EmptyState = ({ icon, text }: { icon: IconName; text: string }) => (
  <div className="flex flex-col items-center gap-3 py-20 text-center text-sm text-zinc-400">
    <Icon name={icon} size={36} className="text-zinc-300" />
    {text}
  </div>
);

// "3:04 PM" today, "Dec 21" this year, "Dec 21, 2025" before
const shortDate = (iso: string) => {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return timeOf(iso);
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
};

function ResultCard({ m, extra }: { m: Message; extra?: React.ReactNode }) {
  const { blocked, profiles, channels, channelTitle, setActive, setThread } = useChat();
  const ch = channels[m.channel_id];
  // Search results also come from public channels this person isn't in, which the store doesn't hold
  const joined = (m as Message & { channels?: { name: string | null } }).channels;
  const open = () => {
    setActive(m.channel_id, m.parent_id && !m.also_in_channel ? null : m.id);
    if (m.parent_id) setThread({ id: m.parent_id, channelId: m.channel_id });
  };
  return (
    <button onClick={open} className="tm-fade-up flex w-full gap-3 rounded-2xl border border-tm-line bg-tm-card p-4 text-left transition hover:-translate-y-px hover:border-tm-blue/30">
      <Avatar profile={profiles[m.user_id]} size={34} />
      <div className="min-w-0 flex-1">
        {/* Name, conversation and time each keep their own room: on a phone the one long "#channel · Monday,
            December 21 3:04 PM" line cut the time off. Phones get a short date; the full one is in the tooltip. */}
        <div className="flex min-w-0 items-baseline gap-2 text-sm">
          <span className="max-w-[60%] shrink-0 truncate font-semibold">{m.bot_name ?? displayName(profiles[m.user_id])}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-zinc-400">
            {ch ? (ch.kind === "dm" ? channelTitle(ch) : `#${ch.name}`) : joined?.name ? `#${joined.name}` : "channel"}
          </span>
          <span className="shrink-0 text-xs whitespace-nowrap text-zinc-400" title={fullDate(m.created_at)}>
            <span className="sm:hidden">{shortDate(m.created_at)}</span>
            <span className="hidden sm:inline">
              {dayLabel(m.created_at)} {timeOf(m.created_at)}
            </span>
          </span>
        </div>
        <div className="mt-0.5 line-clamp-3 text-[15px] text-zinc-700">{m.deleted_at ? <i className="text-zinc-400">Deleted</i> : blocked.has(m.user_id) && !m.bot_name ? <i className="text-zinc-400">Message from someone you blocked</i> : m.body || "Attachment"}</div>
        {extra}
      </div>
    </button>
  );
}

export function ThreadsView() {
  const { me, setThread, threadUnread } = useChat();
  const [threads, setThreads] = useState<Message[] | null>(null);
  // Refetch when a followed thread gets a new reply so counts and order stay current
  const unreadKey = Object.entries(threadUnread).map(([id, t]) => `${id}:${t.unread}`).join();
  useEffect(() => {
    // Only the current workspace, as in Search
    supabase
      .rpc("my_threads")
      .select("*, channels!inner(company_id, name)")
      .eq("channels.company_id", me.current_company_id ?? "00000000-0000-0000-0000-000000000000")
      .then(({ data }) => setThreads((data as unknown as Message[]) ?? []));
  }, [unreadKey, me.current_company_id]);
  return (
    <ViewShell icon="messages" title="Threads" subtitle="Conversations you started, joined or were mentioned in">
      {!threads && <CardSkeleton />}
      {threads?.length === 0 &&<EmptyState icon="messages" text="No threads yet. Reply to a message to start one." />}
      {threads?.map((m) => (
        <div key={m.id} onClickCapture={(e) => { e.stopPropagation(); setThread({ id: m.id, channelId: m.channel_id }); }}>
          <ResultCard
            m={m}
            extra={
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium text-tm-blue">
                <span className="whitespace-nowrap">{m.reply_count} {m.reply_count === 1 ? "reply" : "replies"}</span>
                {!!threadUnread[m.id] && (
                  <span className="rounded-full bg-tm-green px-1.5 py-px text-[11px] font-bold text-white">{threadUnread[m.id].unread} new</span>
                )}
                {m.last_reply_at && <span className="font-normal text-zinc-400 sm:ml-2">Last reply {dayLabel(m.last_reply_at)} {timeOf(m.last_reply_at)}</span>}
              </div>
            }
          />
        </div>
      ))}
    </ViewShell>
  );
}

export function SavedView() {
  const { me } = useChat();
  const savedIds = useSavedIds();
  // message is null when it can no longer be read (left a private channel, past the plan's history window)
  const [items, setItems] = useState<{ message_id: string; message: Message | null }[] | null>(null);
  useEffect(() => {
    supabase
      .from("saved_items")
      .select("message_id, created_at, messages(*, channels(company_id, name))")
      .order("created_at", { ascending: false })
      .then(({ data }) =>
        setItems(
          ((data ?? []) as unknown as { message_id: string; messages: (Message & { channels: { company_id: string | null } | null }) | null }[])
            // Only the current workspace. One that can't be read has no workspace to go by, so it stays, to be removed
            .filter((r) => !r.messages || r.messages.channels?.company_id === me.current_company_id)
            .map((r) => ({ message_id: r.message_id, message: r.messages })),
        ),
      );
  }, [me.current_company_id]);
  const shown = items?.filter((r) => savedIds?.has(r.message_id) ?? true);
  return (
    <ViewShell icon="bookmark" title="Saved" subtitle="Messages you saved for later">
      {!shown && <CardSkeleton />}
      {shown?.length === 0 && <EmptyState icon="bookmark" text="Nothing saved yet. Hover a message and click the bookmark to keep it here." />}
      {shown?.map(({ message_id, message: m }) =>
        // A deleted message has no row to open (the timeline drops it unless it has replies), and its bookmark
        // button went with it, so it shows a placeholder here with its own Remove
        m && (!m.deleted_at || m.reply_count > 0) ? (
          <ResultCard key={message_id} m={m} />
        ) : (
          <div key={message_id} className="tm-fade-up flex items-center gap-3 rounded-2xl border border-tm-line bg-tm-card p-4">
            <Icon name="bookmark" size={20} className="text-zinc-300" />
            <i className="min-w-0 flex-1 text-[15px] text-zinc-400">{m ? "This message was deleted." : "This message is no longer available."}</i>
            <button onClick={() => toggleSaved(message_id)} className={btnGhost}>
              Remove
            </button>
          </div>
        ),
      )}
    </ViewShell>
  );
}

// Prefix match on every word ("check" finds "checklist"), all words required. Plain websearch only matched whole
// words, so new messages worded slightly differently from the search never showed. As in websearch syntax,
// "quoted words" must appear together in that order and -word leaves out messages containing that word.
// Text splits on anything but letters and digits, as Postgres' parser does ("re-test" -> re, test), so nothing typed
// can break the tsquery syntax.
const words = (s: string) => s.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
const searchQuery = (text: string) => {
  const parts: string[] = [];
  for (const [, phrase, token] of text.matchAll(/"([^"]*)"?|(\S+)/g)) {
    if (phrase !== undefined) {
      const w = words(phrase);
      if (w.length) parts.push(w.length === 1 ? `${w[0]}:*` : `(${w.join(" <-> ")})`);
    } else if (token.length > 1 && token.startsWith("-")) parts.push(...words(token).map((w) => `!${w}`));
    else parts.push(...words(token).map((w) => `${w}:*`));
  }
  return parts.join(" & ");
};
// Midnight starting a YYYY-MM-DD day (plus `add` days) in the user's own time zone, as an instant. A bare date
// compared with created_at meant midnight UTC, so on:/before:/after: were off by the user's UTC offset.
const dayStart = (d: string, add = 0) => {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day + add).toISOString();
};

export function SearchView() {
  const { me, query, searchRun, profiles, setView, plan, company } = useChat();
  const [now] = useState(() => Date.now());
  const [results, setResults] = useState<Message[] | null>(null);
  // Edits and deletes re-index a message, but the results were fetched once: an edited result kept its old text, a
  // deleted one stayed, and a message edited to match never appeared. An update to a result, or one whose new text
  // has a searched word, runs the search again (batched, so a burst of edits is one query).
  const [refresh, setRefresh] = useState(0);
  const shownIds = useRef(new Set<string>());
  useEffect(() => {
    shownIds.current = new Set(results?.map((m) => m.id));
  }, [results]);
  useEffect(() => {
    const terms = words(query.replace(/\b(from|in|before|after|on|has|is|type):\S*/gi, " ")).map((w) => w.toLowerCase());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = supabase
      .channel(`search:${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages" }, ({ new: m }) => {
        const msg = m as Message;
        const text = plainText(msg.body ?? "").toLowerCase();
        if (!shownIds.current.has(msg.id) && !terms.some((t) => text.includes(t))) return;
        clearTimeout(timer);
        timer = setTimeout(() => setRefresh((n) => n + 1), 800);
      })
      .subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(sub);
    };
  }, [query]);
  const toggle = (f: string) => {
    const has = query.split(/\s+/).includes(f);
    setView("search", has ? query.split(/\s+/).filter((w) => w !== f).join(" ") : `${query} ${f}`.trim());
  };

  useEffect(() => {
    let live = true;
    (async () => {
      let text = query;
      // Only the current workspace: RLS also lets through public channels of the person's other companies.
      // Public channels here that they aren't in are included (they open as a preview with a Join button).
      let q = supabase
        .from("messages")
        .select("*, channels!inner(company_id, name)")
        .eq("channels.company_id", me.current_company_id ?? "00000000-0000-0000-0000-000000000000")
        .is("deleted_at", null);
      const take = (re: RegExp) => {
        const m = text.match(re);
        if (m) text = text.replace(m[0], " ");
        return m?.[1];
      };
      const from = take(/\bfrom:@?([\w.-]+)/i);
      if (from) {
        const p = Object.values(profiles).find((x) => x.username.toLowerCase() === from.toLowerCase());
        q = q.eq("user_id", p?.id ?? "00000000-0000-0000-0000-000000000000");
      }
      const inCh = take(/\bin:#?([\w-]+)/i);
      // Any channel of the workspace the person can read, not only those in their sidebar (names are stored lowercase)
      if (inCh) q = q.eq("channels.name", inCh.toLowerCase());
      const before = take(/\bbefore:(\d{4}-\d{2}-\d{2})\b/i);
      if (before) q = q.lt("created_at", dayStart(before));
      const after = take(/\bafter:(\d{4}-\d{2}-\d{2})\b/i);
      if (after) q = q.gte("created_at", dayStart(after, 1));
      const on = take(/\bon:(\d{4}-\d{2}-\d{2})\b/i);
      if (on) q = q.gte("created_at", dayStart(on)).lt("created_at", dayStart(on, 1));
      if (take(/\bhas:file\b()/i) !== undefined) q = q.neq("attachments", "[]");
      // Kinds of file; "type:pdf" and other endings match the file's name
      const type = take(/\btype:([\w.+-]+)/i)?.toLowerCase();
      if (type) q = q.ilike("file_names", ["image", "video", "audio"].includes(type) ? `%|${type}/%` : `%.${type}|%`);
      if (take(/\bhas:link\b()/i) !== undefined) q = q.ilike("body", "%http%");
      if (take(/\bhas:pin\b()/i) !== undefined) q = q.not("pinned_at", "is", null);
      if (take(/\bis:thread\b()/i) !== undefined) q = q.not("parent_id", "is", null);
      const tsquery = searchQuery(text);
      if (tsquery) q = q.textSearch("fts", tsquery, { config: "simple" });
      const { data } = await q.order("created_at", { ascending: false }).limit(50);
      if (live) setResults((data as unknown as Message[]) ?? []);
    })();
    return () => {
      live = false;
    };
    // searchRun: searching the same words again (say, after new messages arrived) runs the search again
  }, [query, searchRun, refresh, profiles, me.current_company_id]);

  // The search asked for more than Free shows: a date before the window, or nothing found in a workspace older than it
  const cutoff = plan?.history_days ? now - plan.history_days * 86400_000 : null;
  const asked = query.match(/\b(?:before|on|after):(\d{4}-\d{2}-\d{2})\b/i)?.[1];
  const beyond = !!cutoff && ((!!asked && Date.parse(asked) < cutoff) || (results?.length === 0 && !!company && Date.parse(company.created_at) < cutoff));

  return (
    <ViewShell icon="search" title={`Results for “${query}”`} subtitle={results ? (results.length === 50 ? "50+ messages" : plural(results.length, "message")) : undefined}>
      <div className="flex flex-wrap gap-1.5 pb-2">
        {["has:link", "has:file", "type:image", "type:video", "type:pdf", "has:pin", "is:thread"].map((f) => (
          <button
            key={f}
            onClick={() => toggle(f)}
            className={`rounded-full border px-3 py-1 font-mono text-xs transition ${query.split(/\s+/).includes(f) ? "border-tm-blue bg-tm-blue-light text-tm-blue-dark" : "border-tm-line text-zinc-500 hover:bg-tm-surface"}`}
          >
            {f}
          </button>
        ))}
        <span className="self-center text-xs text-zinc-400">also: from:@name in:#channel before:/after:/on:YYYY-MM-DD &quot;exact phrase&quot; -exclude</span>
      </div>
      {!results && <CardSkeleton />}
      {results?.length === 0 &&<EmptyState icon="search" text="No messages matched. Try fewer words, or modifiers like from:@name, in:#channel, has:link." />}
      {results && beyond && <UpgradeNote cap="history" />}
      {results?.map((m) => <ResultCard key={m.id} m={m} />)}
      {results && !beyond && !!plan?.history_days && (
        <p className="pt-2 text-center text-xs text-zinc-500">Search covers the last {plan.history_days} days on the {plan.name} plan. Older messages are kept and come back with Pro.</p>
      )}
    </ViewShell>
  );
}

// Snooze and "Remind me" choices. Tomorrow and next week land at 9:00, as /remind me tomorrow does.
const atNine = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(9, 0, 0, 0);
  return d;
};
const REMIND_IN: [string, () => Date][] = [
  ["In 20 minutes", () => new Date(Date.now() + 20 * 60_000)],
  ["In 1 hour", () => new Date(Date.now() + 3600_000)],
  ["In 3 hours", () => new Date(Date.now() + 3 * 3600_000)],
  ["Tomorrow at 9:00", () => atNine(1)],
  ["Next week", () => atNine(((8 - new Date().getDay()) % 7) || 7)],
];

// "Today at 3:04 PM", "Tomorrow at 9:00 AM", "Monday, December 28 at 9:00 AM" (with the year when it isn't this one)
function reminderTime(iso: string) {
  const d = new Date(iso);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return `${d.toDateString() === tomorrow.toDateString() ? "Tomorrow" : dayLabel(iso)} at ${timeOf(iso)}`;
}

// A datetime-local value for an instant, in the user's own time zone
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function RemindersView() {
  const { plan } = useChat();
  const [items, setItems] = useState<Reminder[] | null>(null);
  const [error, setError] = useState("");
  const load = () =>
    supabase
      .from("reminders")
      .select("*")
      .order("remind_at")
      .then(({ data }) => setItems((data as Reminder[]) ?? []));
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, []);
  // Changes show at once and are read back afterwards, which also puts a snoozed reminder in its new place
  const change = async (id: string, patch: Partial<Reminder> | null) => {
    setError("");
    setItems((r) => (patch ? r?.map((x) => (x.id === id ? { ...x, ...patch } : x)) : r?.filter((x) => x.id !== id)) ?? null);
    const { error } = patch ? await supabase.from("reminders").update(patch).eq("id", id) : await supabase.from("reminders").delete().eq("id", id);
    if (error) setError(friendlyError(error));
    load();
  };
  // A snoozed reminder, or a past one set again, is upcoming again and fires at its new time
  const snooze = (id: string, at: Date) => change(id, { remind_at: at.toISOString(), done_at: null });
  const upcoming = items?.filter((r) => !r.done_at) ?? [];
  const done = items?.filter((r) => r.done_at).reverse() ?? [];
  const row = (r: Reminder) => (
    <div key={r.id} className="tm-fade-up flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-tm-line bg-tm-card p-4">
      <Icon name={r.done_at ? "checkCircle" : "clock"} size={20} className={r.done_at ? "text-tm-green" : "text-zinc-400"} />
      <div className="min-w-0 flex-1">
        {/* Typed with /remind, so it can hold mrkdwn: shown as the plain words, not the asterisks */}
        <div className={`truncate text-[15px] ${r.done_at ? "text-zinc-400 line-through" : ""}`} title={r.text}>
          {plainText(r.text)}
        </div>
        <div className="text-xs text-zinc-400" title={fullDate(r.remind_at)}>
          {reminderTime(r.remind_at)}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {!r.done_at && (
          <button onClick={() => change(r.id, { done_at: new Date().toISOString() })} className={btnGhost}>
            Complete
          </button>
        )}
        <select
          aria-label={r.done_at ? `Remind me again about ${plainText(r.text)}` : `Snooze ${plainText(r.text)}`}
          value=""
          onChange={(e) => e.target.value && snooze(r.id, REMIND_IN[+e.target.value][1]())}
          className={`${btnGhost} cursor-pointer appearance-none`}
        >
          <option value="">{r.done_at ? "Remind again…" : "Snooze…"}</option>
          {REMIND_IN.map(([label], i) => (
            <option key={label} value={i}>
              {label}
            </option>
          ))}
        </select>
        <button onClick={() => change(r.id, null)} className={btnGhost}>
          Delete
        </button>
      </div>
    </div>
  );
  return (
    <ViewShell icon="clock" title="Reminders" subtitle="Or type /remind me in 20m <text> in any conversation">
      {/* Ones set on Pro can still be completed or deleted; new ones and snoozing need Pro */}
      {plan && !plan.reminders ? <Locked title="Reminders">Set reminders for yourself, or type /remind me in 20m in any conversation.</Locked> : <NewReminder onAdded={load} />}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <ScheduledList />
      {!items && <CardSkeleton count={3} />}
      {items?.length === 0 && <EmptyState icon="clock" text="No reminders. Add one above, or type /remind me tomorrow Review the report in any conversation." />}
      {upcoming.map(row)}
      {done.length > 0 && <div className="pt-4 text-xs font-semibold tracking-wide text-zinc-400 uppercase">Completed</div>}
      {done.map(row)}
    </ViewShell>
  );
}

function NewReminder({ onAdded }: { onAdded: () => void }) {
  const [text, setText] = useState("");
  // An index into REMIND_IN, or "custom" for the date and time field
  const [when, setWhen] = useState("1");
  const [custom, setCustom] = useState(() => localInput(atNine(1)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    const at = when === "custom" ? new Date(custom) : REMIND_IN[+when][1]();
    if (Number.isNaN(at.getTime()) || at <= new Date()) return setError("Pick a time in the future.");
    setBusy(true);
    setError("");
    const { error } = await supabase.from("reminders").insert({ text: body, remind_at: at.toISOString() });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    setText("");
    onAdded();
  }
  return (
    <form onSubmit={add} className="flex flex-wrap items-center gap-2 pb-2">
      <input className={`${input} min-w-48 flex-1 basis-60`} placeholder="Remind me to…" aria-label="Reminder" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} />
      <select className={`${input} w-auto`} aria-label="When" value={when} onChange={(e) => setWhen(e.target.value)}>
        {REMIND_IN.map(([label], i) => (
          <option key={label} value={i}>
            {label}
          </option>
        ))}
        <option value="custom">Pick a date and time…</option>
      </select>
      {when === "custom" && (
        <input type="datetime-local" className={`${input} w-auto`} aria-label="Date and time" value={custom} min={localInput(new Date())} onChange={(e) => setCustom(e.target.value)} />
      )}
      <button className={btn} disabled={!text.trim() || busy}>
        Add reminder
      </button>
      {error && <p className="w-full text-sm text-red-600">{error}</p>}
    </form>
  );
}

export function QuickSwitcher({ onClose }: { onClose: () => void }) {
  const { me, channels, memberships, profiles, channelTitle, setActive, reload, unread } = useChat();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  // Focus stays inside while open and goes back to whatever had it before (read before the autoFocus input takes it)
  const box = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  useDialogFocus(box, opener);

  type Option = { key: string; label: string; icon: React.ReactNode; hint?: string; go: () => void };
  const options = useMemo<Option[]>(() => {
    const term = q.toLowerCase();
    const news = (id: string) => (memberships[id]?.muted ? (unread[id]?.mentions ?? 0) : (unread[id]?.unread ?? 0));
    const convs: Option[] = Object.values(channels)
      .filter((c) => memberships[c.id] && !c.archived && channelTitle(c).toLowerCase().includes(term))
      // Muted conversations count only their mentions, as in the sidebar: their plain unread don't rank or show here
      .sort((a, b) => news(b.id) - news(a.id))
      .map((c) => ({
        key: c.id,
        label: channelTitle(c),
        icon: <ChannelIcon kind={c.kind} size={15} />,
        hint: memberships[c.id].muted
          ? unread[c.id]?.mentions
            ? `${unread[c.id].mentions} ${unread[c.id].mentions === 1 ? "mention" : "mentions"} · muted`
            : "Muted"
          : unread[c.id]?.unread
            ? `${unread[c.id].unread} unread`
            : undefined,
        go: () => setActive(c.id),
      }));
    const people: Option[] = term
      ? Object.values(profiles)
          .filter((p) => p.id !== me.id && (displayName(p) + " " + p.username).toLowerCase().includes(term))
          .map((p) => ({
            key: p.id,
            label: displayName(p),
            icon: <Avatar profile={p} size={20} />,
            hint: `@${p.username}`,
            go: async () => {
              const { data } = await supabase.rpc("get_or_create_dm", { p_user_ids: [p.id] });
              await reload();
              setActive(data);
            },
          }))
      : [];
    return [...convs, ...people].slice(0, 12);
  }, [q, channels, memberships, profiles, channelTitle, unread, me.id, setActive, reload]);

  const choose = (o?: Option) => {
    if (!o) return;
    o.go();
    onClose();
  };

  return (
    <div className="tm-fade fixed inset-0 z-50 flex items-start justify-center bg-slate-900/25 p-4 pt-[14vh] backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label="Jump to a conversation"
        tabIndex={-1}
        className="tm-pop tm-float w-full max-w-xl overflow-hidden rounded-2xl bg-tm-card focus:outline-none"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Esc closes from anywhere in the dialog, not only the search field
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <input
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => (s + (e.key === "ArrowDown" ? 1 : options.length - 1)) % Math.max(options.length, 1));
            }
            if (e.key === "Enter") choose(options[sel]);
          }}
          placeholder="Jump to a channel, conversation or person…"
          className="w-full border-b border-tm-line px-5 py-4 text-base outline-none"
        />
        <ul className="max-h-80 overflow-y-auto p-2">
          {options.map((o, i) => (
            <li key={o.key}>
              <button
                onMouseEnter={() => setSel(i)}
                onClick={() => choose(o)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${i === sel ? "bg-tm-blue-light text-tm-blue-dark" : ""}`}
              >
                <span className="flex w-5 justify-center text-zinc-400">{o.icon}</span>
                <span className="flex-1 truncate">{o.label}</span>
                {o.hint && <span className="text-xs text-zinc-400">{o.hint}</span>}
              </button>
            </li>
          ))}
          {options.length === 0 && <li className="py-8 text-center text-sm text-zinc-400">No matches</li>}
        </ul>
      </div>
    </div>
  );
}

// Each preset's "Clear after" is one of the CLEAR_AFTER choices below (-1 is "Today"), and its hint shows that
// choice's own label, so the list and the dropdown it fills in always agree. "Out sick" and "Working remotely" end
// with the day, as in Slack; a fixed 24 or 8 hours ran into the next day.
const PRESETS: [string, string, number | null][] = [
  ["📅", "In a meeting", 1],
  ["🚌", "Commuting", 0.5],
  ["🤒", "Out sick", -1],
  ["🌴", "Vacationing", null],
  ["🏠", "Working remotely", -1],
];

const CLEAR_AFTER: [string, number | null][] = [
  ["Don't clear", null],
  ["30 minutes", 0.5],
  ["1 hour", 1],
  ["4 hours", 4],
  ["8 hours", 8],
  ["24 hours", 24],
  ["Today", -1],
];
// "Clear after" value that keeps the expiry the status already has
const KEEP_EXPIRY = -2;

export function StatusModal({ onClose }: { onClose: () => void }) {
  const { me } = useChat();
  const current = activeStatus(me);
  const [emoji, setEmoji] = useState(current?.emoji ?? "");
  const [text, setText] = useState(current?.text ?? "");
  // An expiring status opens with its own expiry selected, so saving (say, a new emoji) doesn't make it permanent
  const savedExpiry = current && me.status_expires_at ? me.status_expires_at : null;
  const [clear, setClear] = useState<number | null>(savedExpiry ? KEEP_EXPIRY : null);
  const [picker, setPicker] = useState(false);
  const pickerBtn = useRef<HTMLButtonElement>(null);

  async function save(e?: React.FormEvent, reset = false) {
    e?.preventDefault();
    let expires: string | null = null;
    if (clear === KEEP_EXPIRY) expires = savedExpiry;
    else if (clear === -1) {
      const d = new Date();
      d.setHours(23, 59, 59, 999);
      expires = d.toISOString();
    } else if (clear) expires = new Date(Date.now() + clear * 3600_000).toISOString();
    await supabase
      .from("profiles")
      .update(reset ? { status_emoji: "", status_text: "", status_expires_at: null } : { status_emoji: emoji, status_text: text.trim(), status_expires_at: expires })
      .eq("id", me.id);
    onClose();
  }

  return (
    <Modal title="Set a status" onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        <div className="relative flex gap-2">
          <button ref={pickerBtn} type="button" onClick={() => setPicker(!picker)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-tm-line bg-tm-surface text-xl transition hover:bg-tm-card">
            {emoji || <Icon name="smile" size={20} className="text-zinc-400" />}
          </button>
          {picker && <EmojiPopover plain className="top-12 left-0" toggle={pickerBtn} onClose={() => setPicker(false)} onPick={(e) => { setEmoji(e); setPicker(false); }} />}
          <input className={input} placeholder="What's your status?" value={text} maxLength={100} onChange={(e) => setText(e.target.value)} autoFocus />
        </div>
        {!text && (
          <div className="space-y-0.5">
            {PRESETS.map(([e, t, h]) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setEmoji(e);
                  setText(t);
                  setClear(h);
                }}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition hover:bg-tm-surface"
              >
                <span className="text-lg">{e}</span> {t}
                <span className="ml-auto text-xs text-zinc-400">{CLEAR_AFTER.find(([, v]) => v === h)?.[0]}</span>
              </button>
            ))}
          </div>
        )}
        <label className="block text-sm font-medium">
          Clear after
          <select className={`${input} mt-1.5`} value={clear ?? ""} onChange={(e) => setClear(e.target.value === "" ? null : Number(e.target.value))}>
            {savedExpiry && (
              <option value={KEEP_EXPIRY}>
                {new Date(savedExpiry).toDateString() === new Date().toDateString()
                  ? `Keep: until ${new Date(savedExpiry).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                  : `Keep: until ${new Date(savedExpiry).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`}
              </option>
            )}
            {CLEAR_AFTER.map(([label, v]) => (
              <option key={label} value={v ?? ""}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex justify-end gap-2">
          {current && (
            <button type="button" className={btnGhost} onClick={() => save(undefined, true)}>
              Clear status
            </button>
          )}
          <button className={btn} disabled={!emoji && !text.trim()}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
