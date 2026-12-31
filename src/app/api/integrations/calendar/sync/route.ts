import type { SupabaseClient } from "@supabase/supabase-js";
import { Disconnected, eventBody, eventHash, eventId, googleAccess, putEvent, removeEvent, secretMatches, unseal, type SyncMeeting } from "@/lib/integrations";
import { appUrl, fail, rpc, serviceDb } from "@/lib/stripe";

type Account = { id: string; user_id: string; status: string };
type Meeting = SyncMeeting & { channel_id: string; cancelled_at: string | null; meeting_invitees: { user_id: string; response: string }[]; channels: { company_id: string } | null };

function check<T>({ data, error }: { data: T; error: { message: string } | null }) {
  if (error) throw new Error(error.message);
  return data;
}

// Makes every connected calendar match one meeting: there for those invited who haven't declined, gone for the rest
async function syncMeeting(db: SupabaseClient, meetingId: string, link: (channelId: string) => string, access: (a: Account) => Promise<string>) {
  const meeting = check(
    await db.from("meetings").select("id, title, description, starts_at, duration_minutes, channel_id, cancelled_at, meeting_invitees(user_id, response), channels(company_id)").eq("id", meetingId).maybeSingle(),
  ) as unknown as Meeting | null;
  const copied = new Map((check(await db.from("calendar_events").select("account_id, hash").eq("meeting_id", meetingId)) ?? []).map((e) => [e.account_id as string, e.hash as string]));

  const wanted = new Set<string>();
  const accounts = new Map<string, Account>();
  const columns = "id, user_id, status";
  if (meeting && !meeting.cancelled_at && meeting.channels) {
    const company = meeting.channels.company_id;
    const on = check(await db.from("integration_settings").select("enabled").eq("company_id", company).eq("provider", "google_calendar").maybeSingle());
    const people = meeting.meeting_invitees.filter((i) => i.response !== "declined").map((i) => i.user_id);
    if (on?.enabled && people.length)
      for (const a of check(await db.from("calendar_accounts").select(columns).eq("company_id", company).in("user_id", people)) as Account[]) {
        accounts.set(a.id, a);
        wanted.add(a.id);
      }
  }
  const others = [...copied.keys()].filter((id) => !accounts.has(id));
  if (others.length) for (const a of check(await db.from("calendar_accounts").select(columns).in("id", others)) as Account[]) accounts.set(a.id, a);

  const body = meeting && eventBody(meeting, link(meeting.channel_id));
  const hash = body && eventHash(body);
  let ok = true;
  for (const a of accounts.values()) {
    if (a.status !== "active") continue;
    const id = eventId(a.id, meetingId);
    try {
      if (wanted.has(a.id)) {
        if (copied.get(a.id) === hash) continue;
        await putEvent(await access(a), id, body!, copied.has(a.id));
        check(await db.from("calendar_events").upsert({ account_id: a.id, meeting_id: meetingId, hash }, { onConflict: "account_id,meeting_id" }));
      } else {
        await removeEvent(await access(a), id);
        check(await db.from("calendar_events").delete().eq("account_id", a.id).eq("meeting_id", meetingId));
      }
      await db.from("calendar_accounts").update({ last_sync_at: new Date().toISOString() }).eq("id", a.id);
    } catch (e) {
      // Google refused the connection: only the person can fix that, so it isn't retried
      if (e instanceof Disconnected) await db.from("calendar_accounts").update({ status: "error" }).eq("id", a.id);
      else {
        ok = false;
        console.error("calendar sync:", e instanceof Error ? e.message : e);
      }
    }
  }
  return ok;
}

// Called by the database (poke_calendar_sync()) with X-Push-Secret when meetings changed
export async function POST(req: Request) {
  if (!secretMatches(req.headers.get("x-push-secret"), process.env.PUSH_SECRET)) return fail("forbidden", 403);
  const db = serviceDb();
  if (!db) return fail("SUPABASE_SERVICE_ROLE_KEY is not set", 503);
  const link = (channelId: string) => appUrl(req, `/?c=${channelId}`);
  // One access token per account for the whole run
  const tokens = new Map<string, Promise<string>>();
  const access = (a: Account) => {
    let t = tokens.get(a.id);
    if (!t) {
      t = (async () => {
        const row = check(await db.from("integration_tokens").select("refresh_token").eq("account_id", a.id).single()) as { refresh_token: string };
        return googleAccess(unseal(row.refresh_token, a.id));
      })();
      tokens.set(a.id, t);
    }
    return t;
  };
  const until = Date.now() + 40_000;
  let count = 0;
  while (Date.now() < until) {
    const jobs = await rpc<{ meeting_id: string; version: number }[]>(db, "claim_calendar", { p_limit: 5 });
    if (!jobs.length) break;
    for (const j of jobs) {
      const ok = await syncMeeting(db, j.meeting_id, link, access).catch((e) => (console.error("calendar sync:", e instanceof Error ? e.message : e), false));
      await rpc(db, "finish_calendar", { p_meeting: j.meeting_id, p_version: j.version, p_ok: ok });
      count++;
    }
  }
  return Response.json({ ok: true, count });
}
