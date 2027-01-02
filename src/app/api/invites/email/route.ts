import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { asCaller } from "@/lib/company-header";
import { APP_NAME } from "@/lib/brand";
import { mailConfigured, sendMail } from "@/lib/mailer";
import { renderEmail, renderText, type EmailContent } from "@/lib/email-layout";

// Emails people their join links after "Invite people" (components/chat/Company.tsx).
// POST {"tokens": ["..."]} with the inviter's session as a Bearer token. claim_invite_emails() (see
// supabase/migrations/20261221000000_invite_emails.sql) returns only the caller's own usable email invites, at most
// once every 10 minutes each, so this route can't be used to email arbitrary addresses.

// Same rule as lib/domains appHref: the app domain's root in production, /app on a single origin (local development)
const joinUrl = (req: NextRequest, token: string) => {
  const app = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, "");
  return `${app || `${req.nextUrl.origin}/app`}/?invite=${encodeURIComponent(token)}`;
};
const roleLabel: Record<string, string> = { admin: "an admin", member: "a member", guest: "a guest" };

type Claimed = { email: string; token: string; role: string; company_name: string; inviter: string };

export async function POST(req: NextRequest) {
  const jwt = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!jwt) return Response.json({ error: "Sign in first" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { tokens?: unknown } | null;
  const tokens = Array.isArray(body?.tokens) ? body.tokens.filter((t): t is string => typeof t === "string").slice(0, 200) : [];
  if (!tokens.length) return Response.json({ error: "No invites given" }, { status: 400 });
  if (!mailConfigured()) return Response.json({ sent: [], failed: [], error: "Email isn't set up on this server" }, { status: 503 });

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
    global: { headers: asCaller(req, jwt) },
  });
  const { data, error } = await supabase.rpc("claim_invite_emails", { p_tokens: tokens });
  if (error) return Response.json({ error: error.message }, { status: 400 });

  const sent: string[] = [];
  const failed: string[] = [];
  const failedTokens: string[] = [];
  for (const i of (data ?? []) as Claimed[]) {
    const url = joinUrl(req, i.token);
    const content: EmailContent = {
      icon: "invite",
      eyebrow: "Invitation",
      title: `Join ${i.company_name} on ${APP_NAME}`,
      intro: `${i.inviter || "A teammate"} invited you to join ${i.company_name} on ${APP_NAME} as ${roleLabel[i.role] ?? "a member"}. Create a free account or sign in with this email address (${i.email}), and you'll be added to the company.`,
      button: { label: `Join ${i.company_name}`, url },
      footer: `This invitation works once and expires in 30 days. If you weren't expecting it, you can ignore this email.`,
    };
    const ok = await sendMail({
      to: i.email,
      subject: `${i.inviter || "A teammate"} invited you to ${i.company_name} on ${APP_NAME}`,
      text: renderText(content),
      html: renderEmail(content),
    });
    (ok ? sent : failed).push(i.email);
    if (!ok) failedTokens.push(i.token);
  }
  // claim_invite_emails stamped emailed_at before sending; take it back for the ones Resend refused, so Members
  // doesn't say "emailed" and Resend email works straight away
  if (failedTokens.length) await supabase.rpc("release_invite_emails", { p_tokens: failedTokens });
  return Response.json({ sent, failed });
}
