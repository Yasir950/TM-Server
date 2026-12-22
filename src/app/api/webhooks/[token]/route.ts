import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";

// Incoming webhook: POST {"text": "...", "username": "optional", "blocks": [Block Kit, optional]} to /api/webhooks/<token>
export async function POST(req: NextRequest, ctx: RouteContext<"/api/webhooks/[token]">) {
  const { token } = await ctx.params;
  let payload: { text?: unknown; username?: unknown; blocks?: unknown };
  try {
    payload = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  // Valid JSON of the wrong shape (null, an array, a number for text…) is the sender's mistake: 400, not a crash
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return Response.json({ ok: false, error: "invalid_payload" }, { status: 400 });
  const { text, username, blocks } = payload;
  if (text != null && typeof text !== "string") return Response.json({ ok: false, error: "invalid_text" }, { status: 400 });
  if (username != null && typeof username !== "string") return Response.json({ ok: false, error: "invalid_username" }, { status: 400 });
  if (blocks != null && !Array.isArray(blocks)) return Response.json({ ok: false, error: "invalid_blocks" }, { status: 400 });
  // Whitespace-only text with no blocks (or an empty blocks array) would post an empty message. post_webhook refuses
  // it too; checking here as well answers the sender without a database round trip.
  if (!text?.trim() && !blocks?.length) return Response.json({ ok: false, error: "text_required" }, { status: 400 });

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
  });
  const { data, error } = await supabase.rpc("post_webhook", {
    p_token: token,
    p_text: text ?? "",
    p_username: username ?? null,
    p_blocks: blocks ?? null,
  });
  if (error) {
    const code = ["invalid_token", "text_required", "text_too_long", "invalid_blocks", "channel_archived"].find((c) => error.message.includes(c));
    return Response.json({ ok: false, error: code ?? "server_error" }, { status: code === "invalid_token" ? 404 : code ? 400 : 500 });
  }
  return Response.json({ ok: true, id: data });
}
