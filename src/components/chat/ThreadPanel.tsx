"use client";

import { useEffect } from "react";
import { useChat } from "./store";
import { useMessages, toggleReaction } from "./useMessages";
import { MessageList } from "./ChannelView";
import { editLastMessage } from "./MessageItem";
import Composer from "./Composer";
import { MobileBack } from "./Views";
import { SummarizeButton } from "./Summarize";
import { TypingLine, useTyping } from "./typing";

export default function ThreadPanel({ messageId, channelId }: { messageId: string; channelId: string }) {
  const { me, channels, memberships, profiles, setThread, channelTitle, markThreadRead } = useChat();
  const { messages, reactions, setReactions, upsert, loading } = useMessages(channelId, messageId);
  // Who is replying in this thread: the conversation's typing room, scoped to this thread (typing.tsx)
  const [typing, sendTyping] = useTyping(channelId, messageId, me.id);
  const parent = messages[0];
  const channel = channels[channelId];

  // Mark the thread read while it's visible
  useEffect(() => {
    if (document.visibilityState === "visible") markThreadRead(messageId);
    const onVis = () => document.visibilityState === "visible" && markThreadRead(messageId);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [messageId, messages.length, markThreadRead]);

  return (
    <aside className="tm-slide-in flex min-w-0 flex-1 flex-col overflow-hidden bg-tm-card max-md:pb-[env(safe-area-inset-bottom)] md:border-l md:border-tm-line lg:w-[400px] lg:flex-none lg:shrink-0">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-tm-line px-2 md:px-5">
        <MobileBack onClick={() => setThread(null)} />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Thread</div>
          <div className="truncate text-xs text-zinc-400">{channel?.kind === "dm" ? channelTitle(channel) : channel ? `#${channel.name}` : ""}</div>
        </div>
        <SummarizeButton channelId={channelId} threadId={messageId} compact />
        <button onClick={() => setThread(null)} className="hidden rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 md:block" aria-label="Close thread">
          ✕
        </button>
      </header>
      <MessageList messages={messages} reactions={reactions} loading={loading} inThread onReact={(m, e) => toggleReaction(m, e, me.id, reactions, setReactions)} />
      <TypingLine typing={typing} messages={messages} profiles={profiles} className="px-5" />
      {parent?.deleted_at && (
        <p className="border-t border-tm-line px-5 py-3 text-sm text-zinc-500">The original message was deleted, so this thread is closed to new replies.</p>
      )}
      {parent && !parent.deleted_at && memberships[channelId] && (
        <Composer
          channelId={channelId}
          parentId={messageId}
          placeholder="Reply…"
          onSent={upsert}
          onTyping={sendTyping}
          onEditLast={() => editLastMessage(messages, me.id, true)}
          alsoSendLabel={channel?.kind === "dm" ? "Also send as direct message" : `Also send to #${channel?.name}`}
        />
      )}
    </aside>
  );
}
