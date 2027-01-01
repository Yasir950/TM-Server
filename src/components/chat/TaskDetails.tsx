"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase, displayName, type Checklist, type ChecklistItem, type Profile, type Project, type Task } from "@/lib/supabase";
import { renderBody } from "@/lib/format";
import { LABEL_COLORS, dueColumns, dueDay, dueTime, labelColor, markdownBlocks, overdue, reminderOptions, reminderPassed, reminderWithoutTime, type TaskDates } from "@/lib/tasks";
import { Avatar, askConfirm, showAlert, btn, btnGhost, input } from "../ui";
import { Icon, type IconName } from "../icons";
import { useChat } from "./store";

// The parts of a task used by its dialog, the create form and the cards: description, assignees, dates, labels, checklists

const quiet = "rounded-lg bg-transparent py-1 text-sm outline-none hover:bg-tm-surface";

// Description -------------------------------------------------------------------------------------------------------

const NO_USERS = new Map();
const NO_CHANNELS = new Set<string>();
const HEADINGS = ["text-lg font-bold", "text-base font-bold", "text-sm font-bold"];

export function Markdown({ text }: { text: string }) {
  // renderBody escapes the text before adding any markup
  const html = (s: string) => ({ __html: renderBody(s, NO_USERS, NO_CHANNELS) });
  return (
    <div className="tm-rich space-y-1.5 text-sm text-zinc-700 [overflow-wrap:anywhere]">
      {markdownBlocks(text).map((b, i) =>
        b.kind === "heading" ? (
          <div key={i} role="heading" aria-level={Math.min(6, b.level + 2)} className={`text-zinc-900 ${HEADINGS[Math.min(b.level, 3) - 1]}`} dangerouslySetInnerHTML={html(b.text)} />
        ) : b.kind === "rule" ? (
          <hr key={i} className="border-tm-line" />
        ) : b.kind === "check" ? (
          <div key={i} className="flex items-start gap-2" style={{ paddingLeft: b.indent * 8 }}>
            <input type="checkbox" checked={b.done} disabled readOnly className="mt-1" />
            <span className={b.done ? "text-zinc-400 line-through" : ""} dangerouslySetInnerHTML={html(b.text)} />
          </div>
        ) : (
          <div key={i} dangerouslySetInnerHTML={html(b.text)} />
        ),
      )}
    </div>
  );
}

// before/after wrap the selection; `line` goes in front of each selected line instead
const FORMATS: { icon: IconName; label: string; before?: string; after?: string; line?: string; sample: string; key?: string }[] = [
  { icon: "type", label: "Heading", line: "## ", sample: "Heading" },
  { icon: "bold", label: "Bold", before: "**", after: "**", sample: "bold", key: "b" },
  { icon: "italic", label: "Italic", before: "_", after: "_", sample: "italic", key: "i" },
  { icon: "strike", label: "Strikethrough", before: "~~", after: "~~", sample: "text" },
  { icon: "link", label: "Link", before: "[", after: "](https://)", sample: "link text", key: "k" },
  { icon: "list", label: "Bulleted list", line: "- ", sample: "item" },
  { icon: "listOrdered", label: "Numbered list", line: "1. ", sample: "item" },
  { icon: "quote", label: "Quote", line: "> ", sample: "quote" },
  { icon: "code", label: "Code", before: "`", after: "`", sample: "code" },
];

export function MarkdownEditor({ value, onChange, rows = 6, autoFocus, placeholder, onEscape }: { value: string; onChange: (v: string) => void; rows?: number; autoFocus?: boolean; placeholder?: string; onEscape?: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);
  const apply = (f: (typeof FORMATS)[number]) => {
    const el = field.current;
    if (!el) return;
    let from = el.selectionStart;
    let to = el.selectionEnd;
    let text: string;
    let select: [number, number];
    if (f.line) {
      // Whole lines, however much of them is selected
      from = value.lastIndexOf("\n", from - 1) + 1;
      const end = value.indexOf("\n", to);
      to = end < 0 ? value.length : end;
      text = (value.slice(from, to) || f.sample)
        .split("\n")
        .map((l, i) => (f.line === "1. " ? `${i + 1}. ` : f.line) + l)
        .join("\n");
      select = [from + text.length, from + text.length];
    } else {
      const picked = value.slice(from, to) || f.sample;
      text = f.before + picked + f.after;
      // The address is what to type next in a link; otherwise the text stays selected
      select = f.icon === "link" ? [from + picked.length + 3, from + text.length - 1] : [from + f.before!.length, from + f.before!.length + picked.length];
    }
    const next = value.slice(0, from) + text + value.slice(to);
    if (next.length > 20000) return;
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(...select);
    });
  };
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-0.5">
        {FORMATS.map((f) => (
          <button
            key={f.label}
            type="button"
            title={f.label + (f.key ? ` (Ctrl+${f.key.toUpperCase()})` : "")}
            aria-label={f.label}
            disabled={preview}
            // Keeps the selection in the text
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => apply(f)}
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-tm-surface hover:text-tm-blue disabled:opacity-40"
          >
            <Icon name={f.icon} size={15} />
          </button>
        ))}
        <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)} className="ml-auto rounded-lg px-2 py-1 text-xs font-medium text-tm-blue transition hover:bg-tm-surface">
          {preview ? "Write" : "Preview"}
        </button>
      </div>
      {preview ? (
        <div className="min-h-24 rounded-xl border border-tm-line px-3.5 py-2.5">{value.trim() ? <Markdown text={value} /> : <span className="text-sm text-zinc-400">Nothing to preview.</span>}</div>
      ) : (
        <textarea
          ref={field}
          autoFocus={autoFocus}
          value={value}
          maxLength={20000}
          rows={rows}
          placeholder={placeholder}
          aria-label="Description"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && onEscape) {
              e.stopPropagation();
              onEscape();
            }
            const f = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && FORMATS.find((x) => x.key === e.key.toLowerCase());
            if (f) {
              e.preventDefault();
              e.stopPropagation();
              apply(f);
            }
          }}
          className={`${input} resize-y`}
        />
      )}
    </div>
  );
}

// Assignees ---------------------------------------------------------------------------------------------------------

const Nobody = ({ size }: { size: number }) => (
  <span title="Unassigned" className="flex shrink-0 items-center justify-center rounded-[30%] border border-dashed border-zinc-300 text-zinc-300" style={{ width: size, height: size }}>
    <Icon name="users" size={size / 2} />
  </span>
);

export const assigneeNames = (ids: string[], profiles: Record<string, Profile>) => ids.map((id) => displayName(profiles[id])).join(", ") || "Unassigned";

// Up to three faces and "+2"
export function AssigneeStack({ ids, size = 22 }: { ids: string[]; size?: number }) {
  const { profiles } = useChat();
  if (!ids.length) return <Nobody size={size} />;
  return (
    <span title={assigneeNames(ids, profiles)} className="flex shrink-0 items-center -space-x-1">
      {ids.slice(0, 3).map((id) => (
        <span key={id} className="rounded-[30%] ring-2 ring-tm-card">
          <Avatar profile={profiles[id]} size={size} />
        </span>
      ))}
      {ids.length > 3 && <span className="pl-2 text-[11px] font-semibold text-zinc-500">+{ids.length - 3}</span>}
    </span>
  );
}

export function AssigneePicker({ project, value, onChange, readOnly }: { project?: Project; value: string[]; onChange: (ids: string[]) => void; readOnly?: boolean }) {
  const { me, profiles } = useChat();
  const members = project?.project_members ?? [];
  const left = members.filter((m) => !value.includes(m.user_id)).sort((a, b) => displayName(profiles[a.user_id]).localeCompare(displayName(profiles[b.user_id])));
  return (
    <div className="space-y-1">
      {value.map((id) => (
        <div key={id} className="flex items-center gap-2 text-sm">
          <Avatar profile={profiles[id]} size={24} />
          <span className="min-w-0 flex-1 truncate">{displayName(profiles[id])}</span>
          {!readOnly && (
            <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} aria-label={`Unassign ${displayName(profiles[id])}`} className="rounded p-1 text-zinc-400 transition hover:bg-tm-surface hover:text-zinc-700">
              <Icon name="x" size={12} />
            </button>
          )}
        </div>
      ))}
      {(left.length > 0 || !value.length) && (
        <div className="flex items-center gap-2">
          {!value.length && <Nobody size={24} />}
          <select value="" disabled={readOnly} aria-label="Add an assignee" onChange={(e) => e.target.value && onChange([...value, e.target.value])} className={`${quiet} min-w-0 flex-1 text-zinc-500`}>
            <option value="">{value.length ? "Add someone…" : "Unassigned"}</option>
            {left.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {displayName(profiles[m.user_id])}
                {m.user_id === me.id ? " (you)" : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <p className="text-xs font-normal text-zinc-500">Project members only.</p>
      {!readOnly && left.some((m) => m.user_id === me.id) && (
        <button type="button" onClick={() => onChange([...value, me.id])} className="text-xs text-tm-blue hover:underline">
          Assign to me
        </button>
      )}
    </div>
  );
}

// Dates -------------------------------------------------------------------------------------------------------------

// Typing a date or time fires a change for every digit (years 0002, 0020, 0202, then 2026), so it is saved on blur,
// Enter or when the dialog closes, and only once it is whole and plausible. A half-typed one is put back.
const VALID = {
  date: (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 1900 && !Number.isNaN(Date.parse(v)),
  time: (v: string) => /^\d{2}:\d{2}$/.test(v),
};
function WhenInput({ type, value, label, late, onSave }: { type: "date" | "time"; value: string; label: string; late?: boolean; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [prev, setPrev] = useState(value);
  const [focused, setFocused] = useState(false);
  const [bad, setBad] = useState(false);
  // Remounts the input to clear a half-typed value the browser keeps showing
  const [reset, setReset] = useState(0);
  if (value !== prev) {
    setPrev(value);
    if (!focused) setDraft(value);
  }
  const commit = () => {
    if (bad || (draft && !VALID[type](draft))) {
      setDraft(value);
      setBad(false);
      setReset((n) => n + 1);
      return;
    }
    if (draft !== value) onSave(draft);
  };
  const pending = useRef(commit);
  useEffect(() => {
    pending.current = commit;
  });
  // Closing the dialog with Esc unmounts the input without a blur
  useEffect(() => () => pending.current(), []);
  return (
    <input
      key={reset}
      type={type}
      aria-label={label}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        setBad(e.target.validity.badInput);
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(e) => e.key === "Enter" && commit()}
      className={`${quiet} w-full ${late ? "font-semibold text-red-600" : ""}`}
    />
  );
}

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <div className="mb-0.5 text-xs font-semibold text-zinc-500">{label}</div>
    {children}
  </div>
);

export function DatesFields({ value, status, onSave }: { value: TaskDates; status?: Task["status"]; onSave: (patch: Partial<TaskDates>) => void }) {
  const day = dueDay(value);
  const time = dueTime(value);
  const late = !!status && overdue({ ...value, status } as Task);
  return (
    <>
      <Row label="Start date">
        <WhenInput type="date" label="Start date" value={value.start_date ?? ""} onSave={(v) => onSave({ start_date: v || null })} />
      </Row>
      <Row label="Due date">
        <WhenInput type="date" label="Due date" value={day ?? ""} late={late} onSave={(v) => onSave({ ...dueColumns(v || null, time), ...(v ? {} : { remind_minutes: null }) })} />
      </Row>
      {day && (
        <>
          <Row label="Due time">
            <WhenInput
              type="time"
              label="Due time"
              value={time}
              late={late}
              onSave={(v) => onSave({ ...dueColumns(day, v), ...(v ? {} : { remind_minutes: reminderWithoutTime(value.remind_minutes) }) })}
            />
          </Row>
          <Row label="Reminder">
            <select value={value.remind_minutes ?? ""} aria-label="Reminder" onChange={(e) => onSave({ remind_minutes: e.target.value === "" ? null : Number(e.target.value) })} className={`${quiet} w-full`}>
              <option value="">None</option>
              {reminderOptions(value).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {status !== "done" && reminderPassed(value) && <p className="mt-0.5 text-xs text-zinc-500">That time has passed, so nothing more will be sent.</p>}
          </Row>
        </>
      )}
    </>
  );
}

// Labels ------------------------------------------------------------------------------------------------------------

export function LabelChip({ project, name, className = "px-1.5 py-px text-[11px]" }: { project?: Pick<Project, "project_labels"> | null; name: string; className?: string }) {
  const color = labelColor(project, name);
  return (
    <span className={`max-w-full truncate rounded font-medium ${color ? "" : "bg-tm-blue-light text-tm-blue-dark"} ${className}`} style={color && { background: color[0], color: color[1] }}>
      {name}
    </span>
  );
}

// Labels belong to the project: a color chosen here shows on every task with that label
export function Labels({ project, canManage, readOnly, value, onChange }: { project: Project; canManage: boolean; readOnly?: boolean; value: string[]; onChange: (v: string[]) => void }) {
  const { reloadProjects } = useChat();
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const open = editing !== null && value.includes(editing) ? editing : null;
  const current = project.project_labels.find((l) => l.name === open)?.color ?? null;
  const add = (name: string) => {
    const l = name.trim().toLowerCase();
    if (l && !value.includes(l)) onChange([...value, l]);
    setDraft("");
  };
  const paint = async (color: string | null) => {
    const { error } = await supabase.from("project_labels").upsert({ project_id: project.id, name: open, color });
    if (error) return showAlert(error.message, "Couldn't change the color");
    reloadProjects();
  };
  const removeEverywhere = async () => {
    if (!open || !(await askConfirm(`Delete the label "${open}" from ${project.name}? It is removed from all of the project's tasks.`, { title: "Delete label", confirmLabel: "Delete", danger: true }))) return;
    const { error } = await supabase.rpc("delete_project_label", { p_project: project.id, p_name: open });
    if (error) return showAlert(error.message, "Couldn't delete the label");
    setEditing(null);
    reloadProjects();
  };
  const unused = project.project_labels.filter((l) => !value.includes(l.name)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1">
        {value.map((l) => (
          <button key={l} type="button" disabled={readOnly} aria-expanded={open === l} title="Change color or remove" onClick={() => setEditing(open === l ? null : l)} className={`flex max-w-full rounded ${open === l ? "ring-2 ring-tm-blue/40" : ""}`}>
            <LabelChip project={project} name={l} className="px-1.5 py-px text-xs" />
          </button>
        ))}
        <input
          value={draft}
          maxLength={30}
          list="tm-project-labels"
          aria-label="Add a label"
          onChange={(e) => {
            // Picked from the list rather than typed: added at once
            const picked = (e.nativeEvent as InputEvent).inputType === "insertReplacementText" || !(e.nativeEvent as InputEvent).inputType;
            if (picked && unused.some((l) => l.name === e.target.value)) add(e.target.value);
            else setDraft(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add(draft);
            }
          }}
          onBlur={() => add(draft)}
          placeholder={value.length ? "+" : "Add a label"}
          className={`${quiet} min-w-16 flex-1`}
        />
        <datalist id="tm-project-labels">
          {unused.map((l) => (
            <option key={l.name} value={l.name} />
          ))}
        </datalist>
      </div>
      {open && !readOnly && (
        <div className="mt-2 rounded-xl bg-tm-surface p-2">
          <div className="flex flex-wrap gap-1.5">
            <button type="button" title="Standard" aria-label="Standard color" aria-pressed={!current} onClick={() => paint(null)} className={`h-6 w-6 rounded-md bg-tm-blue-light ${current ? "" : "ring-2 ring-tm-blue ring-offset-1"}`} />
            {Object.entries(LABEL_COLORS).map(([name, [bg]]) => (
              <button key={name} type="button" title={name} aria-label={`${name} label`} aria-pressed={current === name} onClick={() => paint(name)} style={{ background: bg }} className={`h-6 w-6 rounded-md ${current === name ? "ring-2 ring-tm-blue ring-offset-1" : ""}`} />
            ))}
          </div>
          <p className="mt-1.5 text-xs text-zinc-500">The color applies to this label across the project.</p>
          <div className="mt-1 flex flex-wrap gap-x-3 text-xs">
            <button type="button" onClick={() => (onChange(value.filter((x) => x !== open)), setEditing(null))} className="text-tm-blue hover:underline">
              Remove from this task
            </button>
            {canManage && (
              <button type="button" onClick={removeEverywhere} className="text-red-600 hover:underline">
                Delete from project
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Checklists --------------------------------------------------------------------------------------------------------

export const ChecklistCount = ({ task }: { task: Pick<Task, "checklist_total" | "checklist_done"> }) =>
  task.checklist_total > 0 ? (
    <span
      title={`${task.checklist_done} of ${task.checklist_total} checklist items done`}
      className={`flex shrink-0 items-center gap-0.5 rounded px-1 text-[11px] whitespace-nowrap ${task.checklist_done === task.checklist_total ? "bg-tm-green-light font-semibold text-green-700" : "text-zinc-500"}`}
    >
      <Icon name="checkSquare" size={11} />
      {task.checklist_done}/{task.checklist_total}
    </span>
  ) : null;

// A task's checklists, shown as changed before the database answers. Every change updates the task, which reloads them, so
// a reload can hold values from before the latest click. `load` therefore drops a result that is no longer the newest or
// that a change overtook, and `save` sends changes one at a time, in order, and reloads after the last.
export function useChecklists(taskId: string) {
  const [lists, setLists] = useState<Checklist[]>([]);
  const latest = useRef(0);
  const pending = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const load = useCallback(async () => {
    if (pending.current) return;
    const mine = ++latest.current;
    const { data, error } = await supabase.from("task_checklists").select("*, task_checklist_items(*)").eq("task_id", taskId).order("position");
    if (!error && mine === latest.current) setLists((data as Checklist[]) ?? []);
  }, [taskId]);
  const save = useCallback(
    <T,>(change: () => PromiseLike<T>): Promise<T> => {
      pending.current++;
      latest.current++;
      const result = queue.current.then(change).finally(() => {
        if (!--pending.current) load();
      });
      queue.current = result.catch(() => {});
      return result;
    },
    [load],
  );
  return { lists, setLists, load, save };
}

export function Checklists({ taskId, lists, setLists, save, readOnly }: { taskId: string; lists: Checklist[]; setLists: React.Dispatch<React.SetStateAction<Checklist[]>>; save: ReturnType<typeof useChecklists>["save"]; readOnly?: boolean }) {
  const [busy, setBusy] = useState(false);
  const failed = (message: string) => {
    showAlert(/project is archived/i.test(message) ? "This project is archived, so its tasks can't be changed." : message);
  };
  const addList = async () => {
    setBusy(true);
    const position = Math.max(0, ...lists.map((l) => l.position)) + 1;
    const { error } = await save(() => supabase.from("task_checklists").insert({ task_id: taskId, position }));
    setBusy(false);
    if (error) return failed(error.message);
  };
  const patchItems = (listId: string, fn: (items: ChecklistItem[]) => ChecklistItem[]) => setLists((ls) => ls.map((l) => (l.id === listId ? { ...l, task_checklist_items: fn(l.task_checklist_items) } : l)));
  const saveItem = async (item: ChecklistItem, patch: Partial<Pick<ChecklistItem, "done" | "body">>) => {
    patchItems(item.checklist_id, (items) => items.map((i) => (i.id === item.id ? { ...i, ...patch } : i)));
    const { error } = await save(() => supabase.from("task_checklist_items").update(patch).eq("id", item.id));
    if (error) failed(error.message);
  };
  const removeItem = async (item: ChecklistItem) => {
    patchItems(item.checklist_id, (items) => items.filter((i) => i.id !== item.id));
    const { error } = await save(() => supabase.from("task_checklist_items").delete().eq("id", item.id));
    if (error) failed(error.message);
  };
  const addItems = async (list: Checklist, texts: string[]) => {
    const start = Math.max(0, ...list.task_checklist_items.map((i) => i.position)) + 1;
    const { data, error } = await save(() =>
      supabase
        .from("task_checklist_items")
        .insert(texts.map((body, n) => ({ checklist_id: list.id, body, position: start + n })))
        .select(),
    );
    if (error) {
      failed(error.message);
      return false;
    }
    const added = data as ChecklistItem[];
    // The live reload may have brought them already
    patchItems(list.id, (items) => [...items.filter((i) => !added.some((a) => a.id === i.id)), ...added]);
    return true;
  };
  const rename = async (list: Checklist, title: string) => {
    setLists((ls) => ls.map((l) => (l.id === list.id ? { ...l, title } : l)));
    const { error } = await save(() => supabase.from("task_checklists").update({ title }).eq("id", list.id));
    if (error) failed(error.message);
  };
  const removeList = async (list: Checklist) => {
    if (list.task_checklist_items.length && !(await askConfirm(`Delete "${list.title}" and its items?`, { title: "Delete checklist", confirmLabel: "Delete", danger: true }))) return;
    setLists((ls) => ls.filter((l) => l.id !== list.id));
    const { error } = await save(() => supabase.from("task_checklists").delete().eq("id", list.id));
    if (error) failed(error.message);
  };

  return (
    <div className="space-y-4">
      {lists.map((l) => {
        const items = [...l.task_checklist_items].sort((a, b) => a.position - b.position);
        const done = items.filter((i) => i.done).length;
        const percent = items.length ? Math.round((done / items.length) * 100) : 0;
        return (
          <section key={l.id} aria-label={l.title}>
            <div className="flex items-center gap-2">
              <Icon name="checkSquare" size={15} className="shrink-0 text-zinc-500" />
              <InlineText value={l.title} max={200} label="Checklist name" readOnly={readOnly} onSave={(v) => rename(l, v)} className="flex-1 font-semibold text-zinc-700" />
              {!readOnly && (
                <button onClick={() => removeList(l)} className="shrink-0 text-xs text-zinc-400 transition hover:text-red-600">
                  Delete
                </button>
              )}
            </div>
            <div className="my-1.5 flex items-center gap-2 text-xs text-zinc-500">
              <span className="w-8 shrink-0 text-right">{percent}%</span>
              <span role="progressbar" aria-label={l.title} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="h-1.5 flex-1 overflow-hidden rounded-full bg-tm-surface">
                <span className={`block h-full rounded-full transition-[width] ${percent === 100 ? "bg-tm-green" : "bg-tm-blue"}`} style={{ width: `${percent}%` }} />
              </span>
            </div>
            <ul>
              {items.map((i) => (
                <li key={i.id} className="group flex items-start gap-2 rounded-lg px-1 hover:bg-tm-surface">
                  <input type="checkbox" checked={i.done} disabled={readOnly} aria-label={i.body} onChange={(e) => saveItem(i, { done: e.target.checked })} className="mt-1.5" />
                  <InlineText value={i.body} max={1000} label="Checklist item" readOnly={readOnly} onSave={(body) => saveItem(i, { body })} className={`flex-1 ${i.done ? "text-zinc-400 line-through" : "text-zinc-700"}`} />
                  {!readOnly && (
                    <button onClick={() => removeItem(i)} aria-label={`Delete ${i.body}`} className="mt-1 rounded p-0.5 text-zinc-400 opacity-0 transition group-hover:opacity-100 hover:text-red-600 focus:opacity-100 pointer-coarse:opacity-100">
                      <Icon name="x" size={13} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {!readOnly && <AddItem onAdd={(texts) => addItems(l, texts)} />}
          </section>
        );
      })}
      {!readOnly && (
        <button onClick={addList} disabled={busy} className={`${btnGhost} flex items-center gap-1.5 !px-3 !py-1.5 text-xs`}>
          <Icon name="checkSquare" size={13} />
          Add a checklist
        </button>
      )}
    </div>
  );
}

// Text edited in place: Enter or leaving it saves, Esc puts it back
function InlineText({ value, max, label, readOnly, onSave, className }: { value: string; max: number; label: string; readOnly?: boolean; onSave: (v: string) => void; className: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  return (
    <textarea
      rows={1}
      value={draft ?? value}
      maxLength={max}
      readOnly={readOnly}
      aria-label={label}
      onFocus={() => {
        cancelled.current = false;
        if (!readOnly) setDraft(value);
      }}
      onChange={(e) => setDraft(e.target.value.replace(/\n/g, " "))}
      onBlur={() => {
        const v = draft?.trim();
        setDraft(null);
        if (v && v !== value && !cancelled.current) onSave(v);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
      className={`field-sizing-content min-w-0 resize-none rounded-lg bg-transparent px-1 py-0.5 text-sm outline-none ${readOnly ? "" : "focus:bg-tm-card focus:ring-2 focus:ring-tm-blue/20"} ${className}`}
    />
  );
}

// Enter adds the item and waits for the next one; several pasted lines become several items
function AddItem({ onAdd }: { onAdd: (texts: string[]) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const add = async (texts: string[]) => {
    const clean = texts.map((t) => t.trim().slice(0, 1000)).filter(Boolean);
    if (!clean.length || busy) return;
    setBusy(true);
    if (await onAdd(clean)) setText("");
    setBusy(false);
    field.current?.focus();
  };
  return (
    <div className="mt-1 flex gap-2">
      <input
        ref={field}
        value={text}
        readOnly={busy}
        maxLength={1000}
        placeholder="Add an item"
        aria-label="Add an item"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add([text]);
          }
        }}
        onPaste={(e) => {
          const lines = e.clipboardData.getData("text").split(/\r?\n/).filter((l) => l.trim());
          if (lines.length < 2) return;
          e.preventDefault();
          // Bullets and boxes from a pasted list aren't part of the items
          add([text, ...lines.map((l) => l.replace(/^\s*(?:[-*+•]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/, ""))]);
        }}
        className="min-w-0 flex-1 rounded-lg bg-tm-surface px-2 py-1 text-sm outline-none focus:ring-2 focus:ring-tm-blue/20"
      />
      {text.trim() && (
        <button onClick={() => add([text])} disabled={busy} className={`${btn} !px-3 !py-1 text-xs`}>
          Add
        </button>
      )}
    </div>
  );
}
