"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, type Editor } from "@tiptap/react";
import { supabase, displayName, fmtBytes, type Attachment, type Message, type Profile } from "@/lib/supabase";
import { clock, fileSize, toEditorHtml, toMrkdwn } from "@/lib/format";
import { resolveMentions } from "@/lib/mentions";
import { Avatar, EmojiPopover } from "../ui";
import { Icon, type IconName } from "../icons";
import { useChat } from "./store";
import { COMMANDS, runCommand } from "./commands";
import { FormatBar, useRichEditor } from "./RichEditor";
import { AudioPlayer, VideoRecorder, VoiceRecorder, clipMeta } from "./Clips";

type Props = {
  channelId: string;
  parentId?: string;
  placeholder: string;
  onSent?: (m: Message) => void;
  onTyping?: () => void;
  alsoSendLabel?: string;
};

const FORMAT_KEY = "tm:formatbar";

// Storage object keys only take a safe subset of ASCII, so "Résumé.pdf" or "報告.docx" was refused outright.
// The key gets a transliterated, sanitized name; the attachment keeps the real one for display and download.
export function storageName(name: string) {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot + 1)] : [name, ""];
  const clean = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^[_.]+|[_.]+$/g, "");
  const safeExt = clean(ext).slice(0, 16);
  const safeStem = clean(stem).slice(0, 100) || "file";
  return safeExt ? `${safeStem}.${safeExt}` : safeStem;
}

// Mirrors the modes in /api/ai/rewrite
type RewriteMode = "improve" | "grammar" | "shorter" | "formal" | "friendly";
const REWRITES: [RewriteMode, string, string][] = [
  ["improve", "Improve writing", "Clearer, same meaning"],
  ["grammar", "Fix spelling & grammar", "Only corrections"],
  ["shorter", "Make shorter", "Concise, keeps key points"],
  ["formal", "More professional", "Formal tone"],
  ["friendly", "More friendly", "Warm, casual tone"],
];

// @here is still understood when typed; the picker offers the one name for it
const GROUP_MENTIONS = [{ username: "channel", hint: "Notify everyone in this channel" }];

export default function Composer({ channelId, parentId, placeholder, onSent, onTyping, alsoSendLabel }: Props) {
  const [alsoSend, setAlsoSend] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const { me, profiles, channels, reload, setView, plan } = useChat();
  const [notice, setNotice] = useState("");
  const draftKey = `tm:draft:${channelId}:${parentId ?? ""}`;
  // Composer is remounted per conversation (parents are keyed), so the draft loads once
  const [text, setText] = useState(() => localStorage.getItem(draftKey) ?? "");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [mention, setMention] = useState<{ q: string; from: number; to: number } | null>(null);
  const [sel, setSel] = useState(0);
  const [formatting, setFormatting] = useState(() => localStorage.getItem(FORMAT_KEY) !== "0");
  const [recording, setRecording] = useState<"voice" | "video" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // AI rewrite: menu open, request running, and the draft before the last rewrite (for Undo)
  const [aiMenu, setAiMenu] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [undo, setUndo] = useState<string | null>(null);

  const addFiles = (more: File[]) => setFiles((f) => [...f, ...more]);

  const editor = useRichEditor({
    initial: text,
    placeholder,
    autoFocus: true,
    onChange: (md) => {
      setText(md);
      // Typing after a rewrite keeps the new version
      setUndo(null);
      setSel(0);
      onTyping?.();
    },
    onCaret: trackMention,
    onKeyDown,
    onFiles: addFiles,
  });

  useEffect(() => {
    if (text) localStorage.setItem(draftKey, text);
    else localStorage.removeItem(draftKey);
  }, [text, draftKey]);

  // Whole-channel mentions first (not in DMs), then people
  const suggestions: { username: string; profile?: Profile; hint: string }[] = mention
    ? [
        ...(channels[channelId]?.kind === "dm" ? [] : GROUP_MENTIONS).filter((g) => g.username.startsWith(mention.q.toLowerCase())),
        ...Object.values(profiles)
          .filter((p) => (p.username + " " + p.full_name).toLowerCase().includes(mention.q.toLowerCase()))
          .map((p) => ({ username: p.username, profile: p, hint: `@${p.username}` })),
      ].slice(0, 6)
    : [];
  const commands = /^\/\w*$/.test(text) ? COMMANDS.filter(([c]) => c.startsWith(text.toLowerCase())) : [];

  function trackMention(ed: Editor) {
    const { $from, empty } = ed.state.selection;
    const m = empty && !ed.isActive("codeBlock") ? /(^|\s)@([\w.-]*)$/.exec($from.parent.textBetween(0, $from.parentOffset, undefined, "￼")) : null;
    setMention(m ? { q: m[2], from: $from.pos - m[2].length, to: $from.pos } : null);
  }

  function pickMention(username: string) {
    if (!mention || !editor) return;
    editor.chain().focus().insertContentAt({ from: mention.from, to: mention.to }, { type: "text", text: `${username} ` }).run();
    setMention(null);
  }

  function setPlain(s: string) {
    editor?.chain().setContent(s ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: s }] }] } : "", { emitUpdate: false }).focus("end").run();
    setText(s);
  }

  // Replace the draft with markdown, keeping its formatting
  function setDraft(md: string) {
    editor?.chain().setContent(toEditorHtml(md), { emitUpdate: false }).focus("end").run();
    setText(md);
  }

  async function rewrite(mode: RewriteMode) {
    setAiMenu(false);
    if (!editor || aiBusy) return;
    const original = toMrkdwn(editor.getJSON());
    if (!original.trim()) return setError("Write a message first, then use AI to rewrite it.");
    setAiBusy(true);
    setError("");
    setNotice("");
    try {
      const { data: s } = await supabase.auth.getSession();
      const res = await fetch("/api/ai/rewrite", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}` },
        body: JSON.stringify({ channelId, text: original, mode }),
      });
      const out = await res.json().catch(() => ({}));
      if (!out.text) throw new Error(out.error ?? "Rewrite failed");
      setDraft(out.text);
      setUndo(original);
    } catch (e) {
      setError((e as Error).message === "Failed to fetch" ? "Could not reach the server. Check your connection." : (e as Error).message);
    } finally {
      setAiBusy(false);
    }
  }

  async function send() {
    if (!editor) return;
    let body = toMrkdwn(editor.getJSON());
    if ((!body && !files.length) || sending) return;
    // Per-file limit comes from the company's plan; the bucket only knows the largest plan's limit
    const tooBig = plan?.max_file_bytes ? files.find((f) => f.size > plan.max_file_bytes!) : undefined;
    if (tooBig && plan?.max_file_bytes)
      return setError(`${tooBig.name} is ${fmtBytes(tooBig.size)}. Files on the ${plan.name} plan can be up to ${fmtBytes(plan.max_file_bytes)}.`);
    // The box empties as soon as the message is on its way, so whatever is typed while it sends is the next
    // message's draft and is never wiped. A failed send puts the message back in front of it.
    const sentText = body;
    const sentFiles = files;
    const sentAlso = alsoSend;
    setPlain("");
    setFiles([]);
    setAlsoSend(false);
    setUndo(null);
    setSending(true);
    setError("");
    setNotice("");
    try {
      if (body.startsWith("/") && !sentFiles.length) {
        const r = await runCommand(body, { me, channel: channels[channelId], threadId: parentId, profiles, reload, openReminders: () => setView("reminders") });
        if (r && !r.body) {
          setNotice(r.notice ?? "");
          return;
        }
        if (r?.body) body = r.body;
      }
      const attachments: Attachment[] = [];
      for (const f of sentFiles) {
        const path = `${channelId}/${crypto.randomUUID()}/${storageName(f.name)}`;
        const { error } = await supabase.storage.from("attachments").upload(path, f, { contentType: f.type });
        // The storage policy refuses uploads once the company's quota is used up
        if (error && /row-level security|policy/i.test(error.message))
          throw new Error(`Your company has used all of its file storage${plan ? ` on the ${plan.name} plan` : ""}. An admin can free up space or upgrade.`);
        // The plan's per-file limit is also enforced by the database (enforce_attachment_size). Storage doesn't pass
        // that message on: it answers "database error, code: 22023"
        if (error && /file_too_large|exceeded the maximum|code: 22023/i.test(error.message))
          throw new Error(`${f.name} is too large. Files on the ${plan?.name ?? "current"} plan can be up to ${plan?.max_file_bytes ? fmtBytes(plan.max_file_bytes) : "the plan's limit"}.`);
        if (error) throw error;
        attachments.push({ name: f.name, path, size: f.size, type: f.type || "application/octet-stream", ...clipMeta.get(f) });
      }
      const resolved = resolveMentions(body, Object.values(profiles));
      body = resolved.body;
      const mentions = resolved.ids.filter((id) => id !== me.id);
      const { data, error } = await supabase
        .from("messages")
        .insert({ channel_id: channelId, user_id: me.id, parent_id: parentId ?? null, also_in_channel: !!parentId && sentAlso, body, attachments, mentions })
        .select()
        .single();
      if (error) throw error;
      // People outside the conversation can't see the message, so their mention never reaches them: say so
      const ch = channels[channelId];
      if (mentions.length && ch && ch.kind !== "dm") {
        const { data: inIt } = await supabase.from("channel_members").select("user_id").eq("channel_id", channelId).in("user_id", mentions);
        const outside = mentions.filter((id) => !inIt?.some((r) => r.user_id === id)).map((id) => displayName(profiles[id]));
        if (inIt && outside.length)
          setNotice(`${outside.join(", ")} ${outside.length === 1 ? "isn't" : "aren't"} in #${ch.name}, so they weren't notified. Add them to the channel to include them.`);
      }
      onSent?.(data as Message);
    } catch (e) {
      setError((e as Error).message);
      // Put the unsent message back, ahead of anything typed since
      const typed = editor.isDestroyed ? "" : toMrkdwn(editor.getJSON());
      if (!editor.isDestroyed) setDraft(typed ? `${sentText}\n\n${typed}` : sentText);
      setFiles((f) => [...sentFiles, ...f]);
      if (sentAlso) setAlsoSend(true);
    } finally {
      setSending(false);
      if (!editor.isDestroyed) editor.commands.focus();
    }
  }

  // Runs before the editor handles the key; true means we took it
  function onKeyDown(e: KeyboardEvent): boolean {
    if (commands.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setSel((s) => (s + (e.key === "ArrowDown" ? 1 : commands.length - 1)) % commands.length);
        return true;
      }
      if (e.key === "Tab" || (e.key === "Enter" && commands[sel % commands.length][0] !== text)) {
        e.preventDefault();
        setPlain(commands[sel % commands.length][0] + " ");
        return true;
      }
    }
    if (suggestions.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setSel((s) => (s + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
        return true;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pickMention(suggestions[sel].username);
        return true;
      }
      if (e.key === "Escape") {
        setMention(null);
        return true;
      }
    }
    // Enter sends; inside a code block it's a new line and Ctrl/Cmd+Enter sends
    if (e.key === "Enter" && !e.shiftKey && (e.metaKey || e.ctrlKey || !editor?.isActive("codeBlock"))) {
      e.preventDefault();
      send();
      return true;
    }
    return false;
  }

  function insertMention() {
    if (!editor) return;
    const { $from } = editor.state.selection;
    const before = $from.parent.textBetween(0, $from.parentOffset);
    editor.chain().focus().insertContent(before && !/\s$/.test(before) ? " @" : "@").run();
  }

  const toggleFormatting = () => {
    localStorage.setItem(FORMAT_KEY, formatting ? "0" : "1");
    setFormatting(!formatting);
  };

  return (
    <div
      className="relative px-5 pb-5"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {commands.length > 0 && (
        <ul className="tm-pop tm-float absolute bottom-full left-5 z-10 mb-1 w-96 max-w-[calc(100%-2.5rem)] overflow-hidden rounded-xl bg-tm-card p-1">
          {commands.map(([c, hint], i) => (
            <li key={c}>
              <button
                onMouseDown={(e) => {
                  e.preventDefault();
                  setPlain(c + " ");
                }}
                className={`flex w-full items-baseline gap-2 rounded-lg px-3 py-1.5 text-left text-sm transition ${i === sel % commands.length ? "bg-tm-blue text-tm-on-blue" : ""}`}
              >
                <span className="font-mono font-semibold">{c}</span>
                <span className={`truncate text-xs ${i === sel % commands.length ? "text-white/80" : "text-zinc-500"}`}>{hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {suggestions.length > 0 && (
        <ul className="tm-pop tm-float absolute bottom-full left-5 z-10 mb-1 w-72 max-w-[calc(100%-2.5rem)] overflow-hidden rounded-xl bg-tm-card p-1">
          {suggestions.map((s, i) => (
            <li key={s.username}>
              <button
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickMention(s.username);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm transition ${i === sel ? "bg-tm-blue text-tm-on-blue" : ""}`}
              >
                {s.profile ? (
                  <Avatar profile={s.profile} size={20} />
                ) : (
                  <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${i === sel ? "bg-white/20" : "bg-tm-blue-light text-tm-blue"}`}>
                    <Icon name="bell" size={12} />
                  </span>
                )}
                <span className="font-semibold">{s.profile ? displayName(s.profile) : `@${s.username}`}</span>
                <span className={`truncate ${i === sel ? "text-white/80" : "text-zinc-500"}`}>{s.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="rounded-2xl border border-tm-line bg-tm-card transition focus-within:border-tm-blue/40 focus-within:ring-4 focus-within:ring-tm-blue/10">
        {formatting && editor && recording !== "voice" && <FormatBar editor={editor} />}
        {files.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-2">
            {files.map((f, i) => (
              <FileChip key={i} file={f} onRemove={() => setFiles(files.filter((_, j) => j !== i))} />
            ))}
          </div>
        )}
        {recording === "voice" && (
          <VoiceRecorder
            onDone={(f) => {
              addFiles([f]);
              setRecording(null);
              editor?.commands.focus();
            }}
            onCancel={() => setRecording(null)}
          />
        )}
        <div className={recording === "voice" ? "hidden" : ""}>
          <EditorContent editor={editor} className="tm-rich tm-editor" />
        </div>
        <div className="relative flex items-center gap-0.5 px-2 pb-2">
          <BarBtn icon="plus" title="Attach files" onClick={() => fileInput.current?.click()} />
          <BarBtn icon="type" title={formatting ? "Hide formatting" : "Show formatting"} active={formatting} onClick={toggleFormatting} />
          <BarBtn icon="smile" title="Emoji" onClick={() => setEmoji(!emoji)} />
          <BarBtn icon="at" title="Mention someone" onClick={insertMention} />
          <button
            type="button"
            title="Rewrite with AI"
            aria-label="Rewrite with AI"
            disabled={aiBusy || !!recording}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAiMenu(!aiMenu)}
            className={`flex h-7 items-center gap-1 rounded-full text-xs font-semibold transition disabled:opacity-60 ${aiBusy ? "px-2" : "w-7 justify-center"} ${aiMenu || aiBusy ? "bg-tm-blue-light text-tm-blue-dark" : "text-zinc-400 hover:bg-tm-surface hover:text-zinc-700"}`}
          >
            <Icon name="zap" size={16} className={aiBusy ? "animate-pulse" : ""} />
            {aiBusy && "Rewriting…"}
          </button>
          {aiMenu && (
            <>
              <div className="fixed inset-0 z-10" onMouseDown={() => setAiMenu(false)} />
              <ul className="tm-pop tm-float absolute bottom-10 left-0 z-20 w-60 overflow-hidden rounded-xl bg-tm-card p-1">
                <li className="px-3 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Rewrite your message</li>
                {REWRITES.map(([mode, label, hint]) => (
                  <li key={mode}>
                    <button
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => rewrite(mode)}
                      disabled={!text.trim()}
                      className="flex w-full flex-col rounded-lg px-3 py-1.5 text-left text-sm transition hover:bg-tm-blue-light hover:text-tm-blue-dark disabled:opacity-40 disabled:hover:bg-transparent"
                    >
                      <span className="font-medium">{label}</span>
                      <span className="text-xs text-zinc-500">{hint}</span>
                    </button>
                  </li>
                ))}
                {!text.trim() && <li className="px-3 py-1.5 text-xs text-zinc-400">Type a message first.</li>}
              </ul>
            </>
          )}
          {emoji && (
            <EmojiPopover
              className="bottom-10 left-0"
              onClose={() => setEmoji(false)}
              onPick={(e) => {
                editor?.chain().focus().insertContent(e).run();
                setEmoji(false);
              }}
            />
          )}
          <span className="mx-1 h-5 w-px bg-tm-line" />
          <BarBtn icon="video" title="Record a video clip" disabled={!!recording} onClick={() => setRecording("video")} />
          <BarBtn icon="mic" title="Record an audio clip" disabled={!!recording} active={recording === "voice"} onClick={() => setRecording("voice")} />
          {alsoSendLabel && (
            <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-xs text-zinc-500 select-none">
              <input type="checkbox" checked={alsoSend} onChange={(e) => setAlsoSend(e.target.checked)} className="accent-tm-blue" />
              {alsoSendLabel}
            </label>
          )}
          <span className="flex-1" />
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <button
            onClick={send}
            disabled={sending || recording === "voice" || (!text.trim() && !files.length)}
            className="flex h-8 items-center gap-1.5 rounded-xl bg-tm-green px-3 text-sm font-semibold text-white transition hover:brightness-105 active:scale-95 disabled:bg-tm-surface disabled:text-zinc-300"
            title="Send (Enter)"
          >
            {sending ? "…" : <Icon name="send" size={15} />}
          </button>
        </div>
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      {undo !== null && !error && (
        <p className="tm-fade mt-1 flex items-center gap-1.5 text-xs text-zinc-500">
          <Icon name="zap" size={12} className="text-tm-blue" />
          Message rewritten. Review it before sending.
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setDraft(undo);
              setUndo(null);
            }}
            className="font-semibold text-tm-blue hover:underline"
          >
            Undo
          </button>
        </p>
      )}
      {notice && !error && <p className="tm-fade mt-1 max-h-60 overflow-y-auto text-xs whitespace-pre-line text-zinc-500">{notice} <span className="text-zinc-400">· only visible to you</span></p>}
      {recording === "video" && (
        <VideoRecorder
          onDone={(f) => addFiles([f])}
          onClose={() => {
            setRecording(null);
            editor?.commands.focus();
          }}
        />
      )}
    </div>
  );
}

function BarBtn({ icon, title, onClick, active, disabled }: { icon: IconName; title: string; onClick: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-full transition disabled:opacity-40 ${active ? "bg-tm-blue-light text-tm-blue-dark" : "text-zinc-400 hover:bg-tm-surface hover:text-zinc-700"}`}
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

// Pending attachment, with a playable preview for recorded clips
function FileChip({ file, onRemove }: { file: File; onRemove: () => void }) {
  const meta = clipMeta.get(file);
  const kind = file.type.split("/")[0];
  const url = useMemo(() => (["image", "video", "audio"].includes(kind) ? URL.createObjectURL(file) : null), [file, kind]);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  const remove = (
    <button onClick={onRemove} title="Remove" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-zinc-400 transition hover:bg-tm-card hover:text-zinc-700">
      <Icon name="x" size={14} />
    </button>
  );

  if (kind === "audio" && url)
    return (
      <span className="tm-pop flex items-center gap-1">
        <AudioPlayer src={url} duration={meta?.duration} peaks={meta?.peaks} />
        {remove}
      </span>
    );
  return (
    <span className="tm-pop flex items-center gap-2 rounded-lg bg-tm-surface py-1 pr-1 pl-1.5 text-xs">
      {kind === "video" && url ? (
        <video src={url} muted preload="metadata" className="h-10 w-16 rounded-md bg-black object-cover" />
      ) : kind === "image" && url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="h-10 w-10 rounded-md object-cover" />
      ) : (
        <Icon name="paperclip" size={16} className="mx-1 text-zinc-400" />
      )}
      <span className="max-w-48 truncate">{meta ? "Video clip" : file.name}</span>
      <span className="text-zinc-400">{meta ? clock(meta.duration) : fileSize(file.size)}</span>
      {remove}
    </span>
  );
}
