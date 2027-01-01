"use client";

import { useRef, useState } from "react";
import { displayName, type Profile, type Project } from "@/lib/supabase";
import { mentionParts, mentionText } from "@/lib/mentions";
import { Avatar, input } from "../ui";
import { Icon } from "../icons";
import { useChat } from "./store";

// @mentions in task comments. The database reads them from the saved text and notifies the people
// (supabase/migrations/*_task_comment_mentions.sql).

// Who can open the project, and so can be mentioned on its tasks
export function useMentionable(project: Project | undefined): Profile[] {
  const { profiles, members } = useChat();
  const inProject = new Set(project?.project_members.map((m) => m.user_id));
  return Object.values(profiles).filter((p) => {
    const m = members[p.id];
    return m?.status === "active" && (m.role === "owner" || m.role === "admin" || inProject.has(p.id));
  });
}

// A comment's text, with the people it mentions highlighted
export function CommentText({ body }: { body: string }) {
  const { me, profiles } = useChat();
  return mentionParts(body, Object.values(profiles)).map((part, i) =>
    typeof part === "string" ? (
      part
    ) : (
      <span key={i} title={`@${part.username}`} className={`tm-mention ${part.id === me.id ? "tm-mention-me" : ""}`}>
        @{displayName(part)}
      </span>
    ),
  );
}

// A comment box that suggests people while an @name is typed. Picking one writes their name, which resolveMentions()
// turns into the username on save.
export function MentionInput({ value, onChange, people, onSubmit, ...rest }: { value: string; onChange: (v: string) => void; people: Profile[]; onSubmit: () => void; rows: number; placeholder?: string; autoFocus?: boolean; "aria-label": string }) {
  const { me } = useChat();
  const box = useRef<HTMLTextAreaElement>(null);
  // Null while the list is closed: after Esc, a pick or leaving the box
  const [caret, setCaret] = useState<number | null>(null);
  const [sel, setSel] = useState(0);
  const typed = caret === null ? null : /(?:^|\s)@([\w.-]*)$/.exec(value.slice(0, caret));
  const q = typed?.[1].toLowerCase() ?? "";
  const found = typed ? people.filter((p) => p.id !== me.id && `${p.username} ${p.full_name}`.toLowerCase().includes(q)).slice(0, 6) : [];
  const active = Math.min(sel, found.length - 1);

  // Puts text in place of from..to and the cursor after it, once the new value is on screen
  const write = (text: string, from: number, to: number, open: boolean) => {
    onChange(value.slice(0, from) + text + value.slice(to));
    const at = from + text.length;
    setSel(0);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
      setCaret(open ? at : null);
    });
  };
  const pick = (p: Profile) => caret !== null && write(`${mentionText(p, people)} `, caret - q.length, caret, false);
  const start = () => {
    const from = box.current?.selectionStart ?? value.length;
    const to = box.current?.selectionEnd ?? from;
    write(from && !/\s/.test(value[from - 1]) ? " @" : "@", from, to, true);
  };

  return (
    <div className="relative">
      {found.length > 0 && (
        <ul role="listbox" aria-label="People to mention" className="tm-pop tm-float absolute bottom-full left-0 z-10 mb-1 w-72 max-w-full overflow-hidden rounded-xl bg-tm-card p-1.5">
          {found.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === active}>
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(p);
                }}
                onMouseEnter={() => setSel(i)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition ${i === active ? "bg-tm-blue text-tm-on-blue" : ""}`}
              >
                <Avatar profile={p} size={24} />
                <span className="min-w-0 truncate font-semibold">{displayName(p)}</span>
                {p.full_name?.trim() && mentionText(p, people) === p.username && <span className={`ml-auto max-w-[45%] shrink-0 truncate pl-2 text-xs ${i === active ? "text-white/80" : "text-zinc-500"}`}>@{p.username}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        {...rest}
        ref={box}
        value={value}
        maxLength={10000}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionEnd);
          setSel(0);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart === e.currentTarget.selectionEnd ? e.currentTarget.selectionEnd : null)}
        onBlur={() => setCaret(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) return onSubmit();
          // Enter also confirms a word in an input method (Japanese, Chinese…)
          if (!found.length || e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") setSel((active + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
          else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) pick(found[active]);
          else if (e.key === "Escape") setCaret(null);
          else return;
          // Esc closes the list, not the task
          e.preventDefault();
          e.stopPropagation();
        }}
        className={`${input} resize-y !pr-10`}
      />
      <button type="button" title="Mention someone" aria-label="Mention someone" onMouseDown={(e) => e.preventDefault()} onClick={start} className="absolute top-2 right-2 rounded-lg p-1 text-zinc-400 transition hover:bg-tm-card hover:text-tm-blue">
        <Icon name="at" size={16} />
      </button>
    </div>
  );
}
