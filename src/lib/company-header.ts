// Which workspace a request acts in (see supabase/migrations/20261227000000_multi_workspace.sql). The browser and
// mobile clients send it with database requests and with calls to the app's API routes; those routes pass it on.
export const COMPANY_HEADER = "x-workchime-company";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Headers for a Supabase client acting as the caller: their token, and their workspace when they sent one. The
// database only honours a workspace the caller belongs to, so this passes the value on without checking it.
export function asCaller(req: Request, token: string): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const company = req.headers.get(COMPANY_HEADER);
  if (company && UUID.test(company)) headers[COMPANY_HEADER] = company;
  return headers;
}
