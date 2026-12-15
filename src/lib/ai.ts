import Anthropic from "@anthropic-ai/sdk";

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
