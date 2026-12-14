// Server-only: imported by API routes, never by client components
import { APP_NAME } from "@/lib/brand";

// One place that sends the app's own emails (contact form, reviews, upgrade requests, task notifications).
// Every email goes through Resend (RESEND_API_KEY) from EMAIL_FROM, default "Workchime <info@workchime.app>".
// The sender's domain (workchime.app) must be verified in Resend, or Resend refuses to deliver.

export type Mail = { to: string; subject: string; text: string; html?: string; replyTo?: string };

export const EMAIL_FROM = process.env.EMAIL_FROM || `${APP_NAME} <info@workchime.app>`;

export const mailConfigured = () => !!process.env.RESEND_API_KEY;

const payload = (m: Mail) => ({ from: EMAIL_FROM, to: [m.to], subject: m.subject, text: m.text, html: m.html, reply_to: m.replyTo });

// Resend's error body is JSON like {"name":"validation_error","message":"..."}
async function resendError(res: Response) {
  const raw = await res.text().catch(() => "");
  try {
    return `${res.status} ${(JSON.parse(raw) as { message?: string }).message ?? raw}`;
  } catch {
    return `${res.status} ${raw}`.trim();
  }
}

async function post(key: string, mail: Mail): Promise<string | null> {
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload(mail)),
    });
    return res.ok ? null : await resendError(res);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sends many separate emails (one recipient each) through Resend's batch API, 100 per request.
 *  Permissive validation: one bad address doesn't stop the rest. If a whole batch request fails,
 *  falls back to one request per email, paced under Resend's default rate limit (2 per second).
 *  Never throws; returns how many Resend accepted and why the others failed. */
export async function sendBatch(mails: Mail[]): Promise<{ sent: number; errors: string[] }> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { sent: 0, errors: ["RESEND_API_KEY is not set"] };
  let sent = 0;
  const errors: string[] = [];
  for (let i = 0; i < mails.length; i += 100) {
    const chunk = mails.slice(i, i + 100);
    let batchError: string | null = null;
    try {
      const res = await fetch("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "x-batch-validation": "permissive" },
        body: JSON.stringify(chunk.map(payload)),
      });
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { data?: unknown[]; errors?: { index: number; message: string }[] };
        const failed = body.errors ?? [];
        sent += Array.isArray(body.data) ? body.data.length : chunk.length - failed.length;
        for (const f of failed) errors.push(`${chunk[f.index]?.to ?? "?"}: ${f.message}`);
        if (i + 100 < mails.length) await sleep(600);
        continue;
      }
      batchError = await resendError(res);
    } catch (e) {
      batchError = e instanceof Error ? e.message : String(e);
    }
    console.error("mail: Resend batch failed, sending one by one:", batchError);
    for (const m of chunk) {
      const err = await post(key, m);
      if (err) errors.push(`${m.to}: ${err}`);
      else sent++;
      await sleep(550);
    }
  }
  if (errors.length) console.error("mail: some emails failed", errors);
  return { sent, errors };
}

/** Sends one email through Resend from EMAIL_FROM; returns true when Resend accepted it. Never throws. */
export async function sendMail(mail: Mail): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.warn("mail: RESEND_API_KEY is not set, email not sent");
    return false;
  }
  const err = await post(key, mail);
  if (err) console.error("mail: Resend failed", err);
  return !err;
}
