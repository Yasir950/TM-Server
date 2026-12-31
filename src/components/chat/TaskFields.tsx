"use client";

import { useEffect, useRef, useState } from "react";
import { supabase, type FieldKind, type FieldOption, type FieldValue, type Project, type ProjectField, type Task } from "@/lib/supabase";
import { FIELD_KINDS, LABEL_COLORS, cardFields, parseNumber, projectFields } from "@/lib/tasks";
import { askConfirm, btn, btnGhost, input } from "../ui";
import { Icon } from "../icons";
import { useChat } from "./store";

// Custom fields: their values in the task dialog and on cards, and the project settings that define them

const quiet = "w-full rounded-lg bg-transparent py-1 text-sm outline-none hover:bg-tm-surface";

// In the task dialog, one row per field ------------------------------------------------------------------------------

export function TaskFields({ project, task, onSet }: { project: Project; task: Task; onSet: (field: ProjectField, value: FieldValue | null) => void }) {
  return projectFields(project).map((f) => {
    const value = task.fields?.[f.id];
    return (
      <div key={f.id}>
        {f.kind === "checkbox" ? (
          <label className="flex items-center gap-2 text-sm text-zinc-600">
            <input type="checkbox" checked={value === true} onChange={(e) => onSet(f, e.target.checked || null)} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{f.name}</span>
          </label>
        ) : (
          <>
            <div className="mb-0.5 text-xs font-semibold text-zinc-500 [overflow-wrap:anywhere]">{f.name}</div>
            {f.kind === "select" ? (
              <select value={typeof value === "string" ? value : ""} aria-label={f.name} onChange={(e) => onSet(f, e.target.value || null)} className={quiet}>
                <option value="">None</option>
                {f.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            ) : (
              <ValueInput field={f} value={value === undefined ? "" : String(value)} onSave={(v) => onSet(f, v)} />
            )}
          </>
        )}
      </div>
    );
  });
}

// Saved when leaving it, on Enter, or when the dialog closes; what can't be read as a number or a date is put back
function ValueInput({ field, value, onSave }: { field: ProjectField; value: string; onSave: (v: FieldValue | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  // Remounts the input to clear a half-typed date the browser keeps showing
  const [reset, setReset] = useState(0);
  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    setDraft(null);
    setBad(false);
    if (bad) return setReset((n) => n + 1);
    if (text === value) return;
    if (!text) return onSave(null);
    if (field.kind === "number") {
      const n = parseNumber(text);
      if (n !== undefined && String(n) !== value) onSave(n);
    } else if (field.kind === "date") {
      if (/^\d{4}-\d{2}-\d{2}$/.test(text) && Number(text.slice(0, 4)) >= 1900) onSave(text);
    } else onSave(text);
  };
  const pending = useRef(commit);
  useEffect(() => {
    pending.current = commit;
  });
  // Closing the dialog with Esc removes the input without a blur
  useEffect(() => () => pending.current(), []);
  return (
    <input
      key={reset}
      type={field.kind === "date" ? "date" : "text"}
      inputMode={field.kind === "number" ? "decimal" : undefined}
      value={draft ?? value}
      maxLength={field.kind === "text" ? 1000 : undefined}
      aria-label={field.name}
      placeholder="None"
      onChange={(e) => {
        setDraft(e.target.value);
        setBad(e.target.validity.badInput);
      }}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
      className={quiet}
    />
  );
}

// On cards ------------------------------------------------------------------------------------------------------------

export function FieldChips({ project, task }: { project?: Pick<Project, "project_fields"> | null; task: Task }) {
  const shown = cardFields(project, task);
  if (!shown.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1 text-[11px]">
      {shown.map(({ field, text, color }) => {
        const paint = color ? LABEL_COLORS[color] : undefined;
        return (
          <span key={field.id} title={`${field.name}: ${text}`} className={`max-w-full truncate rounded px-1.5 py-px ${paint ? "font-medium" : "bg-tm-surface text-zinc-600"}`} style={paint && { background: paint[0], color: paint[1] }}>
            {field.kind === "checkbox" ? `✓ ${field.name}` : `${field.name}: ${text}`}
          </span>
        );
      })}
    </div>
  );
}

// Project settings ----------------------------------------------------------------------------------------------------

const fieldError = (msg: string) => (/project_fields_name_idx|duplicate key/i.test(msg) ? "This project already has a field with that name." : msg);
const kindLabel = (k: FieldKind) => FIELD_KINDS.find((x) => x.id === k)!.label;

export function ProjectFields({ project, canManage }: { project: Project; canManage: boolean }) {
  const { reloadProjects } = useChat();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fields = projectFields(project);
  const editable = canManage && !project.archived;

  const run = async (fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(true);
    setError("");
    const { error } = await fn();
    if (error) setError(fieldError(error.message));
    await reloadProjects();
    setBusy(false);
    return !error;
  };
  const move = (i: number, by: number) => {
    const [a, b] = [fields[i], fields[i + by]];
    // Between b and the one past it, so a single row changes
    const past = fields[i + 2 * by];
    const position = past ? (b.position + past.position) / 2 : b.position + by;
    run(() => supabase.from("project_fields").update({ position }).eq("id", a.id));
  };
  const remove = async (f: ProjectField) => {
    if (!(await askConfirm(`Delete the field "${f.name}"? Its values are deleted from all of the project's tasks.`, { title: "Delete field", confirmLabel: "Delete", danger: true }))) return;
    run(() => supabase.from("project_fields").delete().eq("id", f.id));
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-zinc-500">Fields you add here show on every task in this project.</p>
      {fields.map((f, i) =>
        editing === f.id ? (
          <FieldForm
            key={f.id}
            field={f}
            busy={busy}
            onCancel={() => setEditing(null)}
            onSave={async (v) => (await run(() => supabase.from("project_fields").update({ name: v.name, options: v.options, show_on_card: v.show_on_card }).eq("id", f.id))) && setEditing(null)}
          />
        ) : (
          <div key={f.id} className="flex items-center gap-1 rounded-xl bg-tm-surface px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium" title={f.name}>
                {f.name}
              </div>
              <div className="truncate text-xs text-zinc-500">
                {kindLabel(f.kind)}
                {f.kind === "select" && `: ${f.options.map((o) => o.name).join(", ")}`}
                {f.show_on_card && " · shown on cards"}
              </div>
            </div>
            {editable && (
              <>
                <button type="button" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${f.name} up`} className="rounded-lg p-1.5 text-zinc-400 hover:text-tm-blue disabled:opacity-30">
                  <Icon name="chevronUp" size={14} />
                </button>
                <button type="button" disabled={busy || i === fields.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${f.name} down`} className="rounded-lg p-1.5 text-zinc-400 hover:text-tm-blue disabled:opacity-30">
                  <Icon name="chevronDown" size={14} />
                </button>
                <button type="button" disabled={busy} onClick={() => setEditing(f.id)} aria-label={`Edit ${f.name}`} className="rounded-lg px-2 py-1 text-xs text-tm-blue hover:underline">
                  Edit
                </button>
                <button type="button" disabled={busy} onClick={() => remove(f)} aria-label={`Delete ${f.name}`} className="rounded-lg p-1.5 text-zinc-400 hover:text-red-600">
                  <Icon name="trash" size={14} />
                </button>
              </>
            )}
          </div>
        ),
      )}
      {!fields.length && editing !== "new" && <p className="text-sm text-zinc-400">{editable ? "No custom fields yet." : "This project has no custom fields."}</p>}
      {editable &&
        (editing === "new" ? (
          <FieldForm
            busy={busy}
            onCancel={() => setEditing(null)}
            onSave={async (v) => (await run(() => supabase.from("project_fields").insert({ project_id: project.id, ...v, position: Math.max(0, ...fields.map((f) => f.position)) + 1 }))) && setEditing(null)}
          />
        ) : (
          <button type="button" onClick={() => setEditing("new")} disabled={fields.length >= 30} className={`${btnGhost} flex items-center gap-1.5`}>
            <Icon name="plus" size={14} />
            Add a field
          </button>
        ))}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

type FieldDraft = Pick<ProjectField, "name" | "kind" | "options" | "show_on_card">;
const newOption = (): FieldOption => ({ id: crypto.randomUUID(), name: "", color: null });

function FieldForm({ field, busy, onSave, onCancel }: { field?: ProjectField; busy: boolean; onSave: (v: FieldDraft) => void; onCancel: () => void }) {
  const [name, setName] = useState(field?.name ?? "");
  const [kind, setKind] = useState<FieldKind>(field?.kind ?? "text");
  const [options, setOptions] = useState<FieldOption[]>(() => (field?.options.length ? field.options : [newOption(), newOption()]));
  const [onCard, setOnCard] = useState(field?.show_on_card ?? true);
  const named = options.map((o) => ({ ...o, name: o.name.trim() })).filter((o) => o.name);
  const patch = (id: string, p: Partial<FieldOption>) => setOptions((os) => os.map((o) => (o.id === id ? { ...o, ...p } : o)));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const gone = (field?.options ?? []).filter((o) => !named.some((n) => n.id === o.id));
    if (gone.length && !(await askConfirm(`Delete ${gone.map((o) => `"${o.name}"`).join(", ")}? Tasks with ${gone.length === 1 ? "that option" : "those options"} will have no ${name.trim() || "value"} set.`, { title: "Delete options", confirmLabel: "Delete", danger: true }))) return;
    onSave({ name: name.trim(), kind, options: kind === "select" ? named : [], show_on_card: onCard });
  };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-tm-line p-3">
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-sm font-medium">
          Name
          <input autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className={`${input} mt-1.5`} />
        </label>
        <label className="block text-sm font-medium">
          Type
          <select value={kind} disabled={!!field} title={field ? "The type can't be changed. Add a new field instead." : undefined} onChange={(e) => setKind(e.target.value as FieldKind)} className={`${input} mt-1.5`}>
            {FIELD_KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {kind === "select" && (
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">Options</legend>
          <div className="space-y-1.5">
            {options.map((o, i) => (
              <div key={o.id} className="flex items-center gap-1.5">
                <input
                  value={o.name}
                  maxLength={60}
                  aria-label={`Option ${i + 1}`}
                  placeholder={`Option ${i + 1}`}
                  onChange={(e) => patch(o.id, { name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    if (options.length < 50) setOptions((os) => [...os, newOption()]);
                  }}
                  className={`${input} min-w-0 flex-1`}
                />
                <span aria-hidden className="h-5 w-5 shrink-0 rounded-md bg-tm-surface" style={o.color ? { background: LABEL_COLORS[o.color]?.[0] } : undefined} />
                <select value={o.color ?? ""} aria-label={`Color of option ${i + 1}`} onChange={(e) => patch(o.id, { color: e.target.value || null })} className="rounded-lg bg-transparent py-1 text-sm text-zinc-600 capitalize outline-none hover:bg-tm-surface">
                  <option value="">No color</option>
                  {Object.keys(LABEL_COLORS).map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <button type="button" disabled={options.length === 1} onClick={() => setOptions((os) => os.filter((x) => x.id !== o.id))} aria-label={`Remove option ${i + 1}`} className="rounded-lg p-1 text-zinc-400 hover:text-red-600 disabled:opacity-30">
                  <Icon name="x" size={13} />
                </button>
              </div>
            ))}
          </div>
          {options.length < 50 && (
            <button type="button" onClick={() => setOptions((os) => [...os, newOption()])} className="mt-1.5 text-xs text-tm-blue hover:underline">
              Add an option
            </button>
          )}
        </fieldset>
      )}
      <label className="flex items-center gap-2 text-sm text-zinc-600">
        <input type="checkbox" checked={onCard} onChange={(e) => setOnCard(e.target.checked)} />
        Show on cards
      </label>
      <div className="flex gap-2">
        <button className={btn} disabled={busy || !name.trim() || (kind === "select" && !named.length)}>
          {field ? "Save" : "Add field"}
        </button>
        <button type="button" onClick={onCancel} className={btnGhost}>
          Cancel
        </button>
      </div>
    </form>
  );
}
