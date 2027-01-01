"use client";

import { useEffect, useState } from "react";
import { supabase, displayName, friendlyError, withMentionNames, type Message } from "@/lib/supabase";
import { dayLabel, plainText, timeOf } from "@/lib/format";
import { findMessages } from "@/lib/search";
import { Avatar, showAlert } from "../ui";
import { ChannelIcon, Icon } from "../icons";
import { useChat } from "./store";

type Option = { key: string; group: string; content: React.ReactNode; go: () => void };

// The top bar's search field. While typing, a list under it previews matching conversations, people and the newest
// messages; Enter still opens the full results unless another row was picked with the arrow keys.
export default function SearchBox({ modKey }: { modKey: string }) {
  const { me, query, setView, setActive, setThread, reload, channels, memberships, superAdmin, profiles, blocked, channelTitle } = useChat();
  const [draft, setDraft] = useState({ query, text: query });
  const q = draft.query === query ? draft.text : query;
  const text = q.trim();
  const [open, setOpen] = useState(false);
  // By key, not position: rows arriving or leaving never move the choice to something else
  const [picked, setPicked] = useState("all");
  const [found, setFound] = useState<{ text: string; messages: Message[]; failed: boolean } | null>(null);

  const searching = open && text.length > 1;
  useEffect(() => {
    if (!searching) return;
    let live = true;
    const timer = setTimeout(async () => {
      const { data, error } = await findMessages(text, { me, profiles, superAdmin, limit: 5 });
      if (live) setFound({ text, messages: data, failed: !!error });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [searching, text, me, profiles, superAdmin]);

  // "@name" looks for people, "#name" for channels, plain words for both; modifiers (from:, has:, …) only for messages
  const term = text.replace(/^[@#]/, "").toLowerCase();
  const named = !!term && !text.includes(":");
  const conversations =
    open && named && !text.startsWith("@")
      ? Object.values(channels)
          .filter((c) => (memberships[c.id] || superAdmin) && !c.archived && (c.kind !== "dm" || !text.startsWith("#")) && channelTitle(c).toLowerCase().includes(term))
          .slice(0, 4)
      : [];
  const people =
    open && named && !text.startsWith("#")
      ? Object.values(profiles)
          .filter((p) => p.id !== me.id && `${displayName(p)} ${p.username}`.toLowerCase().includes(term))
          .slice(0, 4)
      : [];
  const messages = text.length > 1 ? (found?.messages ?? []) : [];

  const options: Option[] = [
    {
      key: "all",
      group: "",
      content: (
        <>
          <Icon name="search" size={16} className="shrink-0 text-zinc-400" />
          <span className="min-w-0 flex-1 truncate">
            Search messages for <b className="font-semibold">“{text}”</b>
          </span>
        </>
      ),
      go: () => setView("search", text),
    },
    ...conversations.map((c) => ({
      key: c.id,
      group: "Channels and DMs",
      content: (
        <>
          <ChannelIcon kind={c.kind} size={16} className="shrink-0 text-zinc-400" />
          <span className="min-w-0 flex-1 truncate">{channelTitle(c)}</span>
        </>
      ),
      go: () => setActive(c.id),
    })),
    ...people.map((p) => ({
      key: p.id,
      group: "People",
      content: (
        <>
          <Avatar profile={p} size={20} />
          <span className="min-w-0 truncate">{displayName(p)}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-zinc-400">@{p.username}</span>
        </>
      ),
      go: async () => {
        const { data, error } = await supabase.rpc("get_or_create_dm", { p_user_ids: [p.id] });
        if (error) return showAlert(friendlyError(error));
        await reload();
        setActive(data);
      },
    })),
    ...messages.map((m) => {
      const ch = channels[m.channel_id];
      const name = ch ? (ch.kind === "dm" ? channelTitle(ch) : `#${ch.name}`) : `#${(m as Message & { channels?: { name: string | null } }).channels?.name ?? "channel"}`;
      return {
        key: m.id,
        group: "Messages",
        content: (
          <>
            <Avatar profile={profiles[m.user_id]} size={28} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className="max-w-[50%] shrink-0 truncate font-semibold">{m.bot_name ?? displayName(profiles[m.user_id])}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-zinc-400">{name}</span>
                <span className="shrink-0 text-xs text-zinc-400">{dayLabel(m.created_at) === "Today" ? timeOf(m.created_at) : dayLabel(m.created_at)}</span>
              </span>
              <span className="block truncate text-zinc-600">
                {blocked.has(m.user_id) && !m.bot_name ? <i>Message from someone you blocked</i> : withMentionNames(plainText(m.body), profiles) || "Attachment"}
              </span>
            </span>
          </>
        ),
        go: () => {
          setActive(m.channel_id, m.parent_id && !m.also_in_channel ? null : m.id);
          if (m.parent_id) setThread({ id: m.parent_id, channelId: m.channel_id });
        },
      };
    }),
  ];
  const at = Math.max(0, options.findIndex((o) => o.key === picked));
  const shown = open && !!text;
  const waiting = text.length > 1 && found?.text !== text;

  const choose = (o: Option) => {
    setOpen(false);
    o.go();
  };
  const move = (by: number) => {
    const next = options[(at + by + options.length) % options.length];
    setPicked(next.key);
    document.getElementById(`search-option-${next.key}`)?.scrollIntoView({ block: "nearest" });
  };

  return (
    // The input drops its own outline (it would sit inside the pill), so the pill carries the keyboard focus ring:
    // cyan, which shows against the navy bar where the usual focus blue barely did
    <form
      className="mx-auto flex min-w-0 w-full max-w-xl items-center gap-2 rounded-lg border border-tm-rail-tint/15 bg-tm-rail-tint/10 px-2.5 py-1 text-tm-on-rail transition focus-within:bg-tm-card focus-within:text-zinc-900 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-tm-rail-accent md:relative"
      onSubmit={(e) => {
        e.preventDefault();
        if (text) choose(shown ? options[at] : options[0]);
      }}
    >
      <Icon name="search" size={16} className="opacity-60" />
      <input
        value={q}
        onChange={(e) => {
          setDraft({ query, text: e.target.value });
          setPicked("all");
          setOpen(true);
        }}
        onFocus={() => {
          setPicked("all");
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (!shown || e.nativeEvent.isComposing || e.altKey) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            move(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Escape") {
            // Only closes the list: Esc elsewhere marks the conversation read
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
        id="message-search"
        role="combobox"
        aria-expanded={shown}
        aria-controls="search-previews"
        aria-autocomplete="list"
        aria-activedescendant={shown ? `search-option-${options[at].key}` : undefined}
        autoComplete="off"
        placeholder="Search messages  ·  from:@name  in:#channel  has:link"
        aria-label="Search messages"
        aria-keyshortcuts="Control+G Meta+G"
        className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-current placeholder:opacity-80"
      />
      {/* The chip names this box's own shortcut. It used to say "Ctrl K" and open the conversation switcher, which
          isn't search; the switcher keeps Ctrl/Cmd+K and its own button */}
      <kbd aria-hidden className="hidden rounded-md border md:block border-current/20 px-1.5 py-0.5 font-mono text-[11px] opacity-60">
        {modKey} G
      </kbd>
      {shown && (
        // Under the field on desktop; phones have a narrow field, so there it spans the whole top bar.
        // Pressing the mouse here keeps the focus in the field, whose blur would close the list before the click.
        <div onMouseDown={(e) => e.preventDefault()} className="tm-pop tm-float absolute inset-x-2 top-full z-50 mt-2 max-h-[70vh] overflow-y-auto rounded-xl border border-tm-line bg-tm-card p-2 text-sm text-zinc-900 md:inset-x-0">
          <div id="search-previews" role="listbox" aria-label="Search previews">
            {options.map((o, i) => (
              <div key={o.key} role="presentation">
                {o.group && o.group !== options[i - 1]?.group && (
                  <div role="presentation" className="px-3 pt-3 pb-1 text-xs font-semibold text-zinc-500">
                    {o.group}
                  </div>
                )}
                <div
                  id={`search-option-${o.key}`}
                  role="option"
                  aria-selected={i === at}
                  onMouseMove={() => setPicked(o.key)}
                  onClick={() => choose(o)}
                  className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ${i === at ? "bg-tm-blue-light" : ""} ${o.group === "Messages" && waiting ? "opacity-60" : ""}`}
                >
                  {o.content}
                </div>
              </div>
            ))}
          </div>
          <div role="status" className="px-3 text-xs text-zinc-500">
            {waiting ? (
              !messages.length && <p className="py-2">Searching…</p>
            ) : found?.failed && text.length > 1 ? (
              <p className="py-2">Couldn&apos;t load message previews. Press Enter to search.</p>
            ) : (
              text.length > 1 && !messages.length && <p className="py-2">No messages matched in your channels and DMs.</p>
            )}
          </div>
        </div>
      )}
    </form>
  );
}
