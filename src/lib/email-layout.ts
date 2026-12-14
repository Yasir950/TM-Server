// Server-only: the branded HTML shell every email the app sends uses (lib/mailer).
// Styled like the Supabase auth emails (supabase/templates/*.html) so all mail looks like one product.
import { APP_NAME } from "@/lib/brand";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Absolute origin for the logo and links in emails
export const SITE_ORIGIN = (process.env.NEXT_PUBLIC_SITE_URL || "https://workchime.app").replace(/\/+$/, "");

// Where links in emails to the team point (Super admin lives in the app)
export const ADMIN_ORIGIN = (process.env.NEXT_PUBLIC_ADMIN_URL || process.env.NEXT_PUBLIC_APP_URL || `${SITE_ORIGIN}/app`).replace(/\/+$/, "");

export type EmailContent = {
  /** Short line shown above the title, e.g. "New review" */
  eyebrow?: string;
  title: string;
  /** Plain-text paragraph under the title */
  intro?: string;
  /** Label/value pairs shown as a small table */
  rows?: [string, string][];
  /** A quoted block of user-written text (message, review, description) */
  quote?: string;
  /** Raw HTML placed above the rows (already escaped by the caller) */
  extraHtml?: string;
  button?: { label: string; url: string };
  /** A second, lighter call to action in its own box under the button */
  secondary?: { text: string; label: string; url: string };
  /** Small print under the card */
  footer?: string;
};

export function renderEmail(c: EmailContent): string {
  const rows = c.rows?.filter(([, v]) => v);
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(c.title)}</title></head>
<body style="margin:0;padding:0;background:#f3f6fa;font-family:Arial,Helvetica,sans-serif;color:#14283d;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f3f6fa;">
<tr><td align="center" style="padding:40px 16px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;">
<tr><td align="center" style="padding:0 0 24px;">
<a href="${SITE_ORIGIN}" style="text-decoration:none;"><img src="${SITE_ORIGIN}/logo.png" width="180" alt="${esc(APP_NAME)}" style="display:block;width:180px;max-width:100%;height:auto;border:0;"></a>
</td></tr>
<tr><td style="padding:36px 32px;background:#ffffff;border:1px solid #e3eaf1;border-radius:16px;">
${c.eyebrow ? `<p style="margin:0 0 10px;color:#52708c;font-size:13px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;">${esc(c.eyebrow)}</p>` : ""}
<h1 style="margin:0 0 16px;color:#102f4f;font-size:24px;line-height:1.3;">${esc(c.title)}</h1>
${c.intro ? `<p style="margin:0 0 20px;color:#425466;font-size:16px;line-height:1.6;">${esc(c.intro)}</p>` : ""}
${c.extraHtml ?? ""}
${
  rows?.length
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px;font-size:14px;line-height:1.5;">
${rows.map(([k, v]) => `<tr><td style="padding:4px 18px 4px 0;color:#64778a;vertical-align:top;white-space:nowrap;">${esc(k)}</td><td style="padding:4px 0;color:#14283d;">${esc(v)}</td></tr>`).join("\n")}
</table>`
    : ""
}
${c.quote ? `<div style="margin:0 0 24px;padding:14px 18px;background:#f6f9fc;border-left:3px solid #1468a8;border-radius:6px;color:#334155;font-size:15px;line-height:1.6;white-space:pre-wrap;">${esc(c.quote)}</div>` : ""}
${
  c.button
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" style="border-radius:8px;background:#1468a8;">
<a href="${esc(c.button.url)}" style="display:inline-block;padding:13px 22px;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">${esc(c.button.label)}</a>
</td></tr></table>`
    : ""
}
${
  c.secondary
    ? `<div style="margin:28px 0 0;padding:18px 20px;border:1px solid #e3eaf1;border-radius:12px;background:#f9fbfd;">
<p style="margin:0 0 12px;color:#334155;font-size:15px;line-height:1.6;">${esc(c.secondary.text)}</p>
<a href="${esc(c.secondary.url)}" style="color:#1468a8;font-size:15px;font-weight:700;text-decoration:none;">${esc(c.secondary.label)} &rarr;</a>
</div>`
    : ""
}
</td></tr>
<tr><td align="center" style="padding:22px 12px;color:#8090a0;font-size:12px;line-height:1.5;">
${c.footer ? `${esc(c.footer)}<br>` : ""}${esc(APP_NAME)} · Where your team talks, meets and gets work done
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// Plain-text version for mail clients that don't show HTML
export function renderText(c: EmailContent): string {
  return [
    c.title,
    c.intro && `\n${c.intro}`,
    c.rows?.filter(([, v]) => v).length ? `\n${c.rows.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n")}` : "",
    c.quote && `\n${c.quote}`,
    c.button && `\n${c.button.label}: ${c.button.url}`,
    c.secondary && `\n${c.secondary.text}\n${c.secondary.label}: ${c.secondary.url}`,
    c.footer && `\n--\n${c.footer}`,
  ]
    .filter(Boolean)
    .join("\n");
}
