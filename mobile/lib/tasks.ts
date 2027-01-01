import { useEffect, useState } from "react";
import { randomUUID } from "expo-crypto";
import { supabase, isAdmin, withMentionNames, type FieldKind, type FieldValue, type ProjectField, type Message, type Profile, type Project, type Task, type TaskPriority, type TaskStatus, type TaskType } from "./supabase";
import { dayLabel, plainText, timeOf } from "./format";
import { onResync } from "./resync";
import type { IconName } from "@/components/Icon";
import type { Palette } from "./theme";

// Same labels and rules as src/components/chat/Projects.tsx
export const STATUSES: [TaskStatus, string][] = [
  ["todo", "To do"],
  ["in_progress", "In progress"],
  ["in_review", "In review"],
  ["done", "Done"],
];
export const statusLabel = Object.fromEntries(STATUSES) as Record<TaskStatus, string>;
// [background, text] pairs from the theme (same wells as the web: muted, blue, amber, green)
export const statusColor = (C: Palette): Record<TaskStatus, [string, string]> => ({
  todo: [C.surface, C.muted],
  in_progress: [C.blueLight, C.blue],
  in_review: [C.amberBg, C.amberText],
  done: [C.greenBg, C.greenText],
});
// Board columns -----------------------------------------------------------------------------------------------------

// Backgrounds a project's board columns can have, mixed thinly into the background so they stay light (and dark in dark mode).
// The names are checked by valid_column_colors() in the database.
export const COLUMN_COLORS: Record<string, string> = { blue: "#3b82f6", teal: "#14b8a6", green: "#22c55e", yellow: "#eab308", orange: "#f97316", red: "#ef4444", pink: "#ec4899", purple: "#8b5cf6" };
export const columnTint = (name?: string | null) => (name && COLUMN_COLORS[name] ? `${COLUMN_COLORS[name]}2e` : undefined);
// The same colors behind a single task (tasks.card_color). Mixed into `bg` rather than see-through, as the card can be on a colored column.
export const cardTint = (name: string | null | undefined, bg: string) => {
  const color = name ? COLUMN_COLORS[name] : undefined;
  if (!color) return undefined;
  const part = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `rgb(${[1, 3, 5].map((i) => Math.round(part(color, i) * 0.24 + part(bg, i) * 0.76)).join(", ")})`;
};

// Same icons and colors as the web (src/components/chat/Projects.tsx)
export const PRIORITIES: { id: TaskPriority; label: string; icon: IconName; color: keyof Palette }[] = [
  { id: "highest", label: "Highest", icon: "chevrons-up", color: "red" },
  { id: "high", label: "High", icon: "chevron-up", color: "orange" },
  { id: "medium", label: "Medium", icon: "equal", color: "amber" },
  { id: "low", label: "Low", icon: "chevron-down", color: "blue" },
  { id: "lowest", label: "Lowest", icon: "chevrons-down", color: "sky" },
];
export const priorityOf = (p: TaskPriority) => PRIORITIES.find((x) => x.id === p)!;
export const TYPES: { id: TaskType; label: string; icon: IconName; color: keyof Palette }[] = [
  { id: "task", label: "Task", icon: "check-square", color: "blue" },
  { id: "bug", label: "Bug", icon: "bug", color: "red" },
  { id: "story", label: "Story", icon: "bookmark", color: "green" },
  { id: "epic", label: "Epic", icon: "zap", color: "violet" },
];
export const typeOf = (t: TaskType) => TYPES.find((x) => x.id === t)!;

const pad = (n: number) => String(n).padStart(2, "0");
export const dateValue = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => dateValue(new Date());
// "Mar 5", or "Mar 5, 2027" outside this year (board cards, lists and History read due dates the same way)
export const dayText = (d: string, withYear = false) => {
  const date = new Date(`${d}T00:00`);
  if (Number.isNaN(date.getTime())) return d;
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: !withYear && date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};
export const overdue = (t: Task) => t.status !== "done" && (t.due_at ? new Date(t.due_at) < new Date() : !!t.due_date && t.due_date < today());
export const when = (iso: string) => (dayLabel(iso) === "Today" ? timeOf(iso) : `${dayLabel(iso)} ${timeOf(iso)}`);

// A suggested key from a project name: initials of several words, or the start of one
export const suggestKey = (name: string) => {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const k = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "");
  return k.replace(/^[0-9]+/, "").slice(0, words.length > 1 ? 5 : 4);
};

export const canManage = (me: Profile, project?: Project) => !!project && (isAdmin(me) || project.project_members.some((m) => m.user_id === me.id && m.role === "admin"));
// The project's lead too, whatever their role in it (tasks_card_color_guard() checks it)
export const canColorTasks = (me: Profile, project?: Project) => canManage(me, project) || (!!project && project.lead_id === me.id);
export const writableProjects = (me: Profile, projects: Project[]) => projects.filter((p) => !p.archived && (isAdmin(me) || p.project_members.some((m) => m.user_id === me.id)));

// Keeps a list of tasks in sync with the database: inserts and updates matching `filter`, deletes by id
export function useLiveTasks(load: () => PromiseLike<{ data: unknown; error?: unknown }>, filter: string | undefined, deps: unknown[]) {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  useEffect(() => {
    let alive = true;
    // A different filter (another tab, project or person) starts from "loading", so the previous one's tasks don't
    // show under the new heading while it fetches
    setTasks(null);
    const fetch = () =>
      load().then(({ data, error }) => {
        // A failed refetch keeps what is shown rather than replacing it with nothing
        if (alive && !error) setTasks((data as Task[]) ?? []);
      });
    fetch();
    const off = onResync(fetch);
    const ch = supabase
      .channel(`tasks:${filter ?? "all"}:${randomUUID()}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "tasks", filter }, () => fetch())
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "tasks", filter }, () => fetch())
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "tasks" }, ({ old }) => setTasks((ts) => ts?.filter((t) => t.id !== (old as Task).id) ?? ts))
      .subscribe();
    return () => {
      alive = false;
      off();
      supabase.removeChannel(ch);
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return [tasks, setTasks] as const;
}

const MAX_TITLE = 100;
// A task's title and description from a chat message: the first sentence, and the whole message underneath.
// Same as the web's src/lib/message-task.ts; keep the two in step.
export function taskFromMessage(msg: Pick<Message, "body" | "attachments">, profiles: Record<string, Profile>) {
  const text = withMentionNames(msg.body, profiles).trim();
  const line = plainText(text.split("\n").find((l) => plainText(l)) ?? "").replace(/^([-*•#>]+|\d+[.)])\s+/, "");
  let title = line.match(/^.{8,}?[.!?](?=\s)/)?.[0] ?? line;
  title = title.replace(/[.:;,\s]+$/, "");
  if (title.length > MAX_TITLE) title = `${title.slice(0, MAX_TITLE).replace(/\s+\S*$/, "")}…`;
  const files = (Array.isArray(msg.attachments) ? msg.attachments : []).map((a) => a?.name).filter(Boolean);
  const parts = [plainText(text) === title ? "" : text, files.length ? `Files in the message: ${files.join(", ")}` : ""];
  return { title: title || (files.length ? `Review ${files[0]}`.slice(0, MAX_TITLE) : ""), description: parts.filter(Boolean).join("\n\n").slice(0, 20000) };
}

// Same as the web's src/lib/tasks.ts from here on; keep the two in step -------------------------------------------

export type TaskDates = Pick<Task, "start_date" | "due_date" | "due_at" | "remind_minutes">;

// The day and the time ("17:00") it is due where the reader is. A task without a time is due that day everywhere.
export const dueDay = (t: TaskDates) => (t.due_at ? dateValue(new Date(t.due_at)) : t.due_date);
export const dueTime = (t: TaskDates) => {
  if (!t.due_at) return "";
  const d = new Date(t.due_at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
// The columns for a day and an optional time chosen here
export const dueColumns = (day: string | null, time: string) => ({ due_date: day, due_at: day && time ? new Date(`${day}T${time}`).toISOString() : null });

// "Mar 5" or "Mar 5, 5:00 PM", with the year outside this one
export const dueLabel = (t: TaskDates, withYear = false) => {
  const day = dueDay(t);
  return day ? dayText(day, withYear) + (t.due_at ? `, ${timeOf(t.due_at)}` : "") : "";
};
// On cards: "Mar 1 – Mar 5", "Starts Mar 1" or just the due date
export const datesLabel = (t: TaskDates, withYear = false) => {
  const start = t.start_date && dayText(t.start_date, withYear);
  const due = dueLabel(t, withYear);
  return start && due ? `${start} – ${due}` : start ? `Starts ${start}` : due;
};
// Sorts by due date: a task without a time after those with one that day, and without a date last
export const dueSort = (t: TaskDates) => (t.due_date ? `${dueDay(t)}T${dueTime(t) || "99"}` : "9999");

// Reminders, in minutes before it is due
const TIMED = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080];
const DAYS = [0, 1440, 2880, 10080];
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"} before`;
const reminderLabel = (m: number, timed: boolean) =>
  m === 0 ? (timed ? "When it's due" : "On the day") : m < 60 ? plural(m, "minute") : m < 1440 ? plural(m / 60, "hour") : m % 10080 ? plural(m / 1440, "day") : plural(m / 10080, "week");
export const reminderOptions = (t: TaskDates) => {
  const list = t.due_at ? TIMED : DAYS;
  const all = t.remind_minutes === null || list.includes(t.remind_minutes) ? list : [...list, t.remind_minutes].sort((a, b) => a - b);
  return all.map((m) => ({ value: String(m), label: reminderLabel(m, !!t.due_at) }));
};
// Minutes and hours before only mean something with a time: without one the reminder is on the day
export const reminderWithoutTime = (m: number | null) => (m !== null && m % 1440 ? 0 : m);
// Only known here for a task with a time; without one it goes out at the workspace's hour (the database works it out)
export const reminderPassed = (t: TaskDates) => !!t.due_at && t.remind_minutes !== null && new Date(t.due_at).getTime() - t.remind_minutes * 60_000 < Date.now();

// Labels ----------------------------------------------------------------------------------------------------------

// Solid fills with their text color, readable in light and dark alike. The names are checked by project_labels.color.
export const LABEL_COLORS: Record<string, [background: string, text: string]> = {
  green: ["#15803d", "#ffffff"],
  yellow: ["#facc15", "#422006"],
  orange: ["#c2410c", "#ffffff"],
  red: ["#dc2626", "#ffffff"],
  purple: ["#7c3aed", "#ffffff"],
  blue: ["#1d4ed8", "#ffffff"],
  sky: ["#bae6fd", "#0c4a6e"],
  lime: ["#bef264", "#365314"],
  pink: ["#be185d", "#ffffff"],
  gray: ["#475569", "#ffffff"],
};
export const labelColor = (project: Pick<Project, "project_labels"> | null | undefined, name: string) => {
  const color = project?.project_labels?.find((l) => l.name === name)?.color;
  return color ? LABEL_COLORS[color] : undefined;
};

// Custom fields ---------------------------------------------------------------------------------------------------

export const FIELD_KINDS: { id: FieldKind; label: string }[] = [
  { id: "text", label: "Text" },
  { id: "number", label: "Number" },
  { id: "date", label: "Date" },
  { id: "checkbox", label: "Checkbox" },
  { id: "select", label: "Dropdown" },
];
export const projectFields = (project?: Pick<Project, "project_fields"> | null) => [...(project?.project_fields ?? [])].sort((a, b) => a.position - b.position);
// As shown on a card; an empty field has no text
export const fieldText = (f: ProjectField, v: FieldValue | undefined) => {
  if (v === undefined || v === false) return "";
  if (f.kind === "checkbox") return "Yes";
  if (f.kind === "select") return f.options.find((o) => o.id === v)?.name ?? "";
  if (f.kind === "date") return dayText(String(v));
  return String(v);
};
export const cardFields = (project: Pick<Project, "project_fields"> | null | undefined, task: Pick<Task, "fields">) =>
  projectFields(project)
    .filter((f) => f.show_on_card)
    .map((f) => ({ field: f, text: fieldText(f, task.fields?.[f.id]), color: f.options.find((o) => o.id === task.fields?.[f.id])?.color ?? null }))
    .filter((x) => x.text);
// What was typed for a number field, or undefined when it isn't one. A decimal comma is accepted.
export const parseNumber = (s: string) => {
  const t = s.trim().replace(/^(-?\d+),(\d+)$/, "$1.$2");
  const n = Number(t);
  return t && Number.isFinite(n) && Math.abs(n) < 1e15 ? n : undefined;
};

// History of a custom field ("field:<name>") or an attachment, in words
export const historyField = (field: string) => (field.startsWith("field:") ? field.slice(6) : null);

// Covers ----------------------------------------------------------------------------------------------------------

export const TASK_FILES = "task-files";
// The largest file a task takes, on every plan. The bucket has the same limit.
export const TASK_FILE_MAX = 1024 * 1024;
// The images every browser and phone shows; the database accepts the same ones
export const canCover = (type: string) => ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(type);

// Markdown --------------------------------------------------------------------------------------------------------

export type MdBlock = { kind: "text"; text: string } | { kind: "heading"; level: number; text: string } | { kind: "check"; done: boolean; indent: number; text: string } | { kind: "rule" };

// Markdown's own marks as the app's message formatting (*bold*, ~strike~, "- " lists), leaving code and links alone
const toMessageMarks = (line: string) => {
  const kept: string[] = [];
  return line
    .replace(/`[^`]+`|https?:\/\/[^\s)*]+/g, (m) => `\u0003${kept.push(m) - 1}\u0003`)
    .replace(/\*\*(?=\S)(.+?)\*\*/g, "*$1*")
    .replace(/(^|[^\w])__(?=\S)(.+?)__(?!\w)/g, "$1*$2*")
    .replace(/~~(?=\S)(.+?)~~/g, "~$1~")
    .replace(/^(\s*)[*+] /, "$1- ")
    .replace(/^(\s*\d+)\) /, "$1. ")
    .replace(/\u0003(\d+)\u0003/g, (_, i) => kept[+i]);
};

// A description as blocks: headings, "- [ ]" lines and "---" on their own, everything between them as message text
export function markdownBlocks(source: string): MdBlock[] {
  const out: MdBlock[] = [];
  let lines: string[] = [];
  let code = false;
  const flush = () => {
    // Blank lines next to a heading or a rule are its spacing already
    const text = lines.join("\n").replace(/^\n+|\s+$/g, "");
    if (text) out.push({ kind: "text", text });
    lines = [];
  };
  for (const raw of source.replace(/\r\n?/g, "\n").split("\n")) {
    if (raw.trimStart().startsWith("```")) {
      // The language after an opening fence isn't shown
      lines.push(code ? raw.trim() : raw.trim().replace(/^```[\w+#-]+$/, "```"));
      // ```code``` on one line opens and closes
      if (raw.split("```").length % 2 === 0) code = !code;
      continue;
    }
    if (code) {
      lines.push(raw);
      continue;
    }
    const line = raw.replace(/\t/g, "  ");
    const heading = /^(#{1,6}) +(.+?)(?: +#+)?$/.exec(line);
    const check = /^( *)[-*+] \[([ xX])\] (.*)$/.exec(line);
    if (heading) {
      flush();
      out.push({ kind: "heading", level: heading[1].length, text: toMessageMarks(heading[2]) });
    } else if (check) {
      flush();
      out.push({ kind: "check", done: check[2] !== " ", indent: check[1].length, text: toMessageMarks(check[3]) });
    } else if (/^ {0,3}([-*_])( *\1){2,} *$/.test(line)) {
      flush();
      out.push({ kind: "rule" });
    } else lines.push(toMessageMarks(line));
  }
  flush();
  return out;
}
