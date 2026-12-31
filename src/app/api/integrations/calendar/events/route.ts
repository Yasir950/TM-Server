import { calendarApi, caller, configured, Disconnected, googleAccess, unseal } from "@/lib/integrations";
import { fail, serviceDb } from "@/lib/stripe";

type GoogleEvent = {
  id: string;
  summary?: string;
  htmlLink?: string;
  hangoutLink?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  extendedProperties?: { private?: Record<string, string> };
};

// The caller's own Google events for the next two weeks, read as they ask and never stored
export async function GET(req: Request) {
  if (!configured("google_calendar")) return fail("Google Calendar isn't set up on this server yet.", 503);
  const who = await caller(req);
  if (who instanceof Response) return who;
  // The person's own session decides which account; only then is its token read
  const { data: company } = await who.db.rpc("current_company");
  const { data: account } = await who.db.from("calendar_accounts").select("id, status").eq("user_id", who.userId).eq("company_id", company).maybeSingle();
  const { data: setting } = await who.db.from("integration_settings").select("enabled").eq("company_id", company).eq("provider", "google_calendar").maybeSingle();
  if (!account || !setting?.enabled) return fail("Google Calendar isn't connected.", 404);
  if (account.status !== "active") return fail("reconnect", 409);
  const db = serviceDb()!;
  const { data: token } = await db.from("integration_tokens").select("refresh_token").eq("account_id", account.id).maybeSingle();
  if (!token) return fail("Google Calendar isn't connected.", 404);
  try {
    const access = await googleAccess(unseal(token.refresh_token, account.id));
    const q = new URLSearchParams({ timeMin: new Date().toISOString(), timeMax: new Date(Date.now() + 14 * 86400_000).toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "50" });
    const res = await calendarApi(access, "GET", `?${q}`);
    if (!res.ok) return fail("Google Calendar didn't answer. Try again later.", 502);
    const { items = [] } = (await res.json()) as { items?: GoogleEvent[] };
    return Response.json({
      events: items
        // Workchime's own meetings are in the list already
        .filter((e) => !e.extendedProperties?.private?.workchime && (e.start?.dateTime || e.start?.date))
        .map((e) => ({ id: e.id, title: e.summary || "Busy", start: e.start!.dateTime ?? e.start!.date, end: e.end?.dateTime ?? e.end?.date ?? null, all_day: !e.start!.dateTime, url: e.htmlLink ?? null, call: e.hangoutLink ?? null })),
    });
  } catch (e) {
    if (e instanceof Disconnected) {
      await db.from("calendar_accounts").update({ status: "error" }).eq("id", account.id);
      return fail("reconnect", 409);
    }
    console.error("calendar events:", e instanceof Error ? e.message : e);
    return fail("Google Calendar didn't answer. Try again later.", 502);
  }
}
