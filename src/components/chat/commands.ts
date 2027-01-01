import { supabase, friendlyError, type Channel, type Profile } from "@/lib/supabase";
import { resolveMentions } from "@/lib/mentions";
import { fetchSummary } from "./Summarize";

export type CommandCtx = {
  me: Profile;
  channel?: Channel;
  // Set when the command is typed in a thread's composer
  threadId?: string;
  profiles: Record<string, Profile>;
  reload: () => Promise<void>;
  openReminders: () => void;
};
// body: send this as the message instead; notice: show it only to the sender
export type CommandResult = { body?: string; notice?: string };

// Name, then what it does in plain words (shown in the picker)
export const COMMANDS: [string, string][] = [
  ["/remind", "Set a reminder for yourself"],
  ["/reminders", "See all your reminders"],
  ["/status", "Show others what you're up to"],
  ["/dnd", "Pause your notifications"],
  ["/topic", "Change this channel's topic"],
  ["/invite", "Add someone to this channel"],
  ["/leave", "Leave this channel"],
  ["/me", "Post what you're doing, in italics"],
  ["/shrug", "Add ¯\\_(ツ)_/¯ to your message"],
  ["/summarize", "Get an AI summary of this conversation"],
];

// Ready-made choices offered once one of these names is typed, so nobody has to know the syntax
const CHOICES: Record<string, [string, string][]> = {
  "/remind": [
    ["in 20 minutes", "Then type your reminder"],
    ["in 1 hour", "Then type your reminder"],
    ["at 3pm", "Then type your reminder"],
    ["tomorrow at 9am", "Then type your reminder"],
  ],
  "/status": [
    ["🍔 At lunch", "Set this status"],
    ["🌴 On vacation", "Set this status"],
    ["clear", "Remove your status"],
  ],
  "/dnd": [
    ["30 minutes", "Pause notifications"],
    ["1 hour", "Pause notifications"],
    ["off", "Turn notifications back on"],
  ],
};

// These need a channel (room() below), so the picker doesn't offer them in DMs
export const CHANNEL_ONLY = new Set(["/topic", "/invite", "/leave"]);

// What the picker lists for the text in the box; picking one puts `label` and a space there
export function commandPicks(text: string, isDm: boolean): { label: string; hint: string }[] {
  const typed = text.trimEnd().toLowerCase();
  if (!/^\/\w*$/.test(typed)) return [];
  const choices = (CHOICES[typed] ?? []).map(([c, hint]) => ({ label: `${typed} ${c}`, hint }));
  // A space after the name means the name is finished: no other commands then
  if (text !== text.trimEnd()) return choices;
  const names = COMMANDS.filter(([c]) => c.startsWith(typed) && !(choices.length && c === typed) && !(isDm && CHANNEL_ONLY.has(c)));
  return [...choices, ...names.map(([label, hint]) => ({ label, hint }))];
}

// The company-wide channel every member is put in (add_company_member in the database); it can't be left or renamed
export const isGeneral = (c?: Channel) => c?.kind === "public" && c.name?.toLowerCase() === "general";

const fail = (notice: string): never => {
  throw new Error(notice);
};

// "20m", "2h", "1.5 hours", "an hour", "3 days", "a week" -> milliseconds
const UNIT = "(?:minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)";
export function parseDuration(s: string): number | null {
  const m = new RegExp(`^(?:(\\d+(?:\\.\\d+)?)\\s*|an?\\s+)(${UNIT})$`, "i").exec(s.trim());
  if (!m) return null;
  const unit = m[2][0].toLowerCase();
  return Number(m[1] ?? 1) * (unit === "m" ? 60_000 : unit === "h" ? 3600_000 : unit === "d" ? 86400_000 : 7 * 86400_000);
}

// The time of a reminder can come first ("in 20m call Sam") or last ("call Sam tomorrow at 3pm")
const CLOCK = "at\\s+\\d{1,2}(?::\\d{2})?(?:\\s*[ap]\\.?m\\.?)?";
const WHEN = `in\\s+(?:\\d+(?:\\.\\d+)?\\s*|an?\\s+)${UNIT}|tomorrow(?:\\s+${CLOCK})?|${CLOCK}(?:\\s+tomorrow)?`;
const WHEN_FIRST = new RegExp(`^(${WHEN}|\\d+(?:\\.\\d+)?\\s*${UNIT})(?=\\s|$)([\\s\\S]*)$`, "i");
const WHEN_LAST = new RegExp(`^([\\s\\S]*?)\\s(${WHEN})$`, "i");

function parseWhen(s: string): { at: Date; rest: string } | null {
  const first = WHEN_FIRST.exec(s);
  const last = first ? null : WHEN_LAST.exec(s);
  if (!first && !last) return null;
  const phrase = first ? first[1] : last![2];
  const rest = first ? first[2] : last![1];

  const tomorrow = /tomorrow/i.test(phrase);
  const clock = /at\s+(\d{1,2})(?::(\d{2}))?\s*([ap])?/i.exec(phrase);
  if (!tomorrow && !clock) {
    const ms = parseDuration(phrase.replace(/^in\s+/i, ""));
    const at = new Date(Date.now() + (ms ?? 0));
    return ms && !isNaN(+at) ? { at, rest } : null;
  }
  const at = new Date();
  if (tomorrow) at.setDate(at.getDate() + 1);
  if (!clock) at.setHours(9, 0, 0, 0);
  else {
    const [, h, min, ap] = clock;
    // setHours(25, 99) would roll over into the next day instead of failing
    if (ap ? +h < 1 || +h > 12 : +h > 23) fail("That time doesn't look right. Try a time like 3pm or 3:30pm.");
    if (+(min ?? 0) > 59) fail("That time doesn't look right. Try a time like 3pm or 3:30pm.");
    // "at 3" could be either; "at 15" can't
    if (!ap && min === undefined && +h >= 1 && +h <= 12) fail(`Is that ${+h}am or ${+h}pm? Add am or pm after the time.`);
    at.setHours(ap ? (+h % 12) + (ap.toLowerCase() === "p" ? 12 : 0) : +h, +(min ?? 0), 0, 0);
    if (at <= new Date()) at.setDate(at.getDate() + 1);
  }
  return { at, rest };
}

// "Tue, Dec 22, 3:30 PM": a weekday alone was ambiguous for anything more than a week away
const when = (d: Date) => d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export async function runCommand(input: string, ctx: CommandCtx): Promise<CommandResult | null> {
  // The name ends at a space or the end, so a message that starts with a path ("/usr/bin is full") is sent as text
  // instead of failing as the unknown command /usr
  const m = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(input);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const arg = (m[2] ?? "").trim();
  const { me, channel } = ctx;
  const room = () => (channel && channel.kind !== "dm" ? channel : fail(`/${cmd} only works in channels, not in direct messages.`));

  switch (cmd) {
    case "shrug":
      return { body: `${arg} ¯\\_(ツ)_/¯`.trim() };
    case "me":
      // Each line in italics: one _..._ can't span lines, so a multi-line action posted its underscores as text
      return arg ? { body: arg.split("\n").map((l) => (l.trim() ? `_${l.trim()}_` : l)).join("\n") } : fail("Add what you're doing. Try: /me is grabbing lunch");
    case "remind": {
      const w = parseWhen(arg.replace(/^me(\s+|$)/i, "")) ?? fail("When should I remind you? Try: /remind in 20 minutes call Sam");
      const text = w.rest.trim().replace(/^to(\s+|$)/i, "");
      // The reminders table holds 1 to 1000 characters; say so rather than show the raw check-constraint error
      if (!text) fail("What should I remind you about? Add it after the time, like: /remind in 20 minutes call Sam");
      if (text.length > 1000) fail("That reminder is too long. Keep it under 1,000 characters.");
      const { error } = await supabase.from("reminders").insert({ text, remind_at: w.at.toISOString() });
      if (error) throw new Error(friendlyError(error));
      return { notice: `I'll remind you “${text}” ${when(w.at)}` };
    }
    case "reminders":
      ctx.openReminders();
      return {};
    case "status": {
      if (arg.toLowerCase() === "clear") {
        const { error } = await supabase.from("profiles").update({ status_emoji: "", status_text: "", status_expires_at: null }).eq("id", me.id);
        if (error) throw new Error(friendlyError(error));
        return { notice: "Status cleared" };
      }
      const [first, ...rest] = arg.split(/\s+/);
      const emoji = /\p{Extended_Pictographic}/u.test(first ?? "") ? first : "";
      const text = (emoji ? rest.join(" ") : arg).slice(0, 100);
      if (!emoji && !text) fail("What's your status? Try: /status 🌴 On vacation");
      const { error } = await supabase.from("profiles").update({ status_emoji: emoji, status_text: text, status_expires_at: null }).eq("id", me.id);
      if (error) throw new Error(friendlyError(error));
      return { notice: `Status set to ${[emoji, text].filter(Boolean).join(" ")}` };
    }
    case "dnd": {
      if (arg.toLowerCase() === "off") {
        const { error } = await supabase.from("profiles").update({ dnd_until: null }).eq("id", me.id);
        if (error) throw new Error(friendlyError(error));
        return { notice: "Notifications resumed" };
      }
      // || rather than ??: "/dnd 0m" would pause until now
      const ms = parseDuration(arg.replace(/^for\s+/i, "") || "1h") || fail("How long should notifications be paused? Try: /dnd 30 minutes");
      const until = new Date(Date.now() + ms);
      const { error } = await supabase.from("profiles").update({ dnd_until: until.toISOString() }).eq("id", me.id);
      if (error) throw new Error(friendlyError(error));
      return { notice: `Notifications paused until ${when(until)}` };
    }
    case "topic": {
      const { error } = await supabase.from("channels").update({ topic: arg.slice(0, 250) }).eq("id", room().id);
      if (error) throw new Error(friendlyError(error));
      return { notice: arg ? "Topic updated" : "Topic cleared" };
    }
    case "invite": {
      const c = room();
      // The message box writes people's names: back to usernames first
      const names = [...resolveMentions(arg, Object.values(ctx.profiles)).body.matchAll(/@?([\w.-]+)/g)].map((x) => x[1].toLowerCase());
      if (!names.length) fail("Who do you want to add? Try: /invite @name");
      const found = Object.values(ctx.profiles).filter((p) => names.includes(p.username.toLowerCase()));
      // Names that match no one are listed instead of silently dropped
      const unknown = names.filter((n) => !found.some((p) => p.username.toLowerCase() === n)).map((n) => `@${n}`);
      if (!found.length) fail(`We couldn't find ${unknown.join(", ")}. Type @ and pick the person from the list.`);
      const { error } = await supabase.from("channel_members").upsert(found.map((p) => ({ channel_id: c.id, user_id: p.id })), { ignoreDuplicates: true });
      if (error) throw new Error(friendlyError(error));
      return { notice: `Added ${found.length} ${found.length === 1 ? "person" : "people"} to #${c.name}${unknown.length ? `. We couldn't find ${unknown.join(", ")}.` : ""}` };
    }
    case "leave": {
      const c = room();
      if (isGeneral(c)) fail("You can't leave #general. Everyone in the workspace is in it.");
      const { error } = await supabase.from("channel_members").delete().match({ channel_id: c.id, user_id: me.id });
      if (error) throw new Error(friendlyError(error));
      await ctx.reload();
      return {};
    }
    case "summarize": {
      if (!channel) fail("/summarize only works in a conversation");
      const out = await fetchSummary(channel!.id, ctx.threadId);
      return out.summary ? { notice: out.summary } : fail(out.error ?? "Summary failed");
    }
    default:
      return fail(`There's no /${cmd} command. Type / to see what you can use.`);
  }
}
