"use client";

import { Fragment, useCallback, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Modal, btnGhost } from "../ui";
import { Icon } from "../icons";

// AI summary of a conversation, or of one thread when threadId is given. Errors come back as readable text.
export async function fetchSummary(channelId: string, threadId?: string): Promise<{ summary?: string; error?: string }> {
  const { data: s } = await supabase.auth.getSession();
  const res = await fetch("/api/ai/summarize", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}` },
    body: JSON.stringify({ channelId, threadId }),
  }).catch(() => null);
  if (!res) return { error: "Could not reach the server. Check your connection." };
  const out = await res.json().catch(() => ({}));
  return out.summary ? { summary: out.summary } : { error: out.error ?? "Summary failed" };
}

// **bold** inside a line
const inline = (text: string) =>
  text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith("**") && part.endsWith("**") ? <b key={i}>{part.slice(2, -2)}</b> : <Fragment key={i}>{part}</Fragment>));

// The model replies in light markdown: paragraphs and "-" / "*" bullets
function SummaryText({ text }: { text: string }) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return (
    <div className="space-y-2 text-sm leading-relaxed text-zinc-700">
      {lines.map((l, i) =>
        /^[-*•]\s+/.test(l) ? (
          <div key={i} className="flex gap-2 pl-1">
            <span className="text-zinc-400">•</span>
            <span>{inline(l.replace(/^[-*•]\s+/, ""))}</span>
          </div>
        ) : (
          <p key={i}>{inline(l.replace(/^#+\s*/, ""))}</p>
        ),
      )}
    </div>
  );
}

export function SummarizeButton({ channelId, threadId, compact }: { channelId: string; threadId?: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ loading: boolean; summary?: string; error?: string }>({ loading: false });

  const run = useCallback(async () => {
    setState({ loading: true });
    setState({ loading: false, ...(await fetchSummary(channelId, threadId)) });
  }, [channelId, threadId]);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <button
        onClick={() => {
          setOpen(true);
          run();
        }}
        className={
          compact
            ? "shrink-0 rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700"
            : "shrink-0 rounded-xl border border-tm-line px-2 py-1.5 text-sm text-zinc-500 transition hover:bg-tm-surface @2xl:px-2.5 md:py-1"
        }
        title={threadId ? "Summarize this thread with AI" : "Summarize recent messages with AI"}
      >
        <span className="flex items-center gap-1.5">
          <Icon name="zap" size={16} />
          {/* Labelled only when the conversation pane (the @container main) has room */}
          {!compact && <span className="hidden @2xl:inline">Summarize</span>}
        </span>
      </button>
      {open && (
        <Modal title={threadId ? "Thread summary" : "Conversation summary"} onClose={close}>
          <div className="px-6 pb-6">
            {state.loading ? (
              <div className="space-y-2 py-2">
                <p className="text-sm text-zinc-500">Reading recent messages…</p>
                <div className="h-3 w-full animate-pulse rounded bg-zinc-100" />
                <div className="h-3 w-5/6 animate-pulse rounded bg-zinc-100" />
                <div className="h-3 w-4/6 animate-pulse rounded bg-zinc-100" />
              </div>
            ) : state.error ? (
              <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{state.error}</p>
            ) : (
              <SummaryText text={state.summary ?? ""} />
            )}
            <div className="mt-5 flex items-center justify-between gap-3">
              <span className="text-xs text-zinc-400">Only visible to you · from messages you can see</span>
              {!state.loading && (
                <button onClick={run} className={btnGhost}>
                  Regenerate
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
