import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { asCaller } from "@/lib/company-header";
import { APP_NAME } from "@/lib/brand";
import { sendMail } from "@/lib/mailer";
import { renderEmail, renderText, ADMIN_ORIGIN, type EmailContent } from "@/lib/email-layout";

// Contact form (public site) and plan upgrade requests (Admin > Plan).
// Every request is saved to public.contact_requests, then emailed (lib/mailer, from EMAIL_FROM) to CONTACT_EMAIL.
// Without email configured the request is still saved and super admins see it in the app.

const TO = process.env.CONTACT_EMAIL || "368yasir@gmail.com";

const KINDS = ["sales", "upgrade", "general"] as const;
type Kind = (typeof KINDS)[number];
const LABEL: Record<Kind, string> = { sales: "Sales inquiry", upgrade: "Upgrade request", general: "Contact form" };

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

const sendEmail = (subject: string, content: EmailContent, replyTo: string) =>
  sendMail({ to: TO, subject, text: renderText(content), html: renderEmail(content), replyTo });

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "Invalid request" }, { status: 400 });
  // Bots fill every field; people never see this one
  if (str(body.website, 200)) return Response.json({ ok: true });

  const kind = (KINDS as readonly string[]).includes(body.kind as string) ? (body.kind as Kind) : "general";
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
    global: token ? { headers: asCaller(req, token) } : undefined,
  });

  // From inside the app: an admin asking to move their company to another plan
  if (token && kind === "upgrade") {
    const note = str(body.message, 2000);
    const { data, error } = await supabase.rpc("request_upgrade", { p_plan: "pro", p_message: note });
    if (error) return Response.json({ error: error.message }, { status: 400 });
    const info = data as { name: string; email: string; company: string; handle: string; plan: string; members: number };
    const emailed = await sendEmail(
      `[${APP_NAME}] ${info.company} wants Pro`,
      {
        eyebrow: "Upgrade request",
        title: `${info.company} wants Pro`,
        intro: `${info.name} asked to move ${info.company} from ${info.plan} to pro. Reply to this email to reach them.`,
        rows: [
          ["Requested by", `${info.name} (${info.email})`],
          ["Company", `${info.company} (@${info.handle})`],
          ["Current plan", info.plan],
          ["Active members", String(info.members)],
        ],
        quote: note,
        button: { label: "Open Super admin", url: ADMIN_ORIGIN },
        footer: "Switch the plan in Super admin > Companies.",
      },
      info.email,
    );
    return Response.json({ ok: true, emailed });
  }

  // From inside the app: a question from a member. Pro workspaces are marked, so they can be answered first.
  if (token && body.kind === "support") {
    const { data, error } = await supabase.rpc("request_support", { p_message: str(body.message, 5000) });
    if (error) return Response.json({ error: error.message }, { status: 400 });
    const info = data as { name: string; email: string; company: string; handle: string; priority: boolean };
    const emailed = await sendEmail(
      `[${APP_NAME}] ${info.priority ? "[Priority] " : ""}Support: ${info.company}`,
      {
        icon: "support",
        eyebrow: info.priority ? "Priority support" : "Support",
        title: `${info.name} needs help`,
        intro: `Reply to this email to answer. Target: ${info.priority ? "4 business hours" : "2 business days"}.`,
        rows: [["From", `${info.name} (${info.email})`], ["Company", `${info.company} (@${info.handle})`], ["Plan", info.priority ? "Pro" : "Free"]],
        quote: str(body.message, 5000),
        footer: "Also listed in Super admin > Requests.",
      },
      info.email,
    );
    return Response.json({ ok: true, emailed });
  }

  // Public contact form
  const row = {
    kind,
    name: str(body.name, 120),
    email: str(body.email, 200),
    company: str(body.company, 200),
    team_size: str(body.team_size, 40),
    message: str(body.message, 5000),
  };
  if (!row.name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.email)) {
    return Response.json({ error: "Please enter your name and a valid email address." }, { status: 400 });
  }
  if (!row.message && kind === "general") return Response.json({ error: "Please write a message." }, { status: 400 });

  const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  // The saved copy is a backup for the email: only the spam brake stops the request,
  // anything else (e.g. the plans migration not applied yet) is logged and the email still goes out
  const { error } = await anon.from("contact_requests").insert(row);
  if (error && /too many requests/i.test(error.message)) return Response.json({ error: error.message }, { status: 429 });
  if (error) console.error("contact: could not save request", error.message);

  const emailed = await sendEmail(
    `[${APP_NAME}] ${LABEL[kind]} from ${row.name}${row.company ? `, ${row.company}` : ""}`,
    {
      icon: "message",
      eyebrow: LABEL[kind],
      title: `New message from ${row.name}`,
      intro: "Reply to this email to answer them directly.",
      rows: [
        ["Name", row.name],
        ["Email", row.email],
        ["Company", row.company],
        ["Team size", row.team_size],
        ["Topic", LABEL[kind]],
      ],
      quote: row.message,
      footer: "Sent from the contact form. Also listed in Super admin > Requests.",
    },
    row.email,
  );
  if (error && !emailed) return Response.json({ error: "Your message couldn't be sent. Please try again later." }, { status: 503 });
  return Response.json({ ok: true, emailed });
}
