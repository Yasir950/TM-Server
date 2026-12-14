// Server-only: one-off emails to company owners, sent from Super admin > Email (app/api/announce).
import { APP_NAME } from "@/lib/brand";
import { ADMIN_ORIGIN, SITE_ORIGIN, esc, renderEmail, renderText, type EmailContent } from "@/lib/email-layout";

export type Campaign = {
  id: string;
  /** Shown in Super admin */
  name: string;
  /** Move every company on Free to Pro before sending, so the email's gift is real */
  grantsPro: boolean;
  subject: string;
  content: (firstName: string) => EmailContent;
};

const APP_ORIGIN = (process.env.NEXT_PUBLIC_APP_URL || ADMIN_ORIGIN).replace(/\/+$/, "");

const perks = ["Up to 250 members", "Unlimited message history", "25 GB file storage", "Group calls with up to 10 people", "AI summaries, guests and every admin tool"];

export const CAMPAIGNS: Campaign[] = [
  {
    id: "christmas-2026",
    name: "Christmas 2026: 3 months of Pro, free",
    grantsPro: true,
    subject: `Merry Christmas from ${APP_NAME}: a gift for your team 🎁`,
    content: (firstName) => ({
      eyebrow: "Merry Christmas 🎄",
      title: "Your gift: 3 months of Pro, free",
      intro: `Hi ${firstName || "there"}, thank you for working with us this year. To celebrate, your company gets ${APP_NAME} Pro free for the next 3 months. There's nothing to set up and no card needed: it's already switched on.`,
      extraHtml: `<p style="margin:0 0 10px;color:#102f4f;font-size:15px;font-weight:700;">What's included with Pro</p>
<ul style="margin:0 0 24px;padding:0 0 0 20px;color:#425466;font-size:15px;line-height:1.8;">${perks.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`,
      button: { label: `Open ${APP_NAME}`, url: APP_ORIGIN },
      secondary: {
        text: `Enjoying ${APP_NAME}? Don't forget to share your review. It takes a minute and helps other teams find us.`,
        label: "Share your review",
        url: `${SITE_ORIGIN}/reviews#write-review`,
      },
      footer: `Wishing you and your team a merry Christmas and a happy New Year. From all of us at ${APP_NAME}.`,
    }),
  },
];

export const findCampaign = (id: unknown) => CAMPAIGNS.find((c) => c.id === id);

export function renderCampaign(c: Campaign, firstName: string) {
  const content = c.content(firstName);
  const perksText = c.grantsPro ? `\n\nWhat's included with Pro:\n${perks.map((p) => `- ${p}`).join("\n")}` : "";
  const text = renderText(content).replace(content.intro ?? "", `${content.intro ?? ""}${perksText}`);
  return { subject: c.subject, html: renderEmail(content), text };
}
