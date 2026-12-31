import { randomUUID } from "node:crypto";
import { done, exchangeGoogleCode, finish, revokeGoogle, seal } from "@/lib/integrations";
import { rpc } from "@/lib/stripe";

// Google sends the person back here
export async function GET(req: Request) {
  try {
    const f = await finish(req, "google_calendar");
    if (!f) return done(req, "google_calendar", "failed");
    const { refresh, email, hasCalendar } = await exchangeGoogleCode(f.code, f.verifier, f.redirect);
    if (!refresh || !hasCalendar) {
      if (refresh) await revokeGoogle(refresh);
      return done(req, "google_calendar", "scope");
    }
    const id = randomUUID();
    await rpc(f.db, "save_calendar_account", { p_id: id, p_company: f.companyId, p_user: f.userId, p_email: email, p_token: seal(refresh, id) });
    return done(req, "google_calendar", "ok");
  } catch (e) {
    console.error("calendar callback:", e instanceof Error ? e.message : e);
    return done(req, "google_calendar", "failed");
  }
}
