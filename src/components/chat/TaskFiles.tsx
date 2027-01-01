"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase, displayName, fmtBytes, type Task, type TaskAttachment } from "@/lib/supabase";
import { fileSize, storageName, timeOrDay } from "@/lib/format";
import { COLUMN_COLORS, LABEL_COLORS, cardTint, TASK_FILES, TASK_FILE_MAX, canCover } from "@/lib/tasks";
import { ImageViewer, askConfirm, btnGhost, downloadAttachment, showAlert, useSignedUrl } from "../ui";
import { Icon } from "../icons";
import { promptUpgrade } from "./Upgrade";
import { useChat } from "./store";

// A task's files and its cover. Files are in the private bucket "task-files", at <project>/<task>/<uuid>/<name>.

// Cover ---------------------------------------------------------------------------------------------------------------

type Cover = Pick<Task, "cover_path" | "cover_color">;

export function TaskCover({ task, className, color = "h-8" }: { task: Cover; className: string; color?: string }) {
  if (task.cover_path) return <CoverImage key={task.cover_path} path={task.cover_path} className={className} />;
  const paint = task.cover_color ? LABEL_COLORS[task.cover_color] : undefined;
  return paint ? <div aria-hidden className={`${className} ${color}`} style={{ background: paint[0] }} /> : null;
}

function CoverImage({ path, className }: { path: string; className: string }) {
  const [url, resign] = useSignedUrl(path, undefined, TASK_FILES);
  return (
    <div className={`overflow-hidden bg-tm-surface ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {url && <img src={url} alt="" loading="lazy" draggable={false} onError={resign} className="h-full w-full object-cover" />}
    </div>
  );
}

export function CoverPicker({ task, onChange }: { task: Cover; onChange: (patch: Partial<Cover>) => void }) {
  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(LABEL_COLORS).map(([name, [bg]]) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={`${name} cover`}
            aria-pressed={task.cover_color === name}
            onClick={() => onChange({ cover_color: name, cover_path: null })}
            style={{ background: bg }}
            className={`h-5 w-7 rounded-md ${task.cover_color === name ? "ring-2 ring-tm-blue ring-offset-1" : ""}`}
          />
        ))}
      </div>
      {task.cover_path || task.cover_color ? (
        <button type="button" onClick={() => onChange({ cover_color: null, cover_path: null })} className="mt-1 text-xs text-tm-blue hover:underline">
          Remove cover
        </button>
      ) : (
        <p className="mt-1 text-xs text-zinc-500">A color, or an image from the attachments.</p>
      )}
    </div>
  );
}

// The background of the task's card and list row
export function CardColorPicker({ value, onChange }: { value: string | null; onChange: (color: string | null) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {[null, ...Object.keys(COLUMN_COLORS)].map((name) => (
        <button
          key={name ?? "default"}
          type="button"
          title={name ?? "default"}
          aria-label={`${name ?? "default"} task color`}
          aria-pressed={value === name}
          onClick={() => value !== name && onChange(name)}
          style={{ background: cardTint(name) ?? "var(--tm-card)" }}
          className={`h-5 w-7 rounded-md border border-tm-line ${value === name ? "ring-2 ring-tm-blue ring-offset-1" : ""}`}
        />
      ))}
    </div>
  );
}

// Attachments -----------------------------------------------------------------------------------------------------------

export const AttachmentCount = ({ task }: { task: Pick<Task, "attachment_count"> }) =>
  task.attachment_count > 0 ? (
    <span title={`${task.attachment_count} ${task.attachment_count === 1 ? "attachment" : "attachments"}`} className="flex shrink-0 items-center gap-0.5 rounded px-1 text-[11px] whitespace-nowrap text-zinc-500">
      <Icon name="paperclip" size={11} />
      {task.attachment_count}
    </span>
  ) : null;

// Files are chosen, dropped on the list or pasted anywhere in the dialog. `reload` reads the list again; the dialog also
// does so whenever the task changes, which adding or deleting a file does.
export function Attachments({ task, files, reload, canManage, readOnly, onCover }: { task: Task; files: TaskAttachment[]; reload: () => void; canManage: boolean; readOnly?: boolean; onCover: (path: string | null) => void }) {
  const { me, profiles, plan } = useChat();
  const [uploading, setUploading] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);

  const upload = async (list: File[]) => {
    if (!list.length) return;
    setError("");
    const failed: string[] = [];
    setUploading((u) => [...u, ...list.map((f) => f.name)]);
    for (const f of list) {
      const problem = await uploadOne(f);
      if (problem) failed.push(problem);
      setUploading((u) => u.filter((_, i) => i !== u.indexOf(f.name)));
    }
    if (failed.length) setError([...new Set(failed)].join(" "));
    reload();
  };
  // Undefined once it is attached, or what went wrong
  const uploadOne = async (f: File): Promise<string | undefined> => {
    if (f.size > TASK_FILE_MAX) return `${f.name} is too large. Files on a task can be up to ${fmtBytes(TASK_FILE_MAX)}.`;
    const path = `${task.project_id}/${task.id}/${crypto.randomUUID()}/${storageName(f.name)}`;
    const up = await supabase.storage.from(TASK_FILES).upload(path, f, { contentType: f.type || "application/octet-stream" });
    if (up.error) {
      // The file is within the size limit, so what the database refuses is the workspace's storage (Storage passes on
      // only the code). can_add_task_file() also refuses when the workspace is over its plan's member limit.
      if (/storage_full|code: 22023|row-level security|policy/i.test(up.error.message)) {
        if (plan?.id === "free") promptUpgrade("storage");
        return `${f.name} couldn't be uploaded: this workspace has used all of its file storage, or you can't add files to this project.`;
      }
      return `${f.name} couldn't be uploaded: ${up.error.message}`;
    }
    const { error } = await supabase.from("task_attachments").insert({ task_id: task.id, name: f.name.slice(0, 255), path });
    if (!error) return;
    await supabase.storage.from(TASK_FILES).remove([path]);
    return `${f.name} couldn't be attached: ${error.message}`;
  };
  const latest = useRef(upload);
  useEffect(() => {
    latest.current = upload;
  });
  useEffect(() => {
    if (readOnly) return;
    const paste = (e: ClipboardEvent) => {
      const list = [...(e.clipboardData?.files ?? [])];
      // Text copied from a document can carry a picture of itself: in a text field the text is what is meant
      if (!list.length || e.clipboardData?.getData("text/plain")) return;
      e.preventDefault();
      latest.current(list);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [readOnly]);

  const remove = async (a: TaskAttachment) => {
    if (!(await askConfirm(`Delete ${a.name}? This can't be undone.`, { title: "Delete attachment", confirmLabel: "Delete", danger: true }))) return;
    // Through Storage first, which also frees the space; deleting the row removes whatever is left
    await supabase.storage.from(TASK_FILES).remove([a.path]);
    const { error } = await supabase.from("task_attachments").delete().eq("id", a.id);
    if (error) showAlert(error.message, "Couldn't delete the attachment");
    reload();
  };

  if (readOnly && !files.length) return null;
  return (
    <section
      aria-label="Attachments"
      onDragOver={(e) => {
        if (readOnly || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
      onDrop={(e) => {
        if (readOnly || !e.dataTransfer.files.length) return;
        e.preventDefault();
        setOver(false);
        upload([...e.dataTransfer.files]);
      }}
      className={`rounded-xl ${over ? "ring-2 ring-tm-blue/40" : ""}`}
    >
      {(files.length > 0 || uploading.length > 0) && (
        <div className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-zinc-700">
          <Icon name="paperclip" size={15} className="shrink-0 text-zinc-500" />
          Attachments
        </div>
      )}
      <ul className="space-y-1.5">
        {files.map((a) => (
          <li key={a.id} className="flex items-center gap-3 rounded-xl px-1 py-1 hover:bg-tm-surface">
            <Thumb a={a} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-zinc-800" title={a.name}>
                {a.name}
              </div>
              <div className="text-xs text-zinc-500">
                {fileSize(a.size)} · {displayName(profiles[a.uploaded_by])} · {timeOrDay(a.created_at)}
              </div>
              <div className="flex flex-wrap gap-x-3 text-xs">
                <button type="button" onClick={() => downloadAttachment(a.path, a.name, TASK_FILES)} className="text-tm-blue hover:underline">
                  Download
                </button>
                {!readOnly && canCover(a.type) && (
                  <button type="button" onClick={() => onCover(task.cover_path === a.path ? null : a.path)} className="text-tm-blue hover:underline">
                    {task.cover_path === a.path ? "Remove cover" : "Make cover"}
                  </button>
                )}
                {!readOnly && (canManage || a.uploaded_by === me.id) && (
                  <button type="button" onClick={() => remove(a)} aria-label={`Delete ${a.name}`} className="text-red-600 hover:underline">
                    Delete
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
        {uploading.map((name, i) => (
          <li key={`${name}${i}`} role="status" className="truncate px-1 text-sm text-zinc-500">
            Uploading {name}…
          </li>
        ))}
      </ul>
      {error && <p className="mt-1.5 text-sm text-red-600">{error}</p>}
      {!readOnly && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => picker.current?.click()} className={`${btnGhost} flex items-center gap-1.5 !px-3 !py-1.5 text-xs`}>
            <Icon name="paperclip" size={13} />
            Attach files
          </button>
          <span className="text-xs text-zinc-400 pointer-coarse:hidden">or drop or paste them here</span>
          <span className="text-xs text-zinc-400">(up to {fmtBytes(TASK_FILE_MAX)} each)</span>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            aria-label="Attach files"
            onChange={(e) => {
              upload([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </div>
      )}
    </section>
  );
}

const box = "flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-tm-surface text-xs font-semibold text-zinc-500 uppercase";

function Thumb({ a }: { a: TaskAttachment }) {
  if (canCover(a.type)) return <ImageThumb a={a} />;
  const ext = a.name.includes(".") ? a.name.split(".").pop()!.slice(0, 5) : "file";
  return (
    <span aria-hidden className={box}>
      {ext}
    </span>
  );
}

function ImageThumb({ a }: { a: TaskAttachment }) {
  const [url, resign] = useSignedUrl(a.path, undefined, TASK_FILES);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`Open ${a.name}`} className={box}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {url && <img src={url} alt="" loading="lazy" onError={resign} className="h-full w-full object-cover" />}
      </button>
      {open &&
        url &&
        createPortal(
          // Clicks here must not reach the dialog behind it
          <div onMouseDown={(e) => e.stopPropagation()}>
            <ImageViewer url={url} path={a.path} name={a.name} bucket={TASK_FILES} onError={resign} onClose={() => setOpen(false)} />
          </div>,
          document.body,
        )}
    </>
  );
}
