"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, displayName, can, OWNER_ONLY, friendlyError, type Profile } from "@/lib/supabase";
import { Avatar, Skeleton, askConfirm, btn, btnGhost, inputBase } from "../ui";
import { plural } from "@/lib/format";
import { useChat } from "./store";
import { ViewShell } from "./Views";
import { Icon } from "../icons";
import { WorkspaceAutomation } from "./Automation";
import { IntegrationsCard } from "./Integrations";
import AdminPlatform from "./AdminPlatform";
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

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="rounded-2xl border border-tm-line bg-tm-card p-5">
    <h2 className="mb-3 text-sm font-semibold text-zinc-500">{title}</h2>
    {children}
  </section>
);

export default function AdminView() {
  const { me, profiles, company, plan, reload } = useChat();
  const [stats, setStats] = useState<Stats | null>(null);
  const [retention, setRetention] = useState(company?.retention_days?.toString() ?? "");
  const [fileRetention, setFileRetention] = useState(company?.file_retention_days?.toString() ?? "");
  // Errors look like errors (red, announced at once, up longer); before, both used the blue info style
  const [notice, setNoticeState] = useState<{ text: string; error: boolean } | null>(null);
  const setNotice = useCallback((text: string, error = false) => setNoticeState(text ? { text, error } : null), []);
  const [now] = useState(() => Date.now());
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
    <ViewShell icon="wrench" title="Admin" subtitle="Plan, analytics, members, retention, activity tracking, workflows, DLP and events">
      {notice && (
        <div
          role={notice.error ? "alert" : "status"}
          className={`tm-fade fixed bottom-20 left-1/2 z-50 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-xl px-4 py-2 text-sm shadow-lg md:bottom-4 ${notice.error ? "bg-red-50 text-red-700 ring-1 ring-red-200" : "bg-tm-blue-light text-tm-blue-dark"}`}
        >
          {notice.error && <Icon name="x" size={14} className="shrink-0" />}
          {notice.text}
        </div>
      )}
      <PlanCard notify={setNotice} />
      <Card title="Reports">{company && <Reports key={company.id} companyId={company.id} notify={setNotice} />}</Card>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {(
          [
            ["Members", stats?.members],
            ["Channels", stats?.channels],
            ["Messages · 7 days", stats?.messages_7d],
            ["Active members · 7 days", stats?.active_7d],
          ] as const
        ).map(([label, v]) => (
          <div key={label} className="rounded-2xl border border-tm-line bg-tm-card p-4">
            <div className="text-xs text-zinc-500">{label}</div>
            {stats ? <div className="mt-1 text-2xl font-semibold tabular-nums">{v ?? "–"}</div> : <Skeleton className="mt-2 h-7 w-16" />}
          </div>
        ))}
      </div>

      <div className="grid gap-2 lg:grid-cols-[2fr_1fr]">
        <Card title="Messages per day · last 14 days">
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
        </Card>
        <Card title="Busiest channels · 30 days">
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
        </Card>
      </div>

      <Card title="Members">
        <ul className="divide-y divide-tm-line">
          {Object.values(profiles)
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
      </Card>

      {!plan?.custom_retention ? (
        <Locked title="Message retention">
          Choose how long messages are kept. On the {plan?.name ?? "Free"} plan, messages older than {plan?.history_days ?? 90} days are hidden, not deleted, and come back when you upgrade.
        </Locked>
      ) : (
      <Card title="Message and file retention">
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
      </Card>
      )}

      <ProAdminCards notify={setNotice} />

      <TrackingSettingsCard notify={setNotice} />

      <WorkspaceAutomation key={company?.id} notify={setNotice} />

      <IntegrationsCard key={`integrations:${company?.id}`} notify={setNotice} />

      <AdminPlatform notify={setNotice} />
    </ViewShell>
  );
}
