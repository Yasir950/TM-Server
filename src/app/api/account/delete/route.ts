import { createClient } from "@supabase/supabase-js";
import { revokeAppleToken } from "@/lib/apple";

// Deletes the caller's own account (web, desktop and mobile: Edit profile > Delete account). The files go first, through
// the Storage API, because deleting their rows in SQL leaves the bytes behind; then delete_my_account() removes the
// account and everything that hangs off it. Both functions refuse an account that has to stay (someone who owns a
// company with other people in it). See supabase/migrations/20261228000000_account_deletion_reports_blocks.sql.

export const maxDuration = 300;

// PostgREST's page size: a full page means there may be more files
const PAGE = 1000;

export async function POST(req: Request) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return Response.json({ error: "Account deletion is not configured on the server" }, { status: 503 });
  const jwt = req.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!jwt) return Response.json({ error: "Sign in first" }, { status: 401 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const admin = createClient(url, key, { auth: { persistSession: false } });
  const { data: auth } = await admin.auth.getUser(jwt);
  if (!auth.user) return Response.json({ error: "Sign in first" }, { status: 401 });

  // The database functions act on whoever is calling, so they get the caller's token, never the service key
  const user = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
  // P0001: a reason written for the person, such as owning a company
  const refuse = (error: { code?: string; message: string }) => {
    if (error.code === "P0001") return Response.json({ error: error.message }, { status: 409 });
    console.error("account/delete:", error.message);
    return Response.json({ error: "Your account couldn't be deleted. Please try again." }, { status: 500 });
  };

  for (let page = 0; ; page++) {
    const { data, error } = await user.rpc("my_account_files");
    if (error) return refuse(error);
    const files = (data ?? []) as { bucket: string; name: string }[];
    for (const bucket of new Set(files.map((f) => f.bucket))) {
      const names = files.filter((f) => f.bucket === bucket).map((f) => f.name);
      for (let i = 0; i < names.length; i += 100) {
        const { error } = await admin.storage.from(bucket).remove(names.slice(i, i + 100));
        if (error) return refuse({ message: error.message });
      }
    }
    if (files.length < PAGE) break;
    if (page === 50) return refuse({ message: "too many files for one request" });
  }

  // Someone who signed in with Apple: end that link at Apple too. Before the account goes, because the token goes with
  // it. Apple being down or not set up doesn't stop anyone from deleting their account.
  const { data: apple, error: appleError } = await admin.from("apple_tokens").select("refresh_token").eq("user_id", auth.user.id).maybeSingle();
  if (appleError) console.error("account/delete: reading the Apple token:", appleError.message);
  if (apple) await revokeAppleToken(apple.refresh_token).catch((e) => console.error("account/delete: revoking the Apple token:", e instanceof Error ? e.message : e));

  const { error } = await user.rpc("delete_my_account");
  if (error) return refuse(error);
  return Response.json({ ok: true });
}
