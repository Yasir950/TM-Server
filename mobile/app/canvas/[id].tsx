import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput, MONO } from "@/components/Text";
import { Stack, useLocalSearchParams } from "expo-router";
import { supabase, displayName } from "@/lib/supabase";
import { useChat } from "@/lib/store";
import { onResync } from "@/lib/resync";
import { when } from "@/lib/tasks";
import Body from "@/components/Body";
import { useColors } from "@/components/ui";
import { Icon } from "@/components/Icon";

type Row = { channel_id: string; body: string; updated_by: string | null; updated_at: string };
const TASK = /^(\s*)[-*] \[( |x)\] ?(.*)$/i;
const HEADING = /^\s*(#{1,3})\s+(.*)$/;
// A line opening or closing a fenced code block ("```" or "```js"); "```code```" on one line is inline formatting
const FENCE = /^\s*```/;
const ONE_LINE_CODE = /^\s*```.+```\s*$/;
// Same as the web canvas: \r\n, bare \r and the Unicode line/paragraph separators (U+2028/U+2029, U+0085) all count
// as line breaks; otherwise a canvas typed or pasted with them shows as one raw line
const normalize = (body: string) => body.replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n");
const linesOf = (body: string) => normalize(body).split("\n");

// What read mode shows: single lines (by index, which checklist ticks refer to), and fenced code blocks taken as a
// whole. Rendered line by line, a block's ``` lines became empty code boxes with the code between them as prose; now
// everything up to the closing ``` (or the end) is one code block, and nothing in it is a checklist.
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

// Port of Canvas: a shared markdown doc per channel; "- [ ] task" lines are a checklist anyone can tick.
// Every write is conditional on the version it was based on (updated_at), so it never silently replaces an edit
// someone else saved in the meantime; a draft is only left once it is saved, and nothing is written when it didn't change.
export default function Canvas() {
  const C = useColors();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { me, profiles } = useChat();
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
  // checklist ticks waiting to be saved (line to checked). Ticks are saved one after another, each on top of the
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
      .eq("channel_id", id)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!active) return;
        // A failed load is not an empty canvas: editing that would replace the real content
        if (error) return setStatus("error");
        setRow((cur) => (cur && data && newer(cur, data as Row) ? cur : (data as Row | null) ?? cur ?? { channel_id: id, body: "", updated_by: null, updated_at: "" }));
        setStatus("ready");
      });
    const ch = supabase
      .channel(`canvas:${id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "canvases", filter: `channel_id=eq.${id}` }, ({ new: r }) => {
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
  }, [id, attempt]);
  // Back online or in the foreground: a canvas that failed to load tries again
  useEffect(() => onResync(() => status === "error" && (setStatus("loading"), setAttempt((n) => n + 1))), [status]);

  // Writes body over `from` (the version it was based on). A canvas that doesn't exist yet is inserted.
  const write = async (raw: string, from: Row): Promise<SaveResult> => {
    const body = normalize(raw);
    if (body.length > MAX_BODY) {
      setError(`The canvas is too long to save (${body.length.toLocaleString()} of ${MAX_BODY.toLocaleString()} characters). Shorten it, then try again.`);
      return "failed";
    }
    // The database stamps updated_at / updated_by itself (canvases_stamp trigger); these are only a fallback
    const values = { channel_id: id, body, updated_at: new Date().toISOString(), updated_by: me.id };
    const { data, error } = from.updated_at
      ? await supabase.from("canvases").update(values).eq("channel_id", id).eq("updated_at", from.updated_at).select().maybeSingle()
      : await supabase.from("canvases").insert(values).select().maybeSingle();
    if (data) {
      setError("");
      latest.current = data as Row;
      setRow(data as Row);
      return { saved: data as Row };
    }
    // No row matched (someone saved first) or the insert collided with one created meanwhile
    if (!error || error.code === "23505") {
      const { data: fresh } = await supabase.from("canvases").select("*").eq("channel_id", id).maybeSingle();
      if (fresh) {
        latest.current = fresh as Row;
        setRow(fresh as Row);
      }
      setError("Someone else changed this canvas while you were editing. Your text is kept here; tap Done to save it over their version.");
      return "conflict";
    }
    setError(`Couldn't save the canvas: ${/failed to fetch|network|load failed/i.test(error.message) ? "check your connection" : error.message}. Your text is kept; tap Done to try again.`);
    return "failed";
  };

  // Saves the draft; on success the draft's base moves to the saved version
  const saveDraft = async (body: string, force = false): Promise<boolean> => {
    const from = force ? latest.current ?? row : live.current.base;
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
    live.current.draft = body;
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
    if (draft === null || saving) return;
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

  // Leaving the screen with unsaved changes still saves them
  useEffect(
    () => () => {
      clearTimeout(saveTimer.current);
      const { draft, base, conflict } = live.current;
      if (draft !== null && base && !conflict && normalize(draft) !== normalize(base.body)) void write(draft, base);
    },
    // write only reads stable values (id, me.id) and refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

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
        const r = await write(lines.join("\n"), from);
        lost = r === "conflict";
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
  const canEdit = draft !== null || status === "ready";

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <Stack.Screen
        options={{
          title: tasks.length ? `Canvas · ${done}/${tasks.length} done` : "Canvas",
          headerRight: () => (
            <Pressable
              onPress={() => (draft === null ? startEditing() : finishEditing())}
              disabled={!canEdit || saving}
              hitSlop={10}
              accessibilityRole="button"
              style={{ opacity: !canEdit || saving ? 0.5 : 1 }}
            >
              <Text style={{ color: "#fff", fontWeight: "700" }}>{draft === null ? "Edit" : saving ? "Saving…" : "Done"}</Text>
            </Pressable>
          ),
        }}
      />
      {draft !== null ? (
        <TextInput
          autoFocus
          multiline
          style={{ flex: 1, padding: 16, fontFamily: MONO, fontSize: 14, textAlignVertical: "top" }}
          placeholder={"# Project notes\n\n- [ ] A task\n- [x] A finished task"}
          value={draft}
          onChangeText={edit}
        />
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 4 }}>
          {status === "loading" && <Text style={{ color: C.muted }}>Loading canvas…</Text>}
          {status === "error" && (
            <Text style={{ color: C.red }}>
              Couldn't load the canvas.{" "}
              <Text style={{ color: C.blue, fontWeight: "700" }} onPress={() => (setStatus("loading"), setAttempt((n) => n + 1))}>
                Try again
              </Text>
            </Text>
          )}
          {status === "ready" && !row?.body.trim() && <Text style={{ color: C.muted }}>Empty canvas. Tap Edit to add notes, links and checklists for this channel.</Text>}
          {blocks.map((block) => {
            const i = block.i;
            if (block.kind === "code") return <Body key={i} text={`\`\`\`\n${block.code.join("\n")}\n\`\`\``} />;
            const l = lines[i];
            const t = TASK.exec(l);
            if (t) {
              const checked = ticks[i] ?? t[2].toLowerCase() === "x";
              return (
                <Pressable key={i} onPress={() => toggle(i, !checked)} style={{ flexDirection: "row", gap: 8, paddingLeft: t[1].length * 8 }}>
                  <Icon name={checked ? "check-square" : "square"} size={18} color={checked ? C.green : C.faint} />
                  <View style={{ flex: 1, opacity: checked ? 0.5 : 1 }}>
                    <Body text={t[3]} />
                  </View>
                </Pressable>
              );
            }
            const h = HEADING.exec(l);
            if (h)
              return (
                <Text key={i} style={{ fontWeight: "800", fontSize: [22, 19, 16][h[1].length - 1], marginTop: 6 }}>
                  {h[2]}
                </Text>
              );
            return l.trim() ? <Body key={i} text={l} /> : <View key={i} style={{ height: 8 }} />;
          })}
        </ScrollView>
      )}
      <Text style={{ padding: 12, color: error ? C.red : C.muted, fontSize: 12, borderTopWidth: 1, borderColor: C.line }}>
        {error ||
          saveState ||
          (row?.updated_by ? `Last edited by ${displayName(profiles[row.updated_by])} · ${when(row.updated_at)}` : "Markdown · “- [ ] ” makes a checklist item")}
      </Text>
    </View>
  );
}
