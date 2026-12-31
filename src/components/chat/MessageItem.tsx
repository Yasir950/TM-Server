"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase, displayName, friendlyError, mentionsMe, type Attachment, type Message, type Reaction } from "@/lib/supabase";
import { renderBody, timeOf, timeOrDay, fullDate, fileSize, toMrkdwn, callLength } from "@/lib/format";
import { nameMentions, resolveMentions } from "@/lib/mentions";
import BlockKit, { normalizeBlocks } from "./BlockKit";
import { Avatar, EmojiPopover, Mark, StatusBadge, askConfirm, downloadAttachment, mentionUsers, showAlert, useSignedUrl } from "../ui";
import { Icon, type IconName } from "../icons";
import { useChat } from "./store";
import { ReportModal } from "./Safety";
import { CreateTask } from "./Projects";
import { InCallIcon } from "./InCall";
import { toggleSaved, useSavedIds } from "./useMessages";
import { EditorContent } from "@tiptap/react";
import { FormatBar, useRichEditor } from "./RichEditor";
import { AudioPlayer, fixDuration } from "./Clips";
import { useCustomEmoji, withEmoji } from "@/lib/emoji";
import { appHref } from "@/lib/domains";

export const QUICK_EMOJI = ["👍", "✅", "😂", "❤️"];

// Bots the app itself posts as (see the meetings and reminders migrations); they wear the app mark
const BUILT_IN_BOTS = new Set(["Meetings", "Reminders"]);

// Up in an empty message box: the newest message of your own in that pane (the channel, or the open thread) opens
// for editing. Call logs can't be edited, so they're skipped. False when there is nothing to edit.
const EDIT_EVENT = "tm:edit-message";
const isCallLog = (m: Message) => !m.bot_name && normalizeBlocks(m.blocks).some((b) => b.type === "call");
export function editLastMessage(messages: Message[], meId: string, inThread: boolean) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.user_id !== meId || m.bot_name || m.deleted_at || isCallLog(m)) continue;
    window.dispatchEvent(new CustomEvent(EDIT_EVENT, { detail: { id: m.id, inThread } }));
    return true;
  }
  return false;
}

type Props = {
  msg: Message;
  reactions: Reaction[];
  grouped?: boolean;
  inThread?: boolean;
  highlight?: boolean;
  // The message list's one tab stop (the others are reached with the arrow keys)
  tabStop?: boolean;
  onReact: (emoji: string) => void;
};

export default function MessageItem({ msg, reactions, grouped, inThread, highlight, tabStop, onReact }: Props) {
  const { me, profiles, channels, setThread, markUnread, showMember, blocked, plan } = useChat();
  const [reporting, setReporting] = useState(false);
  const [makingTask, setMakingTask] = useState(false);
  // A blocked person's message, opened anyway
  const [revealed, setRevealed] = useState(false);
  const savedIds = useSavedIds();
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState(false);
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  // A very long message starts folded, so one paste doesn't fill the whole conversation
  const [expanded, setExpanded] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  // The "Add reaction" button: pressing it again closes the picker (see EmojiPopover)
  const pickerBtn = useRef<HTMLButtonElement>(null);
  // Editing was opened with Up from the message box, so closing it goes back there
  const editFromKeys = useRef(false);
  // The whole hover toolbar: a tap inside it (a quick reaction, Reply) must not close a menu a long-press opened
  const toolbarRef = useRef<HTMLDivElement>(null);
  const longPress = useRef<number | null>(null);
  // The touch "⋯" button: a tap on it toggles the menu, so it doesn't count as a tap outside
  const touchMoreRef = useRef<HTMLButtonElement>(null);
  // The menu and the reaction picker float over the page (portaled, fixed), placed under the toolbar or flipped
  // above it to stay on screen, so the message list's edges can't cut them off
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const author = profiles[msg.user_id];
  const mine = msg.user_id === me.id && !msg.bot_name;
  const blocks = useMemo(() => normalizeBlocks(msg.blocks), [msg.blocks]);
  // Attachments are client-written JSON too: only well-formed ones are shown
  const attachments = useMemo(
    () =>
      (Array.isArray(msg.attachments) ? msg.attachments : [])
        .filter((a): a is Attachment => !!a && typeof a === "object" && typeof a.path === "string" && typeof a.name === "string")
        .filter((a) => !a.expired)
        .map((a) => ({ ...a, type: typeof a.type === "string" ? a.type : "application/octet-stream", size: Number(a.size) || 0 })),
    [msg.attachments],
  );
  const expired = useMemo(() => (Array.isArray(msg.attachments) ? msg.attachments : []).filter((a) => a && a.expired === true && typeof a.name === "string"), [msg.attachments]);
  const callLog = msg.bot_name ? undefined : blocks.find((b) => b.type === "call");
  const saved = savedIds?.has(msg.id);

  useLayoutEffect(() => {
    if (!(menu || picker)) return;
    const place = () => {
      const bar = toolbarRef.current;
      const pop = popRef.current?.firstElementChild as HTMLElement | null | undefined;
      if (!bar || !pop) return;
      const b = bar.getBoundingClientRect();
      const w = pop.offsetWidth;
      const h = pop.offsetHeight;
      const vh = window.innerHeight;
      let top = b.bottom + 4;
      if (top + h > vh - 8) top = b.top - 4 - h >= 8 ? b.top - 4 - h : Math.max(8, vh - 8 - h);
      setPos({ top, left: Math.max(8, Math.min(b.right - w, window.innerWidth - 8 - w)) });
    };
    place();
    // Follows the message as the list scrolls (scrolling inside the picker itself doesn't count)
    const onScroll = (e: Event) => !popRef.current?.contains(e.target as Node) && place();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    // The emoji picker loads lazily and has no size on the first pass: place it again once it has one
    const pop = popRef.current?.firstElementChild;
    const ro = pop ? new ResizeObserver(place) : null;
    if (pop) ro?.observe(pop);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
      ro?.disconnect();
    };
  }, [menu, picker]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) =>
      !menuRef.current?.contains(e.target as Node) && !toolbarRef.current?.contains(e.target as Node) && !touchMoreRef.current?.contains(e.target as Node) && setMenu(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [menu]);

  const customEmoji = useCustomEmoji();
  const long = !blocks.length && msg.body.length > 2500;
  const folded = long && !expanded;
  const html = useMemo(() => {
    const chans = new Set(Object.values(channels).map((c) => (c.name ?? "").toLowerCase()));
    return withEmoji(renderBody(msg.body, mentionUsers(profiles, me.id), chans), customEmoji);
  }, [msg.body, profiles, channels, me.id, customEmoji]);

  const byEmoji = useMemo(() => {
    const m = new Map<string, { users: string[]; first: string }>();
    // Each person counts once per emoji, whatever the reaction list holds
    for (const r of reactions) {
      const g = m.get(r.emoji) ?? { users: [], first: r.created_at ?? "" };
      if (!g.users.includes(r.user_id)) g.users.push(r.user_id);
      if (r.created_at && (!g.first || r.created_at < g.first)) g.first = r.created_at;
      m.set(r.emoji, g);
    }
    // In the order the emojis were first used. The list's own order moved a pill to the end whenever someone
    // toggled their reaction on it, so the pills jumped around under the pointer.
    return [...m.entries()].sort(([, a], [, b]) => (a.first || "~").localeCompare(b.first || "~")).map(([emoji, g]) => [emoji, g.users] as const);
  }, [reactions]);

  const firstLink = useMemo(() => msg.body.match(/https?:\/\/[^\s<>]+/)?.[0], [msg.body]);

  // On Free, your own messages can be changed for a short while only. Checked (and explained) when asked for; the
  // database refuses it as well.
  const tooLate = useCallback(() => {
    const mins = plan?.edit_window_minutes;
    if (!mins || Date.now() - Date.parse(msg.created_at) < mins * 60_000) return false;
    setMenu(false);
    showAlert(`On the ${plan.name} plan, messages can be edited or deleted for ${mins} minutes after sending. Pro has no time limit.`, "Too late to change this message");
    return true;
  }, [plan, msg.created_at]);

  async function remove(prompt = "Delete this message? This can't be undone.") {
    if (tooLate()) return false;
    setMenu(false);
    if (!(await askConfirm(prompt, { title: "Delete message", confirmLabel: "Delete", danger: true }))) return false;
    // The files go too, removed while the row still lists them (the messages_delete_files trigger is the fallback)
    const paths = (Array.isArray(msg.attachments) ? msg.attachments : []).flatMap((f) => [f.path, ...(f.versions ?? []).map((v) => v.path)]).filter(Boolean);
    if (paths.length) await supabase.storage.from("attachments").remove(paths);
    const { error } = await supabase.from("messages").update({ deleted_at: new Date().toISOString(), body: "", attachments: [] }).eq("id", msg.id);
    if (error) showAlert(friendlyError(error), "Couldn't delete this message");
    return !error;
  }

  // The query builder is lazy: it only sends the request once awaited
  async function togglePin() {
    setMenu(false);
    const { error } = await supabase.rpc("toggle_pin", { p_id: msg.id });
    if (error) showAlert(`Couldn't ${msg.pinned_at ? "unpin" : "pin"} this message: ${error.message}`);
  }

  function copyLink() {
    const target = msg.parent_id && !msg.also_in_channel ? msg.parent_id : msg.id;
    setMenu(false);
    // "Link copied" only once it was (the clipboard can be refused, e.g. on a page that isn't focused)
    // A reply that's only in its thread links to its parent and opens the thread (store.tsx reads t=)
    const thread = msg.parent_id && !msg.also_in_channel ? `&t=${msg.parent_id}` : "";
    navigator.clipboard.writeText(appHref(`/?c=${msg.channel_id}&m=${target}${thread}`)).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => showAlert("Couldn't copy the link. Your browser blocked access to the clipboard."),
    );
  }

  // Up from the message box (editLastMessage): open this message for editing and bring it into view
  useEffect(() => {
    if (!mine || msg.deleted_at) return;
    const onEdit = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; inThread: boolean }>).detail;
      if (d.id !== msg.id || d.inThread !== !!inThread || tooLate()) return;
      editFromKeys.current = true;
      setMenu(false);
      setPicker(false);
      setEditing(true);
      requestAnimationFrame(() => rowRef.current?.scrollIntoView({ block: "nearest" }));
    };
    window.addEventListener(EDIT_EVENT, onEdit);
    return () => window.removeEventListener(EDIT_EVENT, onEdit);
  }, [mine, msg.id, msg.deleted_at, inThread, tooLate]);

  const closeEdit = () => {
    // Back to the message box of this pane (the edit box is inside the row, so it isn't picked)
    if (editFromKeys.current) {
      const row = rowRef.current;
      const box = Array.from(row?.closest("main, aside")?.querySelectorAll<HTMLElement>('.tm-editor [contenteditable="true"]') ?? []).find((x) => !row?.contains(x));
      box?.focus();
    }
    editFromKeys.current = false;
    setEditing(false);
  };

  const openThread = () => setThread({ id: msg.parent_id ?? msg.id, channelId: msg.channel_id });

  // Touch: holding a message opens its actions. iOS Safari never fires contextmenu on a long-press, so without this
  // phones had no reliable way to react, reply, edit or delete.
  const cancelPress = () => {
    if (longPress.current !== null) window.clearTimeout(longPress.current);
    longPress.current = null;
  };
  const startPress = (e: React.TouchEvent) => {
    cancelPress();
    if (editing || e.touches.length > 1 || (e.target as HTMLElement).closest("a, img, input, textarea, button, audio, video")) return;
    longPress.current = window.setTimeout(() => {
      longPress.current = null;
      if (window.getSelection()?.toString()) return;
      setPicker(false);
      setMenu(true);
      navigator.vibrate?.(10);
    }, 500);
  };
  useEffect(() => cancelPress, []);

  const float = (node: React.ReactNode) =>
    createPortal(
      <div ref={popRef} className="fixed z-40" style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: "hidden" }}>
        {node}
      </div>,
      document.body,
    );

  if (msg.deleted_at)
    return (
      <div
        id={`msg-${msg.id}`}
        data-msg={msg.id}
        role="article"
        aria-label={`Deleted message, ${fullDate(msg.created_at)}`}
        tabIndex={tabStop ? 0 : -1}
        className="flex gap-3 px-4 py-1 text-sm outline-none md:px-6 text-zinc-400 italic focus-visible:bg-tm-surface/80 focus-visible:shadow-[inset_0_0_0_2px_var(--tm-blue)]"
      >
        <span className="w-9 shrink-0" />
        {/* The replies link on its own line below, as under any other message */}
        <div className="min-w-0 flex-1">
          <div>This message was deleted.</div>
          {msg.reply_count > 0 && !inThread && <ReplyLink msg={msg} onOpen={openThread} />}
        </div>
      </div>
    );

  if (blocked.has(msg.user_id) && !msg.bot_name && !revealed)
    return (
      <div id={`msg-${msg.id}`} data-msg={msg.id} role="article" aria-label={`Message from someone you blocked, ${fullDate(msg.created_at)}`} tabIndex={tabStop ? 0 : -1} className="flex gap-3 px-4 py-1 text-sm text-zinc-400 outline-none focus-visible:bg-tm-surface/80 focus-visible:shadow-[inset_0_0_0_2px_var(--tm-blue)] md:px-6">
        <span className="w-9 shrink-0" />
        <div className="min-w-0 flex-1">
          <div>
            Message from someone you blocked.{" "}
            <button className="font-medium text-tm-blue hover:underline" onClick={() => setRevealed(true)}>Show</button>
          </div>
          {msg.reply_count > 0 && !inThread && <ReplyLink msg={msg} onOpen={openThread} />}
        </div>
      </div>
    );

  return (
    <div
      ref={rowRef}
      id={`msg-${msg.id}`}
      data-msg={msg.id}
      role="article"
      aria-label={`${msg.bot_name ?? displayName(author)}, ${fullDate(msg.created_at)}${msg.edited_at ? ", edited" : ""}`}
      tabIndex={tabStop ? 0 : -1}
      className={`group relative flex gap-3 px-4 outline-none transition-colors md:px-6 duration-300 hover:bg-tm-surface/80 focus-visible:bg-tm-surface/80 focus-visible:shadow-[inset_0_0_0_2px_var(--tm-blue)] ${grouped ? "py-0.5" : "pt-2.5 pb-1"} ${
        mentionsMe(msg, me.id) && !mine ? "bg-tm-me/60 shadow-[inset_3px_0_0_var(--tm-mention-me-fg)]" : ""
      } ${highlight ? "bg-tm-blue-light" : msg.pinned_at ? "bg-amber-50/60" : ""}`}
      onTouchStart={startPress}
      onTouchMove={cancelPress}
      onTouchEnd={cancelPress}
      onTouchCancel={cancelPress}
      // Right-click (and long-press on Android browsers, which fires contextmenu) opens the same menu as "⋯ More
      // actions" (Edit / Delete for your own messages). Links, images and selected text keep the browser's own menu.
      onContextMenu={(e) => {
        if (editing || (e.target as HTMLElement).closest("a, img, input, textarea") || window.getSelection()?.toString()) return;
        e.preventDefault();
        setPicker(false);
        setMenu(true);
      }}
    >
      <div className="w-9 shrink-0">
        {grouped ? (
          // nowrap, reaching a little into the gap: "10:45 AM" is wider than the avatar column and broke onto two lines
          <time dateTime={msg.created_at} title={fullDate(msg.created_at)} className="invisible -ml-2 block pt-1 text-right text-[10px] whitespace-nowrap text-zinc-400 group-hover:visible group-focus-visible:visible">
            {timeOf(msg.created_at)}
          </time>
        ) : msg.bot_name && BUILT_IN_BOTS.has(msg.bot_name) ? (
          <Mark size={36} className="rounded-[30%] shadow-sm" />
        ) : msg.bot_name ? (
          <div className="flex h-9 w-9 items-center justify-center rounded-[30%] bg-gradient-to-br from-tm-blue to-tm-green text-white">
            <Icon name="zap" size={18} />
          </div>
        ) : (
          <Avatar profile={author} />
        )}
      </div>
      <div className="min-w-0 flex-1 pointer-coarse:pr-7">
        {msg.pinned_at && (
          <div className="mb-0.5 flex items-center gap-1 text-xs text-zinc-500">
            <Icon name="pin" size={12} /> Pinned by {displayName(profiles[msg.pinned_by ?? ""])}
          </div>
        )}
        {msg.also_in_channel && !inThread && (
          <button onClick={openThread} className="mb-0.5 text-xs text-zinc-400 hover:text-tm-blue">
            ↳ replied to a thread
          </button>
        )}
        {!grouped && (
          <div className="flex items-baseline gap-2">
            {msg.bot_name ? (
              <span className="font-semibold">{msg.bot_name}</span>
            ) : (
              <button className="font-semibold hover:underline" onClick={() => showMember(msg.user_id)}>{displayName(author)}</button>
            )}
            {msg.bot_name && <span className="rounded bg-tm-blue-light px-1 text-[10px] font-bold text-tm-blue">APP</span>}
            {!msg.bot_name && <InCallIcon userId={msg.user_id} />}
            <StatusBadge profile={msg.bot_name ? undefined : author} />
            <time dateTime={msg.created_at} title={fullDate(msg.created_at)} className="text-xs whitespace-nowrap text-zinc-400">
              {timeOf(msg.created_at)}
            </time>
          </div>
        )}
        {editing ? (
          <EditBox msg={msg} hasFiles={attachments.length > 0} onClose={closeEdit} onDelete={() => remove("This message is empty now. Delete it instead? This can't be undone.")} />
        ) : (
          // dir="auto": a message in Arabic or Hebrew reads right to left, with its punctuation at the end where it belongs
          <>
            <div dir="auto" className={`tm-rich text-[15px] leading-relaxed break-words text-zinc-800 ${folded ? "max-h-80 overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]" : ""}`}>
              {/* With blocks, text is only the notification/search fallback (as in Slack) */}
              {!blocks.length && <span dangerouslySetInnerHTML={{ __html: html }} />}
              {msg.edited_at && (
                <span className="ml-1 text-xs text-zinc-400" title={`Edited ${fullDate(msg.edited_at)}`}>
                  (edited)
                </span>
              )}
            </div>
            {long && (
              <button type="button" className="mt-0.5 text-sm font-medium text-tm-blue hover:underline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? "Show less" : "Show more"}
              </button>
            )}
          </>
        )}
        {callLog ? (
          <CallCard duration={callLog.duration} people={callLog.people} />
        ) : (
          blocks.length > 0 && !editing && <BlockKit blocks={blocks} />
        )}
        {firstLink && !editing && <Unfurl url={firstLink} />}
        {attachments.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-2">
            {attachments.map((a) => (
              <div key={a.path} className="max-w-full">
                <AttachmentView a={a} />
                {(!!a.versions?.length || (mine && plan?.file_versions)) && <Versions a={a} msg={msg} canAdd={mine && !!plan?.file_versions} />}
              </div>
            ))}
          </div>
        )}
        {expired.map((a, i) => (
          <p key={i} className="mt-1 text-xs text-zinc-500">{a.name} was deleted by the workspace&apos;s file retention.</p>
        ))}
        {byEmoji.length > 0 && (
          <div className="mt-0.5 flex flex-wrap gap-1">
            {byEmoji.map(([emoji, users]) => (
              <button
                key={emoji}
                onClick={() => onReact(emoji)}
                title={users.map((u) => displayName(profiles[u])).join(", ")}
                aria-pressed={users.includes(me.id)}
                aria-label={`${emoji} ${users.length}: ${users.map((u) => (u === me.id ? "you" : displayName(profiles[u]))).join(", ")}`}
                className={`tm-pop flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition active:scale-95 ${
                  users.includes(me.id) ? "border-tm-blue/40 bg-tm-blue-light text-tm-blue-dark" : "border-tm-line bg-tm-card hover:border-zinc-300"
                }`}
              >
                <span className="text-sm">
                  {/^:.+:$/.test(emoji) && customEmoji[emoji.slice(1, -1)] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={customEmoji[emoji.slice(1, -1)]} alt="" className="h-4 w-auto" />
                  ) : (
                    emoji
                  )}
                </span>{" "}
                {users.length}
              </button>
            ))}
          </div>
        )}
        {msg.reply_count > 0 && !inThread && <ReplyLink msg={msg} onOpen={openThread} />}
      </div>

      {!editing && (
        <div ref={toolbarRef} data-actions className={`tm-raised absolute -top-4 right-4 z-10 items-center md:right-6 rounded-xl border border-tm-line bg-tm-card p-0.5 ${menu || picker ? "flex" : "hidden group-focus-within:flex group-hover:flex"}`}>
          {QUICK_EMOJI.slice(0, 3).map((e) => (
            <ToolBtn key={e} onClick={() => { onReact(e); setMenu(false); }} title={`React ${e}`}>
              {e}
            </ToolBtn>
          ))}
          <ToolBtn ref={pickerBtn} onClick={() => { setPicker(!picker); setMenu(false); }} title="Add reaction">
            <Icon name="smile" size={16} />
          </ToolBtn>
          {!inThread && !msg.parent_id && (
            <ToolBtn onClick={() => { setMenu(false); openThread(); }} title="Reply in thread">
              <Icon name="messages" size={16} />
            </ToolBtn>
          )}
          <ToolBtn onClick={() => { toggleSaved(msg.id); setMenu(false); }} title={saved ? "Remove from saved" : "Save for later"}>
            <Icon name="bookmark" size={16} filled={saved} />
          </ToolBtn>
          <div className="relative">
            <ToolBtn onClick={() => setMenu(!menu)} title="More actions">
              <Icon name="more" size={16} />
            </ToolBtn>
            {menu && float(
              <div ref={menuRef} className="tm-pop tm-float absolute top-0 left-0 w-52 rounded-xl bg-tm-card p-1 text-sm">
                <MenuBtn icon="link" onClick={copyLink}>Copy link</MenuBtn>
                <MenuBtn icon="unread" onClick={() => { markUnread(msg); setMenu(false); }}>Mark unread</MenuBtn>
                <MenuBtn icon="pin" onClick={togglePin}>{msg.pinned_at ? "Unpin from channel" : "Pin to channel"}</MenuBtn>
                {!callLog && <MenuBtn icon="checkSquare" onClick={() => { setMakingTask(true); setMenu(false); }}>Create task</MenuBtn>}
                {!mine && !msg.bot_name && (
                  <>
                    <div className="my-1 h-px bg-tm-line" />
                    <MenuBtn icon="flag" onClick={() => { setReporting(true); setMenu(false); }} danger>Report message</MenuBtn>
                  </>
                )}
                {mine && (
                  <>
                    <div className="my-1 h-px bg-tm-line" />
                    {!callLog && <MenuBtn icon="pencil" onClick={() => { if (tooLate()) return; setEditing(true); setMenu(false); }}>Edit message</MenuBtn>}
                    <MenuBtn icon="trash" onClick={() => remove()} danger>Delete message</MenuBtn>
                  </>
                )}
              </div>,
            )}
          </div>
          {picker && float(<EmojiPopover className="top-0 left-0" toggle={pickerBtn} onClose={() => setPicker(false)} onPick={(e) => { onReact(e); setPicker(false); setMenu(false); }} />)}
        </div>
      )}
      {/* Touch screens have no hover: a visible way to the same actions (holding the message works too) */}
      {!editing && (
        <button
          ref={touchMoreRef}
          onClick={() => { setPicker(false); setMenu(!menu); }}
          aria-label="Message actions"
          title="Message actions"
          className="tm-hit absolute top-1 right-2 hidden h-7 w-7 items-center justify-center rounded-lg text-zinc-400 active:bg-tm-surface pointer-coarse:flex md:right-4"
        >
          <Icon name="more" size={16} />
        </button>
      )}
      {makingTask && <CreateTask from={msg} onClose={() => setMakingTask(false)} />}
      {reporting && <ReportModal message={msg} person={author} onClose={() => setReporting(false)} />}
      {copied && <span className="tm-pop absolute top-1 right-4 rounded-lg md:right-6 bg-tm-ink px-2 py-1 text-xs text-tm-card">Link copied</span>}
    </div>
  );
}

function EditBox({ msg, hasFiles, onClose, onDelete }: { msg: Message; hasFiles: boolean; onClose: () => void; onDelete: () => Promise<boolean> }) {
  const { profiles } = useChat();
  const [empty, setEmpty] = useState(!msg.body.trim());
  const editor = useRichEditor({
    initial: nameMentions(msg.body, Object.values(profiles)),
    label: "Edit message",
    autoFocus: true,
    onChange: (md) => setEmpty(!md),
    onKeyDown: (e) => {
      if (e.key === "Escape") {
        onClose();
        return true;
      }
      if (e.key === "Enter" && !e.shiftKey && (e.metaKey || e.ctrlKey || !editor?.isActive("codeBlock"))) {
        e.preventDefault();
        save();
        return true;
      }
      return false;
    },
  });

  // Saving it emptied used to do nothing at all. A message with files keeps them and loses its text; one with
  // nothing left offers to delete it (cancelling goes back to editing).
  async function save() {
    if (!editor) return;
    const { body } = resolveMentions(toMrkdwn(editor.getJSON()), Object.values(profiles));
    if (!body && !hasFiles) {
      if (await onDelete()) onClose();
      else if (!editor.isDestroyed) editor.commands.focus();
      return;
    }
    onClose();
    if (body === msg.body) return;
    const { error } = await supabase.from("messages").update({ body, edited_at: new Date().toISOString() }).eq("id", msg.id);
    if (error) showAlert(friendlyError(error), "Couldn't save your edit");
  }

  return (
    <div className="mt-1 rounded-xl border border-tm-blue/40 bg-tm-card ring-4 ring-tm-blue/10">
      {editor && <FormatBar editor={editor} />}
      <EditorContent editor={editor} className="tm-rich tm-editor" />
      <div className="flex items-center justify-end gap-2 px-2 pb-2 text-sm">
        {empty && !hasFiles && <span className="mr-auto px-1 text-xs text-zinc-500">Saving an empty message deletes it.</span>}
        <button className="rounded-lg px-3 py-1 transition hover:bg-tm-surface" onClick={onClose}>
          Cancel
        </button>
        <button className={`rounded-lg px-3 py-1 font-semibold text-white ${empty && !hasFiles ? "bg-red-600" : "bg-tm-green"}`} onClick={save}>
          {empty && !hasFiles ? "Delete" : "Save"}
        </button>
      </div>
    </div>
  );
}

// Summary of a finished call: answered or missed, how long it ran and who was in it.
// Calls logged before attendees were recorded have no people and show as ended.
function CallCard({ duration, people }: { duration: number; people?: string[] }) {
  const { profiles } = useChat();
  const missed = people?.length === 1;
  const shown = people?.slice(0, 4) ?? [];
  const extra = (people?.length ?? 0) - shown.length;
  const names = people?.map((id) => displayName(profiles[id])).join(", ");
  return (
    <div className="mt-1.5 flex w-[22rem] max-w-full items-center gap-3 rounded-2xl border border-tm-line bg-tm-card p-3">
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${missed ? "bg-red-50 text-red-500" : "bg-tm-green-light text-tm-green"}`}>
        <Icon name={missed ? "phoneOff" : "phone"} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold text-zinc-900">{missed ? "Missed call" : "Call ended"}</div>
        <div className="truncate text-xs text-zinc-500">
          {missed ? "No one joined" : `${callLength(duration)}${people ? ` · ${people.length} participants` : ""}`}
        </div>
      </div>
      {shown.length > 0 && (
        <div className="flex shrink-0 -space-x-2" title={names}>
          {shown.map((id) => (
            <span key={id} className="rounded-[30%] ring-2 ring-tm-ring">
              <Avatar profile={profiles[id]} size={26} />
            </span>
          ))}
          {extra > 0 && (
            <span className="flex h-[26px] min-w-[26px] items-center justify-center rounded-[30%] bg-tm-surface px-1 text-[11px] font-semibold text-zinc-600 ring-2 ring-tm-ring">+{extra}</span>
          )}
        </div>
      )}
    </div>
  );
}

const ToolBtn = ({ ref, onClick, title, children }: { ref?: React.Ref<HTMLButtonElement>; onClick: () => void; title: string; children: React.ReactNode }) => (
  <button ref={ref} onClick={onClick} title={title} aria-label={title} className="flex h-7 min-w-7 items-center justify-center rounded-lg px-1.5 text-sm transition hover:bg-tm-surface">
    {children}
  </button>
);

const MenuBtn = (p: { onClick: () => void; icon: IconName; danger?: boolean; children: React.ReactNode }) => (
  <button onClick={p.onClick} className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left transition ${p.danger ? "text-red-600 hover:bg-red-50" : "hover:bg-tm-blue-light hover:text-tm-blue-dark"}`}>
    <Icon name={p.icon} size={15} className="opacity-70" />
    {p.children}
  </button>
);

function ReplyLink({ msg, onOpen }: { msg: Message; onOpen: () => void }) {
  const fresh = useChat().threadUnread[msg.id]?.unread;
  return (
    // Hangs off the message on an elbow connector, indented, so it reads as replies to it rather than a new line of chat
    <div className="mt-1.5 flex items-start pl-1">
      <span className="mr-1.5 h-3 w-3 shrink-0 rounded-bl-md border-b-2 border-l-2 border-zinc-200" />
      <button
        onClick={onOpen}
        className="group/reply -mt-0.5 flex min-w-0 items-center gap-1.5 rounded-md px-1 text-[13px] leading-5 not-italic transition hover:bg-tm-card"
      >
        <span className="font-semibold text-tm-blue group-hover/reply:underline">
          {msg.reply_count} {msg.reply_count === 1 ? "reply" : "replies"}
        </span>
        {!!fresh && <span className="tm-pop rounded-full bg-tm-green px-1.5 py-px text-[11px] font-bold text-white">{fresh} new</span>}
        {/* With the day when it wasn't today: a bare "3:04 PM" from last week read as this afternoon */}
        {msg.last_reply_at && (
          <span className="truncate text-xs text-zinc-400" title={fullDate(msg.last_reply_at)}>
            · Last reply {timeOrDay(msg.last_reply_at)}
          </span>
        )}
      </button>
    </div>
  );
}

type Preview = { title: string; description?: string; image: string | null; site: string } | null;
const unfurlCache = new Map<string, Promise<Preview>>();

function Unfurl({ url }: { url: string }) {
  const [data, setData] = useState<Preview>(null);
  useEffect(() => {
    if (!unfurlCache.has(url)) unfurlCache.set(url, fetch(`/api/unfurl?url=${encodeURIComponent(url)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
    let live = true;
    unfurlCache.get(url)!.then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, [url]);
  if (!data) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="tm-fade mt-1.5 flex max-w-lg gap-3 rounded-xl border-l-4 border-tm-blue/40 bg-tm-surface p-3 transition hover:bg-tm-blue-light/60">
      <div className="min-w-0 flex-1">
        <div className="text-xs text-zinc-400">{data.site}</div>
        <div className="truncate font-semibold text-tm-blue">{data.title}</div>
        {data.description && <div className="line-clamp-2 text-sm text-zinc-600">{data.description}</div>}
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {data.image && <img src={data.image} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" />}
    </a>
  );
}

function AttachmentView({ a }: { a: Attachment }) {
  const media = /^(audio|video|image)\//.test(a.type);
  // A signed URL lasts an hour; media that fails to load (the URL ran out while the page was open) gets a new one
  const [url, resign] = useSignedUrl(a.path, media ? undefined : a.name);
  const [open, setOpen] = useState(false);
  if (a.type.startsWith("audio/"))
    return url ? (
      <OnMediaError onError={resign}>
        <AudioPlayer src={url} duration={a.duration} peaks={a.peaks} />
      </OnMediaError>
    ) : (
      <div className="h-[54px] w-80 max-w-full animate-pulse rounded-xl bg-tm-surface" />
    );
  if (a.type.startsWith("video/"))
    return url ? (
      <video src={url} controls playsInline preload="metadata" onError={resign} onLoadedMetadata={(e) => fixDuration(e.currentTarget)} className="max-h-80 w-full max-w-md rounded-xl border border-tm-line bg-black" />
    ) : (
      <div className="aspect-video w-96 max-w-full animate-pulse rounded-xl bg-tm-surface" />
    );
  if (a.type.startsWith("image/"))
    return (
      <>
        <button onClick={() => url && setOpen(true)} aria-label={`Open image ${a.name}`} title={a.name} className="max-w-full overflow-hidden rounded-xl">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {url ? <img src={url} alt={a.name} onError={resign} className="max-h-72 max-w-[min(24rem,100%)] rounded-xl border border-tm-line object-contain transition hover:brightness-95" /> : <div className="h-40 w-60 animate-pulse rounded-xl bg-tm-surface" />}
        </button>
        {open && url && <ImageViewer url={url} path={a.path} name={a.name} onError={resign} onClose={() => setOpen(false)} />}
      </>
    );
  // A plain click signs a fresh link, so a card left open past the hour still downloads. The badge is the extension, or a
  // clip when there is none ("README" showed as "READ").
  const dot = a.name.lastIndexOf(".");
  const ext = dot > 0 && dot < a.name.length - 1 ? a.name.slice(dot + 1, dot + 5) : "";
  return (
    <a
      href={url ?? undefined}
      target="_blank"
      rel="noopener noreferrer"
      download={a.name}
      onClick={(e) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        downloadAttachment(a.path, a.name);
      }}
      title={`Download ${a.name}`}
      className="flex w-72 max-w-full items-center gap-3 rounded-xl border border-tm-line bg-tm-card p-2.5 transition hover:bg-tm-surface">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-tm-blue to-tm-blue-dark text-[10px] font-bold text-white uppercase">
        {ext || <Icon name="paperclip" size={16} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{a.name}</span>
        <span className="text-xs text-zinc-400">{fileSize(a.size)}</span>
      </span>
      <Icon name="download" size={16} className="shrink-0 text-zinc-400" />
    </a>
  );
}

// Pro: a newer version of a file in your own message, with the earlier ones kept under it
function Versions({ a, msg, canAdd }: { a: Attachment; msg: Message; canAdd: boolean }) {
  const pick = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const old = a.versions ?? [];
  const add = async (f: File) => {
    setBusy(true);
    const path = `${msg.channel_id}/${crypto.randomUUID()}/${f.name.replace(/[^\w.-]+/g, "_").slice(-100)}`;
    const up = await supabase.storage.from("attachments").upload(path, f, { contentType: f.type });
    const { error } = up.error ? up : await supabase.rpc("add_file_version", { p_message: msg.id, p_path: a.path, p_file: { path, name: f.name, type: f.type || "application/octet-stream" } });
    setBusy(false);
    if (!error) return;
    if (!up.error) await supabase.storage.from("attachments").remove([path]);
    showAlert(friendlyError(error), "Couldn't add this version");
  };
  return (
    <div className="mt-0.5 text-xs text-zinc-500">
      {old.length > 0 && (
        <button type="button" className="mr-3 hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
          Version {old.length + 1} · {open ? "hide" : "show"} earlier
        </button>
      )}
      {canAdd && (
        <button type="button" className="hover:underline disabled:opacity-50" disabled={busy} onClick={() => pick.current?.click()}>
          {busy ? "Uploading…" : "New version"}
        </button>
      )}
      <input ref={pick} type="file" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) add(f); }} />
      {open && (
        <ul className="mt-1 space-y-0.5">
          {old.map((v, i) => (
            <li key={v.path}>
              <button type="button" className="text-tm-blue hover:underline" onClick={() => downloadAttachment(v.path, v.name)}>
                Version {old.length - i}: {v.name}
              </button>{" "}
              {v.at && fullDate(v.at)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Media errors don't bubble, but a capturing listener on a wrapper still sees the <audio> inside fail
function OnMediaError({ onError, children }: { onError: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.addEventListener("error", onError, true);
    return () => el?.removeEventListener("error", onError, true);
  }, [onError]);
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  );
}

function ImageViewer({ url, path, name, onError, onClose }: { url: string; path: string; name: string; onError: () => void; onClose: () => void }) {
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={name} className="tm-fade fixed inset-0 z-50 flex flex-col bg-slate-950/85 backdrop-blur-sm" onClick={onClose}>
      <div className="flex items-center justify-between px-5 py-3 text-sm text-white/80" onClick={(e) => e.stopPropagation()}>
        <span className="truncate">{name}</span>
        <div className="flex gap-2">
          <button onClick={() => downloadAttachment(path, name)} className="rounded-lg px-3 py-1 transition hover:bg-white/10">
            Download
          </button>
          <button onClick={onClose} aria-label="Close" autoFocus className="rounded-lg px-3 py-1 transition hover:bg-white/10">
            ✕
          </button>
        </div>
      </div>
      <div className="flex flex-1 items-center justify-center overflow-auto p-6">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt={name}
          onError={onError}
          onClick={(e) => {
            e.stopPropagation();
            setZoom(!zoom);
          }}
          className={`tm-pop rounded-lg transition-transform duration-300 ${zoom ? "max-w-none scale-150 cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"}`}
        />
      </div>
    </div>
  );
}
