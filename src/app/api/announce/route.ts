import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { mailConfigured, sendBatch, sendMail } from "@/lib/mailer";
import { findCampaign, renderCampaign, CAMPAIGNS } from "@/lib/campaigns";

// Super admin > Email: one-off emails to company owners (lib/campaigns).
// GET ?campaign=<id>        HTML preview of the email (no personal data, so no sign-in needed)
// POST {campaign, mode}     signed-in super admins only (checked by the super-admin-only RPCs below):
//   mode "test": sends the email to the signed-in super admin only
//   mode "all":  moves every Free company to Pro when the campaign grants it, then emails each company's owner, one email each

export async function GET(req: NextRequest) {
  const c = findCampaign(req.nextUrl.searchParams.get("campaign")) ?? CAMPAIGNS[0];
  return new Response(renderCampaign(c, "Alex").html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

type UserRow = { id: string; full_name: string; username: string; email: string | null };
type CompanyRow = { id: string; plan: string; owner_name: string | null; owner_email: string | null };

const firstName = (u: { full_name?: string | null; username?: string | null }) => (u.full_name || u.username || "").trim().split(/\s+/)[0] ?? "";

// Sending one by one (when a batch is refused) takes about half a second per email
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const body = (await req.json().catch(() => null)) as { campaign?: string; mode?: string } | null;
  const campaign = findCampaign(body?.campaign);
  if (!token) return Response.json({ error: "Sign in first" }, { status: 401 });
  if (!campaign || (body?.mode !== "test" && body?.mode !== "all")) return Response.json({ error: "Invalid request" }, { status: 400 });
  if (!mailConfigured()) return Response.json({ error: "RESEND_API_KEY is not set on the server" }, { status: 503 });

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  // Raises "super admins only" for anyone else
  const { data: users, error } = await supabase.rpc("platform_users");
  if (error) return Response.json({ error: error.message }, { status: 403 });

  if (body.mode === "test") {
    const { data } = await supabase.auth.getUser(token);
    const me = (users as UserRow[]).find((u) => u.id === data.user?.id);
    if (!me?.email) return Response.json({ error: "Your account has no email address" }, { status: 400 });
    const ok = await sendMail({ to: me.email, ...renderCampaign(campaign, firstName(me)) });
    return ok ? Response.json({ sent: 1, to: me.email }) : Response.json({ error: "Resend refused the email; check the server logs" }, { status: 502 });
  }

  const { data: companies, error: cErr } = await supabase.rpc("platform_companies");
  if (cErr) return Response.json({ error: cErr.message }, { status: 500 });

  let upgraded = 0;
  if (campaign.grantsPro) {
    for (const c of (companies as CompanyRow[]).filter((c) => c.plan === "free")) {
      const { error: pErr } = await supabase.rpc("set_company_plan", { p_company: c.id, p_plan: "pro" });
      if (pErr) return Response.json({ error: `Could not move a company to Pro: ${pErr.message}`, upgraded }, { status: 500 });
      upgraded++;
    }
  }

  // Company owners only; someone who owns several companies gets one email
  const seen = new Set<string>();
  const mails = (companies as CompanyRow[])
    .filter((c) => c.owner_email && !seen.has(c.owner_email.toLowerCase()) && seen.add(c.owner_email.toLowerCase()))
    .map((c) => ({ to: c.owner_email!, ...renderCampaign(campaign, firstName({ full_name: c.owner_name })) }));
  const { sent, errors } = await sendBatch(mails);
  return Response.json({ sent, total: mails.length, upgraded, errors: errors.slice(0, 10) });
}
