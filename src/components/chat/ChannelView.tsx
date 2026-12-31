"use client";

import { Component, Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { supabase, displayName, withMentionNames, meetingLive, type Channel, type Message, type Reaction } from "@/lib/supabase";
import { dayLabel, plainText, plural } from "@/lib/format";
import { UpgradeNote } from "./Upgrade";
import { useChat } from "./store";
import { useMessages, toggleReaction } from "./useMessages";
import MessageItem, { editLastMessage } from "./MessageItem";
import Composer from "./Composer";
import Canvas from "./Canvas";
import { MobileBack } from "./Views";
import { MeetingBanner, ScheduleMeeting, useNow } from "./Meetings";
import { Avatar, MessageSkeleton, StatusBadge, btn, showAlert } from "../ui";
import { ChannelIcon, Icon } from "../icons";
import { CALL, call } from "@/lib/brand";
import { InCallIcon } from "./InCall";
import { SummarizeButton } from "./Summarize";
import { TypingLine, useTyping } from "./typing";

// Where the visible history starts: on Free that can be the plan's window rather than the real beginning
function HistoryStart({ channelId, text }: { channelId: string; text: string }) {
  const { plan } = useChat();
  const days = plan?.history_days;
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!days) return;
    let live = true;
    supabase.rpc("has_archived_messages", { p_channel: channelId }).then(({ data }) => live && setHidden(!!data));
    return () => {
      live = false;
    };
  }, [channelId, days]);
  if (days && hidden)
    return (
      <div className="mt-2 max-w-xl">
        <UpgradeNote cap="history" />
      </div>
    );
  return <p className="mt-1 text-sm text-zinc-500">{text}</p>;
}

export default function ChannelView({ channelId }: { channelId: string }) {
  const { me, channels, memberships, profiles, channelTitle, markRead, dmMembers, focusId, updateMembership, showChannelDetails, superAdmin, reload, blocked, setBlocked } = useChat();
  // A permalink, search result or archived channel can open a channel this person isn't in, which the store doesn't
  // hold: it is fetched here (undefined: loading; null: missing or not readable, such as private or another company)
  const known = !!channels[channelId];
  const [outside, setOutside] = useState<Channel | null | undefined>(undefined);
  useEffect(() => {
    if (known) return;
    let live = true;
    supabase
      .from("channels")
      .select("*")
      .eq("id", channelId)
      .maybeSingle()
      .then(({ data }) => live && setOutside(data && data.company_id === me.current_company_id ? (data as Channel) : null));
    return () => {
      live = false;
    };
  }, [channelId, known, me.current_company_id]);
  const channel = channels[channelId] ?? outside ?? undefined;
  const joinChannel = async () => {
    const { error } = await supabase.from("channel_members").insert({ channel_id: channelId, user_id: me.id });
    if (error) return showAlert(error.message);
    await reload();
  };
  // User id → when they last read this conversation
  const [reads, setReads] = useState<Record<string, string> | null>(null);
  const { messages, reactions, setReactions, upsert, hasMore, loading, loadOlder } = useMessages(channelId, null);
  const [lastRead, setLastRead] = useState<string | undefined>(memberships[channelId]?.last_read_at);
  const [typing, sendTyping] = useTyping(channelId, null, me.id);
  const [canvas, setCanvas] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  // "Mark unread" moves the read cursor back while the conversation is open: draw the "New" line from there now,
  // not on the next visit (lastRead was only taken when the conversation opened). Reads only move it forward.
  const cursor = memberships[channelId]?.last_read_at;
  const [seenCursor, setSeenCursor] = useState(cursor);
  if (cursor !== seenCursor) {
    setSeenCursor(cursor);
    if (cursor && seenCursor && cursor < seenCursor) setLastRead(cursor);
  }

  // Opening a DM this person closed puts it back in their sidebar
  const hiddenAt = memberships[channelId]?.hidden_at;
  useEffect(() => {
    if (hiddenAt) updateMembership(channelId, { hidden_at: null });
  }, [channelId, hiddenAt, updateMembership]);

  // Mark read while the conversation is visible
  useEffect(() => {
    if (document.visibilityState === "visible") markRead(channelId);
    const onVis = () => document.visibilityState === "visible" && markRead(channelId);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [channelId, messages.length, markRead]);

  // Esc marks the conversation read, as in Slack: it is read already while open, so what it clears is the "New"
  // line. Keys something else used (closing a menu or picker that stopped it, leaving the message list) and
  // open dialogs are left alone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
      markRead(channelId);
      setLastRead(undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [channelId, markRead]);

  // Members and how far each has read: the header's faces (DMs already have theirs in the store) and the
  // seen avatars under messages. Reads move live as people open the conversation; joins and leaves refetch.
  useEffect(() => {
    const load = () =>
      supabase
        .from("channel_members")
        .select("user_id, last_read_at")
        .eq("channel_id", channelId)
        .then(({ data }) => setReads(Object.fromEntries((data ?? []).map((r) => [r.user_id, r.last_read_at]))));
    load();
    const ch = supabase
      .channel(`members:${channelId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "channel_members", filter: `channel_id=eq.${channelId}` }, ({ new: r }) => {
        const row = r as { user_id: string; last_read_at: string };
        setReads((prev) => (prev && prev[row.user_id] !== row.last_read_at ? { ...prev, [row.user_id]: row.last_read_at } : prev));
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "channel_members", filter: `channel_id=eq.${channelId}` }, load)
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "channel_members" }, load)
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [channelId]);
  const channelMembers = useMemo(() => (reads ? Object.keys(reads) : null), [reads]);

  // Seen avatars, like Instagram: each other member's face sits under the latest message they've read.
  // Under their own message it would say nothing, so it's left out there.
  const seen = useMemo(() => {
    const out: Record<string, string[]> = {};
    if (!reads) return out;
    const shown = messages.filter((m) => !m.deleted_at);
    for (const [id, at] of Object.entries(reads)) {
      if (id === me.id || !profiles[id]) continue;
      const t = Date.parse(at);
      let i = shown.length - 1;
      while (i >= 0 && Date.parse(shown[i].created_at) > t) i--;
      const m = shown[i];
      if (m && !(m.user_id === id && !m.bot_name)) (out[m.id] ??= []).push(id);
    }
    return out;
  }, [reads, messages, me.id, profiles]);

  if (!channel)
    return outside === null ? (
      <>
        <header className="flex h-14 shrink-0 items-center border-b border-tm-line px-2 @lg:px-5">
          <MobileBack />
        </header>
        <div className="tm-fade flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-zinc-500">
          <Icon name="lock" size={36} className="text-zinc-300" />
          <p className="text-base font-semibold text-zinc-900">This conversation isn&apos;t available</p>
          <p>It may be private, in another workspace, or no longer exist. Ask someone in it to add you.</p>
        </div>
      </>
    ) : null;
  const isDM = channel.kind === "dm";
  const title = channelTitle(channel);
  const others = isDM ? (dmMembers[channelId] ?? []).filter((id) => id !== me.id) : [];
  const dmPartner = others.length === 1 ? profiles[others[0]] : undefined;
  // Your DM with yourself: a notepad, so no call button and a placeholder that doesn't address you by name
  const selfDM = isDM && !!dmMembers[channelId]?.length && others.length === 0;
  // Members shown in the header, others first so the faces are the people you're talking to
  const people = (isDM ? (dmMembers[channelId] ?? []) : (channelMembers ?? []))
    .filter((id) => profiles[id])
    .sort((a, b) => Number(a === me.id) - Number(b === me.id));

  return (
    <>
      {/* Keyboard: straight past the header and the messages to the message box */}
      <a
        href="#"
        className="tm-skip"
        onClick={(e) => {
          e.preventDefault();
          focusComposer(e.currentTarget);
        }}
      >
        Skip to message box
      </a>
      <header className="flex h-14 shrink-0 items-center gap-1.5 border-b border-tm-line px-2 @lg:gap-2 @lg:px-5">
        <MobileBack />
        {/* The topic gives way first (shrink-[1000] below): a long one squeezed the name down to a few characters */}
        <button onClick={() => showChannelDetails(channelId)} className="flex min-w-[5.5rem] shrink items-center gap-1.5 rounded-lg px-1 py-1 text-lg font-semibold transition hover:bg-tm-surface @lg:px-2">
          {!isDM && <ChannelIcon kind={channel.kind} size={17} className="shrink-0 text-zinc-400" />}
          <span className="truncate">{title}</span>
          <Icon name="chevronDown" size={16} className="shrink-0 text-zinc-500" />
        </button>
        {memberships[channelId] && <button
          onClick={() => updateMembership(channelId, { starred: !memberships[channelId]?.starred })}
          className={`tm-hit hidden shrink-0 rounded-lg p-1 transition hover:bg-tm-surface @md:block ${memberships[channelId]?.starred ? "text-amber-400" : "text-zinc-300 hover:text-zinc-500"}`}
          title={memberships[channelId]?.starred ? "Unstar" : "Star"}
        >
          <Icon name="star" size={16} filled={memberships[channelId]?.starred} />
        </button>}
        {isDM && dmPartner && (
          <span className="hidden @lg:contents">
            <InCallIcon userId={dmPartner.id} size={15} />
            <StatusBadge profile={dmPartner} withText />
          </span>
        )}
        {channel.topic && <span className="hidden min-w-0 shrink-[1000] truncate text-sm text-zinc-400 @4xl:inline">{channel.topic}</span>}
        {/* No calls in an archived channel, or with yourself */}
        {!channel.archived && !selfDM && <MeetButton channelId={channelId} onSchedule={() => setScheduling(true)} />}
        <SummarizeButton channelId={channelId} />
        {!isDM && (
          <button
            onClick={() => setCanvas(!canvas)}
            className={`shrink-0 rounded-xl border px-2 py-1.5 text-sm transition @2xl:px-2.5 md:py-1 ${canvas ? "border-tm-ink bg-tm-ink text-tm-card" : "border-tm-line text-zinc-500 hover:bg-tm-surface"}`}
            title="Channel canvas"
          >
            <span className="flex items-center gap-1.5">
              <Icon name="list" size={16} />
              <span className="hidden @2xl:inline">Canvas</span>
            </span>
          </button>
        )}
        <button
          onClick={() => showChannelDetails(channelId, "members")}
          className="flex shrink-0 items-center gap-1.5 rounded-xl border border-tm-line px-1.5 py-1 text-sm font-medium text-zinc-600 transition hover:bg-tm-surface @lg:px-2"
          title={`View all ${plural(people.length, "member")}`}
        >
          {/* A narrow pane (phones, or beside the details pane): a people icon instead of the faces, so the name keeps its room */}
          {people.length > 0 && (
            <span className="hidden -space-x-1.5 @lg:flex">
              {/* Three faces in a mid-width pane, five in a wide one, so they don't take the name's room */}
              {people.slice(0, 5).map((id, i) => (
                <span key={id} className={`rounded-[30%] ring-2 ring-tm-ring ${i >= 3 ? "@max-3xl:hidden" : ""}`}>
                  <Avatar profile={profiles[id]} size={20} />
                </span>
              ))}
            </span>
          )}
          <Icon name="users" size={16} className={people.length > 0 ? "@lg:hidden" : ""} />
          {people.length || "Details"}
        </button>
      </header>
      <MeetingBanner channelId={channelId} />
      <CallBanner channelId={channelId} />
      <PinnedBar channelId={channelId} />
      {scheduling && <ScheduleMeeting channelId={channelId} onClose={() => setScheduling(false)} />}

      {/* The canvas opens beside the messages (over them in a narrow pane), never over the header or the composer */}
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <MessageList
            messages={messages}
            reactions={reactions}
            loading={loading}
            hasMore={hasMore}
            loadOlder={loadOlder}
            lastRead={lastRead}
            seen={seen}
            focusId={focusId}
            onReact={(m, e) => toggleReaction(m, e, me.id, reactions, setReactions)}
            intro={
              <div className="px-5 pt-10 pb-4">
                <h2 className="flex items-center gap-2 text-2xl font-bold">
                  {!isDM && <ChannelIcon kind={channel.kind} size={22} className="text-zinc-400" />}
                  {title}
                </h2>
                <HistoryStart channelId={channelId} text={isDM ? "This is the very beginning of your direct message history." : `This is the very beginning of the #${title} channel.`} />
              </div>
            }
          />
        </div>
        {canvas && <Canvas channelId={channelId} onClose={() => setCanvas(false)} />}
      </div>

      <TypingLine typing={typing} messages={messages} profiles={profiles} />
      {channel.archived ? (
        <div className="m-5 mt-0 flex items-center justify-center gap-2 rounded-2xl bg-tm-surface p-4 text-center text-sm text-zinc-500">
          <Icon name="archive" size={16} />
          This channel is archived. You can read its history, but no one can post.
          {memberships[channelId] && (
            <button
              onClick={() => supabase.from("channels").update({ archived: false }).eq("id", channelId).then(({ error }) => error && showAlert(error.message))}
              className="ml-1 font-medium text-tm-blue hover:underline"
            >
              Unarchive
            </button>
          )}
        </div>
      ) : !memberships[channelId] && !superAdmin ? (
        // A public channel this person isn't in yet (opened from a link or search): read it, then join to post
        <div className="m-5 mt-0 flex flex-wrap items-center justify-center gap-3 rounded-2xl bg-tm-surface p-4 text-center text-sm text-zinc-500">
          You&apos;re viewing #{title}. Join to post and get its notifications.
          <button onClick={joinChannel} className={btn}>
            Join channel
          </button>
        </div>
      ) : !memberships[channelId] ? (
        // Super admins can open any conversation of the company without being in it
        <div className="m-5 mt-0 flex items-center justify-center gap-2 rounded-2xl bg-tm-surface p-4 text-center text-sm text-zinc-500">
          <Icon name="shield" size={16} className="shrink-0" />
          You&apos;re viewing this {isDM ? "conversation" : "channel"} as a super admin. You aren&apos;t a member, so you can read but not post.
        </div>
      ) : isDM && others.length === 1 && blocked.has(others[0]) ? (
        <div className="m-5 mt-0 flex flex-wrap items-center justify-center gap-2 rounded-2xl bg-tm-surface p-4 text-center text-sm text-zinc-500">
          <Icon name="ban" size={16} className="shrink-0" />
          You blocked {title}. Unblock them to send a message.
          <button onClick={() => setBlocked(others[0], false)} className="ml-1 font-medium text-tm-blue hover:underline">
            Unblock
          </button>
        </div>
      ) : (
        <Composer
          channelId={channelId}
          placeholder={selfDM ? "Jot something down" : `Message ${isDM ? title : "#" + title}`}
          onSent={upsert}
          onTyping={sendTyping}
          onEditLast={() => editLastMessage(messages, me.id, false)}
        />
      )}
    </>
  );
}

type ListProps = {
  messages: Message[];
  reactions: Reaction[];
  loading: boolean;
  hasMore?: boolean;
  loadOlder?: () => Promise<void>;
  lastRead?: string;
  // Message id → people whose read position is that message
  seen?: Record<string, string[]>;
  inThread?: boolean;
  intro?: React.ReactNode;
  focusId?: string | null;
  onReact: (m: Message, emoji: string) => void;
};

export function MessageList({ messages: all, reactions, loading, hasMore, loadOlder, lastRead, seen, inThread, intro, focusId, onReact }: ListProps) {
  const { me, profiles } = useChat();
  // Deleted messages disappear; one that still has replies stays as a placeholder so its thread remains reachable
  const messages = useMemo(() => all.filter((m) => !m.deleted_at || m.reply_count > 0), [all]);
  const box = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const focused = useRef(false);
  const [target, setTarget] = useState<string | null>(null);

  // Scroll a permalinked message into view once it has loaded. One older than the first page is paged back to
  // through the jump below, the same way the pinned bar does it.
  // A new permalink into the conversation that is already open is followed too
  useLayoutEffect(() => {
    focused.current = false;
  }, [focusId]);
  useEffect(() => {
    if (!focusId || focused.current || loading) return;
    const el = document.getElementById(`msg-${focusId}`);
    if (!el || !box.current?.contains(el)) {
      if (!inThread && hasMore) {
        focused.current = true;
        const t = setTimeout(() => setTarget(focusId), 0);
        return () => clearTimeout(t);
      }
      return;
    }
    focused.current = true;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    const show = setTimeout(() => setFlash(focusId), 0);
    const hide = setTimeout(() => setFlash(null), 2200);
    return () => {
      clearTimeout(show);
      clearTimeout(hide);
    };
  }, [focusId, loading, messages, hasMore, inThread]);
  const stick = useRef(true);
  const prevHeight = useRef(0);
  const prevTop = useRef(0);
  const loadingOlder = useRef(false);
  // Shown while older history loads; the first load has its own skeleton
  const [olderBusy, setOlderBusy] = useState(false);

  // Jump requests (e.g. from the pinned bar): page back until the message is loaded, then scroll to and flash it
  useEffect(() => {
    if (inThread) return;
    const onJump = (e: Event) => setTarget((e as CustomEvent<string>).detail);
    window.addEventListener(JUMP_EVENT, onJump);
    return () => window.removeEventListener(JUMP_EVENT, onJump);
  }, [inThread]);
  useEffect(() => {
    if (!target || loading) return;
    const el = document.getElementById(`msg-${target}`);
    if (el && box.current?.contains(el)) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      const show = setTimeout(() => {
        setFlash(target);
        setTarget(null);
      }, 0);
      return () => clearTimeout(show);
    }
    if (hasMore && loadOlder) {
      if (loadingOlder.current) return;
      loadingOlder.current = true;
      setOlderBusy(true);
      prevHeight.current = box.current?.scrollHeight ?? 0;
      prevTop.current = box.current?.scrollTop ?? 0;
      loadOlder();
    } else {
      const t = setTimeout(() => setTarget(null), 0);
      return () => clearTimeout(t);
    }
  }, [target, loading, messages, hasMore, loadOlder]);
  useEffect(() => {
    if (!flash) return;
    const hide = setTimeout(() => setFlash(null), 2200);
    return () => clearTimeout(hide);
  }, [flash]);

  // Scrolled away from the latest messages, and how many arrived from others since
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(0);
  // What the screen-reader live region last said: new messages from others, as they arrive
  const [announce, setAnnounce] = useState("");
  // "Jump to latest" scrolls smoothly. Until it lands, the scroll events on the way down don't count as scrolling
  // away: an image or preview that grew the list meanwhile left it short of the bottom, and no longer following.
  const following = useRef(false);
  const last = useRef<{ id?: string; at?: string }>({});
  // A permalink or pinned-message jump is in charge of the scroll position until it lands
  const holding = useRef(false);
  useLayoutEffect(() => {
    holding.current = !!target || !!(focusId && !focused.current);
  });

  // Keep pinned to bottom on new messages; preserve position when older ones are prepended. Only a new message
  // of your own pulls you down from further up; an edit, reaction or deletion never moves the list.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const newest = messages[messages.length - 1];
    const prevAt = last.current.at;
    const appended = !!newest && newest.id !== last.current.id && !!prevAt && newest.created_at > prevAt;
    last.current = { id: newest?.id, at: newest?.created_at };
    if (loadingOlder.current) {
      // Where the reader was plus what was added above: the load can start part-way down (a jump's smooth scroll was
      // still moving), and "new height minus old" only holds when it started at the very top
      el.scrollTop = prevTop.current + (el.scrollHeight - prevHeight.current);
      loadingOlder.current = false;
      setOlderBusy(false);
    } else if ((stick.current && !(focusId && !focused.current)) || (appended && newest.user_id === me.id && !newest.bot_name)) {
      el.scrollTop = el.scrollHeight;
      stick.current = true;
    } else if (appended) {
      const fresh = messages.filter((m) => m.created_at > prevAt! && !(m.user_id === me.id && !m.bot_name)).length;
      if (fresh) setUnseen((n) => n + fresh);
    }
    if (appended) {
      const fresh = messages.filter((m) => m.created_at > prevAt! && !(m.user_id === me.id && !m.bot_name) && !m.deleted_at);
      const m = fresh[fresh.length - 1];
      if (m) {
        const who = m.bot_name ?? displayName(profiles[m.user_id]);
        setAnnounce(fresh.length > 1 ? `${plural(fresh.length, "new message")}, the latest from ${who}` : `${who}: ${withMentionNames(plainText(m.body), profiles) || "sent an attachment"}`);
      }
    }
    // profiles only names the announcement; a profile change must not re-run the scroll keeper
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, me.id, focusId]);

  // Images, previews and players load after the message is on screen: stay at the bottom while they grow the list
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || !content.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stick.current && !loadingOlder.current && !holding.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content.current);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  function jumpToLatest() {
    const el = box.current;
    if (!el) return;
    stick.current = true;
    following.current = true;
    setUnseen(0);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }
  // Wheel, touch or keys take the scroll back from "Jump to latest"
  const stopFollowing = () => {
    following.current = false;
  };

  async function onScroll() {
    const el = box.current!;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (following.current && !atBottom) return;
    following.current = false;
    stick.current = atBottom;
    setAway(!stick.current);
    if (stick.current) setUnseen(0);
    // Not while a permalink or pinned jump is in charge: its smooth scroll starts near the top and would load a page
    // above the target mid-flight
    if (el.scrollTop < 60 && hasMore && loadOlder && !loadingOlder.current && !holding.current) {
      loadingOlder.current = true;
      setOlderBusy(true);
      prevHeight.current = el.scrollHeight;
      prevTop.current = el.scrollTop;
      await loadOlder();
      setOlderBusy(false);
    }
  }

  // Keyboard: the list is one tab stop (the last focused message, or the newest). Up/Down/Home/End move between
  // messages, Enter goes to the focused message's actions, Tab past its last control leaves the list, Esc goes to
  // the message box.
  const [active, setActive] = useState<string | null>(null);
  const activeId = active && messages.some((m) => m.id === active) ? active : messages[messages.length - 1]?.id;
  const pointer = useRef(false);
  const rows = () => Array.from(box.current?.querySelectorAll<HTMLElement>("[data-msg]") ?? []);
  function leaveList(forward: boolean) {
    const el = box.current;
    if (!el) return;
    if (forward && focusComposer(el)) return;
    const all = tabbables(document.body).filter((x) => !el.contains(x));
    const next = forward
      ? all.find((x) => el.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING)
      : all.filter((x) => el.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING).pop();
    next?.focus();
  }
  function onFocusIn(e: React.FocusEvent) {
    const t = e.target as HTMLElement;
    const row = t.closest<HTMLElement>("[data-msg]");
    if (row?.dataset.msg) setActive(row.dataset.msg);
    // Tabbing in from outside lands on the list's tab stop, not on the first link inside some message
    const from = e.relatedTarget as Node | null;
    if (pointer.current || !row || t === row || !from || box.current?.contains(from) || t.closest(".tm-editor")) return;
    box.current?.querySelector<HTMLElement>(`[data-msg="${activeId}"]`)?.focus();
  }
  function onKeyDown(e: React.KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (t.closest(".tm-editor, input, textarea, select")) return;
    const row = t.closest<HTMLElement>("[data-msg]");
    if (!row || !box.current?.contains(row)) return;
    const go = (el?: HTMLElement | null) => {
      if (!el) return;
      e.preventDefault();
      el.focus();
    };
    if (e.key === "Tab") {
      const controls = tabbables(row);
      if (!e.shiftKey && (t === row ? !controls.length : t === controls[controls.length - 1])) {
        e.preventDefault();
        leaveList(true);
      } else if (e.shiftKey && t === row) {
        e.preventDefault();
        leaveList(false);
      } else if (e.shiftKey && t === controls[0]) go(row);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (t === row) leaveList(true);
      else row.focus();
      return;
    }
    if (t !== row) return;
    const list = rows();
    const i = list.indexOf(row);
    if (e.key === "ArrowUp") go(list[i - 1]);
    else if (e.key === "ArrowDown") go(list[i + 1]);
    else if (e.key === "Home") go(list[0]);
    else if (e.key === "End") go(list[list.length - 1]);
    else if (e.key === "Enter" || e.key === "ArrowRight") go(row.querySelector<HTMLElement>("[data-actions] button") ?? tabbables(row)[0]);
  }

  const newIdx = lastRead ? messages.findIndex((m) => m.created_at > lastRead && m.user_id !== me.id) : -1;
  return (
    <>
    {/* The feed is for moving through messages; new ones from others are read out here as they arrive (a live
        feed would also read out every page of older messages as it loads). Out of the flow, beside the list. */}
    <div role="status" className="sr-only">
      {announce}
    </div>
    <div
      ref={box}
      onScroll={onScroll}
      onWheel={stopFollowing}
      onTouchMove={stopFollowing}
      onFocus={onFocusIn}
      onKeyDown={(e) => {
        stopFollowing();
        onKeyDown(e);
      }}
      onPointerDownCapture={() => {
        pointer.current = true;
        setTimeout(() => (pointer.current = false), 0);
      }}
      role="feed"
      aria-label={inThread ? "Thread replies" : "Messages"}
      aria-busy={loading}
      className={`flex-1 overflow-y-auto pb-2 ${inThread ? "pt-4" : ""}`}
    >
      <div ref={content}>
      {/* Zero height, so it doesn't move the list while the scroll position is being kept */}
      {olderBusy && (
        <div className="sticky top-0 z-10 h-0" role="status">
          <div className="mx-auto mt-2 w-fit rounded-full border border-tm-line bg-tm-card px-3 py-1 text-xs text-zinc-500 shadow-sm">Loading older messages…</div>
        </div>
      )}
      {!hasMore && !loading && intro}
      {loading && <div className="pt-3"><MessageSkeleton count={inThread ? 3 : 8} /></div>}
      {messages.map((m, i) => {
        const prev = messages[i - 1];
        const newDay = !prev || dayLabel(prev.created_at) !== dayLabel(m.created_at);
        const showNew = i === newIdx;
        const grouped =
          // A thread's first reply never folds into the parent above it: it keeps its own name and time.
          // An app's message (bot_name) never folds into a person's, even when the same user's id posted both.
          !newDay && !showNew && prev && prev.user_id === m.user_id && (prev.bot_name ?? null) === (m.bot_name ?? null) && !prev.deleted_at && (prev.parent_id ?? null) === (m.parent_id ?? null) &&
          new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60_000;
        return (
          <Fragment key={m.id}>
            {newDay && !inThread && (
              <div className="sticky top-1 z-10 my-3 flex justify-center">
                <span className="tm-raised rounded-full bg-tm-card px-3 py-1 text-xs font-medium text-zinc-500">{dayLabel(m.created_at)}</span>
              </div>
            )}
            {showNew && (
              <div className="relative my-1 flex justify-end px-5">
                <div className="absolute inset-x-5 top-1/2 border-t border-tm-green/60" />
                <span className="relative rounded-full bg-tm-green px-2 py-px text-[10px] font-bold tracking-wide text-white uppercase">New</span>
              </div>
            )}
            <MessageBoundary id={m.id}>
              <MessageItem
                msg={m}
                grouped={!!grouped}
                inThread={inThread}
                highlight={flash === m.id}
                tabStop={m.id === activeId}
                reactions={reactions.filter((r) => r.message_id === m.id)}
                onReact={(e) => onReact(m, e)}
              />
            </MessageBoundary>
            {seen?.[m.id] && <SeenBy ids={seen[m.id]} names={seen[m.id].map((id) => displayName(profiles[id]))} />}
          </Fragment>
        );
      })}
      </div>
      {away && !loading && (
        <div className="pointer-events-none sticky bottom-2 z-20 flex h-0 justify-center">
          <button
            onClick={jumpToLatest}
            className={`tm-pop tm-raised pointer-events-auto absolute bottom-0 flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
              unseen ? "bg-tm-blue text-tm-on-blue" : "bg-tm-card text-zinc-600"
            }`}
          >
            <Icon name="chevronDown" size={14} />
            {unseen ? `${plural(unseen, "new message")}` : "Jump to latest"}
          </button>
        </div>
      )}
    </div>
    </>
  );
}

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, audio[controls], video[controls], [contenteditable="true"], [tabindex]';

// Elements Tab would stop on inside root, in order
function tabbables(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
}

// The message box of the pane a message list sits in (not an inline edit box inside the list)
export function focusComposer(from: HTMLElement) {
  for (let el = from.parentElement; el; el = el.parentElement) {
    const editor = Array.from(el.querySelectorAll<HTMLElement>('.tm-editor [contenteditable="true"]')).find((x) => !from.contains(x));
    if (editor) {
      editor.focus();
      return true;
    }
    if (el.tagName === "MAIN" || el.tagName === "ASIDE") break;
  }
  return false;
}

// Small faces under a message for the people who have read up to it
function SeenBy({ ids, names }: { ids: string[]; names: string[] }) {
  const { profiles } = useChat();
  const MAX = 6;
  return (
    <div className="tm-fade flex justify-end px-6 pt-0.5 pb-1" title={`Seen by ${names.join(", ")}`}>
      <span className="flex -space-x-1">
        {ids.slice(0, MAX).map((id) => (
          <span key={id} className="rounded-[30%] ring-2 ring-tm-ring">
            <Avatar profile={profiles[id]} size={16} />
          </span>
        ))}
        {ids.length > MAX && (
          <span className="flex h-[16px] min-w-[16px] items-center justify-center rounded-[30%] bg-zinc-200 px-0.5 text-[9px] font-semibold text-zinc-600 ring-2 ring-tm-ring">
            +{ids.length - MAX}
          </span>
        )}
      </span>
    </div>
  );
}

const JUMP_EVENT = "tm:jump-to-message";

// One message that fails to render (bad data from a webhook or an old client) shows a placeholder instead of
// taking the whole conversation, and with it the app, down
class MessageBoundary extends Component<{ id: string; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn("message render failed", this.props.id, error);
  }
  render() {
    if (this.state.failed)
      return (
        <div id={`msg-${this.props.id}`} className="px-5 py-1 text-sm text-zinc-400 italic">
          This message couldn&apos;t be displayed.
        </div>
      );
    return this.props.children;
  }
}

// Strip under the header listing every pinned message in the conversation, kept live via Realtime
function PinnedBar({ channelId }: { channelId: string }) {
  const { profiles } = useChat();
  const [pins, setPins] = useState<Message[]>([]);
  const [idx, setIdx] = useState(0);
  const pinsRef = useRef(new Set<string>());

  useEffect(() => {
    pinsRef.current = new Set(pins.map((p) => p.id));
  }, [pins]);

  useEffect(() => {
    const load = () =>
      supabase
        .from("messages")
        .select("*")
        .eq("channel_id", channelId)
        .not("pinned_at", "is", null)
        .is("deleted_at", null)
        .order("pinned_at", { ascending: false })
        .then(({ data }) => setPins((data as Message[]) ?? []));
    load();
    const ch = supabase
      .channel(`pins:${channelId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `channel_id=eq.${channelId}` }, ({ new: m }) => {
        // Refetch when a message is (still) pinned or was one of ours, i.e. it was just unpinned
        if ((m as Message).pinned_at || pinsRef.current.has((m as Message).id)) load();
      })
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [channelId]);

  if (!pins.length) return null;

  // Clicking jumps to the shown pin and moves on to the next, cycling through them all
  const i = idx % pins.length;
  const cur = pins[i];
  function jump() {
    window.dispatchEvent(new CustomEvent(JUMP_EVENT, { detail: cur.id }));
    setIdx(i + 1);
  }

  async function unpin() {
    setPins((list) => list.filter((p) => p.id !== cur.id));
    await supabase.rpc("toggle_pin", { p_id: cur.id });
  }

  return (
    <div className="group flex shrink-0 items-center gap-2 border-b border-tm-line bg-tm-surface/70 px-3 text-sm md:px-5">
      <button onClick={jump} title="Go to pinned message" className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left">
        <Icon name="pin" size={15} className="text-zinc-500" />
        <span className="shrink-0 font-semibold text-zinc-700">{pins.length > 1 ? `Pinned ${i + 1} of ${pins.length}` : "Pinned"}</span>
        <span className="min-w-0 truncate text-zinc-600">
          <span className="font-medium">{cur.bot_name ?? displayName(profiles[cur.user_id])}:</span> {withMentionNames(plainText(cur.body), profiles) || "Attachment"}
        </span>
      </button>
      <button onClick={unpin} title="Unpin this message" className="shrink-0 rounded-md p-1 text-zinc-400 opacity-0 transition group-hover:opacity-100 hover:bg-tm-card hover:text-zinc-700">
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

// Strip under the header while a call is running in this conversation: who's in it, and a way to join
function CallBanner({ channelId }: { channelId: string }) {
  const { me, profiles, huddle, huddles, setHuddle, meetings } = useChat();
  const now = useNow(15_000);
  // A meeting happening now in this conversation names the call (its own banner steps aside while the call runs)
  const meeting = meetings.find((m) => m.channel_id === channelId && !m.cancelled_at && meetingLive(m, now));
  const huddlers = (huddles[channelId] ?? []).filter((id) => profiles[id]);
  if (!huddlers.length) return null;
  const inHuddle = huddle === channelId;
  // Your account can be in the call from another tab or device
  // You last and in lower case: "QA Tester Two and you are in", not "… and You are in"
  const ordered = [...huddlers.filter((id) => id !== me.id), ...huddlers.filter((id) => id === me.id)];
  const names = ordered.map((id) => (id === me.id ? "you" : displayName(profiles[id])));
  const who = names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  return (
    <div className="tm-fade flex shrink-0 items-center gap-2.5 border-b border-tm-line bg-tm-green-light px-3 py-2 text-sm md:px-5">
      <span className="relative flex h-2.5 w-2.5 shrink-0">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-tm-green opacity-60" />
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-tm-green" />
      </span>
      <span className="flex shrink-0 -space-x-1.5" title={names.join(", ")}>
        {huddlers.slice(0, 5).map((id) => (
          <span key={id} className="rounded-[30%] ring-2 ring-tm-green-light">
            <Avatar profile={profiles[id]} size={22} />
          </span>
        ))}
        {huddlers.length > 5 && (
          <span className="flex h-[22px] min-w-[22px] items-center justify-center rounded-[30%] bg-tm-card px-1 text-[11px] font-semibold text-zinc-600 ring-2 ring-tm-green-light">
            +{huddlers.length - 5}
          </span>
        )}
      </span>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-semibold">{meeting ? meeting.title : `${CALL} in progress`}</span>
        <span className="text-zinc-600"> · {inHuddle ? "you're in" : huddlers.length === 1 && huddlers[0] === me.id ? "you're in on another tab or device" : `${who} ${huddlers.length === 1 ? "is" : "are"} in`}</span>
      </span>
      {!inHuddle && (
        <button onClick={() => setHuddle(channelId)} className="flex shrink-0 items-center gap-1.5 rounded-lg bg-tm-green px-3 py-1 text-xs font-semibold text-white transition hover:brightness-95">
          <Icon name="phone" size={14} />
          Join
        </button>
      )}
    </div>
  );
}

// Split button: the phone starts, joins or leaves the call, the camera does it with video on; the arrow opens a menu that also offers scheduling
function MeetButton({ channelId, onSchedule }: { channelId: string; onSchedule?: () => void }) {
  const { profiles, huddle, huddles, setHuddle } = useChat();
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const inHuddle = huddle === channelId;
  const huddlers = huddles[channelId] ?? [];

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMenu(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [menu]);

  // Green while a call is running here and you're not in it yet, so it reads as "join"
  const tone = inHuddle
    ? "border-tm-ink bg-tm-ink text-tm-card"
    : huddlers.length
      ? "border-tm-green bg-tm-green font-semibold text-white"
      : "border-tm-line text-zinc-500";
  const hover = inHuddle ? "hover:bg-zinc-700" : huddlers.length ? "hover:brightness-95" : "hover:bg-zinc-100";
  const pick = (fn: () => void) => () => {
    setMenu(false);
    fn();
  };

  return (
    <div ref={ref} className="relative ml-auto shrink-0">
      <div className={`flex items-stretch overflow-hidden rounded-xl border text-sm transition ${tone}`}>
        <button
          onClick={() => setHuddle(inHuddle ? null : channelId)}
          className={`flex items-center gap-1.5 px-2 py-1.5 transition @2xl:px-2.5 md:py-1 ${hover}`}
          title={inHuddle ? `Leave ${call}` : huddlers.length ? `Join ${huddlers.map((id) => displayName(profiles[id])).join(", ")}` : "Start a voice call"}
          aria-label={inHuddle ? `Leave ${call}` : huddlers.length ? `Join ${call}` : "Start a voice call"}
        >
          {!inHuddle && huddlers.length > 0 && (
            <span className="flex -space-x-1.5">
              {huddlers.slice(0, 3).map((id, i) => (
                <span key={id} className={`rounded-[30%] ring-2 ring-tm-green ${i > 0 ? "@max-lg:hidden" : ""}`}>
                  <Avatar profile={profiles[id]} size={18} />
                </span>
              ))}
            </span>
          )}
          <Icon name="phone" size={16} />
          {(inHuddle || huddlers.length > 0) && <span className="hidden @2xl:inline">{inHuddle ? `In ${call}` : `Join ${call}`}</span>}
        </button>
        {!inHuddle && (
          <button
            onClick={() => setHuddle(channelId, true)}
            className={`flex items-center border-l px-2 py-1.5 transition @2xl:px-2.5 md:py-1 ${huddlers.length ? "border-white/20" : "border-inherit"} ${hover}`}
            title={huddlers.length ? "Join with video" : "Start a video call"}
            aria-label={huddlers.length ? "Join with video" : "Start a video call"}
          >
            <Icon name="video" size={16} />
          </button>
        )}
        {onSchedule && (
          <button
            onClick={() => setMenu(!menu)}
            className={`border-l px-1.5 transition ${inHuddle || huddlers.length ? "border-white/20" : "border-inherit"} ${hover}`}
            aria-label="More meeting options"
            title="More meeting options"
          >
            <Icon name="chevronDown" size={14} />
          </button>
        )}
      </div>
      {menu && onSchedule && (
        <div className="tm-pop tm-float absolute top-10 right-0 z-40 w-56 max-w-[calc(100vw-1rem)] rounded-2xl bg-tm-card p-1.5 text-sm text-zinc-700">
          <button onClick={pick(() => setHuddle(inHuddle ? null : channelId))} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-tm-blue-light hover:text-tm-blue-dark">
            <Icon name="phone" size={16} />
            {inHuddle ? `Leave ${call}` : huddlers.length ? `Join ${call}` : "Start a voice call"}
          </button>
          {!inHuddle && (
            <button onClick={pick(() => setHuddle(channelId, true))} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-tm-blue-light hover:text-tm-blue-dark">
              <Icon name="video" size={16} />
              {huddlers.length ? "Join with video" : "Start a video call"}
            </button>
          )}
          <button onClick={pick(onSchedule)} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-tm-blue-light hover:text-tm-blue-dark">
            <Icon name="calendar" size={16} />
            Schedule a meeting
          </button>
        </div>
      )}
    </div>
  );
}
