// Slack-style formatting: *bold* _italic_ ~strike~ `code` ```block``` > quote, - / 1. lists, [text](url) links,
// bare links, @mentions, #channels.
// Input is HTML-escaped before any markup is added, so the result is safe for dangerouslySetInnerHTML.

import type { JSONContent } from "@tiptap/react";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const linkAttrs = 'target="_blank" rel="noopener noreferrer" class="tm-link"';

// What a rendered @mention shows: keyed by lowercased username
export type MentionUser = { id: string; name: string; avatar?: string | null; color: string; self?: boolean };
export type MentionUsers = ReadonlyMap<string, MentionUser>;

// Sized inline so the chip can't inherit image/layout rules from wherever the HTML lands
const CHIP = "display:inline-flex;align-items:center;gap:4px;padding:1px 6px 1px 2px;border-radius:999px;vertical-align:middle;white-space:nowrap;line-height:20px";
const AVATAR = "display:inline-flex;flex:none;align-items:center;justify-content:center;width:20px;height:20px;max-width:20px;border-radius:50%;object-fit:cover;color:#fff;font-size:10px;font-weight:600;line-height:1";

// Clicking one opens the person's profile (Chat.tsx listens for data-user). Not a <button>, whose text some browsers
// leave out when a message is selected and copied.
const mentionChip = (handle: string, u: MentionUser) =>
  `<span class="tm-mention${u.self ? " tm-mention-me" : ""}" style="${CHIP}" title="@${handle}" data-user="${esc(u.id)}" role="button" tabindex="0">` +
  (u.avatar
    ? `<img src="${esc(u.avatar)}" alt="" style="${AVATAR}" />`
    : `<span style="${AVATAR};background:${esc(u.color)}">${esc(u.name.charAt(0).toUpperCase())}</span>`) +
  `@${esc(u.name)}</span>`;

// _italic_. An underscore inside the text ("/me renames snake_case") doesn't end it: italic closes at the first
// underscore that isn't followed by a letter or digit, as in Slack, so "_a_ and _b_" is still two
const ITALIC = /(^|[\s(>*_~\u0002])_([^\s_](?:[^\n]*?[^\s_])??)_(?![\p{L}\p{N}_])/gu;

function inline(s: string, usernames: MentionUsers, channels: Set<string>, editor: boolean) {
  // Code and links are swapped for placeholders so the emphasis rules can't reach inside them
  const stash: string[] = [];
  const keep = (html: string) => `\u0001${stash.push(html) - 1}\u0002`;
  return s
    .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code class="tm-code">${code}</code>`))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, text, url) => keep(`<a href="${url}" ${linkAttrs}>`) + text + keep("</a>"))
    // The text is already escaped here, so a "<", ">" or '"' right after a link ("<https://x.com>") is "&lt;", "&gt;"
    // or "&quot;": the link stops before it, or it would swallow "&gt" and leave a stray ";" with a broken href. An
    // escaped "&" ("&amp;") inside a link is part of it, and its ";" isn't trailing punctuation.
    .replace(/https?:\/\/(?:(?!&(?:lt|gt|quot);)[^\s\u0001\u0002])+/g, (m) => {
      let url = m;
      while (/[.,;:!?)]$/.test(url) && !url.endsWith("&amp;")) url = url.slice(0, -1);
      if (/^https?:\/\/$/.test(url)) return m;
      return keep(`<a href="${url}" ${linkAttrs}>${url}</a>`) + m.slice(url.length);
    })
    .replace(/(^|[\s(>*_~\u0002])\*([^*\n]+)\*/g, "$1<strong>$2</strong>")
    .replace(ITALIC, "$1<em>$2</em>")
    .replace(/(^|[\s(>*_~\u0002])~([^~\n]+)~/g, "$1<s>$2</s>")
    .replace(/(^|\s)@([a-z0-9_.-]+)/gi, (m, pre, token: string) => {
      // Read the way the notifications are (resolveMentions, the @everyone/@here check in the database): a trailing
      // "." or "-" is punctuation unless it is part of a real username, and @everyone/@here end at a word boundary
      let name = token;
      while (name && !usernames.has(name.toLowerCase()) && /[.-]$/.test(name)) name = name.slice(0, -1);
      const u = name ? usernames.get(name.toLowerCase()) : undefined;
      if (!u) name = /^(everyone|channel|here)(?![a-z0-9_])/i.exec(token)?.[1] ?? "";
      if (!u && !name) return m;
      const rest = token.slice(name.length);
      if (u && !editor) return pre + keep(mentionChip(name, u)) + rest;
      return `${pre}<span class="tm-mention">@${name}</span>${rest}`;
    })
    .replace(/(^|\s)#([a-z0-9_-]+)/gi, (m, pre, name) =>
      channels.has(name.toLowerCase()) ? `${pre}<span class="tm-mention" data-channel="${name}">#${name}</span>` : m,
    )
    .replace(/\u0001(\d+)\u0002/g, (_, i) => stash[+i]);
}

type ListItem = { level: number; ordered: boolean; num: number; text: string };

// Nested <ul>/<ol> from flat items; each level may only go one deeper than the last
function listHtml(items: ListItem[], fmt: (s: string) => string) {
  let html = "";
  const stack: string[] = [];
  for (const it of items) {
    const tag = it.ordered ? "ol" : "ul";
    const level = Math.min(it.level, stack.length);
    while (stack.length > level + 1) html += `</li></${stack.pop()}>`;
    if (stack.length === level + 1 && stack[level] !== tag) html += `</li></${stack.pop()}>`;
    if (stack.length === level + 1) html += "</li>";
    else {
      stack.push(tag);
      html += `<${tag}${it.ordered && it.num !== 1 ? ` start="${it.num}"` : ""}>`;
    }
    html += `<li>${fmt(it.text)}`;
  }
  while (stack.length) html += `</li></${stack.pop()}>`;
  return html;
}

const LIST_LINE = /^( *)(?:[-•]|(\d+)\.) (.*)$/;
const QUOTE_LINE = /^&gt;(?: |$)/;

// editor: emit the HTML the rich editor parses (one <p> per line) instead of display markup
function render(body: string, usernames: MentionUsers, channels: Set<string>, editor: boolean) {
  const fmt = (s: string) => inline(s, usernames, channels, editor);
  const parts = esc(body).split(/```/);
  let html = "";
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const code = part.replace(/^\n/, "").replace(/\n$/, "");
      html += editor ? `<pre><code>${code}</code></pre>` : `<pre class="tm-pre">${code}</pre>`;
      return;
    }
    if (i > 0) part = part.replace(/^\n/, "");
    if (i < parts.length - 1) part = part.replace(/\n$/, "");
    if (!part) return;
    // Group consecutive lines of the same kind into one block
    const groups: { kind: "text" | "quote" | "list"; lines: string[] }[] = [];
    for (const line of part.split("\n")) {
      const kind = QUOTE_LINE.test(line) ? "quote" : LIST_LINE.test(line) ? "list" : "text";
      const last = groups[groups.length - 1];
      if (last?.kind === kind) last.lines.push(line);
      else groups.push({ kind, lines: [line] });
    }
    for (const g of groups) {
      if (g.kind === "list") {
        html += listHtml(
          g.lines.map((l) => {
            const [, sp, num, text] = LIST_LINE.exec(l)!;
            return { level: Math.floor(sp.length / 2), ordered: !!num, num: num ? +num : 1, text };
          }),
          editor ? (s) => `<p>${fmt(s)}</p>` : fmt,
        );
      } else if (g.kind === "quote") {
        const lines = g.lines.map((l) => fmt(l.replace(QUOTE_LINE, "")));
        html += editor
          ? `<blockquote>${lines.map((l) => `<p>${l}</p>`).join("")}</blockquote>`
          : `<blockquote class="tm-quote">${lines.join("<br/>")}</blockquote>`;
      } else {
        html += editor ? g.lines.map((l) => `<p>${fmt(l)}</p>`).join("") : g.lines.map(fmt).join("<br/>");
      }
    }
  });
  return html;
}

export const renderBody = (body: string, usernames: MentionUsers, channels: Set<string>) => render(body, usernames, channels, false);

// mrkdwn -> one line of plain text, for previews
export const plainText = (body: string) =>
  body
    .replace(/```/g, "")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(^|[\s(])([*~])([^*_~\n]+)\2/g, "$1$3")
    .replace(ITALIC, "$1$2")
    .replace(/^(&gt;|>) ?/gm, "")
    .replace(/\s+/g, " ")
    .trim();

// mrkdwn -> HTML for loading a draft or an edit into the rich editor (mentions stay plain text there)
export const toEditorHtml = (body: string) => render(body, new Map(), new Set(), true);

// Rich editor document -> mrkdwn ----------------------------------------------------------------

const MARKS = ["link", "bold", "italic", "strike", "code"] as const;
const MARKER: Record<string, string> = { bold: "*", italic: "_", strike: "~", code: "`" };
type OpenMark = { type: string; href?: string };

const safeHref = (href?: string) => (href && /^https?:\/\//i.test(href) ? href : undefined);

function inlineMd(nodes: JSONContent[] = []) {
  let out = "";
  const stack: OpenMark[] = [];
  // Close marks down to depth n, keeping trailing spaces outside the markers so they still parse
  const close = (n: number) => {
    if (stack.length <= n) return;
    const ws = /\s*$/.exec(out)![0];
    out = out.slice(0, out.length - ws.length);
    while (stack.length > n) {
      const m = stack.pop()!;
      out += m.type === "link" ? `](${m.href})` : MARKER[m.type];
    }
    out += ws;
  };
  for (const node of nodes) {
    if (node.type === "hardBreak") {
      close(0);
      out += "\n";
      continue;
    }
    if (node.type !== "text" || !node.text) continue;
    const want = MARKS.flatMap((type): OpenMark[] => {
      const m = node.marks?.find((x) => x.type === type);
      if (!m) return [];
      if (type !== "link") return [{ type }];
      const href = safeHref(m.attrs?.href);
      // A bare URL renders as a link anyway
      return href && href !== node.text ? [{ type, href }] : [];
    });
    let k = 0;
    while (k < stack.length && k < want.length && stack[k].type === want[k].type && stack[k].href === want[k].href) k++;
    close(k);
    let text = node.text;
    if (want.length > k && text.trim()) {
      const lead = /^\s*/.exec(text)![0];
      out += lead;
      text = text.slice(lead.length);
      for (const m of want.slice(k)) {
        stack.push(m);
        out += m.type === "link" ? "[" : MARKER[m.type];
      }
    }
    out += text;
  }
  close(0);
  return out;
}

function blockMd(node: JSONContent): string[] {
  const kids = node.content ?? [];
  switch (node.type) {
    case "paragraph":
      return inlineMd(kids).split("\n");
    case "codeBlock":
      return ["```", ...kids.map((k) => k.text ?? "").join("").split("\n"), "```"];
    case "blockquote":
      return kids.flatMap(blockMd).map((l) => (l ? `> ${l}` : ">"));
    case "bulletList":
    case "orderedList":
      return kids.flatMap((li, i) => {
        const marker = node.type === "orderedList" ? `${(node.attrs?.start ?? 1) + i}. ` : "- ";
        const [first = "", ...rest] = (li.content ?? []).flatMap(blockMd);
        return [marker + first, ...rest.map((l) => `  ${l}`)];
      });
    default:
      return kids.length ? [inlineMd(kids)] : [];
  }
}

export const toMrkdwn = (doc: JSONContent) => (doc.content ?? []).flatMap(blockMd).join("\n").trim();

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

// The whole date and time, for tooltips on a bare time ("Tuesday, December 22, 2026 at 3:04 PM")
export const fullDate = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "full", timeStyle: "short" });

// A time that might not be today: "3:04 PM", "Yesterday at 3:04 PM", "Monday, December 21 at 3:04 PM"
export const timeOrDay = (iso: string) => {
  const day = dayLabel(iso);
  return day === "Today" ? timeOf(iso) : `${day} at ${timeOf(iso)}`;
};

// A date without a time ("2027-03-05", like a task's due date) read as a local calendar day: "Mar 5", with the year
// when it isn't this one ("Mar 5, 2027") or when `withYear` asks for it, so next January's deadline isn't read as last
// January's
export const calendarDate = (ymd: string, withYear = false) => {
  const d = new Date(`${ymd}T00:00`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: withYear || d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined });
};

export function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  // The year only when it isn't this one, so "Monday, December 21" from last year isn't read as this week's
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export const fileSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`;

// Call length as "45s", "2m 4s" or "1h 3m"
export const callLength = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
};

export const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** "1 member", "3 members"; pass the plural when it isn't just word + "s" */
export const plural = (n: number, word: string, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;

// Storage object keys only take a safe subset of ASCII, so "Résumé.pdf" or "報告.docx" was refused outright.
// The key gets a transliterated, sanitized name; the attachment keeps the real one for display and download.
export function storageName(name: string) {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot + 1)] : [name, ""];
  const clean = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^[_.]+|[_.]+$/g, "");
  const safeExt = clean(ext).slice(0, 16);
  const safeStem = clean(stem).slice(0, 100) || "file";
  return safeExt ? `${safeStem}.${safeExt}` : safeStem;
}
