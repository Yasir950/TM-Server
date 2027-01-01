"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase, displayName, can, OWNER_ONLY, friendlyError, type Profile } from "@/lib/supabase";
import { Avatar, Skeleton, askConfirm, btn, btnGhost, inputBase } from "../ui";
import { plural } from "@/lib/format";
import { useChat } from "./store";
import { ViewShell } from "./Views";
import { Icon, type IconName } from "../icons";
import { AdminCard } from "./AdminCard";
import { setAdminTab, useAdminTab, type AdminTab } from "./adminTab";
import { WorkspaceAutomation } from "./Automation";
import { IntegrationsCard } from "./Integrations";
import { DlpCard, EventsCard, Workflows } from "./AdminPlatform";
import PlanCard from "./Plan";
import { Locked } from "./Locked";
import { TrackingSettingsCard } from "./Tracking";
import { Reports } from "./Safety";
import { ProAdminCards } from "./Security";

type Stats = {
  members: number;
  channels: number;
  messages_7d: number;
  active_7d: number;
  daily: { day: string; count: number }[];
  top_channels: { name: string; count: number }[];
};

const TABS: { id: AdminTab; label: string; icon: IconName; about: string }[] = [
  { id: "overview", label: "Overview", icon: "chart", about: "How the workspace is being used." },
  { id: "plan", label: "Plan", icon: "creditCard", about: "Your plan, billing and how much of it is used." },
  { id: "members", label: "Members", icon: "users", about: "Who has which role, and what each role can do." },
  { id: "security", label: "Security", icon: "shield", about: "Reported messages, sign-in rules and sensitive content." },
  { id: "branding", label: "Branding", icon: "palette", about: "Make the workspace look like your own." },
  { id: "data", label: "Data", icon: "database", about: "How long things are kept, and taking a copy with you." },
  { id: "tracking", label: "Tracking", icon: "eye", about: "Screenshots and active time from the desktop app." },
  { id: "automation", label: "Automation", icon: "zap", about: "Automatic replies, task rules and scheduled reports." },
  { id: "integrations", label: "Integrations", icon: "link", about: "Connected tools and events for your own systems." },
];

function AdminNav({ tab, openReports }: { tab: AdminTab; openReports: number }) {
  const active = useRef<HTMLButtonElement>(null);
  // On a narrow screen the bar scrolls sideways: keep the section that is open in sight
  useEffect(() => void active.current?.scrollIntoView({ block: "nearest", inline: "center" }), [tab]);
  // Fades the right edge while there are more sections past it
  const bar = useRef<HTMLElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const check = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
    const resized = new ResizeObserver(check);
    resized.observe(el);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      resized.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, []);
  return (
    <div className="shrink-0 bg-tm-page px-3 pt-3 md:px-6 md:pt-4">
      <nav ref={bar} aria-label="Admin sections" className={`mx-auto flex max-w-5xl gap-0.5 overflow-x-auto rounded-2xl border border-tm-line bg-tm-card p-1 shadow-sm [scrollbar-width:none]! [&::-webkit-scrollbar]:hidden ${more ? "[mask-image:linear-gradient(to_left,transparent,#000_56px)]" : ""}`}>
        {TABS.map((t) => (
          <button
            key={t.id}
            ref={tab === t.id ? active : undefined}
            aria-current={tab === t.id ? "page" : undefined}
            onClick={() => setAdminTab(t.id)}
            className={`flex flex-1 shrink-0 items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition focus-visible:-outline-offset-2 ${tab === t.id ? "bg-tm-blue text-tm-on-blue shadow-sm" : "text-zinc-500 hover:bg-tm-blue-light hover:text-tm-blue"}`}
          >
            <Icon name={t.icon} size={14} />
            {t.label}
            {t.id === "security" && openReports > 0 && (
              <span className="min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] leading-4 font-bold text-white">
                {openReports}
                <span className="sr-only"> open {openReports === 1 ? "report" : "reports"}</span>
              </span>
            )}
          </button>
        ))}
      </nav>
    </div>
  );
}

export default function AdminView() {
  const { me, profiles, members, company, plan, reload } = useChat();
  const [stats, setStats] = useState<Stats | null>(null);
  const [retention, setRetention] = useState(company?.retention_days?.toString() ?? "");
  const [fileRetention, setFileRetention] = useState(company?.file_retention_days?.toString() ?? "");
  // Errors look like errors (red, announced at once, up longer); before, both used the blue info style
  const [notice, setNoticeState] = useState<{ text: string; error: boolean } | null>(null);
  const setNotice = useCallback((text: string, error = false) => setNoticeState(text ? { text, error } : null), []);
  const [now] = useState(() => Date.now());
  const tab = useAdminTab();
  const section = TABS.find((t) => t.id === tab)!;
  const [openReports, setOpenReports] = useState(0);
  const companyId = company?.id;
  // For the badge on Security; the list there keeps it right as reports are closed
  useEffect(() => {
    if (!companyId) return;
    supabase.rpc("list_reports", { p_company: companyId }).then(({ data }) => setOpenReports(((data ?? []) as { resolved_at: string | null }[]).filter((r) => !r.resolved_at).length));
  }, [companyId]);
  // The notice floats over the page, so it is seen wherever the page is scrolled, and fades after a while
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNoticeState(null), notice.error ? 10000 : 6000);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    // Grouped by the viewer's own days; before that migration is applied the call without a zone still works
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    supabase.rpc("admin_stats", { p_tz: tz }).then(({ data, error }) => {
      if (!error) setStats(data as Stats);
      else supabase.rpc("admin_stats").then(({ data }) => setStats(data as Stats));
    });
  }, []);

  // Last 14 days, including days with no messages
  const days = Array.from({ length: 14 }, (_, i) => {
    // The local calendar day (toISOString gave the UTC one, a day off in the evening west of UTC or the morning east)
    const t = new Date(now);
    t.setDate(t.getDate() - (13 - i));
    const d = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    return { day: d, count: stats?.daily.find((x) => x.day === d)?.count ?? 0 };
  });
  const peak = Math.max(1, ...days.map((d) => d.count));

  const setRole = async (p: Profile, role: string) => {
    const { error } = await supabase.rpc("set_member_role", { p_user: p.id, p_role: role });
    setNotice(error ? friendlyError(error) : `${displayName(p)} is now ${role === "admin" ? "an admin" : role === "guest" ? "a guest" : "a member"}`, !!error);
  };

  const saveRetention = async () => {
    const num = (v: string) => (v.trim() ? Math.max(1, Math.floor(Number(v))) : null);
    const [days, files] = [num(retention), num(fileRetention)];
    if (!company) return;
    if (!can(me, company, "change_settings")) return setNotice(OWNER_ONLY, true);
    const { error } = await supabase.from("companies").update({ retention_days: days, file_retention_days: files }).eq("id", company.id);
    setNotice(error ? friendlyError(error) : `Messages are kept ${days ? `for ${plural(days, "day")}` : "forever"}, files ${files ? `for ${plural(files, "day")}` : days ? "as long as their messages" : "forever"}. Pinned messages stay.`, !!error);
    if (!error) reload();
  };

  const runRetention = async () => {
    // apply_retention uses the saved period, not what is typed in the field
    const [days, files] = [company?.retention_days, company?.file_retention_days];
    if ((!days && !files) || String(days ?? "") !== retention.trim() || String(files ?? "") !== fileRetention.trim()) return setNotice("Save the retention period first, then run it", true);
    // Deletes messages for good, so it is confirmed like every other destructive action
    if (!(await askConfirm(`Delete ${[days && `every message older than ${plural(days, "day")}`, files && `every file older than ${plural(files, "day")}`].filter(Boolean).join(" and ")} now? Pinned messages are kept. This can't be undone.`, { confirmLabel: "Delete", danger: true }))) return;
    const { data, error } = await supabase.rpc("apply_retention");
    setNotice(error ? friendlyError(error) : `${plural(Number(data) || 0, "message")} cleaned up`, !!error);
  };

  return (
    <ViewShell page={`${company?.id}:${tab}`} icon="wrench" title="Admin" subtitle={section.about} nav={<AdminNav tab={tab} openReports={openReports} />}>
      {notice && (
        <div
          role={notice.error ? "alert" : "status"}
          className={`tm-fade fixed bottom-20 left-1/2 z-50 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-xl px-4 py-2 text-sm shadow-lg md:bottom-4 ${notice.error ? "bg-red-50 text-red-700 ring-1 ring-red-200" : "bg-tm-blue-light text-tm-blue-dark"}`}
        >
          {notice.error && <Icon name="x" size={14} className="shrink-0" />}
          {notice.text}
        </div>
      )}
      <div className="mx-auto max-w-5xl space-y-3">
        {tab === "overview" && (
          <>
            {openReports > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-5 py-3 text-sm text-amber-900">
                <Icon name="flag" size={16} />
                <span className="flex-1">{plural(openReports, "reported message or person", "reported messages or people")} to look at.</span>
                <button className="font-semibold underline" onClick={() => setAdminTab("security")}>Review</button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              {(
                [
                  ["Members", stats?.members, "users"],
                  ["Channels", stats?.channels, "hash"],
                  ["Messages · 7 days", stats?.messages_7d, "messages"],
                  ["Active members · 7 days", stats?.active_7d, "zap"],
                ] as const
              ).map(([label, v, icon]) => (
                <div key={label} className="rounded-2xl border border-tm-line bg-tm-card p-4">
                  <div className="flex items-center justify-between gap-2 text-xs text-zinc-500">
                    {label}
                    <Icon name={icon} size={16} className="text-tm-blue" />
                  </div>
                  {stats ? <div className="mt-1 text-2xl font-semibold tabular-nums">{v ?? "–"}</div> : <Skeleton className="mt-2 h-7 w-16" />}
                </div>
              ))}
            </div>

            <div className="grid gap-2 lg:grid-cols-[2fr_1fr]">
              <AdminCard icon="chart" title="Messages per day · last 14 days">
                <div className="flex h-32 items-end gap-1">
                  {days.map((d) => (
                    <div key={d.day} className="group relative flex h-full flex-1 items-end" title={`${d.day}: ${d.count}`}>
                      <div className="w-full rounded-t bg-tm-blue/70 transition group-hover:bg-tm-blue" style={{ height: `${(d.count / peak) * 100}%`, minHeight: d.count ? 2 : 0 }} />
                    </div>
                  ))}
                </div>
                <div className="mt-1 flex justify-between text-[11px] text-zinc-400">
                  <span>{days[0].day.slice(5)}</span>
                  <span>today</span>
                </div>
              </AdminCard>
              <AdminCard icon="hash" title="Busiest channels · 30 days">
                {!stats && <div className="space-y-2.5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-3.5 w-full" />)}</div>}
                {stats?.top_channels.length === 0 &&<p className="text-sm text-zinc-400">No channel activity yet</p>}
                <ul className="space-y-1.5 text-sm">
                  {stats?.top_channels.map((c) => (
                    <li key={c.name} className="flex justify-between">
                      <span className="truncate">#{c.name}</span>
                      <span className="tabular-nums text-zinc-500">{c.count}</span>
                    </li>
                  ))}
                </ul>
              </AdminCard>
            </div>
          </>
        )}
        {tab === "plan" && <PlanCard notify={setNotice} />}
        {tab === "members" && (
          <>
            <ProAdminCards section="members" notify={setNotice} />
            <AdminCard icon="users" title="Members">
              <ul className="divide-y divide-tm-line">
                {/* A super admin viewing the company is in profiles too, but isn't one of its members */}
                {Object.values(profiles)
                  .filter((p) => members[p.id])
                  .sort((a, b) => displayName(a).localeCompare(displayName(b)))
                  .map((p) => (
                    <li key={p.id} className="flex items-center gap-3 py-2">
                      <Avatar profile={p} size={28} />
                      <span className="min-w-0 flex-1 truncate text-sm">
                        <span className="font-semibold">{displayName(p)}</span> <span className="text-zinc-400">@{p.username}</span>
                      </span>
                      {p.role === "owner" || p.id === me.id ? (
                        <span className="text-xs text-zinc-500 capitalize">{p.role}</span>
                      ) : (
                        <select className="rounded-lg border border-tm-line bg-tm-card px-2 py-1 text-xs" value={p.role} onChange={(e) => setRole(p, e.target.value)}>
                          <option value="member">Member</option>
                          {(plan?.roles || p.role === "admin") && <option value="admin">Admin</option>}
                          {/* Without it a guest's row showed "Member", and the only way to change it was to make them one */}
                          {(plan?.guests || p.role === "guest") && <option value="guest">Guest</option>}
                        </select>
                      )}
                    </li>
                  ))}
              </ul>
            </AdminCard>
          </>
        )}
        {tab === "security" && (
          <>
            {company && (
              <AdminCard icon="flag" title="Reports" hint="Messages and people that members reported.">
                <Reports companyId={company.id} notify={setNotice} onOpen={setOpenReports} />
              </AdminCard>
            )}
            <ProAdminCards section="security" notify={setNotice} />
            <DlpCard notify={setNotice} />
          </>
        )}
        {tab === "branding" && <ProAdminCards section="branding" notify={setNotice} />}
        {tab === "data" && (
          <>
            {!plan?.custom_retention ? (
              <Locked title="Message retention">
                Choose how long messages are kept. On the {plan?.name ?? "Free"} plan, messages older than {plan?.history_days ?? 90} days are hidden, not deleted, and come back when you upgrade.
              </Locked>
            ) : (
            <AdminCard icon="clock" title="Message and file retention">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm">Delete messages older than</span>
                <input className={`${inputBase} w-24`} type="number" min={1} placeholder="∞" value={retention} onChange={(e) => setRetention(e.target.value)} />
                <span className="text-sm">days, and files older than</span>
                <input className={`${inputBase} w-24`} type="number" min={1} placeholder="∞" aria-label="File retention in days" value={fileRetention} onChange={(e) => setFileRetention(e.target.value)} />
                <span className="text-sm">days</span>
                <button className={btn} onClick={saveRetention}>
                  Save
                </button>
                <button className={btnGhost} onClick={runRetention} disabled={!retention.trim() && !fileRetention.trim()}>
                  Run now
                </button>
              </div>
              <p className="mt-2 text-xs text-zinc-400">Leave empty to keep them forever. A file deleted by its own limit leaves its message in place. Pinned messages are never deleted. Runs daily when pg_cron is enabled.</p>
            </AdminCard>
            )}
            <ProAdminCards section="data" notify={setNotice} />
          </>
        )}
        {tab === "tracking" && <TrackingSettingsCard notify={setNotice} />}
        {tab === "automation" && (
          <>
            <Workflows notify={setNotice} />
            <WorkspaceAutomation notify={setNotice} />
          </>
        )}
        {tab === "integrations" && (
          <>
            <IntegrationsCard notify={setNotice} />
            <EventsCard notify={setNotice} />
          </>
        )}
      </div>
    </ViewShell>
  );
}
