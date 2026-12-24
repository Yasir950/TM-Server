import { APP_NAME } from "./brand";
import { appHref } from "./domains";

// What the public pricing page shows. The limits the app enforces live in public.plans
// (supabase/migrations/*_plans.sql); keep these numbers the same as that table.

// Pro is billed per user (member): monthly, or yearly at two months free
export const PRO_PRICE = 1;
export const PRO_PRICE_YEARLY = 10;
export const YEARLY_SAVING = Math.round((1 - PRO_PRICE_YEARLY / (PRO_PRICE * 12)) * 100);

export type Billing = "monthly" | "yearly";

export type Tier = {
  id: "free" | "pro" | "enterprise";
  name: string;
  price: string;
  per: string;
  // Shown instead of price/per when yearly billing is picked; tiers without it look the same either way
  yearly?: { price: string; per: string; note: string };
  blurb: string;
  cta: string;
  href: string;
  highlights: string[];
};

export const tiers: Tier[] = [
  {
    id: "free",
    name: "Free",
    price: "$0",
    per: "forever",
    blurb: "For small teams trying out a better way to work together.",
    cta: "Get started",
    href: appHref("/?signup"),
    highlights: [
      "Up to 10 members",
      "Projects and task tracker",
      "90 days of message history",
      "1 GB file storage, 10 MB per file",
      "1:1 voice and video calls",
      "2 webhooks and 2 workflows",
      "Canvases, clips and reminders",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    price: `$${PRO_PRICE}`,
    per: "per user / month",
    yearly: { price: `$${PRO_PRICE_YEARLY}`, per: "per user / year", note: `Billed yearly. Save ${YEARLY_SAVING}% versus monthly.` },
    blurb: "For growing teams that need unlimited history, bigger calls and admin controls.",
    cta: "Start on Pro",
    // plan=pro survives sign-up (app/page.tsx) and opens Admin > Plan with the upgrade request ready
    href: appHref("/?signup&plan=pro"),
    highlights: [
      "Up to 250 members",
      "Projects and task tracker for the whole team",
      "Unlimited message history",
      "25 GB file storage, 250 MB per file",
      "Group calls with up to 10 people",
      "Unlimited webhooks and workflows",
      "Employee tracker: screenshots, active and idle time",
      "Daily activity reports by email",
      "AI summaries and writing help, guests, DLP, Events API, audit log and retention",
    ],
  },
  {
    id: "enterprise",
    name: "Enterprise",
    price: "Custom",
    per: "talk to us",
    blurb: "For large organizations with custom limits, security reviews and dedicated support.",
    cta: "Contact sales",
    href: "/contact?topic=enterprise",
    highlights: [
      "Unlimited members and storage",
      "Everything in Pro, including the employee tracker",
      "Custom limits and contract",
      "SCIM user provisioning",
      "Dedicated onboarding and support",
      "Security review for your team",
    ],
  },
];

type Cell = string | boolean;
export const comparison: [string, [string, Cell, Cell, Cell][]][] = [
  [
    "Task management",
    [
      ["Projects and task tracker", true, true, true],
      ["Kanban boards and list view", true, true, true],
      ["Assignees, due dates, priorities and labels", true, true, true],
      ["Comments, change history and My tasks", true, true, true],
      ["Assignment notifications", true, true, true],
    ],
  ],
  [
    "Messaging",
    [
      ["Members", "10", "250", "Unlimited"],
      ["Message history", "90 days", "Unlimited", "Unlimited"],
      ["Channels, DMs and threads", true, true, true],
      ["Canvases, clips and reminders", true, true, true],
      ["Guest accounts", false, true, true],
    ],
  ],
  [
    "Files",
    [
      ["Storage per company", "1 GB", "25 GB", "Custom"],
      ["Largest file", "10 MB", "250 MB", "250 MB"],
    ],
  ],
  [
    "Meet",
    [
      ["Voice, video and screen sharing", "1:1", "Up to 10 people", "Up to 10 people"],
      ["Scheduled meetings", true, true, true],
    ],
  ],
  [
    "Sign-in and apps",
    [
      ["Sign-in with emailed codes", true, true, true],
      ["Web, Windows, macOS, iPhone and Android", true, true, true],
      ["One account in several workspaces", true, true, true],
    ],
  ],
  [
    "Automation",
    [
      ["Incoming webhooks", "2", "Unlimited", "Unlimited"],
      ["Workflows", "2", "Unlimited", "Unlimited"],
      ["AI summaries and writing help", false, true, true],
      ["Events API", false, true, true],
    ],
  ],
  [
    "Employee tracking",
    [
      ["Employee tracker in the desktop app", false, true, true],
      ["Screenshots every 5 to 60 minutes", false, true, true],
      ["Active and idle time per member", false, true, true],
      ["Choose which members are tracked", false, true, true],
      ["Daily activity report by email", false, true, true],
      ["Screenshot retention", false, "Up to 1 year", "Up to 1 year"],
    ],
  ],
  [
    "Admin and security",
    [
      ["Roles and private channels", true, true, true],
      ["Data loss prevention", false, true, true],
      ["Audit log", false, true, true],
      ["Custom message retention", false, true, true],
      ["SCIM provisioning", false, false, true],
      ["Dedicated support", false, false, true],
    ],
  ],
];

export const faqs: [string, string][] = [
  ["Is the Pro price per user?", `Yes. Pro is $${PRO_PRICE} per user a month, for up to 250 members, so you only pay for the people on your team.`],
  [
    "Is there a yearly plan?",
    `Yes. Pay yearly and Pro is $${PRO_PRICE_YEARLY} per user a year instead of $${PRO_PRICE * 12}, a ${YEARLY_SAVING}% saving. Mention yearly billing in the note when you request Pro.`,
  ],
  [
    "How does the employee tracker work?",
    "On Pro and Enterprise, owners and admins turn it on in Admin and pick which members are tracked. While a tracked member is active, the Windows or macOS desktop app takes a screenshot every 5 to 60 minutes and records active and idle time. Owners and admins review each day by member and hour and can get a daily summary email. Tracked members always see a notice and can view their own screenshots, which are deleted after the retention period you choose, from 7 days to a year.",
  ],
  [
    "What happens to messages older than 90 days on Free?",
    `They are hidden, not deleted, and come back as soon as you upgrade. After a year on Free they are removed to keep ${APP_NAME} fast for everyone.`,
  ],
  [
    "Can one person belong to several companies?",
    "Yes. One account can join as many workspaces as you like. Each has its own plan, members, channels and limits. You pick a workspace after signing in and can switch at any time, and an unread dot shows when another workspace has something new.",
  ],
  [
    "How do I sign in?",
    `Enter your email and ${APP_NAME} sends you a one-time code, after a quick bot check. The desktop and mobile apps sign in through your browser.`,
  ],
  ["How do I upgrade?", "An owner or admin opens Admin, then Plan, and requests Pro. We confirm and switch your company over, usually within one business day."],
  ["Do you offer discounts for nonprofits or education?", "Yes. Get in touch through the contact form and tell us about your organization."],
];
