"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  supabase,
  displayName,
  isAdmin,
  type Message,
  type FieldValue,
  type ProjectField,
  type TaskAttachment,
  type TaskLink,
  type Project,
  type Task,
  type TaskActivity,
  type TaskComment,
  type TaskPriority,
  type TaskStatus,
  type TaskType,
} from "@/lib/supabase";
import { calendarDate, dayLabel, fullDate, timeOf } from "@/lib/format";
import { Avatar, askConfirm, askText, CardSkeleton, showAlert, Modal, Tabs, btn, btnGhost, input } from "../ui";
import { Icon, type IconName } from "../icons";
import { useChat } from "./store";
import { EmptyState, MobileBack, ViewShell } from "./Views";
import { ColumnColor } from "./ColumnColor";
import { CommentText, MentionInput, useMentionable } from "./TaskMentions";
import { nameMentions, resolveMentions } from "@/lib/mentions";
import { appHref } from "@/lib/domains";
import { suggestTask, taskFromMessage } from "@/lib/message-task";
import { cardTint, columnTint, datesLabel, dueLabel, dueSort, historyField, overdue, type TaskDates } from "@/lib/tasks";
import { AssigneePicker, AssigneeStack, assigneeNames, ChecklistCount, Checklists, DatesFields, LabelChip, Labels, Markdown, MarkdownEditor, useChecklists } from "./TaskDetails";
import { FieldChips, ProjectFields, TaskFields } from "./TaskFields";
import { AttachmentCount, Attachments, CardColorPicker, CoverPicker, TaskCover } from "./TaskFiles";
import { ProjectAutomation } from "./Automation";
import { TaskLinks } from "./Integrations";

// Jira-style projects and tasks; tables and rules in supabase/migrations/*_projects_tasks.sql

export const STATUSES: [TaskStatus, string][] = [
  ["todo", "To do"],
  ["in_progress", "In progress"],
  ["in_review", "In review"],
  ["done", "Done"],
];
const statusLabel = Object.fromEntries(STATUSES) as Record<TaskStatus, string>;
const statusStyle: Record<TaskStatus, string> = {
  todo: "bg-zinc-100 text-zinc-700",
  in_progress: "bg-tm-blue-light text-tm-blue-dark",
  in_review: "bg-amber-50 text-amber-700",
  done: "bg-tm-green-light text-green-700",
};

export const PRIORITIES: { id: TaskPriority; label: string; icon: IconName; color: string }[] = [
  { id: "highest", label: "Highest", icon: "chevronsUp", color: "text-red-600" },
  { id: "high", label: "High", icon: "chevronUp", color: "text-orange-500" },
  { id: "medium", label: "Medium", icon: "equal", color: "text-amber-500" },
  { id: "low", label: "Low", icon: "chevronDown", color: "text-tm-blue" },
  { id: "lowest", label: "Lowest", icon: "chevronsDown", color: "text-sky-400" },
];
const priorityOf = (p: TaskPriority) => PRIORITIES.find((x) => x.id === p)!;
const priorityRank = Object.fromEntries(PRIORITIES.map((p, i) => [p.id, i])) as Record<TaskPriority, number>;

export const TYPES: { id: TaskType; label: string; icon: IconName; bg: string }[] = [
  { id: "task", label: "Task", icon: "check", bg: "bg-tm-blue" },
  { id: "bug", label: "Bug", icon: "bug", bg: "bg-red-500" },
  { id: "story", label: "Story", icon: "bookmark", bg: "bg-tm-green" },
  { id: "epic", label: "Epic", icon: "zap", bg: "bg-purple-500" },
];
const typeOf = (t: TaskType) => TYPES.find((x) => x.id === t)!;

const when = (iso: string) => (dayLabel(iso) === "Today" ? timeOf(iso) : `${dayLabel(iso)} ${timeOf(iso)}`);

// A suggested key from a project name: initials of several words, or the start of one
const suggestKey = (name: string) => {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const k = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "");
  return k.replace(/^[0-9]+/, "").slice(0, words.length > 1 ? 5 : 4);
};

export const TypeIcon = ({ type, size = 16 }: { type: TaskType; size?: number }) => {
  const t = typeOf(type);
  return (
    <span title={t.label} className={`inline-flex shrink-0 items-center justify-center rounded text-white ${t.bg}`} style={{ width: size, height: size }}>
      <Icon name={t.icon} size={size * 0.7} />
    </span>
  );
};

const PriorityIcon = ({ priority, size = 16 }: { priority: TaskPriority; size?: number }) => {
  const p = priorityOf(priority);
  return (
    <span title={`${p.label} priority`} className={p.color}>
      <Icon name={p.icon} size={size} />
    </span>
  );
};

const BlockedChip = ({ reason }: { reason: string }) => (
  <span title={reason ? `Blocked: ${reason}` : "Blocked"} className="flex shrink-0 items-center gap-0.5 rounded bg-red-50 px-1 text-[11px] font-semibold text-red-600">
    <Icon name="ban" size={11} />
    Blocked
  </span>
);

export const KeyBadge = ({ project, size = 32 }: { project: Pick<Project, "key" | "name">; size?: number }) => (
  <span
    className="flex shrink-0 items-center justify-center rounded-lg bg-tm-blue font-bold text-tm-on-blue"
    style={{ width: size, height: size, fontSize: size * (project.key.length > 3 ? 0.28 : 0.34) }}
    title={project.name}
  >
    {project.key.slice(0, 4)}
  </span>
);

// Whether the user can change a project's settings and people
export function useCanManage(project?: Project) {
  const { me } = useChat();
  return !!project && (isAdmin(me) || project.project_members.some((m) => m.user_id === me.id && m.role === "admin"));
}

// Chosen people as chips plus a name search over the company's active members
function PeoplePicker({ value, onChange, exclude = [] }: { value: string[]; onChange: (ids: string[]) => void; exclude?: string[] }) {
  const { profiles, members } = useChat();
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const matches = needle
    ? Object.values(profiles)
        .filter((p) => members[p.id]?.status === "active" && !value.includes(p.id) && !exclude.includes(p.id))
        .filter((p) => `${displayName(p)} ${p.username}`.toLowerCase().includes(needle))
        .slice(0, 6)
    : [];
  return (
    <div>
      {value.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {value.map((id) => (
            <span key={id} className="flex items-center gap-1.5 rounded-full border border-tm-line bg-tm-surface py-0.5 pr-1 pl-0.5 text-sm">
              <Avatar profile={profiles[id]} size={20} />
              {displayName(profiles[id])}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} className="rounded-full p-0.5 text-zinc-400 hover:text-zinc-700" aria-label={`Remove ${displayName(profiles[id])}`}>
                <Icon name="x" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Add people by name" className={input} />
      {matches.length > 0 && (
        <div className="mt-1 space-y-0.5">
          {matches.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                onChange([...value, p.id]);
                setQ("");
              }}
              className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-sm transition hover:bg-tm-surface"
            >
              <Avatar profile={p} size={24} />
              <span className="flex-1 truncate">{displayName(p)}</span>
              <span className="text-xs text-zinc-400">@{p.username}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Projects ------------------------------------------------------------------

const KEY_RULE = /^[A-Z][A-Z0-9]{1,9}$/;

// create_project's errors are lowercase database text ("a project with key WEB already exists"); say them in the
// app's own words, and what to do about them
const projectError = (msg: string, key: string, known: boolean) => {
  // A key held by a project the user can't see is only "not available": naming it as taken would reveal that project
  if (/already exists/i.test(msg)) return known ? `${key} is already used by another project. Pick a different key.` : `${key} isn't available. Pick a different key.`;
  if (/key must be/i.test(msg)) return "The key must be 2-10 letters or digits and start with a letter.";
  if (/guests cannot/i.test(msg)) return "Guests can't create projects. Ask a member of your workspace to create it.";
  if (/name/i.test(msg) && /check/i.test(msg)) return "Give the project a name (up to 80 characters).";
  return `Couldn't create the project. ${msg.charAt(0).toUpperCase()}${msg.slice(1)}${/[.!?]$/.test(msg) ? "" : "."}`;
};

export function CreateProject({ onClose }: { onClose: () => void }) {
  const { reloadProjects, openProject } = useChat();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyEdited, setKeyEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [people, setPeople] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // The error belongs to what was submitted: changing the name or key clears it, so a fixed field doesn't stay red
  const [error, setError] = useState("");
  const shownKey = keyEdited ? key : suggestKey(name);
  const keyValid = KEY_RULE.test(shownKey);
  // Whether the shown key is already used in this workspace, checked as it's typed (project_key_taken returns only
  // a yes/no for that exact key, nothing about the project that has it)
  const [taken, setTaken] = useState<{ key: string; taken: boolean } | null>(null);
  const keyTaken = taken?.key === shownKey && taken.taken;
  useEffect(() => {
    if (!keyValid) return;
    let alive = true;
    const t = setTimeout(
      () =>
        supabase.rpc("project_key_taken", { p_key: shownKey }).then(({ data, error }) => {
          if (alive && !error) setTaken({ key: shownKey, taken: !!data });
        }),
      300,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [shownKey, keyValid]);
  const keyProblem = !shownKey
    ? ""
    : !keyValid
      ? shownKey.length < 2
        ? "The key needs at least 2 characters."
        : "The key must start with a letter."
      : keyTaken
        ? `${shownKey} is already used by another project. Pick a different key.`
        : "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { data, error } = await supabase.rpc("create_project", { p_name: name.trim(), p_key: shownKey, p_description: description.trim(), p_members: people });
    if (error) {
      setError(projectError(error.message, shownKey, keyTaken));
      return setBusy(false);
    }
    await reloadProjects();
    openProject(data);
    onClose();
  }

  return (
    <Modal title="Create a project" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-[1fr_7rem] gap-2">
          <label className="block text-sm font-medium">
            Name
            <input
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
              placeholder="Website relaunch"
              className={`${input} mt-1.5`}
            />
          </label>
          <label className="block text-sm font-medium">
            Key
            <input
              required
              maxLength={10}
              value={shownKey}
              onChange={(e) => {
                setKeyEdited(true);
                setKey(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""));
                setError("");
              }}
              aria-invalid={!!keyProblem}
              placeholder="WEB"
              className={`${input} mt-1.5 font-mono uppercase`}
            />
          </label>
        </div>
        {keyProblem ? (
          <p className="-mt-2 text-xs text-red-600">{keyProblem}</p>
        ) : (
          <p className="-mt-2 text-xs text-zinc-500">Tasks are numbered with the key, like {shownKey || "WEB"}-1. It can&apos;t be changed later.</p>
        )}
        <textarea value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} placeholder="What is this project about? (optional)" rows={3} className={`${input} resize-none`} />
        <div>
          <div className="mb-1.5 text-sm font-medium">People</div>
          <PeoplePicker value={people} onChange={setPeople} />
          <p className="mt-1.5 text-xs text-zinc-500">You&apos;ll be the project admin. Tasks can be assigned to anyone in the project.</p>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnGhost} onClick={onClose}>
            Cancel
          </button>
          <button className={btn} disabled={busy || !name.trim() || !keyValid || keyTaken}>
            {busy ? "Creating…" : "Create project"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// Projects this person left or deleted themselves in this session: losing them needs no explaining
const leftOnPurpose = new Set<string>();

export function ProjectsView() {
  const { company, projectId, projects } = useChat();
  // The open board, remembered so that when it disappears from under the person (someone removed them from the
  // project, or deleted it) the list they land on says why, instead of the board just closing
  const [open, setOpen] = useState<Pick<Project, "id" | "name" | "company_id"> | null>(null);
  const [lost, setLost] = useState("");
  const current = projectId ? projects.find((p) => p.id === projectId) : undefined;
  if (current && (open?.id !== current.id || open.name !== current.name)) setOpen({ id: current.id, name: current.name, company_id: current.company_id });
  if (!projectId && open) {
    setOpen(null);
    // Only while still in that company: switching workspaces closes the board too
    if (!projects.some((p) => p.id === open.id) && company?.id === open.company_id && !leftOnPurpose.has(open.id)) setLost(open.name);
  }
  if (projectId && lost) setLost("");
  return projectId ? <ProjectBoard key={projectId} projectId={projectId} /> : <ProjectList notice={lost} onDismiss={() => setLost("")} />;
}

function ProjectList({ notice, onDismiss }: { notice: string; onDismiss: () => void }) {
  const { me, profiles, projects, openProject } = useChat();
  const [creating, setCreating] = useState(false);
  // null until the first load, so the cards don't claim "0 open · 0 done" meanwhile
  const [counts, setCounts] = useState<Record<string, { open: number; done: number; mine: number }> | null>(null);
  const ids = projects.map((p) => p.id).join(",");

  // Counts follow task changes live (RLS limits the events to tasks this person can see); bursts reload once
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      supabase
        .from("tasks")
        .select("project_id,status,assignee_ids")
        .in("project_id", ids.split(","))
        .then(({ data, error }) => {
          if (!alive || error) return;
          const next: Record<string, { open: number; done: number; mine: number }> = {};
          for (const t of data ?? []) {
            const c = (next[t.project_id] ??= { open: 0, done: 0, mine: 0 });
            if (t.status === "done") c.done++;
            else {
              c.open++;
              if (t.assignee_ids.includes(me.id)) c.mine++;
            }
          }
          setCounts(next);
        });
    load();
    const ch = supabase
      .channel(`project-counts:${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, () => {
        clearTimeout(timer);
        timer = setTimeout(load, 400);
      })
      .subscribe();
    return () => {
      alive = false;
      clearTimeout(timer);
      supabase.removeChannel(ch);
    };
  }, [ids, me.id]);

  const active = projects.filter((p) => !p.archived);
  const archived = projects.filter((p) => p.archived);

  const card = (p: Project) => {
    const c = counts?.[p.id] ?? { open: 0, done: 0, mine: 0 };
    const total = c.open + c.done;
    const inIt = p.project_members.some((m) => m.user_id === me.id);
    return (
      <button key={p.id} onClick={() => openProject(p.id)} className="tm-fade-up flex flex-col gap-3 rounded-2xl border border-tm-line bg-tm-card p-4 text-left transition hover:-translate-y-px hover:border-tm-blue/30">
        <div className="flex items-center gap-3">
          <KeyBadge project={p} size={36} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold">{p.name}</div>
            <div className="truncate text-xs text-zinc-400">
              {p.key} · Lead: {p.lead_id ? displayName(profiles[p.lead_id]) : "none"}
              {!inIt && " · You're not in this project"}
            </div>
          </div>
        </div>
        {p.description && <p className="line-clamp-2 text-sm text-zinc-600">{p.description}</p>}
        <div>
          <div className="h-1.5 overflow-hidden rounded-full bg-tm-surface">
            <div className="h-full rounded-full bg-tm-green transition-all" style={{ width: `${total ? (c.done / total) * 100 : 0}%` }} />
          </div>
          <div className="mt-1.5 flex items-center gap-2 text-xs text-zinc-500">
            <span className="flex-1">
              {counts ? `${c.open} open · ${c.done} done${c.mine ? ` · ${c.mine} assigned to you` : ""}` : "Loading tasks…"}
            </span>
            <span className="flex -space-x-1.5">
              {p.project_members.slice(0, 5).map((m) => (
                <span key={m.user_id} className="rounded-[30%] ring-2 ring-tm-ring">
                  <Avatar profile={profiles[m.user_id]} size={20} />
                </span>
              ))}
            </span>
            {p.project_members.length > 5 && <span>+{p.project_members.length - 5}</span>}
          </div>
        </div>
      </button>
    );
  };

  return (
    <ViewShell
      icon="folder"
      title="Projects"
      subtitle="Plan and track work with your team"
      action={
        me.role !== "guest" && (
          <button onClick={() => setCreating(true)} className={`${btn} flex items-center gap-1.5`}>
            <Icon name="plus" size={16} />
            <span className="hidden sm:inline">Create project</span>
          </button>
        )
      }
    >
      {notice && (
        <div role="status" className="mb-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">You no longer have access to {notice}. You were removed from the project, or it was deleted.</span>
          <button onClick={onDismiss} className="shrink-0 rounded p-0.5 text-amber-700 hover:bg-amber-100" aria-label="Dismiss">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      {projects.length === 0 && <EmptyState icon="folder" text="No projects yet. Create one, add your team and start assigning tasks." />}
      <div className="grid gap-2 lg:grid-cols-2">{active.map(card)}</div>
      {archived.length > 0 && <div className="pt-4 text-xs font-semibold tracking-wide text-zinc-400 uppercase">Archived</div>}
      <div className="grid gap-2 opacity-70 lg:grid-cols-2">{archived.map(card)}</div>
      {creating && <CreateProject onClose={() => setCreating(false)} />}
    </ViewShell>
  );
}

// Keeps a list of tasks in sync with the database: inserts and updates matching `filter`, deletes by id
// The tasks are kept with the query they came from: when the query changes (My tasks switching from "Assigned to me"
// to "Reported by me") the old list is not shown as the new one while it loads, which read as the wrong tasks for a
// second or two. Until the new query answers, the list is null (loading).
function useLiveTasks(load: () => PromiseLike<{ data: unknown }>, filter: string | undefined, deps: unknown[]) {
  const query = deps.map(String).join("|");
  const [state, setState] = useState<{ query: string; tasks: Task[] | null }>({ query, tasks: null });
  const tasks = state.query === query ? state.tasks : null;
  const setTasks = useCallback(
    (fn: (ts: Task[] | null) => Task[] | null) => setState((s) => (s.query === query ? { query, tasks: fn(s.tasks) } : s)),
    [query],
  );
  useEffect(() => {
    let alive = true;
    const fetch = () =>
      load().then(({ data }) => {
        if (alive) setState({ query, tasks: (data as Task[]) ?? [] });
      });
    fetch();
    const ch = supabase
      .channel(`tasks:${filter ?? "all"}:${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "tasks", filter }, () => fetch())
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "tasks", filter }, () => fetch())
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "tasks" }, ({ old }) =>
        setState((s) => (s.query === query ? { query, tasks: s.tasks?.filter((t) => t.id !== (old as Task).id) ?? s.tasks } : s)),
      )
      .subscribe();
    return () => {
      alive = false;
      supabase.removeChannel(ch);
    };
    // The caller lists what the query depends on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return [tasks, setTasks] as const;
}

type Mode = "board" | "list";
// A task, with its project when shown outside that project's board
type TaskRow = Task & { projects?: Pick<Project, "key" | "name" | "archived" | "project_labels" | "project_fields"> | null };
// An archived project's tasks are read-only (the database refuses changes too: archived_project_guard)
const locked = (t: TaskRow, project?: Project) => !!(project?.archived ?? t.projects?.archived);

// Board or list, remembered per view in this browser
function useMode(storageKey: string, fallback: Mode) {
  const [mode, setModeState] = useState<Mode>(() => {
    try {
      const v = localStorage.getItem(storageKey);
      return v === "list" || v === "board" ? v : fallback;
    } catch {
      return fallback;
    }
  });
  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem(storageKey, m);
    } catch {}
  };
  return [mode, setMode] as const;
}

function ModeToggle({ mode, onChange }: { mode: Mode; onChange: (m: Mode) => void }) {
  return (
    <span className="flex rounded-xl bg-tm-surface p-1">
      {(["board", "list"] as const).map((m) => (
        <button
          key={m}
          onClick={() => onChange(m)}
          title={m === "board" ? "Board" : "List"}
          aria-pressed={mode === m}
          className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-sm font-medium transition ${mode === m ? "tm-raised bg-tm-card text-tm-blue" : "text-zinc-500 hover:text-zinc-800"}`}
        >
          <Icon name={m === "board" ? "kanban" : "list"} size={15} />
          <span className="hidden lg:inline">{m === "board" ? "Board" : "List"}</span>
        </button>
      ))}
    </span>
  );
}

function ProjectBoard({ projectId }: { projectId: string }) {
  const { me, profiles, projects, openProject, openTask } = useChat();
  const project = projects.find((p) => p.id === projectId)!;
  const canManage = useCanManage(project);
  const inProject = project.project_members.some((m) => m.user_id === me.id);
  const [tasks, setTasks] = useLiveTasks(() => supabase.from("tasks").select("*").eq("project_id", projectId).order("position"), `project_id=eq.${projectId}`, [projectId]);
  const [mode, setMode] = useMode("tm:board-mode", "board");
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<string[]>([]);
  const [type, setType] = useState<TaskType | "">("");
  const [creating, setCreating] = useState<TaskStatus | null>(null);
  const [settings, setSettings] = useState(false);

  const needle = q.trim().toLowerCase();
  const shown = (tasks ?? []).filter(
    (t) =>
      (!needle || `${project.key}-${t.number} ${t.title} ${t.labels.join(" ")}`.toLowerCase().includes(needle)) &&
      (!people.length || (t.assignee_ids.length ? t.assignee_ids.some((id) => people.includes(id)) : people.includes("none"))) &&
      (!type || t.type === type),
  );
  const filtering = !!(needle || people.length || type);

  // Optimistic: the board moves the card at once and the database catches up
  const update = async (id: string, patch: Partial<Task>) => {
    setTasks((ts) => ts?.map((t) => (t.id === id ? { ...t, ...patch } : t)) ?? ts);
    const { error } = await supabase.from("tasks").update(patch).eq("id", id);
    if (error) showAlert(taskError(error.message));
  };
  const add = (t: Task) => setTasks((ts) => (ts?.some((x) => x.id === t.id) ? ts : [...(ts ?? []), t]));

  const toggle = (id: string) => setPeople(people.includes(id) ? people.filter((x) => x !== id) : [...people, id]);
  const clearFilters = () => {
    setQ("");
    setPeople([]);
    setType("");
  };
  const canAdd = (inProject || canManage) && !project.archived;
  // An empty project and a filter that hides every task need different ways forward
  const empty =
    tasks?.length === 0 ? (
      <div className="flex flex-col items-center gap-3 py-20 text-center text-sm text-zinc-400">
        <Icon name="checkSquare" size={36} className="text-zinc-300" />
        {project.archived ? "This archived project has no tasks." : "No tasks in this project yet."}
        {canAdd && (
          <button onClick={() => setCreating("todo")} className={`${btn} flex items-center gap-1.5`}>
            <Icon name="plus" size={16} />
            Create a task
          </button>
        )}
      </div>
    ) : (
      <div className="flex flex-col items-center gap-3 py-20 text-center text-sm text-zinc-400">
        <Icon name="search" size={36} className="text-zinc-300" />
        No tasks match these filters.
        <button onClick={clearFilters} className={btnGhost}>
          Clear filters
        </button>
      </div>
    );

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-tm-line px-3 md:px-6">
        <MobileBack onClick={() => openProject(null)} />
        <button onClick={() => openProject(null)} className="hidden text-sm text-zinc-500 transition hover:text-tm-blue md:inline">
          Projects
        </button>
        <span className="hidden text-zinc-300 md:inline">/</span>
        <KeyBadge project={project} size={24} />
        <span className="min-w-0 truncate text-lg font-semibold">{project.name}</span>
        {project.archived && <span className="shrink-0 rounded-md bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500">Archived</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {/* On phones too (icons only there): list mode is the easier read on a narrow screen */}
          <ModeToggle mode={mode} onChange={setMode} />
          <button onClick={() => setSettings(true)} title="Project settings and people" className="rounded-lg p-2 text-zinc-500 transition hover:bg-tm-surface hover:text-tm-blue">
            <Icon name={canManage ? "settings" : "users"} size={18} />
          </button>
          {canAdd && (
            <button onClick={() => setCreating("todo")} className={`${btn} flex items-center gap-1.5`}>
              <Icon name="plus" size={16} />
              <span className="hidden sm:inline">Create</span>
            </button>
          )}
        </span>
      </header>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-tm-line px-3 py-2 md:px-6">
        <div className="flex w-full items-center gap-2 rounded-xl border border-tm-line bg-tm-surface px-3 py-1.5 sm:w-56">
          <Icon name="search" size={15} className="text-zinc-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search this board" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
        </div>
        <div className="flex items-center -space-x-1">
          {project.project_members.map((m) => (
            <button
              key={m.user_id}
              onClick={() => toggle(m.user_id)}
              title={displayName(profiles[m.user_id])}
              className={`rounded-[30%] ring-2 transition hover:z-10 hover:-translate-y-0.5 ${people.includes(m.user_id) ? "z-10 ring-tm-blue" : "ring-tm-ring"}`}
            >
              <Avatar profile={profiles[m.user_id]} size={28} />
            </button>
          ))}
          <button
            onClick={() => toggle("none")}
            title="Unassigned"
            className={`flex h-7 w-7 items-center justify-center rounded-[30%] bg-zinc-100 text-zinc-400 ring-2 transition hover:z-10 hover:-translate-y-0.5 ${people.includes("none") ? "z-10 ring-tm-blue" : "ring-tm-ring"}`}
          >
            <Icon name="users" size={14} />
          </button>
        </div>
        <button
          onClick={() => setPeople(people.length === 1 && people[0] === me.id ? [] : [me.id])}
          className={`rounded-lg px-2.5 py-1 text-sm transition ${people.length === 1 && people[0] === me.id ? "bg-tm-blue-light font-medium text-tm-blue" : "text-zinc-600 hover:bg-tm-surface"}`}
        >
          Only my tasks
        </button>
        <select value={type} onChange={(e) => setType(e.target.value as TaskType | "")} className="rounded-lg bg-transparent px-1.5 py-1 text-sm text-zinc-600 outline-none hover:bg-tm-surface">
          <option value="">All types</option>
          {TYPES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        {filtering && (
          <button onClick={clearFilters} className="text-sm text-zinc-400 transition hover:text-zinc-700">
            Clear filters
          </button>
        )}
      </div>

      {project.archived && (
        <p className="shrink-0 border-b border-tm-line bg-tm-surface px-3 py-2 text-sm text-zinc-500 md:px-6">
          This project is archived, so its tasks are read-only.{canManage && " Restore it in Project settings to make changes."}
        </p>
      )}
      {!tasks ? (
        <div className="p-3 md:p-6">
          <CardSkeleton />
        </div>
      ) : mode === "board" ? (
        <Board project={project} tasks={shown} all={tasks} canAdd={canAdd} onMove={update} onAdded={add} />
      ) : (
        <TaskTable project={project} tasks={shown} onUpdate={update} onOpen={openTask} empty={empty} />
      )}

      {creating && <CreateTask projectId={projectId} status={creating} onClose={() => setCreating(null)} onCreated={add} />}
      {settings && <ProjectSettings project={project} onClose={() => setSettings(false)} />}
    </>
  );
}

// Without a project (My tasks) the board spans projects: dragging changes the status only, since
// positions order cards within one project's columns
function Board({
  project,
  tasks,
  all,
  canAdd,
  onMove,
  onAdded,
  className = "flex min-h-0 flex-1 snap-x snap-proximity scroll-px-3 gap-3 overflow-x-auto p-3 md:snap-none md:p-4",
}: {
  project?: Project;
  tasks: TaskRow[];
  all: TaskRow[];
  canAdd: boolean;
  onMove: (id: string, patch: Partial<Task>) => void;
  onAdded?: (t: Task) => void;
  className?: string;
}) {
  const { reloadProjects } = useChat();
  const canPaint = useCanManage(project) && !project?.archived;
  // Shown at once; null again when the saved colors are loaded. The pickers wait meanwhile.
  const [painting, setPainting] = useState<Project["column_colors"] | null>(null);
  const colors = painting ?? project?.column_colors ?? {};
  const paint = async (s: TaskStatus, color: string | null) => {
    if (!project) return;
    const next = { ...colors };
    if (color) next[s] = color;
    else delete next[s];
    setPainting(next);
    const { error } = await supabase.from("projects").update({ column_colors: next }).eq("id", project.id);
    if (error) showAlert(error.message, "Couldn't change the color");
    else await reloadProjects();
    setPainting(null);
  };
  const [drag, setDrag] = useState<string | null>(null);
  // Where the dragged card would land: before a card, or at the end of a column (before = null)
  const [over, setOver] = useState<{ status: TaskStatus; before: string | null } | null>(null);

  // Across projects the cards keep the order they came in (most recently updated first)
  const column = (s: TaskStatus) => {
    const col = tasks.filter((t) => t.status === s);
    return project ? col.sort((a, b) => a.position - b.position) : col;
  };

  const drop = () => {
    const task = all.find((t) => t.id === drag);
    if (task && over && !project) {
      if (task.status !== over.status) onMove(task.id, { status: over.status });
    } else if (task && over) {
      // Position between the neighbours in the full column, so hidden (filtered) cards keep their order
      const col = all.filter((t) => t.status === over.status && t.id !== task.id).sort((a, b) => a.position - b.position);
      const i = over.before ? col.findIndex((t) => t.id === over.before) : col.length;
      const prev = col[i - 1];
      const next = col[i];
      const position = prev && next ? (prev.position + next.position) / 2 : next ? next.position - 1 : prev ? prev.position + 1 : Date.now() / 1000;
      if (task.status !== over.status || position !== task.position) onMove(task.id, { status: over.status, position });
    }
    setDrag(null);
    setOver(null);
  };

  return (
    <div className={className}>
      {STATUSES.map(([s, label]) => {
        const items = column(s);
        const target = drag && over?.status === s;
        return (
          <section
            key={s}
            onDragOver={(e) => {
              if (!drag) return;
              e.preventDefault();
              // Cards stop the event, so this is the empty space below them: the end of the column
              if (over?.status !== s || over.before !== null) setOver({ status: s, before: null });
            }}
            onDrop={(e) => {
              e.preventDefault();
              drop();
            }}
            // From md up the four columns share the width (between 14rem and 20rem each) instead of a fixed 18rem, which
            // was wider than the content area beside the sidebar on a 1536px window and always clipped "Done"
            style={target ? undefined : { background: columnTint(colors[s]) }}
            className={`relative flex w-[min(17rem,calc(100vw-3rem))] shrink-0 snap-start flex-col rounded-2xl transition md:w-auto md:max-w-80 md:min-w-56 md:flex-1 ${target ? "bg-tm-blue-light/70" : "bg-tm-surface"}`}
          >
            <div className="flex items-center gap-2 px-3 pt-3 pb-2">
              <span className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">{label}</span>
              <span className="rounded-full bg-tm-card px-1.5 text-xs font-semibold text-zinc-500">{items.length}</span>
              {s === "done" && <Icon name="check" size={14} className="text-tm-green" />}
              {canPaint && <ColumnColor label={label} value={colors[s]} onChange={(c) => paint(s, c)} disabled={!!painting} />}
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-2">
              {items.map((t) => (
                <div
                  key={t.id}
                  onDragOver={(e) => {
                    if (!drag) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const r = e.currentTarget.getBoundingClientRect();
                    const before = e.clientY < r.top + r.height / 2 ? t.id : (items[items.indexOf(t) + 1]?.id ?? null);
                    if (over?.status !== s || over.before !== before) setOver({ status: s, before });
                  }}
                >
                  {project && target && over?.before === t.id && drag !== t.id && <div className="mb-2 h-0.5 rounded-full bg-tm-blue" />}
                  <TaskCard project={project} task={t} dragging={drag === t.id} onDragStart={() => setDrag(t.id)} onDragEnd={() => (setDrag(null), setOver(null))} />
                </div>
              ))}
              {project && target && over?.before === null && <div className="h-0.5 rounded-full bg-tm-blue" />}
              {items.length === 0 && !drag && <p className="px-2 py-6 text-center text-xs text-zinc-500">No tasks</p>}
            </div>
            {canAdd && project && onAdded && <QuickAdd project={project} status={s} after={all.filter((t) => t.status === s)} onAdded={onAdded} />}
          </section>
        );
      })}
    </div>
  );
}

function TaskCard({ project, task, dragging, onDragStart, onDragEnd }: { project?: Project; task: TaskRow; dragging: boolean; onDragStart: () => void; onDragEnd: () => void }) {
  const { openTask } = useChat();
  const late = overdue(task);
  const key = project?.key ?? task.projects?.key ?? "";
  return (
    <button
      draggable={!locked(task, project)}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", task.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onClick={() => openTask(task.id)}
      style={{ background: cardTint(task.card_color) }}
      className={`tm-raised block w-full overflow-hidden rounded-xl bg-tm-card p-3 text-left transition hover:ring-2 hover:ring-tm-blue/20 ${dragging ? "opacity-40" : ""}`}
    >
      <TaskCover task={task} className="-mx-3 -mt-3 mb-2.5 h-28" color="!h-8" />
      <div className={`line-clamp-3 text-sm ${task.status === "done" ? "text-zinc-500" : "text-zinc-900"}`}>{task.title}</div>
      {!project && task.projects && <div className="mt-0.5 truncate text-xs text-zinc-400">{task.projects.name}</div>}
      {task.labels.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {task.labels.slice(0, 3).map((l) => (
            <LabelChip key={l} project={project ?? task.projects} name={l} />
          ))}
        </div>
      )}
      <FieldChips project={project ?? task.projects} task={task} />
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <TypeIcon type={task.type} />
        <span className={`text-xs font-medium text-zinc-500 ${task.status === "done" ? "line-through" : ""}`}>
          {key}-{task.number}
        </span>
        {task.blocked && task.status !== "done" && <BlockedChip reason={task.blocked_reason} />}
        {(task.due_date || task.start_date) && (
          <span className={`flex shrink-0 items-center gap-0.5 rounded px-1 text-[11px] whitespace-nowrap ${late ? "bg-red-50 font-semibold text-red-600" : "text-zinc-500"}`} title={task.due_date ? `${late ? "Overdue" : "Due"}: ${datesLabel(task, true)}` : datesLabel(task, true)}>
            <Icon name="calendar" size={11} />
            {datesLabel(task)}
          </span>
        )}
        <ChecklistCount task={task} />
        <AttachmentCount task={task} />
        <span className="ml-auto flex items-center gap-1.5">
          <PriorityIcon priority={task.priority} />
          <AssigneeStack ids={task.assignee_ids} />
        </span>
      </div>
    </button>
  );
}

// "+ Create" at the foot of a column: type a title, Enter adds it to the end of the column
function QuickAdd({ project, status, after, onAdded }: { project: Project; status: TaskStatus; after: Task[]; onAdded: (t: Task) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  async function submit() {
    if (!title.trim()) return setOpen(false);
    if (busy) return;
    setBusy(true);
    const position = Math.max(Date.now() / 1000, ...after.map((t) => t.position + 1));
    const { data, error } = await supabase.from("tasks").insert({ project_id: project.id, title: title.trim(), status, position }).select().single();
    setBusy(false);
    if (error) return showAlert(taskError(error.message));
    onAdded(data as Task);
    setTitle("");
    // Ready for the next title, as in Jira; the alert above takes focus away only when something went wrong
    field.current?.focus();
  }

  if (!open)
    return (
      <button onClick={() => setOpen(true)} className="m-2 mt-0 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-sm text-zinc-500 transition hover:bg-tm-card hover:text-zinc-800">
        <Icon name="plus" size={15} />
        Create
      </button>
    );
  return (
    <div className="m-2 mt-0">
      <textarea
        ref={field}
        autoFocus
        rows={2}
        value={title}
        // readOnly, not disabled, while saving: a disabled field drops focus, so the next title typed went nowhere
        readOnly={busy}
        maxLength={300}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") setOpen(false);
        }}
        onBlur={() => !title.trim() && setOpen(false)}
        placeholder="What needs to be done?"
        className="w-full resize-none rounded-xl border border-tm-blue/40 bg-tm-card px-3 py-2 text-sm outline-none ring-4 ring-tm-blue/10"
      />
      <p className="px-1 text-[11px] text-zinc-400">Enter to create · Esc to cancel</p>
    </div>
  );
}

type SortKey = "key" | "title" | "status" | "priority" | "assignee" | "due_date" | "updated_at";

function TaskTable({
  project,
  tasks,
  onUpdate,
  onOpen,
  empty,
  className = "min-h-0 flex-1 overflow-auto p-3 md:p-4",
}: {
  project?: Project;
  tasks: TaskRow[];
  onUpdate: (id: string, patch: Partial<Task>) => void;
  onOpen: (id: string) => void;
  // What to show with no rows (a project board says whether it's empty or filtered)
  empty?: React.ReactNode;
  className?: string;
}) {
  const { profiles } = useChat();
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "key", desc: true });
  const statusRank = Object.fromEntries(STATUSES.map(([s], i) => [s, i]));
  const keyOf = (t: (typeof tasks)[number]) => `${project?.key ?? t.projects?.key ?? ""}-${t.number}`;
  const value = (t: Task): string | number => {
    switch (sort.key) {
      case "key":
        return t.number;
      case "status":
        return statusRank[t.status];
      case "priority":
        return -priorityRank[t.priority];
      case "assignee":
        return t.assignee_ids.length ? assigneeNames(t.assignee_ids, profiles).toLowerCase() : "~";
      case "due_date":
        return dueSort(t);
      default:
        return (t[sort.key] as string).toLowerCase?.() ?? "";
    }
  };
  const rows = [...tasks].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    return (x < y ? -1 : x > y ? 1 : 0) * (sort.desc ? -1 : 1);
  });
  const th = (key: SortKey, label: string, className = "") => (
    <th className={`px-2 py-2 text-left font-semibold ${className}`}>
      <button onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : key === "updated_at" })} className="flex items-center gap-1 hover:text-zinc-800">
        {label}
        {sort.key === key && <Icon name={sort.desc ? "chevronDown" : "chevronUp"} size={12} />}
      </button>
    </th>
  );

  if (!tasks.length) return empty ?? <EmptyState icon="checkSquare" text="No tasks match." />;
  return (
    <div className={className}>
      <table className="w-full min-w-[46rem] text-sm">
        <thead className="text-xs text-zinc-500">
          <tr className="border-b border-tm-line">
            {th("key", "Key", "w-24")}
            {th("title", "Summary")}
            {th("status", "Status", "w-36")}
            {th("priority", "Priority", "w-24")}
            {th("assignee", "Assignee", "w-44")}
            {th("due_date", "Due", "w-32")}
            {th("updated_at", "Updated", "w-28")}
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.id} style={{ background: cardTint(t.card_color) }} className="group border-b border-tm-line/70 transition hover:bg-tm-surface">
              <td className="px-2 py-2">
                <span className="flex items-center gap-1.5">
                  <TypeIcon type={t.type} />
                  <span className={`text-xs font-medium whitespace-nowrap text-zinc-500 ${t.status === "done" ? "line-through" : ""}`}>{keyOf(t)}</span>
                </span>
              </td>
              {/* A long unbroken word may wrap anywhere: otherwise it sets the column's minimum width and pushes Due
                  and Updated off the side */}
              <td className="px-2 py-2 [overflow-wrap:anywhere]">
                <button onClick={() => onOpen(t.id)} className="line-clamp-1 text-left font-medium text-zinc-900 hover:text-tm-blue hover:underline">
                  {t.title}
                </button>
                {!project && t.projects && <span className="line-clamp-1 text-xs text-zinc-400">{t.projects.name}</span>}
                {t.blocked && t.status !== "done" && (
                  <span className="mt-0.5 flex">
                    <BlockedChip reason={t.blocked_reason} />
                  </span>
                )}
              </td>
              <td className="px-2 py-2">
                <select
                  value={t.status}
                  disabled={locked(t, project)}
                  title={locked(t, project) ? "This project is archived" : undefined}
                  onChange={(e) => onUpdate(t.id, { status: e.target.value as TaskStatus })}
                  className={`rounded-md px-1.5 py-0.5 text-[11px] font-bold tracking-wide uppercase outline-none disabled:opacity-70 ${statusStyle[t.status]}`}
                >
                  {STATUSES.map(([s, l]) => (
                    <option key={s} value={s}>
                      {l}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-2 py-2">
                <span className="flex items-center gap-1 text-zinc-600">
                  <PriorityIcon priority={t.priority} />
                  {priorityOf(t.priority).label}
                </span>
              </td>
              <td className="px-2 py-2">
                {t.assignee_ids.length ? (
                  <span className="flex items-center gap-1.5">
                    <AssigneeStack ids={t.assignee_ids} size={20} />
                    {t.assignee_ids.length === 1 && <span className="truncate">{displayName(profiles[t.assignee_ids[0]])}</span>}
                  </span>
                ) : (
                  <span className="text-zinc-400">Unassigned</span>
                )}
              </td>
              <td className={`px-2 py-2 whitespace-nowrap ${overdue(t) ? "font-semibold text-red-600" : "text-zinc-600"}`} title={datesLabel(t, true) || undefined}>
                {dueLabel(t)}
              </td>
              <td className="px-2 py-2 whitespace-nowrap text-zinc-500">{dayLabel(t.updated_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Tasks ---------------------------------------------------------------------

// Projects this user can add tasks to
function useWritableProjects() {
  const { me, projects } = useChat();
  return projects.filter((p) => !p.archived && (isAdmin(me) || p.project_members.some((m) => m.user_id === me.id)));
}

// The database refuses assignees outside the project (tasks_before): say what to do instead of the raw error
const ASSIGN_HINT = "Only people in this project can be assigned. Add them in Project settings (People) first.";
// An archived project refuses task changes (archived_project_guard, 20261224050000_p3_projects.sql)
const ARCHIVED_HINT = "This project is archived, so its tasks can't be changed. A project admin can restore it in Project settings.";
const taskError = (msg: string) =>
  /can only be assigned to people in the project/i.test(msg) ? ASSIGN_HINT : /project is archived/i.test(msg) ? ARCHIVED_HINT : /message isn't available/i.test(msg) ? "This message was deleted, or belongs to another workspace, so a task can't be made from it." : /start date must be/i.test(msg) ? "The start date must be on or before the due date." : msg;

// The project last used for a task made from a message, offered first next time
const LAST_PROJECT = "tm:task-project";
const lastProject = () => {
  try {
    return localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
};

// from: the chat message the task is made from. Its text fills in the title and description, and the task links back to it.
export function CreateTask({ projectId, status = "todo", from, onClose, onCreated }: { projectId?: string; status?: TaskStatus; from?: Message; onClose: () => void; onCreated?: (t: Task) => void }) {
  const { profiles, projects, openTask, plan } = useChat();
  const writable = useWritableProjects();
  const [pid, setPid] = useState(() => projectId ?? (from && writable.find((p) => p.id === lastProject())?.id) ?? writable[0]?.id ?? "");
  const project = projects.find((p) => p.id === pid);
  const [draft] = useState(() => (from ? taskFromMessage(from, profiles) : { title: "", description: "" }));
  const [title, setTitle] = useState(draft.title);
  const [type, setType] = useState<TaskType>("task");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [dates, setDates] = useState<TaskDates>({ start_date: null, due_date: null, due_at: null, remind_minutes: null });
  const [description, setDescription] = useState(draft.description);
  const [another, setAnother] = useState(false);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState("");
  const inProject = (id: string) => !!project?.project_members.some((m) => m.user_id === id);

  async function writeWithAi() {
    if (!from) return;
    setWriting(true);
    setError("");
    const out = await suggestTask(from.id);
    setWriting(false);
    if ("error" in out) return setError(out.error);
    setTitle(out.title);
    setDescription(out.description);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!project) return setError("Pick a project");
    setBusy(true);
    setError("");
    const { data, error } = await supabase
      .from("tasks")
      .insert({
        project_id: project.id,
        title: title.trim(),
        type,
        priority,
        status,
        assignee_ids: assignees.filter(inProject),
        ...dates,
        description: description.trim(),
        ...(from ? { source_message_id: from.id } : {}),
      })
      .select()
      .single();
    setBusy(false);
    if (error) return setError(taskError(error.message));
    if (from) {
      try {
        localStorage.setItem(LAST_PROJECT, project.id);
      } catch {}
    }
    onCreated?.(data as Task);
    if (another) {
      setTitle("");
      setDescription("");
      return;
    }
    onClose();
    if (!projectId) openTask((data as Task).id);
  }

  if (!writable.length)
    return (
      <Modal title="Create a task" onClose={onClose}>
        <p className="text-sm text-zinc-600">You&apos;re not in any projects yet. Create a project or ask a project admin to add you.</p>
      </Modal>
    );

  return (
    <Modal title={from ? "Create a task from this message" : "Create a task"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-sm font-medium">
            Project
            <select value={pid} disabled={!!projectId} onChange={(e) => setPid(e.target.value)} className={`${input} mt-1.5`}>
              {writable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.key})
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium">
            Type
            <select value={type} onChange={(e) => setType(e.target.value as TaskType)} className={`${input} mt-1.5`}>
              {TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="block text-sm font-medium">
          Summary
          <input autoFocus required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs to be done?" className={`${input} mt-1.5`} />
        </label>
        <MarkdownEditor value={description} onChange={setDescription} placeholder="Description (optional)" rows={4} />
        {from && (
          <div className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
            <span className="flex-1">Everyone in the project can read this text. The task links back to the message.</span>
            {plan?.ai_summaries && (
              <button type="button" onClick={writeWithAi} disabled={writing} className="flex items-center gap-1 font-medium text-tm-blue hover:underline disabled:opacity-60">
                <Icon name="zap" size={13} />
                {writing ? "Writing…" : "Write with AI"}
              </button>
            )}
          </div>
        )}
        <div className="grid grid-cols-2 gap-4">
          <div className="text-sm font-medium">
            <div className="mb-1.5">Assignees</div>
            <AssigneePicker project={project} value={assignees.filter(inProject)} onChange={setAssignees} />
          </div>
          <label className="block text-sm font-medium">
            Priority
            <select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)} className={`${input} mt-1.5`}>
              {PRIORITIES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <DatesFields value={dates} onSave={(patch) => setDates((d) => ({ ...d, ...patch }))} />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex items-center gap-2">
          {from ? (
            <span className="flex-1" />
          ) : (
            <label className="flex flex-1 items-center gap-2 text-sm text-zinc-600">
              <input type="checkbox" checked={another} onChange={(e) => setAnother(e.target.checked)} />
              Create another
            </label>
          )}
          <button type="button" className={btnGhost} onClick={onClose}>
            Cancel
          </button>
          <button className={btn} disabled={busy || writing || !title.trim() || !project}>
            {busy ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

type TaskWithProject = Task & { projects: Project | null };

// The task dialog: opened from a board, a list, My tasks, a toast or a ?task= link
export function TaskDialog() {
  const { me, profiles, projects, taskId, openTask, openProject, notifications, markNotificationsRead, setActive, setThread } = useChat();
  const [task, setTask] = useState<TaskWithProject | null | undefined>(undefined);
  // Opening a task reads its notifications, however it was opened (Activity, toast, push or link)
  const unreadHere = notifications.filter((n) => n.task_id === taskId && !n.read_at).map((n) => n.id).join(",");
  useEffect(() => {
    if (unreadHere) markNotificationsRead(unreadHere.split(","));
  }, [unreadHere, markNotificationsRead]);
  const [comments, setComments] = useState<TaskComment[]>([]);
  const [links, setLinks] = useState<TaskLink[]>([]);
  const [files, setFiles] = useState<TaskAttachment[]>([]);
  const [activity, setActivity] = useState<TaskActivity[]>([]);
  const [tab, setTab] = useState<"comments" | "history">("comments");
  const [copied, setCopied] = useState(false);
  const id = taskId!;
  const { lists: checklists, setLists: setChecklists, load: loadChecklists, save: saveChecklist } = useChecklists(id);
  const loadFiles = useCallback(
    () =>
      supabase
        .from("task_attachments")
        .select("*")
        .eq("task_id", id)
        .order("created_at", { ascending: false })
        .then(({ data, error }) => !error && setFiles((data as TaskAttachment[]) ?? [])),
    [id],
  );

  useEffect(() => {
    const loadTask = () =>
      supabase
        .from("tasks")
        .select("*, projects(*, project_members(*), project_labels(*), project_fields(*))")
        .eq("id", id)
        .maybeSingle()
        .then(({ data }) => setTask((data as TaskWithProject) ?? null));
    const loadComments = () =>
      supabase
        .from("task_comments")
        .select("*")
        .eq("task_id", id)
        .order("created_at")
        .then(({ data }) => setComments((data as TaskComment[]) ?? []));
    const loadActivity = () =>
      supabase
        .from("task_activity")
        .select("*")
        .eq("task_id", id)
        .order("created_at", { ascending: false })
        .then(({ data }) => setActivity((data as TaskActivity[]) ?? []));
    const loadLinks = () =>
      supabase
        .from("task_links")
        .select("*")
        .eq("task_id", id)
        .order("updated_at", { ascending: false })
        .then(({ data, error }) => !error && setLinks((data as TaskLink[]) ?? []));
    loadTask();
    loadComments();
    loadActivity();
    loadLinks();
    loadChecklists();
    loadFiles();
    const ch = supabase
      .channel(`task:${id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "tasks", filter: `id=eq.${id}` }, () => (loadTask(), loadChecklists(), loadFiles()))
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "tasks" }, ({ old }) => (old as Task).id === id && setTask(null))
      .on("postgres_changes", { event: "*", schema: "public", table: "task_comments", filter: `task_id=eq.${id}` }, () => loadComments())
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "task_activity", filter: `task_id=eq.${id}` }, () => loadActivity())
      .on("postgres_changes", { event: "*", schema: "public", table: "task_links", filter: `task_id=eq.${id}` }, () => loadLinks())
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [id, loadChecklists, loadFiles]);

  const close = () => openTask(null);
  // The store's copy follows label colors and people live; the task's own covers a project not loaded there
  const project = projects.find((p) => p.id === task?.project_id) ?? task?.projects ?? undefined;
  const canManage = useCanManage(project);

  if (task === undefined)
    return (
      <Modal title="Loading…" onClose={close} wide="xl">
        <CardSkeleton count={2} />
      </Modal>
    );
  if (!task || !project)
    return (
      <Modal title="Task not found" onClose={close}>
        <p className="text-sm text-zinc-600">This task was deleted, or you&apos;re not in its project.</p>
      </Modal>
    );

  const key = `${project.key}-${task.number}`;
  // An archived project's tasks are read-only here as on its board; the database refuses changes as well
  const readOnly = project.archived;
  // The lead too, whatever their role in the project (tasks_card_color_guard() checks it)
  const canColor = canManage || project.lead_id === me.id;
  const canDelete = (canManage || task.reporter_id === me.id) && !readOnly;

  const save = async (patch: Partial<Task>) => {
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof Task]])) as Partial<Task>;
    setTask((t) => (t ? { ...t, ...patch } : t));
    const { error } = await supabase.from("tasks").update(patch).eq("id", task.id);
    if (error) {
      // Put the field back so the task doesn't look saved when it wasn't
      setTask((t) => (t ? { ...t, ...before } : t));
      showAlert(taskError(error.message));
    }
    return !error;
  };
  // One custom field at a time (set_task_field), so people filling in different ones don't undo each other
  const saveField = async (f: ProjectField, value: FieldValue | null) => {
    const put = (v: FieldValue | null | undefined) =>
      setTask((t) => {
        if (!t) return t;
        const fields = { ...t.fields };
        if (v === null || v === undefined) delete fields[f.id];
        else fields[f.id] = v;
        return { ...t, fields };
      });
    const before = task.fields?.[f.id];
    put(value);
    const { error } = await supabase.rpc("set_task_field", { p_task: task.id, p_field: f.id, p_value: value });
    if (!error) return;
    put(before);
    showAlert(taskError(error.message));
  };
  // Unless forced, refuses when the stored description is no longer the one the edit started from (someone else
  // saved meanwhile), so their text isn't replaced without the editor knowing
  const saveDescription = async (description: string, base: string, force: boolean) => {
    if (!force) {
      const { data } = await supabase.from("tasks").select("description").eq("id", task.id).maybeSingle();
      if (data && data.description !== base) return "conflict" as const;
    }
    return (await save({ description })) ? ("saved" as const) : ("failed" as const);
  };
  const remove = async () => {
    if (!(await askConfirm(`Delete ${key}? Its comments and history are deleted too.`, { title: "Delete task", confirmLabel: "Delete", danger: true }))) return;
    const { error } = await supabase.from("tasks").delete().eq("id", task.id);
    if (error) showAlert(`Couldn't delete ${key}: ${error.message}`);
    else close();
  };
  // Back to the message the task was made from. People in the project may not be in its conversation: the database then
  // returns nothing, and they are told so.
  const openSource = async () => {
    const { data: m, error } = await supabase.from("messages").select("id, channel_id, parent_id, also_in_channel").eq("id", task.source_message_id!).maybeSingle();
    if (error || !m) return showAlert("The message was deleted, or it's in a conversation you're not part of.", "Can't open this conversation");
    close();
    setActive(m.channel_id, m.parent_id && !m.also_in_channel ? null : m.id);
    if (m.parent_id) setThread({ id: m.parent_id, channelId: m.channel_id });
  };
  const copyLink = () => {
    navigator.clipboard.writeText(appHref(`/?task=${task.id}`));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Modal
      wide="xl"
      onClose={close}
      title={
        // One line at any width: a long project name is cut short (full name on hover) and the key never breaks
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-zinc-500">
          <button
            onClick={() => {
              openProject(project.id);
              close();
            }}
            title={project.name}
            className="min-w-0 truncate hover:text-tm-blue hover:underline"
          >
            {project.name}
          </button>
          <span className="shrink-0 text-zinc-300">/</span>
          <TypeIcon type={task.type} />
          <span className="shrink-0 whitespace-nowrap">{key}</span>
          {readOnly && <span className="shrink-0 rounded-md bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500">Archived</span>}
        </span>
      }
    >
      <TaskCover task={task} className="mb-4 h-40 rounded-xl" color="!h-12" />
      <div className="grid gap-6 md:grid-cols-[1fr_15rem]">
        <div className="min-w-0 space-y-4">
          {readOnly && <p className="rounded-xl bg-tm-surface px-3 py-2 text-sm text-zinc-500">This project is archived, so this task is read-only.</p>}
          <EditableTitle value={task.title} readOnly={readOnly} onSave={(title) => save({ title })} />
          {task.source_message_id && (
            <button onClick={openSource} className="-mt-2 flex items-center gap-1.5 text-sm text-tm-blue hover:underline">
              <Icon name="messages" size={14} />
              View original conversation
            </button>
          )}
          <EditableDescription value={task.description} readOnly={readOnly} onSave={saveDescription} />
          <Checklists taskId={task.id} lists={checklists} setLists={setChecklists} save={saveChecklist} readOnly={readOnly} />
          <Attachments task={task} files={files} reload={loadFiles} canManage={canManage} readOnly={readOnly} onCover={(cover_path) => save(cover_path ? { cover_path, cover_color: null } : { cover_path })} />
          <TaskLinks links={links} />
          <div>
            <Tabs
              tabs={[
                ["comments", `Comments${comments.length ? ` (${comments.length})` : ""}`],
                ["history", "History"],
              ]}
              value={tab}
              onChange={setTab}
            />
            {tab === "comments" ? <Comments taskId={task.id} project={project} comments={comments} canModerate={canManage} readOnly={readOnly} /> : <History activity={activity} />}
          </div>
        </div>

        <aside className="space-y-3 md:border-l md:border-tm-line md:pl-5">
          {/* A disabled fieldset disables every field inside it at once; min-w-0 undoes its min-content minimum width */}
          <fieldset disabled={readOnly} className="min-w-0 space-y-3">
            <select value={task.status} onChange={(e) => save({ status: e.target.value as TaskStatus })} className={`w-full rounded-xl px-3 py-2 text-sm font-bold tracking-wide uppercase outline-none ${statusStyle[task.status]}`}>
              {STATUSES.map(([s, l]) => (
                <option key={s} value={s}>
                  {l}
                </option>
              ))}
            </select>
            <div>
              <label className={`flex items-center gap-2 text-sm ${task.blocked ? "font-semibold text-red-600" : "text-zinc-600"}`}>
                <input type="checkbox" checked={task.blocked} onChange={(e) => save({ blocked: e.target.checked, ...(e.target.checked ? {} : { blocked_reason: "" }) })} />
                Blocked
              </label>
              {task.blocked && (
                <input
                  key={task.blocked_reason}
                  defaultValue={task.blocked_reason}
                  maxLength={500}
                  aria-label="What is blocking this task"
                  placeholder="What is it waiting for?"
                  onBlur={(e) => e.target.value.trim() !== task.blocked_reason && save({ blocked_reason: e.target.value.trim() })}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  className="mt-1 w-full rounded-lg bg-tm-surface px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-tm-blue/20"
                />
              )}
            </div>
            <Field label="Assignees">
              <AssigneePicker project={project} value={task.assignee_ids} readOnly={readOnly} onChange={(assignee_ids) => save({ assignee_ids })} />
            </Field>
            <Field label="Reporter">
              <span className="flex items-center gap-2 text-sm">
                <Avatar profile={task.reporter_id ? profiles[task.reporter_id] : undefined} size={24} />
                {task.reporter_id ? displayName(profiles[task.reporter_id]) : "Unknown"}
              </span>
            </Field>
            <Field label="Priority">
              <div className="flex items-center gap-2">
                <PriorityIcon priority={task.priority} />
                <select value={task.priority} onChange={(e) => save({ priority: e.target.value as TaskPriority })} className="min-w-0 flex-1 rounded-lg bg-transparent py-1 text-sm outline-none hover:bg-tm-surface">
                  {PRIORITIES.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </Field>
            <Field label="Type">
              <div className="flex items-center gap-2">
                <TypeIcon type={task.type} />
                <select value={task.type} onChange={(e) => save({ type: e.target.value as TaskType })} className="min-w-0 flex-1 rounded-lg bg-transparent py-1 text-sm outline-none hover:bg-tm-surface">
                  {TYPES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
            </Field>
            <DatesFields value={task} status={task.status} onSave={save} />
            <Field label="Story points">
              <input
                type="number"
                min={0}
                step={0.5}
                defaultValue={task.estimate ?? ""}
                key={task.estimate ?? "none"}
                onBlur={(e) => {
                  const v = e.target.value === "" ? null : Number(e.target.value);
                  if (v !== task.estimate) save({ estimate: v });
                }}
                placeholder="None"
                className="w-full rounded-lg bg-transparent py-1 text-sm outline-none hover:bg-tm-surface"
              />
            </Field>
            <Field label="Labels">
              <Labels project={project} canManage={canManage} readOnly={readOnly} value={task.labels} onChange={(labels) => save({ labels })} />
            </Field>
            <Field label="Cover">
              <CoverPicker task={task} onChange={save} />
            </Field>
            {canColor && (
              <Field label="Task color">
                <CardColorPicker value={task.card_color} onChange={(card_color) => save({ card_color })} />
              </Field>
            )}
            <TaskFields project={project} task={task} onSet={saveField} />
          </fieldset>
          <div className="space-y-0.5 border-t border-tm-line pt-3 text-xs text-zinc-400">
            <div>Created {when(task.created_at)}</div>
            <div>Updated {when(task.updated_at)}</div>
            {task.completed_at && <div>Done {when(task.completed_at)}</div>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button onClick={copyLink} className={`${btnGhost} flex items-center gap-1.5 !px-3 !py-1.5 text-xs`}>
              <Icon name={copied ? "check" : "link"} size={13} />
              {copied ? "Copied" : "Copy link"}
            </button>
            {canDelete && (
              <button onClick={remove} className={`${btnGhost} flex items-center gap-1.5 !px-3 !py-1.5 text-xs text-red-600 hover:!bg-red-50`}>
                <Icon name="trash" size={13} />
                Delete
              </button>
            )}
          </div>
        </aside>
      </div>
    </Modal>
  );
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <div className="mb-0.5 text-xs font-semibold text-zinc-500">{label}</div>
    {children}
  </div>
);

function EditableTitle({ value, readOnly, onSave }: { value: string; readOnly?: boolean; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [prev, setPrev] = useState(value);
  const [focused, setFocused] = useState(false);
  // Follow changes others make, unless this person is typing a title of their own
  if (value !== prev) {
    setPrev(value);
    if (!focused || draft === prev) setDraft(value);
  }
  const commit = () => {
    const v = draft.trim();
    if (!v) return setDraft(value);
    if (v !== value) onSave(v);
  };
  return (
    <textarea
      value={draft}
      readOnly={readOnly}
      rows={1}
      maxLength={300}
      onChange={(e) => setDraft(e.target.value.replace(/\n/g, ""))}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(value);
        }
      }}
      className={`field-sizing-content w-full resize-none rounded-lg px-1.5 py-1 -mx-1.5 text-xl font-semibold text-zinc-900 outline-none ${readOnly ? "" : "hover:bg-tm-surface focus:bg-tm-surface focus:ring-2 focus:ring-tm-blue/20"}`}
    />
  );
}

function EditableDescription({
  value,
  readOnly,
  onSave,
}: {
  value: string;
  readOnly?: boolean;
  onSave: (v: string, base: string, force: boolean) => Promise<"saved" | "conflict" | "failed">;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  // The description the draft started from. If the saved one moves on (someone else saved), Save warns first.
  const [base, setBase] = useState(value);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const changedElsewhere = conflict || value !== base;
  const start = (from: string) => {
    setDraft(from);
    setBase(from);
    setConflict(false);
  };
  const edit = () => {
    start(value);
    setEditing(true);
  };
  const submit = async () => {
    const v = draft.trim();
    if (v === value) return setEditing(false);
    setSaving(true);
    const r = await onSave(v, base, changedElsewhere);
    setSaving(false);
    if (r === "saved") setEditing(false);
    else if (r === "conflict") setConflict(true);
  };
  return (
    <div>
      <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-zinc-700">
        Description
        {!editing && !readOnly && value && (
          <button onClick={edit} className="text-xs font-medium text-tm-blue hover:underline">
            Edit
          </button>
        )}
      </div>
      {editing ? (
        <>
          <MarkdownEditor autoFocus value={draft} onChange={setDraft} onEscape={() => setEditing(false)} />
          {changedElsewhere && (
            <p className="mt-1.5 text-xs text-amber-700">
              Someone else changed this description while you were editing. Save anyway replaces their version with yours;{" "}
              <button className="font-semibold text-tm-blue hover:underline" onClick={() => start(value)}>
                use theirs
              </button>{" "}
              to discard your changes.
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <button className={`${btn} !py-1.5`} disabled={saving} onClick={submit}>
              {saving ? "Saving…" : changedElsewhere ? "Save anyway" : "Save"}
            </button>
            <button className={`${btnGhost} !py-1.5`} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </>
      ) : readOnly ? (
        <div className="min-h-[3rem] px-1.5 py-1 -mx-1.5">{value ? <Markdown text={value} /> : <span className="text-sm text-zinc-400">No description.</span>}</div>
      ) : value ? (
        // Not a <button>: it holds links, which open instead. The Edit button above is the way in from the keyboard.
        <div
          onClick={(e) => {
            if (!(e.target as Element).closest("a") && !window.getSelection()?.toString()) edit();
          }}
          className="min-h-[3rem] cursor-text rounded-lg px-1.5 py-1 -mx-1.5 transition hover:bg-tm-surface"
        >
          <Markdown text={value} />
        </div>
      ) : (
        <button onClick={edit} className="block min-h-[3rem] w-full rounded-lg px-1.5 py-1 -mx-1.5 text-left text-sm text-zinc-400 transition hover:bg-tm-surface">
          Add a description…
        </button>
      )}
    </div>
  );
}

function Comments({ taskId, project, comments, canModerate, readOnly }: { taskId: string; project?: Project; comments: TaskComment[]; canModerate: boolean; readOnly?: boolean }) {
  const { me, profiles } = useChat();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const people = useMentionable(project);

  async function post() {
    if (!body.trim() || busy) return;
    setBusy(true);
    const { error } = await supabase.from("task_comments").insert({ task_id: taskId, body: resolveMentions(body.trim(), people).body });
    setBusy(false);
    if (error) return showAlert(error.message);
    setBody("");
  }
  const saveEdit = async () => {
    if (!editing?.body.trim()) return;
    const { error } = await supabase.from("task_comments").update({ body: resolveMentions(editing.body.trim(), people).body }).eq("id", editing.id);
    if (error) showAlert(error.message);
    setEditing(null);
  };
  const remove = async (id: string) => {
    if (!(await askConfirm("Delete this comment?", { title: "Delete comment", confirmLabel: "Delete", danger: true }))) return;
    const { error } = await supabase.from("task_comments").delete().eq("id", id);
    if (error) showAlert(error.message);
  };

  return (
    <div className="space-y-4">
      {!readOnly && (
        <div className="flex gap-2.5">
          <Avatar profile={me} size={30} />
          <div className="min-w-0 flex-1">
            <MentionInput value={body} onChange={setBody} people={people} onSubmit={post} rows={2} placeholder="Add a comment… Type @ to mention someone" aria-label="Add a comment" />
            {body.trim() && (
              <div className="mt-1.5 flex items-center gap-2">
                <button onClick={post} disabled={busy} className={`${btn} !py-1.5`}>
                  Comment
                </button>
                <span className="text-xs text-zinc-400">Ctrl + Enter</span>
              </div>
            )}
          </div>
        </div>
      )}
      {[...comments].reverse().map((c) => (
        <div key={c.id} className="group flex gap-2.5">
          <Avatar profile={profiles[c.user_id]} size={30} />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2 text-sm">
              <span className="min-w-0 truncate font-semibold">{displayName(profiles[c.user_id])}</span>
              <span className="text-xs text-zinc-400">
                {when(c.created_at)}
                {c.edited_at && " (edited)"}
              </span>
              <span className="ml-auto flex gap-2 text-xs text-zinc-400 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                {c.user_id === me.id && !readOnly && (
                  <button onClick={() => setEditing({ id: c.id, body: nameMentions(c.body, people) })} className="hover:text-tm-blue">
                    Edit
                  </button>
                )}
                {(c.user_id === me.id || canModerate) && !readOnly && (
                  <button onClick={() => remove(c.id)} className="hover:text-red-600">
                    Delete
                  </button>
                )}
              </span>
            </div>
            {editing?.id === c.id ? (
              <div className="mt-1">
                <MentionInput autoFocus value={editing.body} onChange={(b) => setEditing({ id: c.id, body: b })} people={people} onSubmit={saveEdit} rows={3} aria-label="Edit comment" />
                <div className="mt-1.5 flex gap-2">
                  <button onClick={saveEdit} className={`${btn} !py-1.5`}>
                    Save
                  </button>
                  <button onClick={() => setEditing(null)} className={`${btnGhost} !py-1.5`}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <p className="mt-0.5 text-sm whitespace-pre-wrap text-zinc-700 [overflow-wrap:anywhere]">
                <CommentText body={c.body} />
              </p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function History({ activity }: { activity: TaskActivity[] }) {
  const { profiles } = useChat();
  const show = (field: string, v: string | null) => {
    if (v === null || v === "") return <i className="text-zinc-400">none</i>;
    if (field === "assignee") return displayName(profiles[v]);
    if (field === "status") return statusLabel[v as TaskStatus] ?? v;
    if (field === "priority") return priorityOf(v as TaskPriority)?.label ?? v;
    if (field === "type") return typeOf(v as TaskType)?.label ?? v;
    // Always with the year: a change log is read long after, when "Mar 5" no longer says which March
    if (field === "due_date" || field === "start_date") return calendarDate(v, true);
    if (field === "due_time") return fullDate(v);
    if (historyField(field) && /^\d{4}-\d{2}-\d{2}$/.test(v)) return calendarDate(v, true);
    return v;
  };
  const names: Record<string, string> = { status: "status", priority: "priority", type: "type", assignee: "assignee", title: "summary", due_date: "due date", due_time: "due time", start_date: "start date" };
  if (!activity.length) return <p className="text-sm text-zinc-400">No changes yet.</p>;
  return (
    <ol className="space-y-3">
      {activity.map((a) => (
        <li key={a.id} className="flex gap-2.5 text-sm">
          <Avatar profile={a.user_id ? profiles[a.user_id] : undefined} size={24} />
          <div className="min-w-0 flex-1 text-zinc-600 [overflow-wrap:anywhere]">
            <span className="font-semibold text-zinc-800">{a.user_id ? displayName(profiles[a.user_id]) : a.new_value === "automation" ? "Automation" : "Someone"}</span>{" "}
            {a.field === "created" ? (
              "created the task"
            ) : a.field === "blocked" ? (
              a.new_value === "yes" ? "marked the task as blocked" : "marked the task as no longer blocked"
            ) : a.field === "attachment" ? (
              <>
                {a.new_value ? "attached" : "deleted the attachment"} <span className="font-medium text-zinc-800">{a.new_value ?? a.old_value}</span>
              </>
            ) : a.field === "assignee" && !(a.old_value && a.new_value) ? (
              <>
                {a.new_value ? "assigned" : "unassigned"} <span className="font-medium text-zinc-800">{show("assignee", a.new_value ?? a.old_value)}</span>
              </>
            ) : (
              <>
                changed {historyField(a.field) ?? `the ${names[a.field] ?? a.field}`} from <span className="font-medium text-zinc-800">{show(a.field, a.old_value)}</span> to{" "}
                <span className="font-medium text-zinc-800">{show(a.field, a.new_value)}</span>
              </>
            )}
            <div className="text-xs text-zinc-400" title={fullDate(a.created_at)}>
              {when(a.created_at)}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

// Project settings: details for admins, and the project's people ---------------

function ProjectSettings({ project, onClose }: { project: Project; onClose: () => void }) {
  const { me, profiles, reloadProjects, openProject } = useChat();
  const canManage = useCanManage(project);
  const [tab, setTab] = useState<"people" | "details" | "fields" | "automation">("people");
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [lead, setLead] = useState(project.lead_id ?? "");
  const [target, setTarget] = useState(project.target_date ?? "");
  const [adding, setAdding] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // "Changes saved." beside the Save button, cleared by the next edit: saving used to give no sign it had worked
  const [saved, setSaved] = useState(false);
  const memberIds = project.project_members.map((m) => m.user_id);
  // The database refuses to demote the last admin (unless a company admin does it); the picker says so up front
  const lastAdmin = project.project_members.filter((m) => m.role === "admin").length === 1 && !isAdmin(me);

  const run = async (fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(true);
    setError("");
    setSaved(false);
    const { error } = await fn();
    setBusy(false);
    if (error) setError(error.message);
    await reloadProjects();
    return !error;
  };

  const saveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await run(() => supabase.from("projects").update({ name: name.trim(), description: description.trim(), lead_id: lead || null, target_date: target || null }).eq("id", project.id))) setSaved(true);
  };
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setSaved(false);
  };
  const addPeople = async () => {
    if (await run(() => supabase.from("project_members").insert(adding.map((user_id) => ({ project_id: project.id, user_id }))))) setAdding([]);
  };
  const setRole = (user_id: string, role: "admin" | "member") =>
    run(() => supabase.from("project_members").update({ role }).match({ project_id: project.id, user_id }));
  const removePerson = async (user_id: string) => {
    const self = user_id === me.id;
    if (!(await askConfirm(self ? `Leave ${project.name}?` : `Remove ${displayName(profiles[user_id])} from ${project.name}? Their open tasks here become unassigned.`))) return;
    // Leaving closes the board; that one needs no "you were removed" notice
    if (self) leftOnPurpose.add(project.id);
    if ((await run(() => supabase.rpc("remove_project_member", { p_project: project.id, p_user: user_id }))) && self && !isAdmin(me)) {
      onClose();
      openProject(null);
    }
  };
  const archive = () => run(() => supabase.from("projects").update({ archived: !project.archived }).eq("id", project.id));
  const destroy = async () => {
    if ((await askText("Delete project", `This deletes ${project.name} and all its tasks for everyone. Type ${project.key} to confirm.`, project.key))?.trim().toUpperCase() !== project.key) return;
    leftOnPurpose.add(project.id);
    if (await run(() => supabase.from("projects").delete().eq("id", project.id))) {
      onClose();
      openProject(null);
    }
  };

  return (
    // The name is cut short rather than run out of the dialog (one long word doesn't wrap); "settings" stays visible
    <Modal
      title={
        <span className="flex min-w-0">
          <span className="min-w-0 truncate" title={project.name}>
            {project.name}
          </span>
          <span className="shrink-0">&nbsp;settings</span>
        </span>
      }
      onClose={onClose}
    >
      <Tabs
        tabs={[
          ["people", `People (${memberIds.length})`],
          ["details", "Details"],
          ["fields", "Fields"],
          ["automation", "Automation"],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "people" ? (
        <div className="space-y-4">
          {canManage && (
            <div>
              <PeoplePicker value={adding} onChange={setAdding} exclude={memberIds} />
              {adding.length > 0 && (
                <button onClick={addPeople} disabled={busy} className={`${btn} mt-2`}>
                  Add {adding.length} {adding.length === 1 ? "person" : "people"}
                </button>
              )}
            </div>
          )}
          <div className="space-y-1">
            {project.project_members.map((m) => (
              <div key={m.user_id} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-tm-surface">
                <Avatar profile={profiles[m.user_id]} size={30} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">
                    {displayName(profiles[m.user_id])}
                    {m.user_id === me.id && <span className="text-zinc-400"> (you)</span>}
                  </div>
                  <div className="text-xs text-zinc-400">{project.lead_id === m.user_id ? "Project lead" : `@${profiles[m.user_id]?.username ?? "unknown"}`}</div>
                </div>
                {canManage ? (
                  <select
                    value={m.role}
                    disabled={busy || (lastAdmin && m.role === "admin")}
                    title={lastAdmin && m.role === "admin" ? "A project needs at least one admin. Make someone else admin first." : undefined}
                    onChange={(e) => setRole(m.user_id, e.target.value as "admin" | "member")}
                    className="rounded-lg bg-transparent px-1 py-1 text-sm text-zinc-600 outline-none hover:bg-tm-card">
                    <option value="admin">Admin</option>
                    <option value="member">Member</option>
                  </select>
                ) : (
                  <span className="text-xs text-zinc-500 capitalize">{m.role}</span>
                )}
                {(canManage || m.user_id === me.id) && (
                  <button onClick={() => removePerson(m.user_id)} disabled={busy} title={m.user_id === me.id ? "Leave project" : "Remove from project"} className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-tm-card hover:text-red-600">
                    <Icon name="x" size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : tab === "fields" ? (
        <ProjectFields project={project} canManage={canManage} />
      ) : tab === "automation" ? (
        <ProjectAutomation project={project} canManage={canManage} />
      ) : (
        <form onSubmit={saveDetails} className="space-y-4">
          <label className="block text-sm font-medium">
            Name
            <input required disabled={!canManage} maxLength={80} value={name} onChange={(e) => edit(setName)(e.target.value)} className={`${input} mt-1.5`} />
          </label>
          <label className="block text-sm font-medium">
            Description
            <textarea disabled={!canManage} value={description} maxLength={2000} onChange={(e) => edit(setDescription)(e.target.value)} rows={3} className={`${input} mt-1.5 resize-none`} />
          </label>
          <label className="block text-sm font-medium">
            Project lead
            <select disabled={!canManage} value={lead} onChange={(e) => edit(setLead)(e.target.value)} className={`${input} mt-1.5`}>
              <option value="">No lead</option>
              {project.project_members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {displayName(profiles[m.user_id])}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium">
            Target date
            <input type="date" disabled={!canManage} value={target} onChange={(e) => edit(setTarget)(e.target.value)} className={`${input} mt-1.5`} />
            <span className="mt-1 block text-xs font-normal text-zinc-500">When the project should be finished. Reports show it as delayed after this date.</span>
          </label>
          <div className="text-xs text-zinc-500">
            Key <span className="font-mono font-semibold">{project.key}</span> · created {dayLabel(project.created_at)}
            {project.created_by && ` by ${displayName(profiles[project.created_by])}`}
          </div>
          {canManage && (
            <>
              <div className="flex items-center gap-3">
                <button className={btn} disabled={busy || !name.trim()}>
                  Save changes
                </button>
                {saved && (
                  <span role="status" className="flex items-center gap-1 text-sm text-green-700">
                    <Icon name="check" size={14} />
                    Changes saved.
                  </span>
                )}
              </div>
              <div className="space-y-2 border-t border-tm-line pt-4">
                <button type="button" onClick={archive} disabled={busy} className={`${btnGhost} w-full`}>
                  {project.archived ? "Restore project" : "Archive project"}
                </button>
                <button type="button" onClick={destroy} disabled={busy} className={`${btnGhost} w-full text-red-600 hover:!bg-red-50`}>
                  Delete project
                </button>
              </div>
            </>
          )}
        </form>
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </Modal>
  );
}

// My tasks: everything assigned to (or reported by) the user across the company's projects --------

type Scope = "assigned" | "reported";

export function MyTasksView() {
  const { me, company, projects, openTask } = useChat();
  const [scope, setScope] = useState<Scope>("assigned");
  const [creating, setCreating] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [mode, setMode] = useMode("tm:my-tasks-mode", "list");
  const ids = projects.map((p) => p.id);
  const idKey = ids.join(",");
  const [tasks, setTasks] = useLiveTasks(
    () => {
      const mine = supabase.from("tasks").select("*");
      return (scope === "assigned" ? mine.contains("assignee_ids", [me.id]) : mine.eq("reporter_id", me.id))
        .in("project_id", idKey ? idKey.split(",") : [crypto.randomUUID()])
        .order("updated_at", { ascending: false })
        .limit(500);
    },
    // Unfiltered: a task reassigned away from this user must drop out too
    undefined,
    [scope, me.id, idKey, company?.id],
  );
  const byId = useMemo(() => Object.fromEntries(projects.map((p) => [p.id, p])), [projects]);
  const withProject = (tasks ?? []).map((t) => ({ ...t, projects: byId[t.project_id] ?? null }));
  const open = withProject.filter((t) => t.status !== "done");
  const done = withProject.filter((t) => t.status === "done");
  const late = open.filter(overdue);

  const update = async (id: string, patch: Partial<Task>) => {
    setTasks((ts) => ts?.map((t) => (t.id === id ? { ...t, ...patch } : t)) ?? ts);
    const { error } = await supabase.from("tasks").update(patch).eq("id", id);
    if (error) showAlert(taskError(error.message));
  };

  return (
    <ViewShell
      icon="checkSquare"
      title="My tasks"
      subtitle={late.length ? `${late.length} overdue` : undefined}
      action={
        <span className="flex items-center gap-1.5">
          <ModeToggle mode={mode} onChange={setMode} />
          <button onClick={() => setCreating(true)} className={`${btn} flex items-center gap-1.5`}>
            <Icon name="plus" size={16} />
            <span className="hidden sm:inline">Create task</span>
          </button>
        </span>
      }
    >
      <Tabs
        tabs={[
          ["assigned", "Assigned to me"],
          ["reported", "Reported by me"],
        ]}
        value={scope}
        onChange={setScope}
      />
      {!tasks ? (
        <CardSkeleton />
      ) : withProject.length === 0 ? (
        <EmptyState icon="checkSquare" text={scope === "assigned" ? "Nothing assigned to you. Enjoy the quiet." : "You haven't created any tasks yet."} />
      ) : mode === "board" ? (
        <Board tasks={withProject} all={withProject} canAdd={false} onMove={update} className="-mx-3 flex gap-3 overflow-x-auto px-3 pb-2 md:-mx-6 md:px-6" />
      ) : (
        <div>
          {open.length > 0 ? (
            <TaskTable tasks={open} onUpdate={update} onOpen={openTask} className="overflow-x-auto" />
          ) : (
            <p className="p-6 text-center text-sm text-zinc-400">All done.</p>
          )}
          {done.length > 0 && (
            <button onClick={() => setShowDone(!showDone)} className="mt-4 flex items-center gap-1.5 py-2 text-xs font-semibold tracking-wide text-zinc-400 uppercase transition hover:text-zinc-700">
              <Icon name={showDone ? "chevronDown" : "chevronLeft"} size={12} />
              Done ({done.length})
            </button>
          )}
          {showDone && done.length > 0 && <TaskTable tasks={done} onUpdate={update} onOpen={openTask} className="overflow-x-auto" />}
        </div>
      )}
      {creating && <CreateTask onClose={() => setCreating(false)} />}
    </ViewShell>
  );
}

// Sidebar entries: projects the user is in, as quick links to their boards
export function SidebarProjects({ renderSection }: { renderSection: (children: React.ReactNode, onAdd?: () => void) => React.ReactNode }) {
  const { me, superAdmin, projects, projectId, view, openProject } = useChat();
  const [creating, setCreating] = useState(false);
  // Super admins see every project of the company they opened
  const mine = projects.filter((p) => !p.archived && (superAdmin || p.project_members.some((m) => m.user_id === me.id)));
  return (
    <>
      {renderSection(
        <>
          {mine.map((p) => {
            const active = view === "projects" && projectId === p.id;
            return (
              <button
                key={p.id}
                onClick={() => openProject(p.id)}
                aria-current={active ? "page" : undefined}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-[15px] transition md:py-1.5 ${active ? "bg-tm-card font-semibold text-white shadow-[inset_3px_0_0_var(--tm-cyan)]" : "text-zinc-600 hover:bg-tm-surface"}`}
              >
                <span className="flex w-5 justify-center">
                  <KeyBadge project={p} size={18} />
                </span>
                <span className="truncate">{p.name}</span>
              </button>
            );
          })}
          <button
            onClick={() => openProject(null)}
            className={`w-full rounded-lg px-2.5 py-1.5 text-left text-sm transition ${view === "projects" && !projectId ? "bg-tm-card font-semibold text-white shadow-[inset_3px_0_0_var(--tm-cyan)]" : "text-zinc-500 hover:bg-tm-surface hover:text-white"}`}
          >
            {mine.length ? "All projects" : "+ Browse projects"}
          </button>
        </>,
        me.role !== "guest" ? () => setCreating(true) : undefined,
      )}
      {creating && <CreateProject onClose={() => setCreating(false)} />}
    </>
  );
}
