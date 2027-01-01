// Same rules as src/lib/format.ts plainText; the mobile app shows message bodies as plain text for now
export const plainText = (body: string) =>
  body
    .replace(/```/g, "")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(^|[\s(])([*_~])([^*_~\n]+)\2/g, "$1$3")
    .replace(/^(&gt;|>) ?/gm, "")
    .replace(/\s+/g, " ")
    .trim();

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function dayLabel(iso: string) {
  const d = new Date(iso).toDateString();
  const now = new Date();
  if (d === now.toDateString()) return "Today";
  now.setDate(now.getDate() - 1);
  if (d === now.toDateString()) return "Yesterday";
  // The year only when it isn't this one, so "Monday, December 21" from last year isn't read as this week's
  const date = new Date(iso);
  return date.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

// Channel names: lowercase, letters/digits/-/_ only, spaces to dashes
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_\s-]/g, "").trim().replace(/\s+/g, "-");

// Expands the body's mentions for sending: @username, or @Full Name rewritten to @username, → user ids.
// Same as the web composer's src/lib/mentions.ts; keep the two in step.
type MentionPerson = { id: string; username: string; full_name?: string | null };

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export function resolveMentions(body: string, people: MentionPerson[]): { body: string; ids: string[] } {
  const byUsername = new Map(people.map((p) => [p.username.toLowerCase(), p]));
  // Longest names first, so "@Pluto Two" wins over a "Pluto"
  const byFullName = people
    .filter((p) => p.full_name?.trim())
    .map((p) => [norm(p.full_name!), p] as const)
    .sort((a, b) => b[0].length - a[0].length);
  const ids = new Set<string>();
  let out = "";
  let last = 0;

  for (const m of body.matchAll(/(?:^|\s)@/g)) {
    const start = m.index! + m[0].length; // first character after @
    const rest = body.slice(start);

    // @username; a trailing "." or "-" is punctuation unless it is part of a real username
    let token = /^[\w.-]+/.exec(rest)?.[0] ?? "";
    while (token && !byUsername.has(token.toLowerCase()) && /[.-]$/.test(token)) token = token.slice(0, -1);
    const byUser = token ? byUsername.get(token.toLowerCase()) : undefined;

    // @Full Name, matched case-insensitively and ending at a word boundary
    const lowerRest = rest.toLowerCase().replace(/[ \t]+/g, " ");
    const full = byFullName.find(([name]) => lowerRest.startsWith(name) && !/\w/.test(lowerRest.charAt(name.length)));

    if (full && (!byUser || full[0].length > token.length)) {
      // Length in the original text, where the name's spaces may be wider
      const len = new RegExp(`^${full[0].split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[ \\t]+")}`, "i").exec(rest)![0].length;
      out += body.slice(last, start) + full[1].username;
      last = start + len;
      ids.add(full[1].id);
    } else if (byUser) {
      ids.add(byUser.id);
    }
  }
  return { body: out + body.slice(last), ids: [...ids] };
}

// What a mention of this person says in a message box: their full name, or their username when the name wouldn't lead
// back to them on send (no name, or one that someone else has too)
export function mentionText(p: MentionPerson, people: MentionPerson[]): string {
  const name = p.full_name?.trim().replace(/\s+/g, " ");
  if (!name || people.some((o) => o.id !== p.id && norm(o.full_name ?? "") === norm(name))) return p.username;
  const { ids } = resolveMentions(`@${name} `, people);
  return ids.length === 1 && ids[0] === p.id ? name : p.username;
}

// The reverse of resolveMentions, for editing a stored body: @username becomes @Full Name. Unchanged if the names
// wouldn't turn back into exactly the same body.
export function nameMentions(body: string, people: MentionPerson[]): string {
  const byUsername = new Map(people.map((p) => [p.username.toLowerCase(), p]));
  const named = body.replace(/(^|\s)@([\w.-]+)/g, (m, pre: string, token: string) => {
    let name = token;
    while (name && !byUsername.has(name.toLowerCase()) && /[.-]$/.test(name)) name = name.slice(0, -1);
    const p = byUsername.get(name.toLowerCase());
    return p ? `${pre}@${mentionText(p, people)}${token.slice(name.length)}` : m;
  });
  return resolveMentions(named, people).body === body ? named : body;
}

// A stored body cut at its mentions: plain text, and the person in place of each @username
export function mentionParts<P extends MentionPerson>(body: string, people: P[]): (string | P)[] {
  const byUsername = new Map(people.map((p) => [p.username.toLowerCase(), p]));
  const parts: (string | P)[] = [];
  let last = 0;
  for (const m of body.matchAll(/(^|\s)@([\w.-]+)/g)) {
    let name = m[2];
    while (name && !byUsername.has(name.toLowerCase()) && /[.-]$/.test(name)) name = name.slice(0, -1);
    const p = byUsername.get(name.toLowerCase());
    if (!p) continue;
    const at = m.index! + m[1].length;
    parts.push(body.slice(last, at), p);
    last = at + 1 + name.length;
  }
  return [...parts, body.slice(last)];
}

// The database refuses assignees outside the project (tasks_before): say what to do instead of the raw error
export const taskError = (msg: string) =>
  /can only be assigned to people in the project/i.test(msg)
    ? "Only people in this project can be assigned. Add them to the project first, then assign the task."
    : /project is archived/i.test(msg)
      ? "This project is archived, so its tasks can't be changed. A project admin can restore it in Project settings."
      : /message isn't available/i.test(msg)
        ? "This message was deleted, or belongs to another workspace, so a task can't be made from it."
        : /start date must be/i.test(msg)
          ? "The start date must be on or before the due date."
          : msg;
