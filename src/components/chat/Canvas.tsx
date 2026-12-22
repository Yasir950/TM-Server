"use client";

import { useEffect, useRef, useState } from "react";
import { supabase, displayName } from "@/lib/supabase";
import { fullDate, renderBody, timeOrDay } from "@/lib/format";
import { Icon } from "../icons";
import { mentionUsers } from "../ui";
import { useChat } from "./store";

type Row = { channel_id: string; body: string; updated_by: string | null; updated_at: string };
// "- [ ] task" or "* [x] task"; headings "# " to "### "; "- " / "* " bullets; "1. " numbered items
const TASK = /^(\s*)[-*] \[( |x)\] ?(.*)$/i;
const HEADING = /^\s*(#{1,3})\s+(.*)$/;
const BULLET = /^(\s*)[-*•] (.*)$/;
const NUMBERED = /^(\s*)(\d+)[.)] (.*)$/;
// A line opening or closing a fenced code block ("```" or "```js"); "```code```" on one line is inline formatting
const FENCE = /^\s*```/;
const ONE_LINE_CODE = /^\s*```.+```\s*$/;
// Text pasted from Windows or other apps can carry \r\n, bare \r, or the Unicode line/paragraph separators
// (U+2028/U+2029, U+0085) that some editors and phone keyboards insert. Those aren't "\n", and JS "." won't match
// them, so a whole canvas rendered as one raw line with no heading or checkboxes. Every break becomes "\n".
const normalize = (body: string) => body.replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n");
const linesOf = (body: string) => normalize(body).split("\n");

// What read mode shows: single lines (by index, which checklist ticks refer to), and fenced code blocks taken as a
// whole. Rendered line by line, a block's ``` lines became two empty code boxes with the code between them as
// prose; now everything up to the closing ``` (or the end) is one code block, and nothing in it is a checklist.
type Block = { kind: "line"; i: number } | { kind: "code"; i: number; code: string[] };
function blocksOf(lines: string[]) {
  const out: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!FENCE.test(lines[i]) || ONE_LINE_CODE.test(lines[i])) {
      out.push({ kind: "line", i });
      continue;
    }
    const start = i;
    const code: string[] = [];
    while (++i < lines.length && !FENCE.test(lines[i])) code.push(lines[i]);
    out.push({ kind: "code", i: start, code });
  }
  return out;
}

const MAX_BODY = 100_000;
// Realtime and REST format timestamps differently, so versions are compared as times
const newer = (a: Row, b: Row) => (Date.parse(a.updated_at) || 0) > (Date.parse(b.updated_at) || 0);
type SaveResult = { saved: Row } | "conflict" | "failed";

// A shared markdown doc per channel. Lines like "- [ ] task" render as a checklist anyone can tick.
// ChannelView places it between the header and the composer: beside the messages, or over them in a narrow pane.
// Every write is conditional on the version it was based on (updated_at), so it never silently replaces an edit
// someone else saved in the meantime; a draft is only left once it is saved, and nothing is written when it didn't change.
export default function Canvas({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const { me, profiles, channels } = useChat();
  const [row, setRow] = useState<Row | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);
  // The saved version the draft started from: what "changed" is measured against and what a save must still match
  const [base, setBase] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // After a conflict autosave stops; Done then saves over the newer version on purpose
  const [conflict, setConflict] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inFlight = useRef(false);
  const live = useRef({ draft, base, conflict });
  useEffect(() => {
    live.current = { draft, base, conflict };
  }, [draft, base, conflict]);
  // The newest saved version known here, updated as soon as a write returns (state lags a render behind), and
  // checklist ticks waiting to be saved (line → checked). Ticks are saved one after another, each on top of the
  // version the previous one produced, so a quick second tick can't replace or conflict with the first.
  const latest = useRef<Row | null>(null);
  const [ticks, setTicks] = useState<Record<number, boolean>>({});
  const tickQueue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (row && (!latest.current || !newer(latest.current, row))) latest.current = row;
  }, [row]);

  useEffect(() => {
    let active = true;
    supabase
      .from("canvases")
      .select("*")
      .eq("channel_id", channelId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        if (error) return setStatus("error");
        setRow(data ?? { channel_id: channelId, body: "", updated_by: null, updated_at: "" });
        setStatus("ready");
      });
    const ch = supabase
      .channel(`canvas:${channelId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "canvases", filter: `channel_id=eq.${channelId}` }, ({ new: r }) => {
        const next = r as Row;
        if (!next?.channel_id) return;
        setRow((cur) => (cur && newer(cur, next) ? cur : next));
        // Someone else's save while this person is editing without changes: follow it
        const { draft, base } = live.current;
        if (draft !== null && base && draft === normalize(base.body) && newer(next, base)) {
          setBase(next);
          setDraft(normalize(next.body));
        }
      })
      .subscribe();
    return () => {
      active = false;
      supabase.removeChannel(ch);
    };
  }, [channelId, attempt]);

  // Writes body over `from` (the version it was based on). A canvas that doesn't exist yet is inserted.
  const write = async (raw: string, from: Row): Promise<SaveResult> => {
    const body = normalize(raw);
    if (body.length > MAX_BODY) {
      setError(`The canvas is too long to save (${body.length.toLocaleString()} of ${MAX_BODY.toLocaleString()} characters). Shorten it, then try again.`);
      return "failed";
    }
    // The database stamps updated_at / updated_by itself (canvases_stamp trigger); these are only a fallback
    const values = { channel_id: channelId, body, updated_at: new Date().toISOString(), updated_by: me.id };
    const { data, error } = from.updated_at
      ? await supabase.from("canvases").update(values).eq("channel_id", channelId).eq("updated_at", from.updated_at).select().maybeSingle()
      : await supabase.from("canvases").insert(values).select().maybeSingle();
    if (data) {
      setError("");
      latest.current = data as Row;
      setRow(data as Row);
      return { saved: data as Row };
    }
    // No row matched (someone saved first) or the insert collided with one created meanwhile
    if (!error || error.code === "23505") {
      const { data: fresh } = await supabase.from("canvases").select("*").eq("channel_id", channelId).maybeSingle();
      if (fresh) {
        latest.current = fresh as Row;
        setRow(fresh as Row);
      }
      setError("Someone else changed this canvas while you were editing. Your text is kept here; click Done to save it over their version.");
      return "conflict";
    }
    setError(`Couldn't save the canvas: ${/failed to fetch|network|load failed/i.test(error.message) ? "check your connection" : error.message}. Your text is kept; click Done to try again.`);
    return "failed";
  };

  // Saves the draft; on success the draft's base moves to the saved version
  const saveDraft = async (body: string, force = false): Promise<boolean> => {
    const from = force ? row : live.current.base;
    if (!from) return false;
    setSaving(true);
    inFlight.current = true;
    const r = await write(body, from).finally(() => (inFlight.current = false));
    setSaving(false);
    if (r === "conflict") setConflict(true);
    if (typeof r === "string") return false;
    setConflict(false);
    setBase(r.saved);
    live.current.base = r.saved;
    return true;
  };

  const edit = (body: string) => {
    setDraft(body);
    clearTimeout(saveTimer.current);
    if (live.current.conflict) return;
    const later = () => {
      // One save at a time: the next one must be based on the version the last one produced
      if (inFlight.current) return void (saveTimer.current = setTimeout(later, 300));
      const { base, draft } = live.current;
      if (base && draft !== null && !live.current.conflict && normalize(draft) !== normalize(base.body)) saveDraft(draft);
    };
    saveTimer.current = setTimeout(later, 800);
  };

  const startEditing = () => {
    if (status !== "ready" || !row) return;
    setBase(row);
    setDraft(normalize(row.body));
    setError("");
    setConflict(false);
  };

  const finishEditing = async () => {
    if (draft === null) return;
    clearTimeout(saveTimer.current);
    // Nothing changed: leave without writing, so nobody else's edit is replaced
    if (base && normalize(draft) === normalize(base.body) && !conflict) {
      setDraft(null);
      setBase(null);
      // An earlier failed save's error belongs to the draft that's now gone
      setError("");
      return;
    }
    if (await saveDraft(draft, conflict)) {
      setDraft(null);
      setBase(null);
      setError("");
    }
  };

  // Closing the panel with unsaved changes still saves them
  useEffect(
    () => () => {
      clearTimeout(saveTimer.current);
      const { draft, base, conflict } = live.current;
      if (draft !== null && base && !conflict && normalize(draft) !== normalize(base.body)) void write(draft, base);
    },
    // write only reads stable values (channelId, me.id) and refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Opening the panel moves focus into it, so the keyboard (and Esc) work there at once; closing hands focus back
  // to whatever had it before, usually the Canvas button
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = panel.current;
    el?.focus({ preventScroll: true });
    return () => {
      // Only when focus went with the panel (it was inside); focus that moved elsewhere meanwhile stays there
      const lost = !document.activeElement || document.activeElement === document.body || !!el?.contains(document.activeElement);
      if (lost && opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, []);
  // Esc while editing is Done (saves, like the button); Esc while reading closes the panel
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    if (draft === null) return onClose();
    if (saving) return;
    // The editor goes away once saved: keep focus in the panel rather than dropping it to the page
    void finishEditing().then(() => {
      if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
    });
  };

  const toggle = (i: number, checked: boolean) => {
    if (!row || status !== "ready") return;
    const text = TASK.exec(linesOf(row.body)[i])?.[3];
    if (text === undefined) return;
    setTicks((t) => ({ ...t, [i]: checked }));
    const run = async () => {
      // Sets the box (rather than flipping it) on the newest version, retrying once if someone saved in between,
      // as long as that line is still the same checklist item
      let lost = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const from = latest.current;
        if (!from) break;
        const lines = linesOf(from.body);
        const t = TASK.exec(lines[i] ?? "");
        lost = !t || t[3] !== text;
        if (lost || (t![2].toLowerCase() === "x") === checked) break;
        // Only the box changes: the line keeps its own bullet ("*" stays "*") and spacing
        lines[i] = lines[i].replace(/\[( |x)\]/i, `[${checked ? "x" : " "}]`);
        lost = (await write(lines.join("\n"), from)) === "conflict";
        if (!lost) break;
      }
      if (lost) setError("Someone else changed this canvas just now. Here is their version; tick the box again if it's still needed.");
      // A newer tick of the same box is still queued: it keeps showing until that one is saved
      setTicks((t) => {
        if (t[i] !== checked) return t;
        const rest = { ...t };
        delete rest[i];
        return rest;
      });
    };
    tickQueue.current = tickQueue.current.then(run, run);
  };

  const users = mentionUsers(profiles);
  const chans = new Set(Object.values(channels).map((c) => (c.name ?? "").toLowerCase()));
  const lines = row && status === "ready" ? linesOf(row.body) : [];
  const blocks = blocksOf(lines);
  // Checklist items outside code blocks; done is read from the box itself, not from "[x]" anywhere in the text
  const tasks = blocks.flatMap((b) => {
    const t = b.kind === "line" ? TASK.exec(lines[b.i]) : null;
    return t ? [t[2].toLowerCase() === "x"] : [];
  });
  const done = tasks.filter(Boolean).length;
  // While editing, the footer says where the text stands: typed but not yet saved, being saved, or saved
  // (a conflict or failed save shows its error there instead)
  const dirty = draft !== null && !!base && normalize(draft) !== normalize(base.body);
  const saveState = draft === null ? "" : saving ? "Saving…" : dirty ? "Unsaved changes" : "All changes saved";

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Canvas"
      onKeyDown={onKeyDown}
      className="tm-fade absolute inset-0 z-20 flex flex-col border-l border-tm-line bg-tm-card shadow-2xl focus:outline-none @3xl:static @3xl:w-[26rem] @3xl:shrink-0 @3xl:shadow-none"
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-tm-line px-4">
        <span className="font-semibold">Canvas</span>
        {tasks.length > 0 && (
          <span className="rounded-full bg-tm-surface px-2 py-0.5 text-xs text-zinc-500">
            {done}/{tasks.length} done
          </span>
        )}
        <button
          onClick={() => (draft === null ? startEditing() : finishEditing())}
          disabled={(draft === null && status !== "ready") || saving}
          className="ml-auto rounded-lg px-2 py-1 text-sm text-tm-blue hover:bg-tm-surface disabled:opacity-40"
        >
          {draft === null ? "Edit" : saving ? "Saving…" : "Done"}
        </button>
        <button onClick={onClose} className="rounded-lg p-1 text-zinc-400 hover:bg-tm-surface" title="Close">
          <Icon name="x" size={16} />
        </button>
      </header>
      {draft !== null ? (
        <textarea
          autoFocus
          className="flex-1 resize-none p-4 font-mono text-sm outline-none"
          placeholder={"# Project notes\n\n- [ ] A task\n- [x] A finished task"}
          value={draft}
          onChange={(e) => edit(e.target.value)}
        />
      ) : (
        // Long URLs and unbroken words wrap anywhere rather than widening the panel past its edge
        <div className="tm-rich flex-1 space-y-1 overflow-y-auto p-4 text-[15px] [overflow-wrap:anywhere]">
          {status === "loading" && <p className="text-sm text-zinc-400">Loading canvas…</p>}
          {status === "error" && (
            <p className="text-sm text-red-600">
              Couldn&apos;t load the canvas.{" "}
              <button className="font-semibold text-tm-blue hover:underline" onClick={() => (setStatus("loading"), setAttempt((n) => n + 1))}>
                Try again
              </button>
            </p>
          )}
          {status === "ready" && !row?.body.trim() && <p className="text-sm text-zinc-400">Empty canvas. Click Edit to add notes, links and checklists for this channel.</p>}
          {blocks.map((block) => {
            const i = block.i;
            if (block.kind === "code")
              return <div key={i} dangerouslySetInnerHTML={{ __html: renderBody(`\`\`\`\n${block.code.join("\n")}\n\`\`\``, users, chans) }} />;
            const l = lines[i];
            const t = TASK.exec(l);
            if (t)
              return (
                <label key={i} className="flex cursor-pointer items-start gap-2" style={{ paddingLeft: t[1].length * 8 }}>
                  <input type="checkbox" className="mt-1.5" checked={ticks[i] ?? t[2].toLowerCase() === "x"} onChange={(e) => toggle(i, e.target.checked)} />
                  <span className={(ticks[i] ?? !!t[2].trim()) ? "text-zinc-400 line-through" : ""} dangerouslySetInnerHTML={{ __html: renderBody(t[3], users, chans) }} />
                </label>
              );
            const h = HEADING.exec(l);
            if (h) return <div key={i} className={`mt-2 font-bold ${["text-xl", "text-lg", "text-base"][h[1].length - 1]}`} dangerouslySetInnerHTML={{ __html: renderBody(h[2], users, chans) }} />;
            const b = BULLET.exec(l) ?? NUMBERED.exec(l);
            if (b) {
              const n = b.length === 4 ? `${b[2]}.` : "•";
              return (
                <div key={i} className="flex gap-2" style={{ paddingLeft: b[1].length * 8 }}>
                  <span className="shrink-0 text-zinc-400">{n}</span>
                  <span dangerouslySetInnerHTML={{ __html: renderBody(b[b.length - 1], users, chans) }} />
                </div>
              );
            }
            return l.trim() ? <div key={i} dangerouslySetInnerHTML={{ __html: renderBody(l, users, chans) }} /> : <div key={i} className="h-2" />;
          })}
        </div>
      )}
      <footer aria-live="polite" className="border-t border-tm-line px-4 py-2 text-xs text-zinc-400">
        {error ? (
          <span className="text-red-600">{error}</span>
        ) : saveState ? (
          <span>{saveState}</span>
        ) : row?.updated_by ? (
          // With the day once it isn't today ("Yesterday at 3:04 PM"), and the full date on hover
          <span title={fullDate(row.updated_at)}>
            Last edited by {displayName(profiles[row.updated_by])} · {timeOrDay(row.updated_at)}
          </span>
        ) : (
          "Markdown · “- [ ] ” makes a checklist item"
        )}
      </footer>
    </aside>
  );
}
