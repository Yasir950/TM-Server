// Server-only: the branded HTML shell every email the app sends uses (lib/mailer).
// Styled like the Supabase auth emails (supabase/templates/*.html) so all mail looks like one product.
import { APP_NAME } from "@/lib/brand";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Absolute origin for the logo and links in emails
export const SITE_ORIGIN = (process.env.NEXT_PUBLIC_SITE_URL || "https://workchime.app").replace(/\/+$/, "");

// Where links in emails to the team point (Super admin lives in the app)
export const ADMIN_ORIGIN = (process.env.NEXT_PUBLIC_ADMIN_URL || process.env.NEXT_PUBLIC_APP_URL || `${SITE_ORIGIN}/app`).replace(/\/+$/, "");

/** Drawings in public/email/<name>.png */
export type EmailIcon = "alert" | "bell" | "chart" | "clock" | "invite" | "message" | "receipt" | "support" | "task";

export type EmailContent = {
  /** Shown in the circle beside the details; a bell when not set */
  icon?: EmailIcon;
  /** Short line shown opposite the logo, e.g. "New review" */
  eyebrow?: string;
  title: string;
  /** Plain-text paragraph that opens the details box under the title */
  intro?: string;
  /** Label/value pairs shown as a small table in the box */
  rows?: [string, string][];
  /** A quoted block of user-written text (message, review, description) */
  quote?: string;
  /** Raw HTML placed above the rows (already escaped by the caller) */
  extraHtml?: string;
  button?: { label: string; url: string };
  /** A second, lighter call to action in its own box under the button */
  secondary?: { text: string; label: string; url: string };
  /** Small print at the bottom of the card */
  footer?: string;
};

// The design in docs/html (email mockups). Gmail drops inline SVG, so the icons are PNGs in public/email, circle included.
// The <style> block only adapts the layout to phones; clients that ignore it still get a complete email.
export function renderEmail(c: EmailContent): string {
  const rows = c.rows?.filter(([, v]) => v);
  const details = [
    c.intro ? `<p style="margin:0;color:#59677e;font-size:17px;line-height:1.55;">${esc(c.intro)}</p>` : "",
    c.extraHtml ?? "",
    rows?.length
      ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="font-size:15px;line-height:1.5;">
${rows.map(([k, v]) => `<tr><td style="padding:4px 18px 4px 0;color:#59677e;vertical-align:top;">${esc(k)}</td><td style="padding:4px 0;color:#17223d;vertical-align:top;word-break:break-word;">${esc(v)}</td></tr>`).join("\n")}
</table>`
      : "",
    c.quote ? `<div style="padding:14px 18px;background:#f2f6ff;border-left:3px solid #0755f4;border-radius:6px;color:#17223d;font-size:15px;line-height:1.6;white-space:pre-wrap;word-break:break-word;">${esc(c.quote)}</div>` : "",
  ].filter(Boolean);
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(c.title)}</title>
<style>@media (max-width:520px){h1{font-size:24px!important}.wc-pad{padding-left:20px!important;padding-right:20px!important}.wc-logo{width:150px!important}.wc-icon{display:none!important}}</style></head>
<body style="margin:0;padding:0;background:#f2f6ff;font-family:Arial,Helvetica,sans-serif;color:#17223d;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f2f6ff;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background:#ffffff;border-top:5px solid #0755f4;border-radius:14px;">
<tr><td class="wc-pad" style="padding:25px 34px;border-bottom:1px solid #e0e6ed;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
<td align="left"><a href="${SITE_ORIGIN}" style="text-decoration:none;"><img class="wc-logo" src="${SITE_ORIGIN}/logo.png" width="262" alt="${esc(APP_NAME)}" style="display:block;width:262px;height:auto;border:0;"></a></td>
${c.eyebrow ? `<td align="right" style="padding-left:16px;color:#52617a;font-size:13px;letter-spacing:1.1px;line-height:1.5;text-transform:uppercase;">${esc(c.eyebrow)}</td>` : ""}
</tr></table>
</td></tr>
<tr><td class="wc-pad" style="padding:34px;">
<h1 style="margin:0 0 29px;color:#17223d;font-size:30px;line-height:1.16;letter-spacing:-0.8px;word-break:break-word;">${esc(c.title)}</h1>
${
  details.length
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border:1px solid #dce4ed;border-radius:12px;"><tr>
<td class="wc-icon" width="68" style="padding:22px 0 22px 22px;vertical-align:${details.length > 1 ? "top" : "middle"};"><img src="${SITE_ORIGIN}/email/${c.icon ?? "bell"}.png" width="68" height="68" alt="" style="display:block;width:68px;height:68px;border:0;"></td>
<td style="padding:22px 22px 22px 20px;">
${details.map((html, i) => (i ? `<div style="padding-top:16px;">${html}</div>` : html)).join("\n")}
</td></tr></table>`
    : ""
}
${
  c.button
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:28px;"><tr><td align="center" style="border-radius:8px;background:#0755f4;">
<a href="${esc(c.button.url)}" style="display:inline-block;padding:17px 24px;color:#ffffff;font-size:17px;font-weight:700;text-decoration:none;">${esc(c.button.label)}</a>
</td></tr></table>`
    : ""
}
${
  c.secondary
    ? `<div style="margin:28px 0 0;padding:18px 22px;border:1px solid #dce4ed;border-radius:12px;">
<p style="margin:0 0 12px;color:#59677e;font-size:15px;line-height:1.6;">${esc(c.secondary.text)}</p>
<a href="${esc(c.secondary.url)}" style="color:#0755f4;font-size:16px;font-weight:600;text-decoration:none;">${esc(c.secondary.label)} &rarr;</a>
</div>`
    : ""
}
</td></tr>
<tr><td align="center" style="padding:15px 24px 24px;color:#66758b;font-size:12px;line-height:1.8;">
${c.footer ? `${esc(c.footer)}<br>` : ""}&copy; ${new Date().getFullYear()} Workchime, LLC. A Robb Consulting Group Co. All rights reserved.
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
