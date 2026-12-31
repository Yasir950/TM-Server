// Server-only: Google Calendar and GitHub connections, shared by app/api/integrations/*. See docs/integrations.md.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { asCaller } from "@/lib/company-header";
import { getAuthCookieDomain } from "@/lib/domains";
import { appUrl, fail, rpc, serviceDb } from "@/lib/stripe";

export type Provider = "google_calendar" | "github";
const COOKIE = "wc-connect";
const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";

// 32 bytes, base64 or hex, in INTEGRATIONS_KEY
function key() {
  const v = process.env.INTEGRATIONS_KEY ?? "";
  const k = /^[0-9a-f]{64}$/i.test(v) ? Buffer.from(v, "hex") : Buffer.from(v, "base64");
  return k.length === 32 ? k : null;
}

// AES-256-GCM. The account's id is authenticated with it, so a token copied to another account's row doesn't open.
export function seal(text: string, accountId: string) {
  const k = key();
  if (!k) throw new Error("INTEGRATIONS_KEY must be 32 bytes");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", k, iv).setAAD(Buffer.from(accountId));
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url")}`;
}
export function unseal(sealed: string, accountId: string) {
  const k = key();
  if (!k || !sealed.startsWith("v1.")) throw new Error("can't read a stored token");
  const b = Buffer.from(sealed.slice(3), "base64url");
  const d = createDecipheriv("aes-256-gcm", k, b.subarray(0, 12)).setAAD(Buffer.from(accountId)).setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

export const configured = (p: Provider) =>
  !!process.env.SUPABASE_SERVICE_ROLE_KEY &&
  (p === "github"
    ? !!(process.env.GITHUB_APP_SLUG && process.env.GITHUB_APP_CLIENT_ID && process.env.GITHUB_APP_CLIENT_SECRET && process.env.GITHUB_WEBHOOK_SECRET)
    : !!(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && key()));

export const secretMatches = (given: string | null, expected: string | undefined) => {
  if (!given || !expected) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(given), h(expected));
};

export const githubSigned = (raw: string, signature: string | null) =>
  !!process.env.GITHUB_WEBHOOK_SECRET && secretMatches(signature, `sha256=${createHmac("sha256", process.env.GITHUB_WEBHOOK_SECRET).update(raw).digest("hex")}`);

// The caller's own database session, and their user id
export async function caller(req: Request) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return fail("Sign in first", 401);
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
    global: { headers: asCaller(req, token) },
  });
  const { data } = await db.auth.getUser(token);
  return data.user ? { db, userId: data.user.id } : fail("Your session has expired. Sign in again.", 401);
}

const callbackUrl = (req: Request, p: Provider) => {
  // Not under /app: API routes sit at the root of every host
  const base = process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin;
  return new URL(`/api/integrations/${p === "github" ? "github" : "calendar"}/callback`, base).toString();
};
const sha256 = (s: string) => createHash("sha256").update(s);

// Starts a sign-in: the address to send the person to. The state is tied to this browser by a cookie, so a link made in
// someone else's browser can't connect their account here.
export async function start(req: Request, p: Provider) {
  if (!configured(p)) return fail("This integration isn't set up on this server yet.", 503);
  const who = await caller(req);
  if (who instanceof Response) return who;
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const { error } = await who.db.rpc("start_integration", { p_provider: p, p_hash: sha256(state).digest("hex"), p_verifier: verifier });
  if (error) return fail(/turned off/.test(error.message) ? "This integration is turned off, or only admins can connect it." : "Couldn't start. Try again.", 403);
  const domain = getAuthCookieDomain();
  (await cookies()).set(COOKIE, state, { httpOnly: true, sameSite: "lax", secure: new URL(callbackUrl(req, p)).protocol === "https:", path: "/api/integrations", maxAge: 600, ...(domain ? { domain } : {}) });

  const url = new URL(p === "github" ? "https://github.com/login/oauth/authorize" : "https://accounts.google.com/o/oauth2/v2/auth");
  const params: Record<string, string> = {
    client_id: (p === "github" ? process.env.GITHUB_APP_CLIENT_ID : process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID)!,
    redirect_uri: callbackUrl(req, p),
    response_type: "code",
    state,
    code_challenge: sha256(verifier).digest("base64url"),
    code_challenge_method: "S256",
    // Google gives a refresh token only for offline access, and again only when consent is asked for again
    ...(p === "github" ? {} : { scope: `openid email ${CALENDAR_SCOPE}`, access_type: "offline", prompt: "consent" }),
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return Response.json({ url: url.toString() });
}

// The other end of start(): who it was for and the code's proof, or null
export async function finish(req: Request, p: Provider) {
  const params = new URL(req.url).searchParams;
  const state = params.get("state");
  const code = params.get("code");
  const jar = await cookies();
  const mine = jar.get(COOKIE)?.value;
  const domain = getAuthCookieDomain();
  jar.set(COOKIE, "", { path: "/api/integrations", maxAge: 0, ...(domain ? { domain } : {}) });
  const db = serviceDb();
  if (!db || !state || !code || !secretMatches(state, mine)) return null;
  const [row] = await rpc<{ company_id: string; user_id: string; verifier: string }[]>(db, "finish_integration", { p_provider: p, p_hash: sha256(state).digest("hex") });
  return row ? { db, code, companyId: row.company_id, userId: row.user_id, verifier: row.verifier, redirect: callbackUrl(req, p) } : null;
}

// Back to the app; it shows the outcome (openLink in store.tsx)
export const done = (req: Request, p: Provider, outcome: "ok" | "failed" | "scope" | "none") => Response.redirect(appUrl(req, `/?connected=${p}:${outcome}`), 303);

// Google ------------------------------------------------------------------------------------------------------------

export class Disconnected extends Error {}

async function googleToken(body: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, ...body }),
    signal: AbortSignal.timeout(15_000),
  });
  const out = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; id_token?: string; scope?: string; error?: string };
  if (out.error === "invalid_grant") throw new Disconnected("Google no longer accepts this connection");
  if (!res.ok || !out.access_token) throw new Error(`Google sign-in answered ${res.status} ${out.error ?? ""}`);
  return { ...out, access_token: out.access_token };
}

export async function exchangeGoogleCode(code: string, verifier: string, redirect: string) {
  const t = await googleToken({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect });
  let email = "";
  try {
    // Straight from Google over HTTPS, so its signature needs no checking. Only shown, never used to identify anyone.
    email = JSON.parse(Buffer.from(t.id_token!.split(".")[1], "base64url").toString()).email ?? "";
  } catch {}
  // People can untick the calendar on Google's page
  return { refresh: t.refresh_token, email, hasCalendar: !!t.scope?.split(" ").includes(CALENDAR_SCOPE) };
}

export const googleAccess = async (refresh: string) => (await googleToken({ grant_type: "refresh_token", refresh_token: refresh })).access_token;

export const revokeGoogle = (refresh: string) =>
  fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token: refresh }), signal: AbortSignal.timeout(10_000) }).then(
    () => {},
    () => {},
  );

const EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
export const calendarApi = (access: string, method: string, path: string, body?: object) =>
  fetch(`${EVENTS}${path}`, {
    method,
    headers: { Authorization: `Bearer ${access}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });

export type SyncMeeting = { id: string; title: string; description: string; starts_at: string; duration_minutes: number };

// Letters a-v and digits only, unique per calendar: two people can connect the same Google account
export const eventId = (accountId: string, meetingId: string) => `${meetingId}${accountId}`.replace(/-/g, "").toLowerCase();

export function eventBody(m: SyncMeeting, link: string) {
  const start = Date.parse(m.starts_at);
  return {
    summary: m.title,
    description: [m.description, `Join in Workchime: ${link}`].filter(Boolean).join("\n\n"),
    start: { dateTime: new Date(start).toISOString() },
    end: { dateTime: new Date(start + m.duration_minutes * 60_000).toISOString() },
    // Also brings back an event that was deleted in Google when its meeting changes
    status: "confirmed",
    source: { title: "Workchime", url: link },
    extendedProperties: { private: { workchime: m.id } },
  };
}
export const eventHash = (body: object) => sha256(JSON.stringify(body)).digest("hex");

export async function putEvent(access: string, id: string, body: object, known: boolean) {
  const insert = () => calendarApi(access, "POST", "", { id, ...body });
  const update = () => calendarApi(access, "PUT", `/${id}`, body);
  let res = await (known ? update() : insert());
  if (known && (res.status === 404 || res.status === 410)) res = await insert();
  // Already there: an earlier try got through but wasn't recorded
  else if (!known && res.status === 409) res = await update();
  if (!res.ok) throw new Error(`Google Calendar answered ${res.status}`);
}
export async function removeEvent(access: string, id: string) {
  const res = await calendarApi(access, "DELETE", `/${id}`);
  if (!res.ok && res.status !== 404 && res.status !== 410) throw new Error(`Google Calendar answered ${res.status}`);
}
