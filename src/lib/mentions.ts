// Mentions in a message body: @username, or @Full Name as people often type it without picking from the list.
// Full names are rewritten to @username so the stored body renders as a mention everywhere.
// Keep in step with mobile/lib/format.ts (resolveMentions).

type Person = { id: string; username: string; full_name?: string | null };

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export function resolveMentions(body: string, people: Person[]): { body: string; ids: string[] } {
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
