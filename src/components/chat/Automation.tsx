"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, displayName, friendlyError, isAdmin, type Project, type TaskPriority, type TaskStatus, type TaskType } from "@/lib/supabase";
import { calendarDate } from "@/lib/format";
import { askConfirm, btn, btnGhost, input, inputBase, showAlert } from "../ui";
import { Icon } from "../icons";
import { useChat } from "./store";
import { PRIORITIES, STATUSES, TYPES } from "./Projects";

// Task automation: rules and templates (supabase/migrations/20261231110000_task_automation.sql). Rules for every project
// are in Admin; a project's own rules and its templates are in its settings.

type Trigger = "status_changed" | "blocked" | "due_soon" | "overdue";
type Who = "assignee" | "reporter" | "managers";
type Rule = {
  id: string;
  project_id: string | null;
  trigger: Trigger;
  to_status: TaskStatus | null;
  days: number;
  action: "notify" | "create_tasks";
  recipients: Who[];
  email: boolean;
  template_id: string | null;
  enabled: boolean;
};
type Item = { title: string; description?: string; type: TaskType; priority: TaskPriority; assignee_id?: string | null; due_in_days?: number | null };
type Template = {
  id: string;
  project_id: string;
  name: string;
  items: Item[];
  repeat: "daily" | "weekly" | "monthly" | null;
  every: number;
  starts_on: string | null;
  next_run_on: string | null;
  enabled: boolean;
};
type Settings = { company_id: string; timezone: string; send_hour: number; weekly_report: boolean; monthly_report: boolean };

const select = "rounded-lg border border-tm-line bg-tm-card px-2 py-2 text-sm";
const WHO: [Who, string][] = [
  ["assignee", "Assignee"],
  ["reporter", "Reporter"],
  ["managers", "Managers"],
];
const UNIT = { daily: "day", weekly: "week", monthly: "month" } as const;

const join = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const whenText = (r: Rule) =>
  r.trigger === "blocked"
    ? "When a task is marked as blocked"
    : r.trigger === "overdue"
      ? "When a task is overdue"
      : r.trigger === "due_soon"
        ? r.days === 0
          ? "On the day a task is due"
          : `${r.days} ${r.days === 1 ? "day" : "days"} before a task is due`
        : r.to_status
          ? `When a task moves to ${STATUSES.find(([s]) => s === r.to_status)?.[1]}`
          : "When a task's status changes";
const repeatText = (t: Pick<Template, "repeat" | "every">) => (t.repeat ? (t.every === 1 ? `Every ${UNIT[t.repeat]}` : `Every ${t.every} ${UNIT[t.repeat]}s`) : "");

function useRules(projectId: string | null) {
  const { company } = useChat();
  const [rules, setRules] = useState<Rule[] | null>(null);
  const companyId = company?.id;
  const load = useCallback(async () => {
    if (!companyId) return;
    const q = supabase.from("task_automations").select("*").eq("company_id", companyId).order("created_at");
    const { data, error } = await (projectId ? q.or(`project_id.is.null,project_id.eq.${projectId}`) : q.is("project_id", null));
    if (!error) setRules(data as Rule[]);
  }, [companyId, projectId]);
  useEffect(() => {
    // State is set after the async fetch resolves, not synchronously
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  return [rules, load] as const;
}

function RuleRow({ rule, templates, canEdit, note, onChanged }: { rule: Rule; templates: Template[]; canEdit: boolean; note?: string; onChanged: () => void }) {
  const run = async (q: PromiseLike<{ error: { message: string; code?: string } | null }>) => {
    const { error } = await q;
    if (error) showAlert(friendlyError(error), "Couldn't change this rule");
    onChanged();
  };
  const then =
    rule.action === "create_tasks"
      ? `create the tasks in “${templates.find((t) => t.id === rule.template_id)?.name ?? "a template"}”`
      : `notify the ${join(rule.recipients.map((r) => r))}${rule.email ? ", also by email" : ""}`;
  return (
    <li className="flex items-center gap-3 py-2 text-sm">
      <input type="checkbox" checked={rule.enabled} disabled={!canEdit} aria-label={`${whenText(rule)}: on`} onChange={() => run(supabase.from("task_automations").update({ enabled: !rule.enabled }).eq("id", rule.id))} />
      <span className={`min-w-0 flex-1 ${rule.enabled ? "" : "opacity-60"}`}>
        <span className="font-medium text-zinc-800">{whenText(rule)}</span>
        <span className="text-zinc-500">, {then}</span>
        {note && <span className="ml-1 text-xs text-zinc-400">· {note}</span>}
      </span>
      {canEdit && (
        <button onClick={() => run(supabase.from("task_automations").delete().eq("id", rule.id))} aria-label="Delete rule" title="Delete rule" className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-tm-surface hover:text-red-600">
          <Icon name="trash" size={14} />
        </button>
      )}
    </li>
  );
}

function AddRule({ projectId, templates, onAdded }: { projectId: string | null; templates: Template[]; onAdded: () => void }) {
  const { company } = useChat();
  const [trigger, setTrigger] = useState<Trigger>("status_changed");
  const [status, setStatus] = useState("");
  const [days, setDays] = useState(1);
  const [action, setAction] = useState<"notify" | "create_tasks">("notify");
  const [who, setWho] = useState<Who[]>(["assignee"]);
  const [email, setEmail] = useState(false);
  const [template, setTemplate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Templates belong to a project, and only a status change can start one
  const canCreate = !!projectId && trigger === "status_changed" && templates.length > 0;
  const creating = canCreate && action === "create_tasks";
  const tpl = template || templates[0]?.id;

  const add = async () => {
    setBusy(true);
    setError("");
    const { error } = await supabase.from("task_automations").insert({
      company_id: company!.id,
      project_id: projectId,
      trigger,
      to_status: trigger === "status_changed" && status ? status : null,
      days: trigger === "due_soon" ? days : 1,
      action: creating ? "create_tasks" : "notify",
      recipients: creating ? [] : who,
      email: !creating && email,
      template_id: creating ? tpl : null,
    });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    onAdded();
  };

  return (
    <div className="mt-2 space-y-2 rounded-xl bg-tm-surface p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-10 text-zinc-500">When</span>
        <select aria-label="Trigger" className={select} value={trigger} onChange={(e) => setTrigger(e.target.value as Trigger)}>
          <option value="status_changed">a task&apos;s status changes</option>
          <option value="blocked">a task is marked as blocked</option>
          <option value="due_soon">a task is due soon</option>
          <option value="overdue">a task is overdue</option>
        </select>
        {trigger === "status_changed" && (
          <select aria-label="Status" className={select} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">to any status</option>
            {STATUSES.map(([s, l]) => (
              <option key={s} value={s}>
                to {l}
              </option>
            ))}
          </select>
        )}
        {trigger === "due_soon" && (
          <label className="flex items-center gap-2">
            <input type="number" min={0} max={30} value={days} onChange={(e) => setDays(Math.min(30, Math.max(0, Math.floor(Number(e.target.value)) || 0)))} className={`${inputBase} w-20 !bg-tm-card !py-1.5`} />
            days before
          </label>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="w-10 text-zinc-500">Then</span>
        {canCreate && (
          <select aria-label="Action" className={select} value={action} onChange={(e) => setAction(e.target.value as "notify" | "create_tasks")}>
            <option value="notify">notify</option>
            <option value="create_tasks">create tasks from</option>
          </select>
        )}
        {creating ? (
          <select aria-label="Template" className={select} value={tpl} onChange={(e) => setTemplate(e.target.value)}>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        ) : (
          <>
            {!canCreate && <span>notify</span>}
            {WHO.map(([id, label]) => (
              <label key={id} className="flex items-center gap-1.5">
                <input type="checkbox" checked={who.includes(id)} onChange={(e) => setWho(e.target.checked ? [...who, id] : who.filter((x) => x !== id))} />
                {label}
              </label>
            ))}
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} />
              Also email
            </label>
          </>
        )}
      </div>
      {error && <p className="text-red-600">{error}</p>}
      <button className={btn} onClick={add} disabled={busy || (!creating && !who.length)}>
        Add rule
      </button>
    </div>
  );
}

// Admin > Task automation: rules for every project, when the daily ones go out, and scheduled reports
export function WorkspaceAutomation({ notify }: { notify: (s: string, error?: boolean) => void }) {
  const { company } = useChat();
  const [rules, reload] = useRules(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [zones] = useState(() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    return [...new Set(["UTC", Intl.DateTimeFormat().resolvedOptions().timeZone, ...all])];
  });
  const companyId = company?.id;
  useEffect(() => {
    if (!companyId) return;
    supabase
      .from("automation_settings")
      .select("*")
      .eq("company_id", companyId)
      .maybeSingle()
      .then(({ data }) => setSettings(data as Settings | null));
  }, [companyId]);

  const save = async (patch: Partial<Settings>) => {
    if (!settings) return;
    const before = settings;
    setSettings({ ...settings, ...patch });
    const { data, error } = await supabase.from("automation_settings").update(patch).eq("company_id", settings.company_id).select();
    if (error || !data?.length) {
      setSettings(before);
      notify(error ? friendlyError(error) : "Only admins can change this.", true);
    } else notify("Automation settings saved");
  };
  const zone = settings && !zones.includes(settings.timezone) ? [settings.timezone, ...zones] : zones;

  return (
    <section className="rounded-2xl border border-tm-line bg-tm-card p-5">
      <h2 className="text-sm font-semibold text-zinc-500">Task automation</h2>
      <p className="mt-0.5 mb-2 text-xs text-zinc-400">These rules cover every project. Rules for one project, task templates and repeating tasks are in that project&apos;s settings. Managers are a project&apos;s lead and admins. Being assigned a task always notifies.</p>
      <ul className="divide-y divide-tm-line">
        {rules?.map((r) => <RuleRow key={r.id} rule={r} templates={[]} canEdit onChanged={reload} />)}
        {rules?.length === 0 && <li className="py-2 text-sm text-zinc-400">No rules yet</li>}
      </ul>
      <AddRule projectId={null} templates={[]} onAdded={reload} />
      {settings && (
        <div className="mt-4 space-y-3 border-t border-tm-line pt-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span>Send reminders and create repeating tasks daily from</span>
            <select aria-label="Hour" className={select} value={settings.send_hour} onChange={(e) => save({ send_hour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                </option>
              ))}
            </select>
            <select aria-label="Time zone" className={`${select} max-w-60`} value={settings.timezone} onChange={(e) => save({ timezone: e.target.value })}>
              {zone.map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={settings.weekly_report} onChange={(e) => save({ weekly_report: e.target.checked })} />
              Weekly project report, on Mondays
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={settings.monthly_report} onChange={(e) => save({ monthly_report: e.target.checked })} />
              Monthly project report, on the 1st
            </label>
          </div>
          <p className="text-xs text-zinc-400">Reports go to workspace admins and project admins, in the app and by email, for the projects they manage.</p>
        </div>
      )}
    </section>
  );
}

// Project settings > Automation
export function ProjectAutomation({ project, canManage }: { project: Project; canManage: boolean }) {
  const { me } = useChat();
  const [rules, reloadRules] = useRules(project.id);
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState("");
  const editable = canManage && !project.archived;

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("task_templates").select("*").eq("project_id", project.id).order("name");
    if (!error) setTemplates(data as Template[]);
  }, [project.id]);
  useEffect(() => {
    // State is set after the async fetch resolves, not synchronously
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const use = async (t: Template) => {
    const { data, error } = await supabase.rpc("use_task_template", { p_template: t.id });
    if (error) return showAlert(friendlyError(error), "Couldn't create the tasks");
    setMade(`Created ${data} ${data === 1 ? "task" : "tasks"} from “${t.name}”.`);
  };
  const remove = async (t: Template) => {
    if (!(await askConfirm(`Delete “${t.name}”? Rules that use it are deleted too. Tasks already created stay.`, { title: "Delete template", confirmLabel: "Delete", danger: true }))) return;
    const { error } = await supabase.from("task_templates").delete().eq("id", t.id);
    if (error) showAlert(friendlyError(error), "Couldn't delete this template");
    load();
    reloadRules();
  };

  if (editing)
    return (
      <TemplateForm
        project={project}
        template={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          load();
        }}
      />
    );

  return (
    <div className="space-y-6">
      <section>
        <div className="flex items-center gap-2">
          <h3 className="flex-1 text-sm font-semibold">Templates and repeating tasks</h3>
          {editable && (
            <button className="text-sm font-medium text-tm-blue hover:underline" onClick={() => setEditing("new")}>
              New template
            </button>
          )}
        </div>
        {made && (
          <p role="status" className="mt-1 flex items-center gap-1 text-sm text-green-700">
            <Icon name="check" size={14} />
            {made}
          </p>
        )}
        <ul className="divide-y divide-tm-line">
          {templates?.map((t) => (
            <li key={t.id} className="flex items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{t.name}</span>
                <span className="block text-xs text-zinc-500">
                  {t.items.length} {t.items.length === 1 ? "task" : "tasks"}
                  {t.repeat && ` · ${repeatText(t)}${t.enabled && t.next_run_on ? `, next on ${calendarDate(t.next_run_on)}` : ", paused"}`}
                </span>
              </span>
              {!project.archived && (
                <button className={`${btnGhost} !px-3 !py-1.5 text-xs`} onClick={() => use(t)}>
                  Create now
                </button>
              )}
              {editable && (
                <>
                  <button onClick={() => setEditing(t)} title="Edit template" aria-label={`Edit ${t.name}`} className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-tm-surface hover:text-tm-blue">
                    <Icon name="pencil" size={14} />
                  </button>
                  <button onClick={() => remove(t)} title="Delete template" aria-label={`Delete ${t.name}`} className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-tm-surface hover:text-red-600">
                    <Icon name="trash" size={14} />
                  </button>
                </>
              )}
            </li>
          ))}
          {templates?.length === 0 && <li className="py-2 text-sm text-zinc-400">No templates yet. A template creates one or more tasks at once, now or on a schedule.</li>}
        </ul>
      </section>
      <section>
        <div className="flex items-center gap-2">
          <h3 className="flex-1 text-sm font-semibold">Rules</h3>
          {editable && !adding && (
            <button className="text-sm font-medium text-tm-blue hover:underline" onClick={() => setAdding(true)}>
              New rule
            </button>
          )}
        </div>
        <ul className="divide-y divide-tm-line">
          {rules?.map((r) => (
            <RuleRow key={r.id} rule={r} templates={templates ?? []} canEdit={!!r.project_id && editable} note={r.project_id ? undefined : isAdmin(me) ? "all projects, change it in Admin" : "all projects"} onChanged={reloadRules} />
          ))}
          {rules?.length === 0 && <li className="py-2 text-sm text-zinc-400">No rules yet</li>}
        </ul>
        {adding && (
          <AddRule
            projectId={project.id}
            templates={templates ?? []}
            onAdded={() => {
              setAdding(false);
              reloadRules();
            }}
          />
        )}
      </section>
    </div>
  );
}

const blank = (): Item & { key: string } => ({ key: crypto.randomUUID(), title: "", type: "task", priority: "medium", assignee_id: null, due_in_days: null });
const localToday = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

function TemplateForm({ project, template, onClose, onSaved }: { project: Project; template: Template | null; onClose: () => void; onSaved: () => void }) {
  const { profiles } = useChat();
  const [name, setName] = useState(template?.name ?? "");
  const [items, setItems] = useState(() => (template ? template.items.map((i) => ({ ...i, key: crypto.randomUUID() })) : [blank()]));
  const [repeat, setRepeat] = useState<string>(template?.repeat ?? "");
  const [every, setEvery] = useState(template?.every ?? 1);
  const [starts, setStarts] = useState(template?.starts_on ?? localToday());
  const [enabled, setEnabled] = useState(template?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inProject = (id?: string | null) => !!id && project.project_members.some((m) => m.user_id === id);
  const set = (key: string, patch: Partial<Item>) => setItems(items.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const row = {
      name: name.trim(),
      items: items.map((i) => {
        const { key, ...rest } = i;
        void key;
        return { ...rest, title: i.title.trim(), assignee_id: inProject(i.assignee_id) ? i.assignee_id : null };
      }),
      repeat: repeat || null,
      every: repeat ? every : 1,
      starts_on: repeat ? starts : null,
      enabled,
    };
    const { error } = await (template ? supabase.from("task_templates").update(row).eq("id", template.id) : supabase.from("task_templates").insert({ ...row, project_id: project.id }));
    setBusy(false);
    if (error) setError(friendlyError(error));
    else onSaved();
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <label className="block text-sm font-medium">
        Template name
        <input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Release checklist" className={`${input} mt-1.5`} />
      </label>
      <div className="space-y-2">
        <div className="text-sm font-medium">Tasks</div>
        {items.map((i, n) => (
          <div key={i.key} className="space-y-2 rounded-xl border border-tm-line p-3">
            <div className="flex items-center gap-2">
              <input required maxLength={300} aria-label={`Task ${n + 1} summary`} value={i.title} onChange={(e) => set(i.key, { title: e.target.value })} placeholder="What needs to be done?" className={`${input} !py-2`} />
              {items.length > 1 && (
                <button type="button" onClick={() => setItems(items.filter((x) => x.key !== i.key))} aria-label={`Remove task ${n + 1}`} className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-tm-surface hover:text-red-600">
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
            <textarea rows={2} maxLength={20000} aria-label={`Task ${n + 1} description`} value={i.description ?? ""} onChange={(e) => set(i.key, { description: e.target.value })} placeholder="Description (optional)" className={`${input} resize-y !py-2`} />
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <select aria-label="Type" className={select} value={i.type} onChange={(e) => set(i.key, { type: e.target.value as TaskType })}>
                {TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              <select aria-label="Priority" className={select} value={i.priority} onChange={(e) => set(i.key, { priority: e.target.value as TaskPriority })}>
                {PRIORITIES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <select aria-label="Assignee" className={`${select} max-w-44`} value={inProject(i.assignee_id) ? i.assignee_id! : ""} onChange={(e) => set(i.key, { assignee_id: e.target.value || null })}>
                <option value="">Unassigned</option>
                {project.project_members.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {displayName(profiles[m.user_id])}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-1.5 text-zinc-500">
                Due after
                <input type="number" min={0} max={999} value={i.due_in_days ?? ""} onChange={(e) => set(i.key, { due_in_days: e.target.value === "" ? null : Math.min(999, Math.max(0, Math.floor(Number(e.target.value)))) })} placeholder="–" className={`${inputBase} w-18 !px-2 !py-1.5`} />
                days
              </label>
            </div>
          </div>
        ))}
        {items.length < 30 && (
          <button type="button" className="flex items-center gap-1 text-sm font-medium text-tm-blue hover:underline" onClick={() => setItems([...items, blank()])}>
            <Icon name="plus" size={14} />
            Add a task
          </button>
        )}
      </div>
      <div className="space-y-2 text-sm">
        <div className="font-medium">Repeat</div>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Repeat" className={select} value={repeat} onChange={(e) => setRepeat(e.target.value)}>
            <option value="">Doesn&apos;t repeat</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
          {repeat && (
            <>
              <label className="flex items-center gap-1.5">
                every
                <input type="number" required min={1} max={52} value={every} onChange={(e) => setEvery(Math.min(52, Math.max(1, Math.floor(Number(e.target.value)) || 1)))} className={`${inputBase} w-18 !px-2 !py-1.5`} />
                {UNIT[repeat as keyof typeof UNIT]}s
              </label>
              <label className="flex items-center gap-1.5">
                from
                <input type="date" required value={starts} onChange={(e) => setStarts(e.target.value)} className={`${inputBase} !px-2 !py-1.5`} />
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                On
              </label>
            </>
          )}
        </div>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnGhost} onClick={onClose}>
          Cancel
        </button>
        <button className={btn} disabled={busy || !name.trim() || items.some((i) => !i.title.trim())}>
          {busy ? "Saving…" : "Save template"}
        </button>
      </div>
    </form>
  );
}
