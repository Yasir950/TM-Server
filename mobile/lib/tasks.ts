import { useEffect, useState } from "react";
import { randomUUID } from "expo-crypto";
import { supabase, isAdmin, withMentionNames, type Message, type Profile, type Project, type Task, type TaskPriority, type TaskStatus, type TaskType } from "./supabase";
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
export const dueLabel = (d: string) => {
  const date = new Date(`${d}T00:00`);
  if (Number.isNaN(date.getTime())) return d;
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};
export const overdue = (t: Task) => !!t.due_date && t.status !== "done" && t.due_date < today();
export const when = (iso: string) => (dayLabel(iso) === "Today" ? timeOf(iso) : `${dayLabel(iso)} ${timeOf(iso)}`);

// A suggested key from a project name: initials of several words, or the start of one
export const suggestKey = (name: string) => {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const k = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "");
  return k.replace(/^[0-9]+/, "").slice(0, words.length > 1 ? 5 : 4);
};

export const canManage = (me: Profile, project?: Project) => !!project && (isAdmin(me) || project.project_members.some((m) => m.user_id === me.id && m.role === "admin"));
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
