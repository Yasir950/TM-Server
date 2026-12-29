import { APP_NAME } from "./brand";
import { appHref } from "./domains";

// What the public pricing page shows. The limits the app enforces live in public.plans
// (supabase/migrations/20261231000000_plan_states.sql); keep these numbers the same as that table.

// Pro is billed per active member: monthly, or yearly at two months free
export const PRO_PRICE = 5;
export const PRO_PRICE_YEARLY = 50;
export const YEARLY_SAVING = Math.round((1 - PRO_PRICE_YEARLY / (PRO_PRICE * 12)) * 100);

// What ships: 10 people in a call. It becomes 100 when calls run through a media server; raise this and call_capacity()
// in the database together, and not before.
export const CALL_CAPACITY = 10;

export type Billing = "monthly" | "yearly";

export type Tier = {
  id: "free" | "pro";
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
      "5 channels, public and private together",
      "90 days of message history and search",
      "5 GB file storage, 10 MB per file",
      "1:1 calls with no time limit, and group calls with 3 people for 30 minutes",
      "Projects and task tracker",
      "2 webhooks and 2 workflows",
      "Email support, usually within 2 business days",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    price: `$${PRO_PRICE}`,
    per: "per user / month",
    yearly: { price: `$${PRO_PRICE_YEARLY}`, per: "per user / year", note: "Billed yearly. Two months free." },
    blurb: "For growing teams that need full history, bigger calls and admin controls.",
    cta: "Start on Pro",
    // plan=pro survives sign-up (app/page.tsx) and opens Admin > Plan with the payment options ready
    href: appHref("/?signup&plan=pro"),
    highlights: [
      "Unlimited members, channels and message history",
      "100 GB file storage per member, 1 GB per file, with file versions",
      `Group calls with up to ${CALL_CAPACITY} people, no time limit, screen sharing and recording`,
      "Scheduled messages, reminders, meetings and custom emoji",
      "Roles and permissions, and 5 free guests",
      "Required Google or Microsoft sign-in, and two-step sign-in",
      "Audit log, retention rules and full data export",
      "Your own logo and color",
      "Unlimited webhooks and workflows, AI summaries and writing help, DLP and the Events API",
      "Employee tracker: screenshots, active and idle time",
      "Priority support, first reply within 4 business hours",
    ],
  },
];

type Cell = string | boolean;
export const comparison: [string, [string, Cell, Cell][]][] = [
  [
    "Price",
    [
      ["Billed monthly", "$0", `$${PRO_PRICE} per user / month`],
      ["Billed yearly", "$0", `$${PRO_PRICE_YEARLY} per user / year`],
    ],
  ],
  [
    "Members",
    [
      ["Members", "10, owner included", "Unlimited"],
      ["Workspaces you can own", "1", "Unlimited"],
      ["Guest accounts", false, "5 free, then a paid seat each"],
    ],
  ],
  [
    "Messaging",
    [
      ["Channels", "5", "Unlimited"],
      ["Message history and search", "90 days", "Unlimited"],
      ["Edit and delete your messages", "15 minutes", "Any time"],
      ["DMs, threads, canvases and clips", true, true],
      ["Scheduled messages and reminders", false, true],
      ["Custom emoji and reactions", false, true],
    ],
  ],
  [
    "Files",
    [
      ["Storage", "5 GB per workspace", "100 GB per member, shared"],
      ["Largest file", "10 MB", "1 GB"],
      ["File versions", false, true],
    ],
  ],
  [
    "Calls",
    [
      ["1:1 calls", "No time limit", "No time limit"],
      ["Group calls", "3 people, 30 minutes", `${CALL_CAPACITY} people, no time limit`],
      ["Screen sharing", "1:1 calls", "All calls"],
      ["Call recording (web and desktop)", false, true],
      ["Meeting scheduling", false, true],
    ],
  ],
  [
    "Task management",
    [
      ["Projects, kanban boards and list view", true, true],
      ["Assignees, due dates, priorities and labels", true, true],
      ["Comments, change history and My tasks", true, true],
    ],
  ],
  [
    "Automation",
    [
      ["Incoming webhooks", "2", "Unlimited"],
      ["Workflows", "2", "Unlimited"],
      ["AI summaries and writing help", false, true],
      ["Events API", false, true],
    ],
  ],
  [
    "Admin and security",
    [
      ["Roles", "Owner and Member", "Owner, Admin, Member and Guest"],
      ["Permissions per role", false, true],
      ["Require Google or Microsoft sign-in", false, true],
      ["Require two-step sign-in", false, true],
      ["Message and file retention rules", false, true],
      ["Data export", false, true],
      ["Audit log", false, true],
      ["Data loss prevention", false, true],
      ["Your own logo and color", false, true],
      ["Employee tracker in the desktop app", false, true],
    ],
  ],
  [
    "Support",
    [
      ["Help center and email", "2 business days", "4 business hours"],
      ["WhatsApp support", false, true],
      ["Onboarding help", false, "Teams over 25 members"],
    ],
  ],
];

export const faqs: [string, string][] = [
  ["Is the Pro price per user?", `Yes. Pro is $${PRO_PRICE} a month, or $${PRO_PRICE_YEARLY} a year, for every active member, the owner included. The first 5 guests are free.`],
  ["Can I try Pro first?", "Yes. The owner of a Free workspace can start a 14-day Pro trial from Admin, then Plan. It needs no card and can be used once per workspace. When it ends the Free limits apply again, unless you upgrade."],
  [
    "What happens when people join or leave on Pro?",
    "Someone who joins is added right away, and the part of the period they were there goes on your next invoice. Someone who leaves stops being billed at the next renewal. There are no refunds for part of a period.",
  ],
  [
    "Can I switch between monthly and yearly?",
    `Yes, from Admin, then Plan. The change starts at your next renewal. Yearly is $${PRO_PRICE_YEARLY} per user instead of $${PRO_PRICE * 12}, paid once up front.`,
  ],
  [
    "What happens to messages older than 90 days on Free?",
    "They are archived, not deleted. You can't see or search them, or download their files, until you upgrade. Then everything comes back at once.",
  ],
  [
    "What if a payment fails, or I cancel Pro?",
    "If a payment fails we email the owner and try the card again. Pro keeps working for 7 days. After that, or when a cancelled subscription ends, the Free limits apply. Nothing is deleted: older messages are hidden, files are read-only above 5 GB, and members beyond the first 10 can read but not post. The owner can still export everything, and it all comes back when you pay again.",
  ],
  [
    "How does the employee tracker work?",
    "On Pro, owners and admins turn it on in Admin and pick which members are tracked. While a tracked member is active, the Windows or macOS desktop app takes a screenshot every 5 to 60 minutes and records active and idle time. Owners and admins review each day by member and hour and can get a daily summary email. Tracked members always see a notice and can view their own screenshots, which are deleted after the retention period you choose, from 7 days to a year.",
  ],
  [
    "Can one person belong to several companies?",
    "Yes. One account can join as many workspaces as you like. Each has its own plan, members, channels and limits. You pick a workspace after signing in and can switch at any time, and an unread dot shows when another workspace has something new.",
  ],
  [
    "How do I sign in?",
    `Enter your email and ${APP_NAME} sends you a one-time code, after a quick bot check. The desktop and mobile apps sign in through your browser.`,
  ],
  ["How do I upgrade?", "The workspace owner opens Admin, then Plan, in the web or desktop app and pays by card. The workspace moves to Pro as soon as the payment goes through. You can change your card, see invoices or cancel from the same place."],
];
