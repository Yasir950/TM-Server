"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, friendlyError, withMentionNames } from "@/lib/supabase";
import { fullDate, plainText } from "@/lib/format";
import { resolveMentions } from "@/lib/mentions";
import { Modal, btn, btnGhost, input } from "../ui";
import { useChat } from "./store";

// A datetime-local value for an instant, in the user's own time zone
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function ScheduleModal({ channelId, body, onClose, onDone }: { channelId: string; body: string; onClose: () => void; onDone: (at: Date) => void }) {
  const { profiles, me } = useChat();
  const [at, setAt] = useState(() => local(new Date(Date.now() + 3600_000)));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const r = resolveMentions(body, Object.values(profiles));
    const { error } = await supabase
      .from("scheduled_messages")
      .insert({ channel_id: channelId, user_id: me.id, body: r.body, mentions: r.ids.filter((id) => id !== me.id), send_at: new Date(at).toISOString() });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    onDone(new Date(at));
  };
  return (
    <Modal title="Schedule message" onClose={onClose}>
      <div className="space-y-3">
        <p className="line-clamp-3 rounded-lg bg-tm-surface p-3 text-sm text-zinc-600">{plainText(body)}</p>
        <input type="datetime-local" aria-label="Send at" className={input} value={at} min={local(new Date())} onChange={(e) => setAt(e.target.value)} />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button className={btnGhost} onClick={onClose}>Cancel</button>
          <button className={btn} disabled={busy || !at} onClick={save}>Schedule</button>
        </div>
      </div>
    </Modal>
  );
}

type Row = { id: string; channel_id: string; body: string; send_at: string; error: string | null };

// In Reminders: what is waiting to be sent in this workspace, and what couldn't be
export function ScheduledList() {
  const { channels, channelTitle, profiles } = useChat();
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(() => void supabase.from("scheduled_messages").select("id, channel_id, body, send_at, error").order("send_at").then(({ data }) => setRows((data as Row[]) ?? [])), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);
  const shown = rows.filter((r) => channels[r.channel_id]);
  if (!shown.length) return null;
  const run = async (q: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await q;
    setError(error ? friendlyError(error) : "");
    load();
  };
  return (
    <section className="space-y-2 pb-3">
      <h2 className="text-sm font-semibold text-zinc-500">Scheduled messages</h2>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {shown.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-tm-line bg-tm-card p-4">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px]">{withMentionNames(plainText(r.body), profiles)}</div>
            <div className={`text-xs ${r.error ? "text-red-600" : "text-zinc-400"}`}>
              {channelTitle(channels[r.channel_id])} · {r.error ? `Not sent: ${r.error}` : fullDate(r.send_at)}
            </div>
          </div>
          <button className={btnGhost} onClick={() => run(supabase.from("scheduled_messages").update({ send_at: new Date(Date.now() + 60_000).toISOString() }).eq("id", r.id))}>
            {r.error ? "Try again" : "Send in a minute"}
          </button>
          <button className={btnGhost} onClick={() => run(supabase.from("scheduled_messages").delete().eq("id", r.id))}>Delete</button>
        </div>
      ))}
    </section>
  );
}
