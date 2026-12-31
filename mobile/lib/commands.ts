import { router } from "expo-router";
import { supabase, isGeneral, WEB_URL, type Channel, type Profile, companyHeaders } from "./supabase";
import { resolveMentions } from "./format";
import { allowsAi } from "./safety";

// Port of src/components/chat/commands.ts
export type CommandCtx = { me: Profile; channel?: Channel; profiles: Record<string, Profile>; reload: () => Promise<void> };
// body: send this as the message instead; notice: show it only to the sender
export type CommandResult = { body?: string; notice?: string };

export const COMMANDS: [string, string][] = [
  ["/remind", "me in 20m <text> · me at 3:30pm <text> · me tomorrow <text>"],
  ["/reminders", "List your reminders"],
  ["/status", "<emoji> <text> · clear"],
  ["/dnd", "30m · 2h · off"],
  ["/topic", "<text>"],
  ["/invite", "@user"],
  ["/leave", "Leave this channel"],
  ["/me", "<action>"],
  ["/shrug", "<text>"],
  ["/summarize", "AI summary of recent messages here"],
];

// These need a channel (room() below), so the picker doesn't offer them in DMs
export const CHANNEL_ONLY = new Set(["/topic", "/invite", "/leave"]);

const fail = (notice: string): never => {
  throw new Error(notice);
};

// "20m", "2h", "1.5 hours", "3 days" -> milliseconds
export function parseDuration(s: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?)$/i.exec(s.trim());
  if (!m) return null;
  const unit = m[2][0].toLowerCase();
  return Number(m[1]) * (unit === "m" ? 60_000 : unit === "h" ? 3600_000 : 86400_000);
}

function parseWhen(s: string): { at: Date; rest: string } | null {
  let m = /^in\s+(\d+(?:\.\d+)?\s*[a-z]+)\s+([\s\S]+)$/i.exec(s);
  if (m) {
    const ms = parseDuration(m[1]);
    return ms ? { at: new Date(Date.now() + ms), rest: m[2] } : null;
  }
  // "at 15:30", "at 3:30pm", "at 3pm"; a bare "at 3" is left out, since it could be either
  m = /^at\s+(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s+([\s\S]+)$/i.exec(s);
  if (m && (m[2] !== undefined || m[3])) {
    const [, h, min = "00", ampm, rest] = m;
    const pm = ampm?.[0].toLowerCase() === "p";
    // setHours(25, 99) would roll over into tomorrow instead of failing
    if (ampm ? +h < 1 || +h > 12 || +min > 59 : +h > 23 || +min > 59) fail(`${h}:${min}${ampm ?? ""} isn't a valid time. Use 15:30 or 3:30pm.`);
    const at = new Date();
    at.setHours(ampm ? (+h % 12) + (pm ? 12 : 0) : +h, +min, 0, 0);
    if (at <= new Date()) at.setDate(at.getDate() + 1);
    return { at, rest };
  }
  m = /^tomorrow\s+([\s\S]+)$/i.exec(s);
  if (m) {
    const at = new Date();
    at.setDate(at.getDate() + 1);
    at.setHours(9, 0, 0, 0);
    return { at, rest: m[1] };
  }
  return null;
}

// "Tue, Dec 22, 3:30 PM": a weekday alone was ambiguous for anything more than a week away
export const when = (d: Date) => d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export async function runCommand(input: string, ctx: CommandCtx): Promise<CommandResult | null> {
  // As on the web: the name ends at a space or the end, so "/usr/bin is full" is sent as text
  const m = /^\/(\w+)(?:\s+([\s\S]*))?$/.exec(input);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const arg = (m[2] ?? "").trim();
  const { me, channel } = ctx;
  const room = () => (channel && channel.kind !== "dm" ? channel : fail(`/${cmd} only works in channels`));

  switch (cmd) {
    case "shrug":
      return { body: `${arg} ¯\\_(ツ)_/¯`.trim() };
    case "me":
      // Each line in italics: one _..._ can't span lines
      return arg ? { body: arg.split("\n").map((l) => (l.trim() ? `_${l.trim()}_` : l)).join("\n") } : fail("Usage: /me <action>");
    case "remind": {
      const w = parseWhen(arg.replace(/^me\s+/i, "")) ?? fail("Usage: /remind me in 20m <text> · at 3:30pm <text> · tomorrow <text>");
      const text = w.rest.replace(/^to\s+/i, "").trim();
      // The reminders table holds 1 to 1000 characters; say so rather than show the raw check-constraint error
      if (!text) fail("What should I remind you about? /remind me in 20m <text>");
      if (text.length > 1000) fail(`Reminders can be up to 1,000 characters (this one is ${text.length.toLocaleString()}).`);
      const { error } = await supabase.from("reminders").insert({ text, remind_at: w.at.toISOString() });
      if (error) throw error;
      return { notice: `I'll remind you “${text}” ${when(w.at)}` };
    }
    case "reminders":
      router.push("/reminders");
      return {};
    case "status": {
      if (arg.toLowerCase() === "clear") {
        const { error } = await supabase.from("profiles").update({ status_emoji: "", status_text: "", status_expires_at: null }).eq("id", me.id);
        if (error) throw error;
        return { notice: "Status cleared" };
      }
      const [first, ...rest] = arg.split(/\s+/);
      const emoji = /\p{Extended_Pictographic}/u.test(first ?? "") ? first : "";
      const text = (emoji ? rest.join(" ") : arg).slice(0, 100);
      if (!emoji && !text) fail("Usage: /status <emoji> <text> · /status clear");
      const { error } = await supabase.from("profiles").update({ status_emoji: emoji, status_text: text, status_expires_at: null }).eq("id", me.id);
      if (error) throw error;
      return { notice: `Status set to ${[emoji, text].filter(Boolean).join(" ")}` };
    }
    case "dnd": {
      if (arg.toLowerCase() === "off") {
        const { error } = await supabase.from("profiles").update({ dnd_until: null }).eq("id", me.id);
        if (error) throw error;
        return { notice: "Notifications resumed" };
      }
      // || rather than ??: "/dnd 0m" would pause until now
      const ms = parseDuration(arg || "1h") || fail("Usage: /dnd 30m · /dnd 2h · /dnd off");
      const until = new Date(Date.now() + ms);
      const { error } = await supabase.from("profiles").update({ dnd_until: until.toISOString() }).eq("id", me.id);
      if (error) throw error;
      return { notice: `Notifications paused until ${when(until)}` };
    }
    case "topic": {
      const { error } = await supabase.from("channels").update({ topic: arg.slice(0, 250) }).eq("id", room().id);
      if (error) throw error;
      return { notice: arg ? "Topic updated" : "Topic cleared" };
    }
    case "invite": {
      const c = room();
      // The message box writes people's names: back to usernames first
      const names = [...resolveMentions(arg, Object.values(ctx.profiles)).body.matchAll(/@?([\w.-]+)/g)].map((x) => x[1].toLowerCase());
      if (!names.length) fail("Usage: /invite @user [@user…]");
      const found = Object.values(ctx.profiles).filter((p) => names.includes(p.username.toLowerCase()));
      // Names that match no one are listed instead of silently dropped
      const unknown = names.filter((n) => !found.some((p) => p.username.toLowerCase() === n)).map((n) => `@${n}`);
      if (!found.length) fail(`No one in this workspace is called ${unknown.join(", ")}. Usage: /invite @user [@user…]`);
      const { error } = await supabase.from("channel_members").upsert(found.map((p) => ({ channel_id: c.id, user_id: p.id })), { ignoreDuplicates: true });
      if (error) throw error;
      return { notice: `Added ${found.length} ${found.length === 1 ? "person" : "people"} to #${c.name}${unknown.length ? `. No one is called ${unknown.join(", ")}.` : ""}` };
    }
    case "leave": {
      const c = room();
      if (isGeneral(c)) fail("Everyone stays in #general, so it can't be left");
      const { error } = await supabase.from("channel_members").delete().match({ channel_id: c.id, user_id: me.id });
      if (error) throw error;
      await ctx.reload();
      router.back();
      return {};
    }
    case "summarize": {
      if (!channel) fail("/summarize only works in a conversation");
      if (!(await allowsAi(me.id))) return { notice: "No summary was made, and nothing was sent to Google." };
      const { data: s } = await supabase.auth.getSession();
      const res = await fetch(`${WEB_URL}/api/ai/summarize`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
        body: JSON.stringify({ channelId: channel!.id }),
      });
      const out = await res.json().catch(() => ({ error: "Summary failed" }));
      return out.summary ? { notice: out.summary } : fail(out.error ?? "Summary failed");
    }
    default:
      return fail(`Unknown command /${cmd}. Type / to see available commands.`);
  }
}
