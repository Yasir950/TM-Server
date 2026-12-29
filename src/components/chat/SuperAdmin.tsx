"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { supabase, fmtBytes, friendlyError, type PlanId, type Profile, type Role } from "@/lib/supabase";
import { Avatar, Mark, askConfirm, askText, RowSkeleton, Skeleton, Tabs, btn, btnGhost, input } from "../ui";
import { plural } from "@/lib/format";
import { useChat } from "./store";
import { ViewShell } from "./Views";
import { CompanyLogo } from "./Company";
import { Reports } from "./Safety";
import { ChannelIcon, ForwardArrow, Icon, type IconName } from "../icons";
import { APP_NAME, RAIL } from "@/lib/brand";
import { signOut } from "@/lib/push";
import type { Review } from "@/lib/reviews";

// Rows of the platform_* RPCs in supabase/migrations/*_super_admin.sql
type Stats = {
  companies: number;
  companies_30d: number;
  users: number;
  users_30d: number;
  channels: number;
  messages: number;
  messages_7d: number;
  active_7d: number;
  daily_companies: { day: string; count: number }[];
};
type CompanyRow = {
  id: string;
  name: string;
  handle: string;
  logo_url: string | null;
  created_at: string;
  owner_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  members: number;
  channels: number;
  messages: number;
  messages_7d: number;
  last_activity: string | null;
  plan: PlanId;
  upgrade_requested_at: string | null;
  storage_bytes: number;
};
// public.contact_requests: the website's contact form and in-app upgrade requests
type Request = {
  id: string;
  kind: "sales" | "upgrade" | "general" | "support";
  priority: boolean;
  name: string;
  email: string;
  company: string;
  team_size: string;
  message: string;
  company_id: string | null;
  handled_at: string | null;
  created_at: string;
};
type ChannelRow = { id: string; name: string | null; kind: "public" | "private" | "dm"; archived: boolean; members: number; messages: number; last_activity: string | null; people: string | null };
type UserRow = {
  id: string;
  full_name: string;
  username: string;
  avatar_url: string | null;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  super_admin: boolean;
  companies: { id: string; name: string; role: Role; status: "active" | "deactivated" }[];
};

const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { dateStyle: "medium" }) : "–");
const num = (n: number | undefined) => (n ?? 0).toLocaleString();

type Section = "overview" | "companies" | "users" | "requests" | "reports" | "reviews" | "email";
const SECTIONS: [Section, IconName, string, string][] = [
  ["overview", "home", "Overview", "Platform activity at a glance"],
  ["companies", "folder", "Companies", "Every company on the platform"],
  ["users", "users", "Users", "Every account, its companies and access"],
  ["requests", "messages", "Requests", "Contact form and upgrade requests"],
  ["reports", "flag", "Reports", "Messages and people reported in every company"],
  ["reviews", "star", "Reviews", "Customer reviews shown on the website"],
  ["email", "send", "Email", "Emails to company owners"],
];

// `standalone` (the admin domain): its own app-style frame with a sidebar.
// Inside a company workspace (Sidebar > Super admin) the app's sidebar is already there, so sections are tabs.
export default function SuperAdminView({ onOpenWorkspace, standalone }: { onOpenWorkspace?: () => void; standalone?: boolean }) {
  const { me } = useChat();
  const [section, setSection] = useState<Section>(standalone ? "overview" : "companies");
  const [notice, setNotice] = useState("");

  const body =
    section === "overview" ? (
      <Overview notify={setNotice} full />
    ) : section === "companies" ? (
      <Companies notify={setNotice} onOpenWorkspace={onOpenWorkspace} />
    ) : section === "users" ? (
      <Users notify={setNotice} />
    ) : section === "requests" ? (
      <Requests notify={setNotice} />
    ) : section === "reports" ? (
      <Reports notify={setNotice} />
    ) : section === "reviews" ? (
      <Reviews notify={setNotice} />
    ) : (
      <EmailCampaigns notify={setNotice} />
    );
  const noticeBar = notice && (
    <div className="tm-fade-up flex items-center gap-2 rounded-xl border border-tm-blue/15 bg-tm-blue-light px-4 py-2.5 text-sm text-tm-blue-dark">
      <Icon name="checkCircle" size={16} className="shrink-0" />
      <span className="min-w-0 flex-1">{notice}</span>
      <button onClick={() => setNotice("")} className="shrink-0 text-tm-blue-dark/60 hover:text-tm-blue-dark" title="Dismiss">
        <Icon name="x" size={14} />
      </button>
    </div>
  );

  if (!standalone)
    return (
      <ViewShell
        icon="shield"
        title="Super admin"
        subtitle="Every company and user on the platform"
        action={<button className={btnGhost} onClick={signOut}>Sign out</button>}
      >
        {noticeBar}
        <Overview notify={setNotice} />
        <div className="pt-2">
          <Tabs tabs={SECTIONS.filter(([id]) => id !== "overview").map(([id, , label]) => [id, label])} value={section} onChange={setSection} />
        </div>
        {body}
      </ViewShell>
    );

  const [, icon, title, subtitle] = SECTIONS.find(([id]) => id === section)!;
  const tone = SECTION_TONE[section];
  return (
    <div className="flex h-full flex-col pt-[env(safe-area-inset-top)]" style={{ background: `linear-gradient(135deg, ${RAIL} 0%, #0d1f9e 60%, #0678f5 140%)` }}>
      <header className="flex h-14 shrink-0 items-center gap-3 px-3 md:px-5">
        <Mark size={28} className="rounded-[25%] shadow-lg shadow-black/20" />
        <span className="text-[17px] font-semibold tracking-tight text-white">{APP_NAME}</span>
        {/* Dark text on the amber badges is slate-950: amber-950 is remapped to near-white in dark mode, the amber fill isn't */}
        <span className="flex items-center gap-1 rounded-full bg-gradient-to-r from-amber-300 to-amber-500 px-2.5 py-0.5 text-[11px] font-bold tracking-wide text-slate-950 uppercase shadow-sm">
          <Icon name="shield" size={12} />
          Super admin
        </span>
        <span className="ml-auto flex items-center gap-2.5 rounded-full bg-white/10 py-1 pr-3 pl-1 text-sm text-white/90 ring-1 ring-white/15">
          <Avatar profile={me} size={26} />
          <span className="hidden sm:inline">{me.full_name || me.username}</span>
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col bg-tm-surface md:flex-row md:gap-3 md:rounded-tl-3xl md:p-3">
        <aside className="flex shrink-0 flex-col md:w-60">
          <div className="hidden px-3 pt-2 pb-2 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase md:block">Platform</div>
          {/* Phones: a scrolling strip of sections; desktop: a column with sign-out at the bottom */}
          <nav className="flex gap-1 overflow-x-auto px-2 py-2 md:flex-1 md:flex-col md:gap-1 md:overflow-visible md:px-0 md:py-0">
            {SECTIONS.map(([id, ic, label]) => {
              const t = SECTION_TONE[id];
              const on = section === id;
              return (
                <button
                  key={id}
                  onClick={() => setSection(id)}
                  className={`group flex shrink-0 items-center gap-3 rounded-xl px-2 py-1.5 text-left text-[15px] whitespace-nowrap transition md:w-full ${
                    on ? "bg-tm-card font-semibold text-zinc-900 shadow-sm ring-1 ring-tm-line" : "text-zinc-600 hover:bg-tm-card/70 hover:text-zinc-900"
                  }`}
                >
                  <span className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${on ? `${t.solid} text-white shadow-sm` : `${t.soft} ${t.text} group-hover:scale-105`}`}>
                    <Icon name={ic} size={15} />
                  </span>
                  {label}
                </button>
              );
            })}
          </nav>
          <button
            onClick={signOut}
            className="hidden items-center gap-3 rounded-xl px-2 py-1.5 text-left text-[15px] text-zinc-500 transition hover:bg-red-50 hover:text-red-600 md:flex"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-100">
              <Icon name="chevronLeft" size={15} />
            </span>
            Sign out
          </button>
        </aside>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-tm-card shadow-sm ring-1 ring-tm-line md:rounded-3xl">
          <header className="flex h-16 shrink-0 items-center gap-3 border-b border-tm-line px-3 md:px-6">
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tone.solid} text-white shadow-sm`}>
              <Icon name={icon} size={18} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-lg leading-tight font-semibold tracking-tight">{title}</span>
              <span className="hidden truncate text-xs text-zinc-400 sm:block">{subtitle}</span>
            </span>
            <button className={`${btnGhost} ml-auto md:hidden`} onClick={signOut}>
              Sign out
            </button>
          </header>
          <div key={section} className="tm-fade flex-1 space-y-4 overflow-y-auto bg-gradient-to-b from-tm-surface/60 to-tm-card p-3 md:p-6">
            {noticeBar}
            {body}
          </div>
        </main>
      </div>
    </div>
  );
}

// Accent colours per section and per stat card (full class names so Tailwind keeps them)
const TONES = {
  blue: { solid: "bg-tm-blue", soft: "bg-tm-blue-light", text: "text-tm-blue", bar: "from-tm-blue to-sky-400" },
  green: { solid: "bg-tm-green", soft: "bg-tm-green-light", text: "text-tm-green", bar: "from-tm-green to-emerald-300" },
  violet: { solid: "bg-violet-500", soft: "bg-violet-50", text: "text-violet-600", bar: "from-violet-500 to-fuchsia-400" },
  amber: { solid: "bg-amber-500", soft: "bg-amber-50", text: "text-amber-600", bar: "from-amber-500 to-orange-300" },
  rose: { solid: "bg-rose-500", soft: "bg-rose-50", text: "text-rose-600", bar: "from-rose-500 to-pink-300" },
  sky: { solid: "bg-sky-500", soft: "bg-sky-50", text: "text-sky-600", bar: "from-sky-500 to-cyan-300" },
};
const SECTION_TONE: Record<Section, (typeof TONES)[keyof typeof TONES]> = {
  overview: TONES.blue,
  companies: TONES.violet,
  users: TONES.green,
  requests: TONES.amber,
  reports: TONES.rose,
  reviews: TONES.rose,
  email: TONES.sky,
};
const PLAN_STYLE: Record<PlanId, string> = {
  free: "bg-zinc-100 text-zinc-700 ring-zinc-200",
  pro: "bg-tm-blue-light text-tm-blue-dark ring-tm-blue/20",
};

// Initials in a coloured circle, for rows that have a name but no profile
const Initials = ({ name, size = 36 }: { name: string; size?: number }) => {
  const colors = ["from-tm-blue to-sky-400", "from-violet-500 to-fuchsia-400", "from-tm-green to-emerald-300", "from-amber-500 to-orange-300", "from-rose-500 to-pink-300"];
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${colors[(name.charCodeAt(0) || 0) % colors.length]} font-semibold text-white`}
      style={{ width: size, height: size, fontSize: size * 0.38 }}
    >
      {letters}
    </span>
  );
};

// A small icon + number, used in list rows
const Metric = ({ icon, children, title, className = "" }: { icon: IconName; children: React.ReactNode; title?: string; className?: string }) => (
  <span title={title} className={`inline-flex items-center gap-1.5 rounded-lg bg-tm-surface px-2 py-1 text-xs text-zinc-600 tabular-nums ${className}`}>
    <Icon name={icon} size={12} className="text-zinc-400" />
    {children}
  </span>
);

// Platform totals and new companies per day (platform_stats)
function Overview({ notify, full }: { notify: (s: string) => void; full?: boolean }) {
  const { me } = useChat();
  const [stats, setStats] = useState<Stats | null>(null);
  const [companies, setCompanies] = useState<CompanyRow[] | null>(null);
  const [now] = useState(() => Date.now());
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    supabase.rpc("platform_stats").then(({ data, error }) => (error ? notify(error.message) : setStats(data as Stats)));
    if (full) supabase.rpc("platform_companies").then(({ data, error }) => (error ? notify(error.message) : setCompanies(data ?? [])));
  }, [notify, full]);

  // Last 30 days of new companies, including days with none
  const days = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(now - (29 - i) * 86400_000).toISOString().slice(0, 10);
    return { day: d, count: stats?.daily_companies.find((x) => x.day === d)?.count ?? 0 };
  });
  const peak = Math.max(1, ...days.map((d) => d.count));
  const total30 = days.reduce((s, d) => s + d.count, 0);
  const shownDay = hover !== null ? days[hover] : null;
  const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  const cards = [
    ["Registered companies", stats?.companies, `+${num(stats?.companies_30d)} in 30 days`, "folder", TONES.violet],
    ["Users", stats?.users, `+${num(stats?.users_30d)} in 30 days`, "users", TONES.green],
    ["Messages · 7 days", stats?.messages_7d, `${num(stats?.messages)} all time`, "messages", TONES.blue],
    ["Active users · 7 days", stats?.active_7d, `${num(stats?.channels)} channels`, "zap", TONES.amber],
  ] as const;

  const plans = (["free", "pro"] as const).map((p) => [p, companies?.filter((c) => c.plan === p).length ?? 0] as const);
  const planBar = { free: "bg-zinc-300", pro: "bg-tm-blue" } as const;
  const top = [...(companies ?? [])].sort((a, b) => b.messages_7d - a.messages_7d).slice(0, 5);
  const topPeak = Math.max(1, ...top.map((c) => c.messages_7d));
  const upgrades = companies?.filter((c) => c.upgrade_requested_at).length ?? 0;
  const hour = new Date(now).getHours();

  return (
    <>
      {full && (
        <section
          className="relative overflow-hidden rounded-3xl p-6 text-white shadow-sm md:p-7"
          style={{ background: `linear-gradient(120deg, ${RAIL} 0%, #1008d9 55%, #0678f5 100%)` }}
        >
          <div className="pointer-events-none absolute -top-16 -right-10 h-56 w-56 rounded-full bg-white/10 blur-2xl" />
          <div className="pointer-events-none absolute -bottom-20 left-1/3 h-48 w-48 rounded-full bg-tm-green/30 blur-3xl" />
          <div className="relative flex flex-wrap items-end gap-6">
            <div className="min-w-0 flex-1">
              <div className="text-sm text-white/70">{hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"},</div>
              <div className="mt-0.5 text-2xl font-semibold tracking-tight md:text-3xl">{(me.full_name || me.username).split(" ")[0]}</div>
              <div className="mt-2 text-sm text-white/80">
                {stats ? (
                  <>
                    <b className="font-semibold text-white">{num(stats.companies_30d)}</b> new companies and <b className="font-semibold text-white">{num(stats.users_30d)}</b> new users in the last 30 days.
                  </>
                ) : (
                  "Loading platform activity…"
                )}
              </div>
            </div>
            {upgrades > 0 && (
              <span className="flex items-center gap-2 rounded-full bg-amber-400/90 px-3 py-1.5 text-xs font-semibold text-slate-950 shadow">
                <Icon name="chevronsUp" size={14} />
                {upgrades} upgrade {upgrades === 1 ? "request" : "requests"} waiting
              </span>
            )}
          </div>
        </section>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, v, sub, ic, t]) => (
          <div key={label} className="group relative overflow-hidden rounded-2xl border border-tm-line bg-tm-card p-4 transition hover:-translate-y-0.5 hover:shadow-md">
            <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${t.bar}`} />
            <div className="flex items-start justify-between gap-2">
              <div className="text-xs font-medium text-zinc-500">{label}</div>
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${t.soft} ${t.text} transition group-hover:scale-110`}>
                <Icon name={ic} size={16} />
              </span>
            </div>
            {stats ? (
              <>
                <div className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">{num(v)}</div>
                <div className={`mt-0.5 text-xs font-medium ${sub.startsWith("+") ? "text-tm-green" : "text-zinc-400"}`}>{sub}</div>
              </>
            ) : (
              <>
                <Skeleton className="mt-2 h-8 w-20" />
                <Skeleton className="mt-2 h-3 w-24" />
              </>
            )}
          </div>
        ))}
      </div>

      <section className="rounded-2xl border border-tm-line bg-tm-card p-5">
        <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold text-zinc-800">New companies per day</h2>
          <span className="text-xs text-zinc-400">last 30 days</span>
          <span className="ml-auto text-sm tabular-nums">
            {shownDay ? (
              <>
                <b className="font-semibold">{shownDay.count}</b> <span className="text-zinc-500">on {fmtDay(shownDay.day)}</span>
              </>
            ) : (
              <>
                <b className="font-semibold">{num(total30)}</b> <span className="text-zinc-500">total</span>
              </>
            )}
          </span>
        </div>
        <div className="relative">
          {/* Gridlines at 0, 50% and 100% of the peak */}
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
            {[peak, Math.round(peak / 2), 0].map((v, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-5 text-right text-[10px] text-zinc-300 tabular-nums">{v}</span>
                <div className="flex-1 border-t border-dashed border-zinc-100" />
              </div>
            ))}
          </div>
          <div className="relative ml-7 flex h-36 items-end gap-1" onMouseLeave={() => setHover(null)}>
            {days.map((d, i) => (
              <div key={d.day} className="flex h-full flex-1 cursor-default items-end" onMouseEnter={() => setHover(i)} title={`${fmtDay(d.day)}: ${d.count}`}>
                <div
                  className={`w-full rounded-t-md bg-gradient-to-t transition-all duration-300 ${
                    hover === i ? "from-tm-blue-dark to-tm-blue" : hover === null ? "from-tm-blue/80 to-sky-400/80" : "from-tm-blue/40 to-sky-400/40"
                  }`}
                  style={{ height: `${(d.count / peak) * 100}%`, minHeight: d.count ? 3 : 0 }}
                />
              </div>
            ))}
          </div>
        </div>
        <div className="mt-2 ml-7 flex justify-between text-[11px] text-zinc-400">
          <span>{fmtDay(days[0].day)}</span>
          <span>{fmtDay(days[15].day)}</span>
          <span>Today</span>
        </div>
      </section>

      {full && (
        <div className="grid gap-3 lg:grid-cols-5">
          <section className="rounded-2xl border border-tm-line bg-tm-card p-5 lg:col-span-2">
            <h2 className="mb-4 text-sm font-semibold text-zinc-800">Plans</h2>
            {!companies ? (
              <RowSkeleton count={3} size={20} />
            ) : (
              <>
                <div className="flex h-3 overflow-hidden rounded-full bg-zinc-100">
                  {plans.map(([p, n]) => n > 0 && <div key={p} className={`${planBar[p]} transition-all`} style={{ width: `${(n / companies.length) * 100}%` }} />)}
                </div>
                <ul className="mt-4 space-y-2.5">
                  {plans.map(([p, n]) => (
                    <li key={p} className="flex items-center gap-3 text-sm">
                      <span className={`h-2.5 w-2.5 rounded-full ${planBar[p]}`} />
                      <span className="flex-1 capitalize">{p}</span>
                      <span className="font-semibold tabular-nums">{num(n)}</span>
                      <span className="w-10 text-right text-xs text-zinc-400 tabular-nums">{companies.length ? Math.round((n / companies.length) * 100) : 0}%</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          <section className="rounded-2xl border border-tm-line bg-tm-card p-5 lg:col-span-3">
            <h2 className="mb-4 text-sm font-semibold text-zinc-800">
              Most active companies <span className="font-normal text-zinc-400">· messages in 7 days</span>
            </h2>
            {!companies ? (
              <RowSkeleton count={5} size={28} />
            ) : top.length === 0 ? (
              <p className="py-4 text-sm text-zinc-400">No companies yet</p>
            ) : (
              <ul className="space-y-3">
                {top.map((c, i) => (
                  <li key={c.id} className="flex items-center gap-3">
                    <span className="w-4 text-xs font-semibold text-zinc-300 tabular-nums">{i + 1}</span>
                    <CompanyLogo company={c} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2 text-sm">
                        <span className="truncate font-medium">{c.name}</span>
                        <span className="shrink-0 text-xs text-zinc-500 tabular-nums">{num(c.messages_7d)}</span>
                      </span>
                      <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-zinc-100">
                        <span className="block h-full rounded-full bg-gradient-to-r from-tm-cyan to-tm-blue" style={{ width: `${(c.messages_7d / topPeak) * 100}%` }} />
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function Companies({ notify, onOpenWorkspace }: { notify: (s: string) => void; onOpenWorkspace?: () => void }) {
  const { company, switchCompany, setActive, reload } = useChat();
  const [rows, setRows] = useState<CompanyRow[] | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [chans, setChans] = useState<ChannelRow[] | null>(null);

  const load = useCallback(() => supabase.rpc("platform_companies").then(({ data, error }) => (error ? notify(error.message) : setRows(data ?? []))), [notify]);
  useEffect(() => {
    load();
  }, [load]);

  const expand = async (id: string) => {
    if (open === id) return setOpen(null);
    setOpen(id);
    setChans(null);
    const { data, error } = await supabase.rpc("platform_company_channels", { p_company: id });
    if (error) notify(error.message);
    setChans(data ?? []);
  };

  // Enters the company as its owner, optionally straight into one of its conversations
  const enter = async (companyId: string, channelId?: string) => {
    if (companyId !== company?.id && !(await switchCompany(companyId))) return;
    setActive(channelId ?? null);
    onOpenWorkspace?.();
  };

  const remove = async (c: CompanyRow) => {
    if ((await askText("Delete company", `This permanently deletes ${c.name} with every channel, message and file in it. Type the handle "${c.handle}" to confirm.`, c.handle, { confirmLabel: "Delete company", danger: true, expect: c.handle })) !== c.handle) return;
    const { error } = await supabase.rpc("platform_delete_company", { p_company: c.id });
    notify(error ? error.message : `${c.name} deleted`);
    if (error) return;
    setOpen(null);
    await Promise.all([load(), reload()]);
  };

  const setPlan = async (c: CompanyRow, plan: PlanId) => {
    if (!(await askConfirm(plan === "pro" ? `Give ${c.name} Pro without a subscription? It stays on Pro until you change it back.` : `Move ${c.name} to Free? Its limits apply at once; nothing is deleted.`))) return;
    const { error } = await supabase.rpc("set_company_plan", { p_company: c.id, p_plan: plan });
    notify(error ? friendlyError(error) : `${c.name} is now on ${plan === "pro" ? "Pro" : "Free"}`);
    if (error) return;
    await Promise.all([load(), reload()]);
  };

  const shown = rows?.filter((c) => `${c.name} ${c.handle} ${c.owner_name ?? ""} ${c.owner_email ?? ""} ${c.plan}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Icon name="search" size={16} className="absolute top-3 left-3 text-zinc-400" />
          <input className={`${input} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, handle or owner" />
        </div>
        {shown && <span className="text-sm text-zinc-500">{shown.length} {shown.length === 1 ? "company" : "companies"}</span>}
      </div>
      {!shown && <RowSkeleton />}
      <ul className="divide-y divide-tm-line overflow-hidden rounded-2xl border border-tm-line bg-tm-card">
        {shown?.map((c) => (
          <li key={c.id} className={open === c.id ? "bg-tm-surface/40" : ""}>
            <div className="flex flex-wrap items-center gap-3 p-3 transition hover:bg-tm-surface/60">
              <button onClick={() => expand(c.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <Icon name="chevronDown" size={16} className={`shrink-0 text-zinc-400 transition-transform ${open === c.id ? "" : "-rotate-90"}`} />
                <CompanyLogo company={c} size={36} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-semibold text-zinc-900">{c.name}</span>
                    {c.id === company?.id && <span className="shrink-0 rounded-md bg-tm-blue-light px-1.5 py-0.5 text-[10px] font-medium text-tm-blue-dark">Viewing</span>}
                    {c.upgrade_requested_at && (
                      <span className="shrink-0 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800" title={`Requested ${fmtDate(c.upgrade_requested_at)}`}>
                        Upgrade requested
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-xs text-zinc-500">
                    @{c.handle} · owner {c.owner_name ?? "–"}
                    {c.owner_email ? ` (${c.owner_email})` : ""} · created {fmtDate(c.created_at)}
                  </span>
                </span>
              </button>
              <span className="flex flex-wrap gap-1.5">
                <Metric icon="users" title="Active members">{num(c.members)}</Metric>
                <Metric icon="hash" title="Channels">{num(c.channels)}</Metric>
                <Metric icon="messages" title={`${num(c.messages)} messages all time; ${num(c.messages_7d)} in 7 days`}>
                  {num(c.messages_7d)} · 7d
                </Metric>
                <Metric icon="clock" title="Last message" className="hidden md:inline-flex">
                  {fmtDate(c.last_activity)}
                </Metric>
                <Metric icon="archive" title="File storage">{fmtBytes(c.storage_bytes)}</Metric>
              </span>
              <span className="flex items-center gap-2">
                <select
                  className={`cursor-pointer rounded-full border-0 px-3 py-1 text-xs font-semibold ring-1 outline-none ${PLAN_STYLE[c.plan]}`}
                  value={c.plan}
                  onChange={(e) => setPlan(c, e.target.value as PlanId)}
                  title="Plan"
                >
                  <option value="free">Free</option>
                  <option value="pro">Pro</option>
                </select>
                <button className={`${btn} group inline-flex items-center justify-center gap-2`} onClick={() => enter(c.id)}>Open <ForwardArrow /></button>
                <button className={`${btnGhost} text-red-600`} onClick={() => remove(c)} title="Delete company">
                  <Icon name="trash" size={16} />
                </button>
              </span>
            </div>
            {open === c.id && (
              <div className="tm-fade border-t border-tm-line bg-tm-surface/50 px-3 py-2">
                {!chans && <RowSkeleton count={3} size={20} />}
                {chans?.length === 0 && <p className="py-2 text-sm text-zinc-400">No conversations yet</p>}
                <ul className="text-sm">
                  {chans?.map((ch, i) => (
                    <Fragment key={ch.id}>
                      {ch.kind === "dm" && chans[i - 1]?.kind !== "dm" && <li className="pt-3 pb-1 text-xs font-semibold tracking-wide text-zinc-400 uppercase">Direct messages</li>}
                      <li className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-tm-card">
                        <ChannelIcon kind={ch.kind} size={14} className="w-4 text-zinc-400" />
                        <span className="min-w-0 flex-1 truncate">
                          {ch.kind === "dm" ? ch.people || "Empty conversation" : ch.name}
                          {ch.archived && <span className="ml-2 text-xs text-zinc-400">archived</span>}
                        </span>
                        <span className="hidden text-xs text-zinc-500 tabular-nums sm:inline">
                          {plural(ch.members, "member")} · {plural(ch.messages, "message")} · last {fmtDate(ch.last_activity)}
                        </span>
                        <button className="text-tm-blue hover:underline" onClick={() => enter(c.id, ch.id)}>View</button>
                      </li>
                    </Fragment>
                  ))}
                </ul>
              </div>
            )}
          </li>
        ))}
        {shown?.length === 0 && <li className="p-6 text-center text-sm text-zinc-400">No companies match</li>}
      </ul>
    </div>
  );
}

const KIND_LABEL = { sales: "Sales", upgrade: "Upgrade", general: "Question", support: "Support" } as const;

function Requests({ notify }: { notify: (s: string) => void }) {
  const [rows, setRows] = useState<Request[] | null>(null);
  const [showHandled, setShowHandled] = useState(false);

  const load = useCallback(
    () =>
      supabase
        .from("contact_requests")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(200)
        .then(({ data, error }) => (error ? notify(error.message) : setRows([...(data ?? [])].sort((a, b) => Number(!!b.priority && !b.handled_at) - Number(!!a.priority && !a.handled_at))))),
    [notify],
  );
  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (r: Request) => {
    const { error } = await supabase.from("contact_requests").update({ handled_at: r.handled_at ? null : new Date().toISOString() }).eq("id", r.id);
    if (error) notify(error.message);
    else load();
  };

  const shown = rows?.filter((r) => showHandled || !r.handled_at);

  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm text-zinc-600">
        <input type="checkbox" checked={showHandled} onChange={(e) => setShowHandled(e.target.checked)} />
        Show handled
      </label>
      {!shown && <RowSkeleton />}
      <ul className="space-y-2">
        {shown?.map((r) => (
          <li
            key={r.id}
            className={`rounded-2xl border border-l-4 border-tm-line bg-tm-card p-4 transition hover:shadow-sm ${r.handled_at ? "opacity-60" : ""} ${
              r.kind === "general" ? "border-l-zinc-300" : r.kind === "upgrade" ? "border-l-tm-green" : "border-l-tm-blue"
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Initials name={r.name} size={32} />
              <span className="font-semibold">{r.name}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${r.kind === "general" ? "bg-zinc-100 text-zinc-600" : r.kind === "upgrade" ? "bg-tm-green-light text-tm-green" : "bg-tm-blue-light text-tm-blue-dark"}`}
              >
                {KIND_LABEL[r.kind]}{r.priority && " · Priority"}
              </span>
              <a href={`mailto:${r.email}`} className="text-sm text-tm-blue hover:underline">
                {r.email}
              </a>
              {r.company && <span className="text-sm text-zinc-500">· {r.company}</span>}
              {r.team_size && <span className="text-sm text-zinc-500">· {r.team_size} people</span>}
              <span className="ml-auto text-xs text-zinc-400">{fmtDate(r.created_at)}</span>
              <button className={btnGhost} onClick={() => toggle(r)}>
                {r.handled_at ? "Reopen" : "Mark handled"}
              </button>
            </div>
            {r.message && <p className="mt-3 rounded-xl bg-tm-surface px-3.5 py-2.5 text-sm whitespace-pre-wrap text-zinc-700">{r.message}</p>}
          </li>
        ))}
        {shown?.length === 0 && (
          <li className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-tm-line bg-tm-card p-10 text-center text-sm text-zinc-400">
            <Icon name="checkCircle" size={28} className="text-tm-green" />
            All caught up. No open requests.
          </li>
        )}
      </ul>
    </div>
  );
}

// public.reviews from the review form: published on submit; hiding clears approved_at
function Reviews({ notify }: { notify: (s: string) => void }) {
  const [rows, setRows] = useState<Review[] | null>(null);
  const [filter, setFilter] = useState<"approved" | "hidden" | "all">("approved");
  // Refresh the site's cached list so the change shows on the home page right away
  const refreshSite = () => fetch("/api/reviews", { method: "PUT" }).catch(() => {});

  const load = useCallback(
    () =>
      supabase
        .from("reviews")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(300)
        .then(({ data, error }) => (error ? notify(error.message) : setRows(data ?? []))),
    [notify],
  );
  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (r: Review) => {
    const { error } = await supabase.from("reviews").update({ approved_at: r.approved_at ? null : new Date().toISOString() }).eq("id", r.id);
    notify(error ? error.message : r.approved_at ? `Review from ${r.name} hidden from the site` : `Review from ${r.name} is back on the site`);
    if (!error) await Promise.all([load(), refreshSite()]);
  };

  const remove = async (r: Review) => {
    if (!(await askConfirm(`Delete the review from ${r.name}? This can't be undone.`))) return;
    const { error } = await supabase.from("reviews").delete().eq("id", r.id);
    notify(error ? error.message : `Review from ${r.name} deleted`);
    if (!error) await Promise.all([load(), refreshSite()]);
  };

  const shown = rows?.filter((r) => filter === "all" || (filter === "approved") === !!r.approved_at);

  return (
    <div className="space-y-3">
      <Tabs tabs={[["approved", "On the site"], ["hidden", "Hidden"], ["all", "All"]]} value={filter} onChange={setFilter} />
      {!shown && <RowSkeleton />}
      <ul className="grid gap-3 xl:grid-cols-2">
        {shown?.map((r) => (
          <li key={r.id} className="flex flex-col rounded-2xl border border-tm-line bg-tm-card p-4 transition hover:shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Initials name={r.name} size={32} />
              <span className="font-semibold">{r.name}</span>
              <span className="text-amber-400" aria-label={`${r.rating} out of 5 stars`}>
                {"★".repeat(r.rating)}
                <span className="text-zinc-200">{"★".repeat(5 - r.rating)}</span>
              </span>
              {r.company && <span className="text-sm text-zinc-500">· {r.company}</span>}
              {r.company_size && <span className="text-sm text-zinc-500">· {r.company_size} people</span>}
              <span className="text-sm text-zinc-500">· {r.country}</span>
              <span
                className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${r.approved_at ? "bg-tm-green-light text-tm-green" : "bg-zinc-100 text-zinc-600"}`}
              >
                {r.approved_at ? "On the site" : "Hidden"}
              </span>
              <span className="ml-auto text-xs text-zinc-400">{fmtDate(r.created_at)}</span>
              <button className={btnGhost} onClick={() => toggle(r)}>
                {r.approved_at ? "Hide" : "Show on site"}
              </button>
              <button className={`${btnGhost} text-red-600`} onClick={() => remove(r)} title="Delete review">
                <Icon name="trash" size={16} />
              </button>
            </div>
            <p className="mt-3 flex-1 border-l-2 border-amber-200 pl-3 text-sm whitespace-pre-wrap text-zinc-700 italic">{r.description}</p>
          </li>
        ))}
        {shown?.length === 0 && (
          <li className="rounded-2xl border border-dashed border-tm-line bg-tm-card p-10 text-center text-sm text-zinc-400 xl:col-span-2">
            {filter === "hidden" ? "No hidden reviews" : "No reviews"}
          </li>
        )}
      </ul>
    </div>
  );
}

// One-off emails to company owners (lib/campaigns, app/api/announce): preview, send a test to yourself, then send
const CAMPAIGN = { id: "christmas-2026", name: "Christmas 2026: 3 months of Pro, free" };

function EmailCampaigns({ notify }: { notify: (s: string) => void }) {
  const [busy, setBusy] = useState<"" | "test" | "all">("");
  const [result, setResult] = useState("");

  const send = async (mode: "test" | "all") => {
    if (
      mode === "all" &&
      !(await askConfirm(
        "Send the Christmas email to every company owner now?\n\nEvery company on Free is moved to Pro first, so the gift in the email is real. This can't be undone, and sending twice emails everyone twice.",
      ))
    )
      return;
    setBusy(mode);
    setResult("");
    const { data: s } = await supabase.auth.getSession();
    const res = await fetch("/api/announce", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}` },
      body: JSON.stringify({ campaign: CAMPAIGN.id, mode }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy("");
    if (!res.ok) return notify(body.error || "Sending failed");
    const msg =
      mode === "test"
        ? `Test sent to ${body.to}. Check your inbox.`
        : `Sent to ${body.sent} of ${body.total} company owners${body.upgraded ? `; ${body.upgraded} ${body.upgraded === 1 ? "company" : "companies"} moved from Free to Pro` : ""}.${
            body.errors?.length ? ` Failed: ${body.errors.join("; ")}` : ""
          }`;
    setResult(msg);
    notify(msg);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-tm-line bg-tm-card p-4">
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{CAMPAIGN.name}</div>
          <div className="text-sm text-zinc-500">
            Sent from info@workchime.app to each company&apos;s owner, one email each. Companies on Free are moved to Pro first. Moving them back after 3 months is up to you,
            in Companies.
          </div>
          {result && <div className={`mt-1 text-sm break-words ${result.includes("Failed:") ? "text-red-600" : "text-tm-green"}`}>{result}</div>}
        </div>
        <button className={btnGhost} onClick={() => send("test")} disabled={!!busy}>
          {busy === "test" ? "Sending…" : "Send test to me"}
        </button>
        <button className={btn} onClick={() => send("all")} disabled={!!busy}>
          {busy === "all" ? "Sending…" : "Send to company owners"}
        </button>
      </div>
      <iframe title="Email preview" src={`/api/announce?campaign=${CAMPAIGN.id}`} className="h-[900px] w-full rounded-2xl border border-tm-line bg-tm-card" />
    </div>
  );
}

function Users({ notify }: { notify: (s: string) => void }) {
  const { me, switchCompany, reload } = useChat();
  const [rows, setRows] = useState<UserRow[] | null>(null);
  const [q, setQ] = useState("");

  const load = useCallback(() => supabase.rpc("platform_users").then(({ data, error }) => (error ? notify(error.message) : setRows(data ?? []))), [notify]);
  useEffect(() => {
    load();
  }, [load]);

  const toggleSuper = async (u: UserRow) => {
    const name = u.full_name || `@${u.username}`;
    if (!(await askConfirm(u.super_admin ? `Remove super admin access from ${name}?` : `Give ${name} super admin access? They will be able to see and manage every company.`))) return;
    const { error } = await supabase.rpc("set_super_admin", { p_user: u.id, p_on: !u.super_admin });
    notify(error ? error.message : u.super_admin ? `${name} is no longer a super admin` : `${name} is now a super admin`);
    if (!error) load();
  };

  const removeFrom = async (u: UserRow, c: UserRow["companies"][number]) => {
    const name = u.full_name || `@${u.username}`;
    if (!(await askConfirm(`Remove ${name} from ${c.name}?`))) return;
    const { error } = await supabase.rpc("remove_member", { p_user: u.id, p_company: c.id, p_now: true });
    notify(error ? error.message : `${name} removed from ${c.name}`);
    if (!error) await Promise.all([load(), reload()]);
  };

  const deleteUser = async (u: UserRow) => {
    const name = u.full_name || `@${u.username}`;
    if ((await askText("Delete account", `This permanently deletes ${name}'s account, including their messages and files. Type their email "${u.email}" to confirm.`, u.email, { confirmLabel: "Delete account", danger: true, expect: u.email })) !== u.email) return;
    const { error } = await supabase.rpc("platform_delete_user", { p_user: u.id });
    notify(error ? error.message : `${name} deleted`);
    if (!error) await Promise.all([load(), reload()]);
  };

  const shown = rows?.filter((u) => `${u.full_name} ${u.username} ${u.email} ${u.companies.map((c) => c.name).join(" ")}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Icon name="search" size={16} className="absolute top-3 left-3 text-zinc-400" />
          <input className={`${input} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email or company" />
        </div>
        {shown && <span className="text-sm text-zinc-500">{shown.length} {shown.length === 1 ? "user" : "users"}</span>}
      </div>
      {!shown && <RowSkeleton />}
      <ul className="divide-y divide-tm-line overflow-hidden rounded-2xl border border-tm-line bg-tm-card">
        {shown?.map((u) => (
          <li key={u.id} className="flex flex-wrap items-center gap-3 p-3 transition hover:bg-tm-surface/60">
            <span className={`rounded-full ${u.super_admin ? "p-0.5 ring-2 ring-amber-400" : ""}`}>
              <Avatar profile={u as unknown as Profile} size={36} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate font-semibold text-zinc-900">{u.full_name || u.username}</span>
                <span className="truncate text-sm text-zinc-400">@{u.username}</span>
                {u.super_admin && (
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-gradient-to-r from-amber-300 to-amber-500 px-2 py-0.5 text-[10px] font-bold text-slate-950">
                    <Icon name="shield" size={10} />
                    Super admin
                  </span>
                )}
              </span>
              <span className="block truncate text-xs text-zinc-500">
                {u.email} · joined {fmtDate(u.created_at)} · last sign-in {fmtDate(u.last_sign_in_at)}
              </span>
              <span className="mt-1 flex flex-wrap gap-1">
                {u.companies.length === 0 && <span className="text-xs text-zinc-400">No company</span>}
                {u.companies.map((c) => (
                  <span key={c.id} className={`inline-flex items-center rounded-md text-[11px] font-medium ${c.status === "active" ? "bg-tm-surface text-zinc-700" : "bg-red-50 text-red-600"}`}>
                    <button
                      onClick={() => switchCompany(c.id)}
                      title={`Open ${c.name}`}
                      className={`rounded-md px-1.5 py-0.5 transition hover:ring-1 hover:ring-tm-blue/40 ${c.status === "active" ? "" : "line-through"}`}
                    >
                      {c.name} · {c.role}
                    </button>
                    {c.role !== "owner" && u.id !== me.id && (
                      <button onClick={() => removeFrom(u, c)} title={`Remove from ${c.name}`} className="pr-1.5 text-zinc-400 hover:text-red-600">
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </span>
            </span>
            {u.id !== me.id && (
              <span className="flex gap-2">
                <button className={btnGhost} onClick={() => toggleSuper(u)}>
                  {u.super_admin ? "Remove super admin" : "Make super admin"}
                </button>
                <button className={`${btnGhost} text-red-600`} onClick={() => deleteUser(u)} title="Delete user">
                  <Icon name="trash" size={16} />
                </button>
              </span>
            )}
          </li>
        ))}
        {shown?.length === 0 && <li className="p-6 text-center text-sm text-zinc-400">No users match</li>}
      </ul>
    </div>
  );
}
