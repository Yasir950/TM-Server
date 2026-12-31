import { githubSigned } from "@/lib/integrations";
import { readGithubEvent } from "@/lib/github-events";
import { fail, rpc, serviceDb } from "@/lib/stripe";

type Lists = { action?: string; repositories?: { id: number }[]; repositories_removed?: { id: number }[]; repository?: { id: number; full_name: string } };

// GitHub posts here for every repository with the app installed, signed with GITHUB_WEBHOOK_SECRET
export async function POST(req: Request) {
  const raw = await req.text();
  if (!githubSigned(raw, req.headers.get("x-hub-signature-256"))) return fail("invalid signature", 401);
  const db = serviceDb();
  if (!db) return fail("SUPABASE_SERVICE_ROLE_KEY is not set", 503);
  const event = req.headers.get("x-github-event") ?? "";
  const delivery = req.headers.get("x-github-delivery") ?? "";
  let payload: Lists;
  try {
    payload = JSON.parse(raw);
  } catch {
    return fail("invalid json", 400);
  }

  // The app was removed from a repository or an account: stop following
  const gone = event === "installation" && payload.action === "deleted" ? payload.repositories : event === "installation_repositories" ? payload.repositories_removed : null;
  if (gone?.length) {
    const { error } = await db.from("github_repos").delete().in("repo_id", gone.map((r) => r.id));
    return error ? fail("database", 500) : Response.json({ ok: true });
  }
  const read = readGithubEvent(event, payload as Parameters<typeof readGithubEvent>[1]);
  if (!read || !delivery) return Response.json({ ok: true, ignored: true });
  try {
    const linked = await rpc<number>(db, "github_event", { p_delivery: delivery, p_repo: payload.repository!.id, p_name: payload.repository!.full_name, p_items: read.items, p_post: read.post });
    return Response.json({ ok: true, linked });
  } catch (e) {
    console.error("github webhook:", e instanceof Error ? e.message : e);
    return fail("database", 500);
  }
}
