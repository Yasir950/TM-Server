import Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Parses a JSON object body. Anything else (bad JSON, null, an array, a string) is a 400, not a crash later on.
export async function readJsonObject(req: Request): Promise<Record<string, unknown> | Response> {
  const body: unknown = await req.json().catch(() => undefined);
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "The request body must be a JSON object" }, { status: 400 });
  return body as Record<string, unknown>;
}

// Who may use an AI feature in a conversation. Returns an error Response, or null when the caller may go ahead.
// Bad tokens are 401, unknown conversations 404, ones the caller can't read 403; only a real plan limit is a 402.
export async function checkAiAccess(supabase: SupabaseClient, channelId: string, feature: string, planMessage: string): Promise<Response | null> {
  const { data, error, status } = await supabase.rpc("channel_feature_access", { p_channel: channelId, p_feature: feature });
  // 42501: the anon key used as a token may not call the function at all
  if (status === 401 || data === "not_authenticated" || error?.code === "42501") return Response.json({ error: "Your session has expired. Sign in again." }, { status: 401 });
  if (error) {
    // Database not migrated yet (20261223000000): fall back to the old yes/no check
    if (error.code === "PGRST202" || error.code === "42883") {
      const { data: allowed } = await supabase.rpc("channel_has_feature", { p_channel: channelId, p_feature: feature });
      return allowed ? null : Response.json({ error: planMessage }, { status: 402 });
    }
    return Response.json({ error: "Could not check access to this conversation. Try again." }, { status: 502 });
  }
  if (data === "not_found") return Response.json({ error: "Conversation not found" }, { status: 404 });
  if (data === "forbidden") return Response.json({ error: "You don't have access to this conversation" }, { status: 403 });
  if (data === "plan_required") return Response.json({ error: planMessage }, { status: 402 });
  return data === "ok" ? null : Response.json({ error: "Could not check access to this conversation. Try again." }, { status: 502 });
}

// One text-generation call shared by the AI routes. Google Gemini is used when GOOGLE_API_KEY is set
// (model from GEMINI_MODEL), otherwise Anthropic. Errors come back as a readable message and an HTTP status.
export type AiResult = { text: string } | { error: string; status: number };

let anthropic: Anthropic | null = null;

export async function generateText({ system, prompt, maxTokens = 2000 }: { system: string; prompt: string; maxTokens?: number }): Promise<AiResult> {
  return process.env.GOOGLE_API_KEY ? gemini(system, prompt, maxTokens) : claude(system, prompt, maxTokens);
}

const declined = { error: "The AI declined this request.", status: 422 };

async function gemini(system: string, prompt: string, maxTokens: number): Promise<AiResult> {
  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": process.env.GOOGLE_API_KEY! },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      // Flash models can skip thinking: faster replies, and thinking tokens don't eat the output budget
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.3, ...(/flash/i.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}) },
    }),
  }).catch(() => null);
  if (!res) return { error: "Could not reach the AI service", status: 502 };

  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg: string = out?.error?.message ?? "";
    if (res.status === 401 || res.status === 403 || (res.status === 400 && /api key/i.test(msg))) return { error: "AI is not configured (GOOGLE_API_KEY)", status: 503 };
    if (res.status === 429) return { error: "AI is busy, try again shortly", status: 429 };
    return { error: msg || "AI request failed", status: 502 };
  }
  if (out?.promptFeedback?.blockReason) return declined;
  const cand = out?.candidates?.[0];
  const text = (cand?.content?.parts ?? [])
    .map((p: { text?: string }) => p.text ?? "")
    .join("")
    .trim();
  if (!text) return cand?.finishReason === "SAFETY" ? declined : { error: "AI request failed", status: 502 };
  return { text };
}

async function claude(system: string, prompt: string, maxTokens: number): Promise<AiResult> {
  anthropic ??= new Anthropic();
  try {
    const res = await anthropic.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: maxTokens,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      system,
      messages: [{ role: "user", content: prompt }],
    });
    if (res.stop_reason === "refusal") return declined;
    return { text: res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim() };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { error: "AI is not configured (set GOOGLE_API_KEY or ANTHROPIC_API_KEY)", status: 503 };
    if (e instanceof Anthropic.RateLimitError) return { error: "AI is busy, try again shortly", status: 429 };
    if (e instanceof Anthropic.APIError) return { error: e.message, status: 502 };
    throw e;
  }
}
