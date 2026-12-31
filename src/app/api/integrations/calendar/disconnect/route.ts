import { caller, eventId, googleAccess, removeEvent, revokeGoogle, unseal } from "@/lib/integrations";
import { readJsonObject, UUID_RE } from "@/lib/ai";
import { fail, serviceDb } from "@/lib/stripe";

// POST {"account": "<id>"}: the person themselves, or an admin of the workspace. Removes the coming meetings copied to
// Google, Google's permission and everything stored about the connection.
export async function POST(req: Request) {
  const who = await caller(req);
  if (who instanceof Response) return who;
  const body = await readJsonObject(req);
  if (body instanceof Response) return body;
  if (typeof body.account !== "string" || !UUID_RE.test(body.account)) return fail("account must be an id", 400);
  // Visible to exactly the people who may disconnect it (its RLS policy)
  const { data: account } = await who.db.from("calendar_accounts").select("id").eq("id", body.account).maybeSingle();
  const db = serviceDb();
  if (!account) return fail("Already disconnected", 404);
  if (!db) return fail("This integration isn't set up on this server yet.", 503);

  const { data: token } = await db.from("integration_tokens").select("refresh_token").eq("account_id", account.id).maybeSingle();
  if (token)
    try {
      const refresh = unseal(token.refresh_token, account.id);
      const access = await googleAccess(refresh);
      const { data: copied } = await db.from("calendar_events").select("meeting_id").eq("account_id", account.id);
      const ids = (copied ?? []).map((e) => e.meeting_id as string);
      const { data: coming } = ids.length ? await db.from("meetings").select("id").in("id", ids).gt("starts_at", new Date().toISOString()).limit(200) : { data: [] };
      for (let i = 0; i < (coming?.length ?? 0); i += 5) await Promise.allSettled(coming!.slice(i, i + 5).map((m) => removeEvent(access, eventId(account.id, m.id))));
      await revokeGoogle(refresh);
    } catch (e) {
      // Google already refuses it, or is down: the connection still goes away here
      console.error("calendar disconnect:", e instanceof Error ? e.message : e);
    }
  const { error } = await db.from("calendar_accounts").delete().eq("id", account.id);
  return error ? fail("Couldn't disconnect. Try again.", 500) : Response.json({ ok: true });
}
