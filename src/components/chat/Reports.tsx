"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { supabase, displayName, friendlyError, isAdmin, type Profile, type Project, type TaskStatus } from "@/lib/supabase";
import { calendarDate, dayLabel, plural, timeOf } from "@/lib/format";
import { Avatar, CardSkeleton, btnGhost } from "../ui";
import { historyField } from "@/lib/tasks";
import { Icon } from "../icons";
import { useChat } from "./store";
import { EmptyState, ViewShell } from "./Views";
import { KeyBadge, STATUSES } from "./Projects";

// Team and project reports for the people who manage projects (project_analytics() in
// supabase/migrations/20261231120000_project_analytics.sql decides which projects those are)

type ProjectStat = {
  id: string; key: string; name: string; lead_id: string | null; target_date: string | null; total: number; done: number; in_progress: number;
  overdue: number; blocked: number; unassigned: number; created: number; completed: number; last_activity: string | null;
};
type Person = { user_id: string; open: number; in_progress: number; overdue: number; blocked: number; points: number; completed: number; completed_late: number; assigned: number };
type Attention = { id: string; key: string; title: string; project: string; assignee_ids: string[]; due_date: string | null; blocked: boolean; blocked_reason: string; overdue: boolean };
type Activity = { id: number; user_id: string | null; field: string; old_value: string | null; new_value: string | null; created_at: string; task_id: string; key: string; title: string };
type Day = { day: string; created: number; completed: number };
type Report = { projects: ProjectStat[]; days: Day[]; statuses: Partial<Record<TaskStatus, number>>; people: Person[]; attention: Attention[]; activity: Activity[] };
export type ReportRange = { from: string; to: string };

export const canSeeReports = (me: Profile, projects: Project[]) => projects.some((p) => !p.archived && (isAdmin(me) || p.project_members.some((m) => m.user_id === me.id && m.role === "admin")));

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (y: number, m: number, d: number) => ymd(new Date(y, m, d));

type Preset = "week" | "last_week" | "month" | "last_month" | "quarter" | "custom";
const PRESETS: [Preset, string][] = [
  ["week", "This week"],
  ["last_week", "Last week"],
  ["month", "This month"],
  ["last_month", "Last month"],
  ["quarter", "Last 90 days"],
  ["custom", "Custom dates"],
];
function rangeOf(p: Preset): ReportRange {
  const n = new Date();
  const [y, m, d] = [n.getFullYear(), n.getMonth(), n.getDate()];
  // Weeks start on Monday, as in the scheduled reports
  const monday = d - ((n.getDay() + 6) % 7);
  if (p === "week") return { from: at(y, m, monday), to: ymd(n) };
  if (p === "last_week") return { from: at(y, m, monday - 7), to: at(y, m, monday - 1) };
  if (p === "last_month") return { from: at(y, m - 1, 1), to: at(y, m, 0) };
  if (p === "quarter") return { from: at(y, m, d - 89), to: ymd(n) };
  return { from: at(y, m, 1), to: ymd(n) };
}

const QUIET_DAYS = 14;
// Why a project needs a look. Delayed: past its target date with open tasks, or with overdue ones.
function flagsOf(p: ProjectStat, now: number): [string, string][] {
  const open = p.total - p.done;
  if (!open) return [];
  const flags: [string, string][] = [];
  const past = !!p.target_date && p.target_date < ymd(new Date(now));
  if (past || p.overdue) flags.push(["Delayed", [past && `target date was ${calendarDate(p.target_date!)}`, p.overdue && plural(p.overdue, "overdue task")].filter(Boolean).join(", ")]);
  if (p.blocked) flags.push(["Blocked", plural(p.blocked, "blocked task")]);
  if (p.last_activity && now - Date.parse(p.last_activity) > QUIET_DAYS * 86400_000) flags.push(["Quiet", `no task changed for ${QUIET_DAYS} days`]);
  return flags;
}
const FLAG_STYLE: Record<string, string> = { Delayed: "bg-red-50 text-red-700", Blocked: "bg-amber-50 text-amber-700", Quiet: "bg-zinc-100 text-zinc-600" };

const cell = (v: string | number) => {
  const s = String(v);
  // A title starting with = + - @ would run as a formula in a spreadsheet
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
function downloadCsv(name: string, rows: (string | number)[][]) {
  // The BOM makes Excel read it as UTF-8
  const url = URL.createObjectURL(new Blob([`\ufeff${rows.map((r) => r.map(cell).join(",")).join("\r\n")}`], { type: "text/csv;charset=utf-8" }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const Card = ({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) => (
  <section className="rounded-2xl border border-tm-line bg-tm-card p-5">
    <h2 className="text-sm font-semibold text-zinc-500">{title}</h2>
    {hint && <p className="mt-0.5 text-xs text-zinc-400">{hint}</p>}
    <div className="mt-3">{children}</div>
  </section>
);
const control = "rounded-lg border border-tm-line bg-tm-card px-2 py-2 text-sm";
const th = "px-2 py-2 text-right font-semibold first:text-left";
const td = "px-2 py-2 text-right tabular-nums first:text-left";

export function ReportsView({ range: opened }: { range: ReportRange | null }) {
  const { me, profiles, projects, openProject, openTask } = useChat();
  const [preset, setPreset] = useState<Preset>(opened ? "custom" : "month");
  const [custom, setCustom] = useState<ReportRange>(() => opened ?? rangeOf("month"));
  const [projectId, setProjectId] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [now] = useState(() => Date.now());
  const { from, to } = preset === "custom" ? custom : rangeOf(preset);
  const managed = projects.filter((p) => !p.archived && (isAdmin(me) || p.project_members.some((m) => m.user_id === me.id && m.role === "admin")));
  const valid = !!from && !!to && from <= to;

  useEffect(() => {
    if (!valid) return;
    let alive = true;
    // The previous report stays (dimmed) while the next one loads
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    supabase
      .rpc("project_analytics", { p_from: from, p_to: to, p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone, p_project: projectId || null })
      .then(({ data, error }) => {
        if (!alive) return;
        setLoading(false);
        setError(error ? friendlyError(error) : "");
        if (!error) setReport(data as Report);
      });
    return () => {
      alive = false;
    };
  }, [from, to, projectId, valid]);

  const sum = (k: "completed" | "created" | "total" | "done" | "overdue" | "blocked") => (report?.projects ?? []).reduce((n, p) => n + p[k], 0);
  const name = (id: string | null) => (id ? displayName(profiles[id]) : "Unassigned");
  const names = (ids: string[]) => ids.map(name).join(", ") || "Unassigned";
  const people = [...(report?.people ?? [])].sort((a, b) => b.open - a.open || name(a.user_id).localeCompare(name(b.user_id)));
  const busiest = Math.max(1, ...people.map((p) => p.open));

  const exportCsv = () => {
    if (!report) return;
    downloadCsv(`project-report-${from}-to-${to}.csv`, [
      ["Project report", `${from} to ${to}`],
      [],
      ["Project", "Key", "Lead", "Target date", "Tasks", "Done", "In progress", "Overdue", "Blocked", "Unassigned", "Created in period", "Completed in period", "Needs attention"],
      ...report.projects.map((p) => [p.name, p.key, p.lead_id ? name(p.lead_id) : "", p.target_date ?? "", p.total, p.done, p.in_progress, p.overdue, p.blocked, p.unassigned, p.created, p.completed, flagsOf(p, now).map(([f]) => f).join("; ")]),
      [],
      ["Person", "Open tasks", "In progress", "Overdue", "Blocked", "Open story points", "Assigned in period", "Completed in period", "Completed late"],
      ...people.map((p) => [name(p.user_id), p.open, p.in_progress, p.overdue, p.blocked, Number(p.points), p.assigned, p.completed, p.completed_late]),
      [],
      ["Overdue and blocked tasks", "Task", "Project", "Assignee", "Due", "Blocked by"],
      ...report.attention.map((t) => [t.key, t.title, t.project, names(t.assignee_ids), t.due_date ?? "", t.blocked ? t.blocked_reason || "Blocked" : ""]),
      [],
      ["Day", "Created", "Completed"],
      ...report.days.map((d) => [d.day, d.created, d.completed]),
    ]);
  };

  if (!managed.length)
    return (
      <ViewShell icon="list" title="Reports">
        <EmptyState icon="folder" text="Reports are for people who manage a project. Create one, or ask to be made its admin." />
      </ViewShell>
    );

  const total = sum("total");
  return (
    <ViewShell
      icon="list"
      title="Reports"
      subtitle="Progress and workload in the projects you manage"
      action={
        <button className={`${btnGhost} flex items-center gap-1.5 !px-3`} onClick={exportCsv} disabled={!report}>
          <Icon name="download" size={15} />
          <span className="hidden sm:inline">Export CSV</span>
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-2 pb-1">
        <select
          aria-label="Period"
          className={control}
          value={preset}
          onChange={(e) => {
            const p = e.target.value as Preset;
            if (p === "custom") setCustom({ from, to });
            setPreset(p);
          }}
        >
          {PRESETS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        {preset === "custom" ? (
          <>
            <input type="date" aria-label="From" className={control} value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <span className="text-sm text-zinc-500">to</span>
            <input type="date" aria-label="To" className={control} value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        ) : (
          <span className="text-sm text-zinc-500">
            {calendarDate(from)} – {calendarDate(to)}
          </span>
        )}
        <select aria-label="Project" className={`${control} max-w-60`} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">All projects you manage</option>
          {managed.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {!report ? (
        loading && <CardSkeleton />
      ) : (
        <div className={`space-y-2 transition-opacity ${loading ? "opacity-60" : ""}`}>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            {(
              [
                ["Completed in period", sum("completed")],
                ["Created in period", sum("created")],
                ["Open now", total - sum("done")],
                ["Overdue now", sum("overdue")],
                ["Blocked now", sum("blocked")],
              ] as const
            ).map(([label, v]) => (
              <div key={label} className="rounded-2xl border border-tm-line bg-tm-card p-4">
                <div className="text-xs text-zinc-500">{label}</div>
                <div className="mt-1 text-2xl font-semibold">{v.toLocaleString()}</div>
              </div>
            ))}
          </div>

          <div className="grid gap-2 lg:grid-cols-[2fr_1fr]">
            <Card title="Tasks created and completed">
              <Trend days={report.days} />
            </Card>
            <Card title="Tasks by status">
              <ul className="space-y-3 text-sm">
                {STATUSES.map(([s, label]) => {
                  const n = report.statuses[s] ?? 0;
                  return (
                    <li key={s}>
                      <div className="flex justify-between">
                        <span>{label}</span>
                        <span className="tabular-nums text-zinc-500">
                          {n} {total > 0 && `· ${Math.round((n / total) * 100)}%`}
                        </span>
                      </div>
                      <Bar share={total ? n / total : 0} />
                    </li>
                  );
                })}
              </ul>
            </Card>
          </div>

          <Card title="Projects" hint={`Delayed: overdue tasks, or past the project's target date. Quiet: open tasks, but nothing changed for ${QUIET_DAYS} days.`}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[46rem] text-sm">
                <thead className="text-xs text-zinc-500">
                  <tr className="border-b border-tm-line">
                    <th className={th}>Project</th>
                    <th className={`${th} w-40 !text-left`}>Done</th>
                    <th className={th}>Open</th>
                    <th className={th}>Overdue</th>
                    <th className={th}>Blocked</th>
                    <th className={th}>Completed</th>
                    <th className={`${th} !text-left`}>Needs attention</th>
                  </tr>
                </thead>
                <tbody>
                  {report.projects.map((p) => (
                    <tr key={p.id} className="border-b border-tm-line/70">
                      <td className={td}>
                        <button onClick={() => openProject(p.id)} className="flex items-center gap-2 text-left font-medium hover:text-tm-blue">
                          <KeyBadge project={p} size={24} />
                          <span className="line-clamp-1 [overflow-wrap:anywhere]">{p.name}</span>
                        </button>
                      </td>
                      <td className={`${td} !text-left`}>
                        {p.done} of {p.total}
                        <Bar share={p.total ? p.done / p.total : 0} />
                      </td>
                      <td className={td}>{p.total - p.done}</td>
                      <td className={td}>{p.overdue}</td>
                      <td className={td}>{p.blocked}</td>
                      <td className={td}>{p.completed}</td>
                      <td className={`${td} !text-left`}>
                        <span className="flex flex-wrap gap-1">
                          {flagsOf(p, now).map(([f, why]) => (
                            <span key={f} title={why} className={`rounded-md px-1.5 py-0.5 text-xs font-semibold ${FLAG_STYLE[f]}`}>
                              {f}
                              <span className="sr-only">: {why}</span>
                            </span>
                          ))}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="People" hint="Open, overdue and blocked are as of now. Assigned and completed are for the period.">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[46rem] text-sm">
                <thead className="text-xs text-zinc-500">
                  <tr className="border-b border-tm-line">
                    <th className={th}>Person</th>
                    <th className={`${th} w-48 !text-left`}>Open tasks</th>
                    <th className={th}>In progress</th>
                    <th className={th}>Overdue</th>
                    <th className={th}>Blocked</th>
                    <th className={th}>Assigned</th>
                    <th className={th}>Completed</th>
                    <th className={th}>Late</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((p) => (
                    <tr key={p.user_id} className="border-b border-tm-line/70">
                      <td className={td}>
                        <span className="flex items-center gap-2">
                          <Avatar profile={profiles[p.user_id]} size={24} />
                          <span className="truncate">{name(p.user_id)}</span>
                        </span>
                      </td>
                      <td className={`${td} !text-left`}>
                        {p.open}
                        {Number(p.points) > 0 && <span className="text-zinc-400"> · {Number(p.points)} points</span>}
                        <Bar share={p.open / busiest} />
                      </td>
                      <td className={td}>{p.in_progress}</td>
                      <td className={td}>{p.overdue}</td>
                      <td className={td}>{p.blocked}</td>
                      <td className={td}>{p.assigned}</td>
                      <td className={td}>{p.completed}</td>
                      <td className={td}>{p.completed_late}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="grid gap-2 lg:grid-cols-2">
            <Card title={`Overdue and blocked tasks${report.attention.length ? ` (${report.attention.length === 200 ? "first 200" : report.attention.length})` : ""}`}>
              {!report.attention.length && <p className="text-sm text-zinc-400">Nothing overdue or blocked.</p>}
              <ul className="max-h-96 divide-y divide-tm-line overflow-y-auto text-sm">
                {report.attention.map((t) => (
                  <li key={t.id}>
                    <button onClick={() => openTask(t.id)} className="w-full py-2 text-left hover:text-tm-blue">
                      <span className="line-clamp-1 font-medium">
                        <span className="text-zinc-500">{t.key}</span> {t.title}
                      </span>
                      <span className="block text-xs text-zinc-500">
                        {names(t.assignee_ids)}
                        {t.overdue && t.due_date && <span className="font-semibold text-red-600"> · due {calendarDate(t.due_date)}</span>}
                        {t.blocked && <span className="font-semibold text-amber-700"> · blocked{t.blocked_reason && `: ${t.blocked_reason}`}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="Latest activity in the period">
              {!report.activity.length && <p className="text-sm text-zinc-400">No task changes in this period.</p>}
              <ul className="max-h-96 divide-y divide-tm-line overflow-y-auto text-sm">
                {report.activity.map((a) => (
                  <li key={a.id}>
                    <button onClick={() => openTask(a.task_id)} className="w-full py-2 text-left hover:text-tm-blue">
                      <span className="line-clamp-1">
                        <span className="font-medium">{a.user_id ? displayName(profiles[a.user_id]) : a.new_value === "automation" ? "Automation" : "Someone"}</span> {describe(a, profiles)} <span className="text-zinc-500">{a.key}</span> {a.title}
                      </span>
                      <span className="block text-xs text-zinc-400">
                        {dayLabel(a.created_at)} {timeOf(a.created_at)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        </div>
      )}
    </ViewShell>
  );
}

function describe(a: Activity, profiles: Record<string, Profile>) {
  if (a.field === "created") return "created";
  if (a.field === "status") return `moved to ${STATUSES.find(([s]) => s === a.new_value)?.[1] ?? a.new_value}:`;
  if (a.field === "assignee") return a.new_value ? `assigned to ${displayName(profiles[a.new_value])}:` : `unassigned ${a.old_value ? displayName(profiles[a.old_value]) : "someone"} from`;
  if (a.field === "blocked") return a.new_value === "yes" ? "marked as blocked:" : "unblocked";
  if (a.field === "attachment") return a.new_value ? `attached ${a.new_value} to` : `deleted ${a.old_value} from`;
  return `changed the ${{ title: "summary", due_date: "due date", due_time: "due time", start_date: "start date" }[a.field] ?? historyField(a.field) ?? a.field} of`;
}

const Bar = ({ share }: { share: number }) => (
  <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-tm-blue-light" aria-hidden>
    <span className="block h-full rounded-full bg-tm-brand" style={{ width: `${Math.min(1, share) * 100}%` }} />
  </span>
);

// Two lines over the period: by day, or by week once days would be too many to tell apart
const H = 180;
const PAD = { top: 10, right: 10, bottom: 22, left: 32 };
function Trend({ days }: { days: Day[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const weekly = days.length > 45;
  const points = useMemo(() => {
    if (!weekly) return days.map((d) => ({ ...d, label: calendarDate(d.day) }));
    const out: (Day & { label: string })[] = [];
    for (let i = 0; i < days.length; i += 7) {
      const w = days.slice(i, i + 7);
      out.push({ day: w[0].day, created: w.reduce((n, d) => n + d.created, 0), completed: w.reduce((n, d) => n + d.completed, 0), label: `${calendarDate(w[0].day)} – ${calendarDate(w[w.length - 1].day)}` });
    }
    return out;
  }, [days, weekly]);

  const peak = Math.max(...points.map((p) => Math.max(p.created, p.completed)), 1);
  // Whole-number ticks: 4 steps of 1, 2, 5, 10, 20, …
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2500, 5000, 10000].find((s) => s * 4 >= peak) ?? Math.ceil(peak / 4);
  const max = step * Math.max(1, Math.ceil(peak / step));
  const ticks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
  const w = width - PAD.left - PAD.right;
  const h = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (points.length === 1 ? w / 2 : (i / (points.length - 1)) * w);
  const y = (v: number) => PAD.top + h - (v / max) * h;
  const line = (k: "created" | "completed") => points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join("");
  const near = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(points.length - 1, Math.round(((clientX - r.left - PAD.left) / w) * (points.length - 1))));
  };
  const labels = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
  const p = hover === null ? null : points[Math.min(hover, points.length - 1)];

  return (
    <div className="tm-trend">
      <div className="mb-2 flex items-center gap-4 text-xs text-zinc-600">
        <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 rounded bg-[var(--trend-completed)]" />Completed</span>
        <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 rounded bg-[var(--trend-created)]" />Created</span>
        <span className="text-zinc-400">{weekly ? "per week" : "per day"}</span>
        <button className="ml-auto text-tm-blue hover:underline" aria-pressed={table} onClick={() => setTable(!table)}>
          {table ? "Show chart" : "Show table"}
        </button>
      </div>
      {table ? (
        <div className="max-h-52 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-zinc-500">
              <tr className="border-b border-tm-line"><th className={th}>{weekly ? "Week" : "Day"}</th><th className={th}>Created</th><th className={th}>Completed</th></tr>
            </thead>
            <tbody>
              {points.map((q) => (
                <tr key={q.day} className="border-b border-tm-line/70"><td className={td}>{q.label}</td><td className={td}>{q.created}</td><td className={td}>{q.completed}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={box}
          className="relative rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-tm-blue"
          tabIndex={0}
          role="img"
          aria-label={`Tasks created and completed ${weekly ? "per week" : "per day"}. Use the arrow keys to read each one, or show the table.`}
          onPointerMove={(e) => setHover(near(e.clientX))}
          onPointerLeave={() => setHover(null)}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            setHover((i) => Math.max(0, Math.min(points.length - 1, (i ?? (e.key === "ArrowRight" ? -1 : points.length)) + (e.key === "ArrowRight" ? 1 : -1))));
          }}
        >
          <svg width="100%" height={H} viewBox={`0 0 ${width} ${H}`} className="block">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--tm-line)" />
                <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-zinc-400)" className="tabular-nums">{t.toLocaleString()}</text>
              </g>
            ))}
            {labels.map((i) => (
              <text key={i} x={x(i)} y={H - 6} fontSize={11} fill="var(--color-zinc-400)" textAnchor={points.length === 1 ? "middle" : i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}>
                {calendarDate(points[i].day)}
              </text>
            ))}
            {p && hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + h} stroke="var(--color-zinc-400)" />}
            {(["created", "completed"] as const).map((k) => (
              <g key={k}>
                <path d={line(k)} fill="none" stroke={`var(--trend-${k})`} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {(p && hover !== null ? [Math.min(hover, points.length - 1)] : points.length === 1 ? [0] : []).map((i) => (
                  <circle key={i} cx={x(i)} cy={y(points[i][k])} r={4} fill={`var(--trend-${k})`} stroke="var(--tm-card)" strokeWidth={2} />
                ))}
              </g>
            ))}
          </svg>
          {p && hover !== null && (
            <div
              role="status"
              className="tm-float pointer-events-none absolute top-1 z-10 w-max rounded-lg bg-tm-card px-3 py-2 text-xs"
              style={x(hover) > width / 2 ? { right: width - x(hover) + 10 } : { left: x(hover) + 10 }}
            >
              <div className="mb-1 text-zinc-500">{p.label}</div>
              <div className="flex items-center gap-1.5"><i className="h-0.5 w-3 rounded bg-[var(--trend-completed)]" /><b className="text-zinc-900">{p.completed}</b> completed</div>
              <div className="flex items-center gap-1.5"><i className="h-0.5 w-3 rounded bg-[var(--trend-created)]" /><b className="text-zinc-900">{p.created}</b> created</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
