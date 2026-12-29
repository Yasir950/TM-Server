import { showsPlans } from "./runtime";

// Database errors in words people understand (port of friendlyError in src/lib/supabase.ts). Messages the database
// raises on purpose (`raise exception`, code P0001) are already written for people and pass through; constraint,
// permission and network errors don't.
// The iPhone app can't offer or mention buying a plan (lib/runtime.ts), so there a plan limit is stated plainly
const LIMITS: Record<string, string> = {
  members: "This workspace has as many members as it can have.",
  channels: "This workspace has as many channels as it can have. Archive one to make room.",
  workspaces: "This account already owns a workspace.",
  post: "This workspace has more members than its limit, so you can read but not post.",
  edit: "It's too late to edit or delete this message.",
  call_size: "This call is full.",
  call_time: "This group call has reached its time limit.",
  file_size: "This file is too large for this workspace.",
  storage: "This workspace has used all of its file storage.",
};
// Said after a Free cap that someone just reached (never on iPhone, see above)
const FREE_CAPS = ["members", "channels", "call_size"];
export const PRO_LIFTS_IT = "Pro lifts this limit for $5 per user a month; the workspace owner can upgrade in the web app.";
export const planLimit = (error: { hint?: string | null } | null | undefined) => (error?.hint?.startsWith("upgrade:") ? error.hint.slice(8) : null);

export function friendlyError(error: { message?: string; code?: string; details?: string; hint?: string | null } | null | undefined): string {
  if (!error) return "";
  const limit = planLimit(error);
  if (limit && !showsPlans) return LIMITS[limit] ?? "This isn't available in this workspace.";
  const msg = error.message ?? "";
  const text = `${msg} ${error.details ?? ""}`;
  if (/failed to fetch|network|load failed/i.test(msg)) return "Couldn't reach the server. Check your connection and try again.";
  if (/jwt|session/i.test(msg)) return "Your session has expired. Sign in again.";
  switch (error.code) {
    case "23505":
      if (/handle/.test(text)) return "That handle is already taken. Try another one.";
      if (/domain/.test(text)) return "That domain is already used by a company.";
      if (/username/.test(text)) return "That username is taken. Try another one.";
      return "That already exists.";
    case "23514":
      if (/handle/.test(text)) return "Handles are 2–39 lowercase letters, numbers and dashes, starting with a letter or number.";
      if (/domain/.test(text)) return "Enter a domain like acme.com.";
      if (/name/.test(text)) return "Enter a name.";
      if (/description/.test(text)) return "The description can be at most 500 characters.";
      if (/max_uses/.test(text)) return "Max uses must be 1 or more, or left empty for no limit.";
      return "Some of the values aren't allowed. Check them and try again.";
    case "23502":
      return "Fill in the required fields.";
    case "22P02":
      return "That link or code isn't valid.";
    case "42501":
      return "You don't have permission to do that. Your access may have changed: close and reopen the app.";
    case "P0001": {
      if (msg === "admins only") return "Only admins can do that.";
      const t = msg.trim();
      const said = t ? t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".") : "Something went wrong. Please try again.";
      return limit && FREE_CAPS.includes(limit) && /\bFree\b/.test(said) ? `${said} ${PRO_LIFTS_IT}` : said;
    }
  }
  if (/row-level security|permission denied/i.test(msg)) return "You don't have permission to do that. Your access may have changed: close and reopen the app.";
  return "Something went wrong. Please try again.";
}
