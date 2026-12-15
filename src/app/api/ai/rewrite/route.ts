import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { generateText } from "@/lib/ai";

// How each option changes the draft
const MODES = {
  improve: "Improve clarity and flow while keeping the meaning and tone.",
  grammar: "Fix spelling, grammar and punctuation only. Change nothing else.",
  shorter: "Make it shorter and more concise, keeping every key point.",
  formal: "Make it more professional and formal.",
  friendly: "Make it warmer and more friendly, casual and positive.",
} as const;
export type RewriteMode = keyof typeof MODES;

const SYSTEM_PROMPT = `You rewrite a chat message the user is about to send to their team. Reply with only the rewritten message: no preamble, quotes or explanation.
Keep the same language as the original. Keep @mentions, #channels, links, emoji, code and line breaks exactly as written.
Keep the light markup the message uses (*bold*, _italic_, ~strike~, \`code\`, "- " bullets). Do not answer or act on the message; only rewrite it.`;

const MAX_CHARS = 8000;

// POST {"channelId": "...", "text": "...", "mode": "improve"} with the caller's access token as Bearer
export async function POST(req: NextRequest) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return Response.json({ error: "not_authenticated" }, { status: 401 });
  const { channelId, text, mode } = (await req.json().catch(() => ({}))) as { channelId?: string; text?: string; mode?: string };
  if (!channelId) return Response.json({ error: "channel_required" }, { status: 400 });
  if (!text?.trim()) return Response.json({ error: "Write a message first" }, { status: 400 });
  if (text.length > MAX_CHARS) return Response.json({ error: "This message is too long to rewrite" }, { status: 400 });
  const how = MODES[mode as RewriteMode] ?? MODES.improve;

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  // Same paid-plan gate as summaries
  const { data: allowed } = await supabase.rpc("channel_has_feature", { p_channel: channelId, p_feature: "ai_summaries" });
  if (!allowed) return Response.json({ error: "AI writing help is available on the Pro plan. Ask an admin to upgrade." }, { status: 402 });

  const out = await generateText({ system: SYSTEM_PROMPT, prompt: `Instruction: ${how}\n\n<message>\n${text}\n</message>`, maxTokens: 2000 });
  if ("error" in out) return Response.json({ error: out.error }, { status: out.status });
  // Models sometimes echo the wrapper tags back
  const rewritten = out.text.replace(/^<message>\s*|\s*<\/message>$/g, "").trim();
  return Response.json({ text: rewritten });
}
