// Server-only: imported by API routes, never by client components
import { APP_NAME } from "@/lib/brand";

// One place that sends the app's own emails (contact form, reviews, upgrade requests, task notifications).
// Every email goes through Resend (RESEND_API_KEY) from EMAIL_FROM, default "Workchime <info@workchime.app>".
// The sender's domain (workchime.app) must be verified in Resend, or Resend refuses to deliver.

export type Mail = { to: string; subject: string; text: string; html?: string; replyTo?: string };

export const EMAIL_FROM = process.env.EMAIL_FROM || `${APP_NAME} <info@workchime.app>`;

export const mailConfigured = () => !!process.env.RESEND_API_KEY;

/** Sends one email through Resend from EMAIL_FROM; returns true when Resend accepted it. Never throws. */
export async function sendMail(mail: Mail): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.warn("mail: RESEND_API_KEY is not set, email not sent");
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: EMAIL_FROM, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html, reply_to: mail.replyTo }),
    });
    if (!res.ok) console.error("mail: Resend failed", res.status, await res.text().catch(() => ""));
    return res.ok;
  } catch (e) {
    console.error("mail: Resend request failed", e instanceof Error ? e.message : e);
    return false;
  }
}
