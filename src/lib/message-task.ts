import { supabase, companyHeaders, withMentionNames, type Message, type Profile } from "@/lib/supabase";
import { plainText } from "@/lib/format";

const MAX_TITLE = 100;

// A task's title and description from a chat message: the first sentence as the title, the whole message underneath.
export function taskFromMessage(msg: Pick<Message, "body" | "attachments">, profiles: Record<string, Profile>) {
  const text = withMentionNames(msg.body, profiles).trim();
  // List markers, quotes and headings at the start of the line aren't part of the title
  const line = plainText(text.split("\n").find((l) => plainText(l)) ?? "").replace(/^([-*•#>]+|\d+[.)])\s+/, "");
  let title = line.match(/^.{8,}?[.!?](?=\s)/)?.[0] ?? line;
  title = title.replace(/[.:;,\s]+$/, "");
  if (title.length > MAX_TITLE) title = `${title.slice(0, MAX_TITLE).replace(/\s+\S*$/, "")}…`;
  const files = (Array.isArray(msg.attachments) ? msg.attachments : []).map((a) => a?.name).filter(Boolean);
  // A message that is only its title needs no description repeating it
  const parts = [plainText(text) === title ? "" : text, files.length ? `Files in the message: ${files.join(", ")}` : ""];
  return { title: title || (files.length ? `Review ${files[0]}`.slice(0, MAX_TITLE) : ""), description: parts.filter(Boolean).join("\n\n").slice(0, 20000) };
}

// The same written by the workspace's AI (Pro), asked for with a button
export async function suggestTask(messageId: string): Promise<{ title: string; description: string } | { error: string }> {
  const { data: s } = await supabase.auth.getSession();
  const res = await fetch("/api/ai/task", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.session?.access_token}`, ...companyHeaders() },
    body: JSON.stringify({ messageId }),
  }).catch(() => null);
  if (!res) return { error: "Could not reach the server. Check your connection." };
  const out = await res.json().catch(() => ({}));
  return out.title ? out : { error: out.error ?? "The AI couldn't write this task. Try again." };
}
