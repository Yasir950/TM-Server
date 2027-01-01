import { supabase, type Message, type Profile } from "./supabase";

// Prefix match on every word ("check" finds "checklist"), all words required. Plain websearch only matched whole
// words, so new messages worded slightly differently from the search never showed. As in websearch syntax,
// "quoted words" must appear together in that order and -word leaves out messages containing that word.
// Text splits on anything but letters and digits, as Postgres' parser does ("re-test" -> re, test), so nothing typed
// can break the tsquery syntax.
export const words = (s: string) => s.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
const searchQuery = (text: string) => {
  const parts: string[] = [];
  for (const [, phrase, token] of text.matchAll(/"([^"]*)"?|(\S+)/g)) {
    if (phrase !== undefined) {
      const w = words(phrase);
      if (w.length) parts.push(w.length === 1 ? `${w[0]}:*` : `(${w.join(" <-> ")})`);
    } else if (token.length > 1 && token.startsWith("-")) parts.push(...words(token).map((w) => `!${w}`));
    else parts.push(...words(token).map((w) => `${w}:*`));
  }
  return parts.join(" & ");
};
// Midnight starting a YYYY-MM-DD day (plus `add` days) in the user's own time zone, as an instant. A bare date
// compared with created_at meant midnight UTC, so on:/before:/after: were off by the user's UTC offset.
const dayStart = (d: string, add = 0) => {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day + add).toISOString();
};

// The newest messages matching what was typed in the search box, modifiers included (the results page and its previews)
export async function findMessages(search: string, { me, profiles, superAdmin, limit = 50 }: { me: Profile; profiles: Record<string, Profile>; superAdmin: boolean; limit?: number }) {
  let text = search;
  // Only the current workspace: RLS also lets through public channels of the person's other companies.
  // Only conversations they are in, unless in:#channel names another public channel (it opens as a preview with a
  // Join button). Super admins search everything in the company they opened, as their sidebar lists it.
  const mine = !superAdmin && !/\bin:#?[\w-]+/i.test(text);
  let q = supabase
    .from("messages")
    .select(mine ? "*, channels!inner(company_id, name, channel_members!inner(user_id))" : "*, channels!inner(company_id, name)")
    .eq("channels.company_id", me.current_company_id ?? "00000000-0000-0000-0000-000000000000")
    .is("deleted_at", null);
  if (mine) q = q.eq("channels.channel_members.user_id", me.id);
  const take = (re: RegExp) => {
    const m = text.match(re);
    if (m) text = text.replace(m[0], " ");
    return m?.[1];
  };
  const from = take(/\bfrom:@?([\w.-]+)/i);
  if (from) {
    const p = Object.values(profiles).find((x) => x.username.toLowerCase() === from.toLowerCase());
    q = q.eq("user_id", p?.id ?? "00000000-0000-0000-0000-000000000000");
  }
  const inCh = take(/\bin:#?([\w-]+)/i);
  // Any channel of the workspace the person can read, not only those in their sidebar (names are stored lowercase)
  if (inCh) q = q.eq("channels.name", inCh.toLowerCase());
  const before = take(/\bbefore:(\d{4}-\d{2}-\d{2})\b/i);
  if (before) q = q.lt("created_at", dayStart(before));
  const after = take(/\bafter:(\d{4}-\d{2}-\d{2})\b/i);
  if (after) q = q.gte("created_at", dayStart(after, 1));
  const on = take(/\bon:(\d{4}-\d{2}-\d{2})\b/i);
  if (on) q = q.gte("created_at", dayStart(on)).lt("created_at", dayStart(on, 1));
  if (take(/\bhas:file\b()/i) !== undefined) q = q.neq("attachments", "[]");
  // Kinds of file; "type:pdf" and other endings match the file's name
  const type = take(/\btype:([\w.+-]+)/i)?.toLowerCase();
  if (type) q = q.ilike("file_names", ["image", "video", "audio"].includes(type) ? `%|${type}/%` : `%.${type}|%`);
  if (take(/\bhas:link\b()/i) !== undefined) q = q.ilike("body", "%http%");
  if (take(/\bhas:pin\b()/i) !== undefined) q = q.not("pinned_at", "is", null);
  if (take(/\bis:thread\b()/i) !== undefined) q = q.not("parent_id", "is", null);
  const tsquery = searchQuery(text);
  if (tsquery) q = q.textSearch("fts", tsquery, { config: "simple" });
  const { data, error } = await q.order("created_at", { ascending: false }).limit(limit);
  return { data: (data as unknown as Message[]) ?? [], error };
}
