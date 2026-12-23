// Database errors in words people understand (port of friendlyError in src/lib/supabase.ts). Messages the database
// raises on purpose (`raise exception`, code P0001) are already written for people and pass through; constraint,
// permission and network errors don't.
export function friendlyError(error: { message?: string; code?: string; details?: string } | null | undefined): string {
  if (!error) return "";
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
      return t ? t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".") : "Something went wrong. Please try again.";
    }
  }
  if (/row-level security|permission denied/i.test(msg)) return "You don't have permission to do that. Your access may have changed: close and reopen the app.";
  return "Something went wrong. Please try again.";
}
