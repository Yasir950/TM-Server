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

// The database refuses assignees outside the project (tasks_before): say what to do instead of the raw error
export const taskError = (msg: string) =>
  /can only be assigned to people in the project/i.test(msg)
    ? "Only people in this project can be assigned. Add them to the project first, then assign the task."
    : /project is archived/i.test(msg)
      ? "This project is archived, so its tasks can't be changed. A project admin can restore it in Project settings."
      : msg;
