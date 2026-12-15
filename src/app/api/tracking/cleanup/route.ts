import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";

// Called once a day by tracking_daily() in the database over pg_net, never by browsers (X-Push-Secret = PUSH_SECRET).
// Deletes activity-tracker screenshots past their company's retention, and stray files with no row, through the
// Storage API: Supabase refuses direct deletes from storage.objects. Needs SUPABASE_SERVICE_ROLE_KEY.
// See supabase/migrations/20261217000000_employee_tracking.sql.

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const secret = process.env.PUSH_SECRET;
  if (!secret || req.headers.get("x-push-secret") !== secret) return Response.json({ error: "forbidden" }, { status: 403 });
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return Response.json({ error: "SUPABASE_SERVICE_ROLE_KEY is not set" }, { status: 503 });

  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false } });
  let files = 0;
  let rows = 0;
  // A few rounds of up to 1000 each, so a backlog clears over a few days without a long request
  for (let round = 0; round < 10; round++) {
    const { data, error } = await db.rpc("tracking_expired", { p_secret: secret, p_limit: 1000 });
    if (error) return Response.json({ error: error.message, files, rows }, { status: 500 });
    const list = (data ?? []) as { screenshot_id: string | null; name: string }[];
    if (!list.length) break;
    const names = [...new Set(list.map((r) => r.name))];
    for (let i = 0; i < names.length; i += 100) {
      const { error: rmErr } = await db.storage.from("screenshots").remove(names.slice(i, i + 100));
      if (rmErr) return Response.json({ error: rmErr.message, files, rows }, { status: 500 });
    }
    files += names.length;
    const ids = [...new Set(list.map((r) => r.screenshot_id).filter((id): id is string => !!id))];
    if (ids.length) {
      const { error: delErr } = await db.rpc("tracking_forget", { p_secret: secret, p_ids: ids });
      if (delErr) return Response.json({ error: delErr.message, files, rows }, { status: 500 });
      rows += ids.length;
    }
  }
  return Response.json({ files, rows });
}
