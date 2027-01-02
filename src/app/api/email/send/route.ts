import type { NextRequest } from "next/server";
import { APP_NAME } from "@/lib/brand";
import { PRO_PRICE, PRO_PRICE_YEARLY } from "@/lib/plans";
import { mailConfigured, sendMail } from "@/lib/mailer";
import { renderEmail, type EmailIcon } from "@/lib/email-layout";

// Called by email_to() in the database over pg_net, never by browsers:
// POST {"to": "...", "template": "task_assigned", "data": {...}} with X-Push-Secret matching PUSH_SECRET.
// Sent by lib/mailer from EMAIL_FROM, in the shared branded layout (lib/email-layout).

type TaskAssigned = {
  actor: string;
  assignee: string;
  key: string;
  title: string;
  description: string;
  project: string;
  company: string | null;
  type: string;
  priority: string;
  status: string;
  due_date: string | null;
  due_time?: string | null;
  path: string;
  app_url: string;
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
// time: "5:00 PM (Asia/Karachi)", in the workspace's time zone, for a task due at a time
const due = (d: string, time?: string | null) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) + (time ? `, ${time}` : "");

function taskAssigned(d: TaskAssigned) {
  const url = `${d.app_url}${d.path}`;
  const subject = `${d.actor} assigned you ${d.key}: ${d.title}`;
  const rows: [string, string][] = [
    ["Project", d.company ? `${d.project} · ${d.company}` : d.project],
    ["Type", cap(d.type)],
    ["Priority", cap(d.priority)],
    ["Status", cap(d.status)],
    ...(d.due_date ? ([["Due", due(d.due_date, d.due_time)]] as [string, string][]) : []),
  ];
  const text = [
    `Hi ${d.assignee || "there"},`,
    "",
    `${d.actor} assigned you ${d.key}: ${d.title}`,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(d.description ? ["", d.description] : []),
    "",
    `Open the task: ${url}`,
  ].join("\n");
  const html = renderEmail({
    icon: "task",
    eyebrow: d.key,
    title: d.title,
    intro: `${d.actor} assigned you a task.`,
    rows,
    quote: d.description ? d.description.slice(0, 1000) : undefined,
    button: { label: "Open task", url },
    footer: `You're getting this because you were assigned a task in ${APP_NAME}.`,
  });
  return { subject, text, html };
}

// A rule in Task automation with "Also email": due soon, overdue, blocked or a status change (task_notify())
type TaskNotice = { heading: string; name: string; key: string; title: string; project: string; company: string | null; status: string; priority: string; due_date: string | null; due_time?: string | null; path: string; app_url: string };

function taskNotice(d: TaskNotice) {
  const url = `${d.app_url}${d.path}`;
  const rows: [string, string][] = [
    ["Project", d.company ? `${d.project} · ${d.company}` : d.project],
    ["Status", cap(d.status)],
    ["Priority", cap(d.priority)],
    ...(d.due_date ? ([["Due", due(d.due_date, d.due_time)]] as [string, string][]) : []),
  ];
  const footer = `You're getting this because of a task automation rule in ${APP_NAME}. Your workspace or project admin can change it.`;
  const text = [`Hi ${d.name || "there"},`, "", d.heading, d.title, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", `Open the task: ${url}`, "", footer].join("\n");
  return { subject: `${d.heading}: ${d.title}`, text, html: renderEmail({ icon: "task", eyebrow: d.key, title: d.title, intro: `${d.heading}.`, rows, button: { label: "Open task", url }, footer }) };
}

// Weekly and monthly project reports (send_project_reports())
type ProjectReport = {
  heading: string;
  summary: string;
  company: string;
  projects: { name: string; total: number; done: number; created: number; completed: number; overdue: number; blocked: number }[];
  path: string;
  app_url: string;
};

function projectReport(d: ProjectReport) {
  const url = `${d.app_url}${d.path}`;
  const rows = (d.projects ?? []).slice(0, 100).map((p): [string, string] => [
    p.name,
    [`${p.completed} completed`, `${p.created} created`, `${p.done} of ${p.total} done`, p.overdue && `${p.overdue} overdue`, p.blocked && `${p.blocked} blocked`].filter(Boolean).join(" · "),
  ]);
  const footer = `You're getting this because you manage projects in ${d.company}. Admins can turn reports off in Admin > Automation.`;
  const text = [d.heading, d.company, "", `${d.summary}.`, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", `Open the report: ${url}`, "", footer].join("\n");
  return { subject: `${d.heading} (${d.company})`, text, html: renderEmail({ icon: "chart", eyebrow: d.company, title: d.heading, intro: `${d.summary}.`, rows, button: { label: "Open report", url }, footer }) };
}

// Activity tracker daily summary (tracking_daily() in the database): hours only, never screenshots
type TrackingDigest = {
  company: string;
  members: { name: string; shots: number; active_minutes: number; idle_minutes: number }[];
  path: string;
  app_url: string;
};

const hm = (min: number) => (min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`);

function trackingDigest(d: TrackingDigest) {
  const url = `${d.app_url}${d.path}`;
  const members = (d.members ?? []).slice(0, 200);
  const rows: [string, string][] = members.map((m) => [m.name, m.shots ? `${hm(m.active_minutes)} active · ${m.shots} screenshots` : "No activity recorded"]);
  const subject = `Activity summary for ${d.company}: last 24 hours`;
  const text = [
    `Activity tracker summary for ${d.company}, last 24 hours:`,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    `Screenshots are in the app, under Activity tracker: ${url}`,
  ].join("\n");
  const html = renderEmail({
    icon: "chart",
    eyebrow: "Activity tracker",
    title: `${d.company}: last 24 hours`,
    intro: "Active time recorded by the desktop app for the members you track. Screenshots are only viewable in the app.",
    rows,
    button: { label: "Open activity tracker", url },
    footer: `You're getting this because you're an owner or admin of ${d.company} in ${APP_NAME}. Turn it off in Admin > Tracking.`,
  });
  return { subject, text, html };
}

// To the workspace's owner, sent by billing_apply() and workspace_tick() in the database
type Billing = { company: string; path: string; app_url: string; grace_ends_at?: string; trial_ends_at?: string; reason?: string };
const longDay = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
const KEPT = "Nothing was deleted. Messages older than 90 days are hidden, files are read-only above 5 GB, and members beyond the first 10 can read but not post. You can still export your data.";

const BILLING: Record<string, (d: Billing) => { icon: EmailIcon; subject: string; eyebrow: string; title: string; intro: string; label: string }> = {
  payment_failed: (d) => ({
    icon: "alert",
    subject: `Payment failed for ${d.company}`,
    eyebrow: "Billing",
    title: "Your payment didn't go through",
    intro: `We couldn't charge the card for ${d.company}. Everything on Pro keeps working until ${longDay(d.grace_ends_at)}, and we'll try the card again before then. Update the card to stay on Pro.`,
    label: "Update card",
  }),
  payment_recovered: (d) => ({
    icon: "receipt",
    subject: `${d.company} is back on Pro`,
    eyebrow: "Billing",
    title: "Payment received, thank you",
    intro: `The payment for ${d.company} went through and everything on Pro is available, including older messages and files.`,
    label: "View billing",
  }),
  downgraded: (d) => ({
    icon: "alert",
    subject: `${d.company} now has the Free limits`,
    eyebrow: "Billing",
    title: `${d.company} moved off Pro`,
    intro: `${d.reason === "canceled" ? "The Pro subscription has ended." : "We couldn't collect the payment for Pro."} ${KEPT} Everything comes back as soon as Pro is paid for again.`,
    label: "Return to Pro",
  }),
  trial_ending: (d) => ({
    icon: "clock",
    subject: `Your Pro trial for ${d.company} ends ${longDay(d.trial_ends_at)}`,
    eyebrow: "Pro trial",
    title: "Your trial is about to end",
    intro: `The Pro trial for ${d.company} ends on ${longDay(d.trial_ends_at)}. To keep Pro, upgrade before then: $${PRO_PRICE} per user a month, or $${PRO_PRICE_YEARLY} per user a year. Otherwise the Free limits apply again. Nothing is deleted, and you won't be charged.`,
    label: "See plans",
  }),
  trial_ended: (d) => ({
    icon: "clock",
    subject: `The Pro trial for ${d.company} has ended`,
    eyebrow: "Pro trial",
    title: "Your trial has ended",
    intro: `${d.company} now has the Free limits. ${KEPT} Everything comes back as soon as you upgrade to Pro.`,
    label: "Upgrade to Pro",
  }),
};

function billing(template: string, d: Billing) {
  const c = BILLING[template](d);
  const url = `${d.app_url}${d.path}`;
  const footer = `You're getting this because you own ${d.company} in ${APP_NAME}.`;
  return { subject: c.subject, text: [c.title, "", c.intro, "", `${c.label}: ${url}`, "", footer].join("\n"), html: renderEmail({ icon: c.icon, eyebrow: c.eyebrow, title: c.title, intro: c.intro, button: { label: c.label, url }, footer }) };
}

const TEMPLATES: Record<string, (d: unknown) => { subject: string; text: string; html: string }> = {
  task_assigned: (d) => taskAssigned(d as TaskAssigned),
  task_notice: (d) => taskNotice(d as TaskNotice),
  project_report: (d) => projectReport(d as ProjectReport),
  tracking_digest: (d) => trackingDigest(d as TrackingDigest),
};

export async function POST(req: NextRequest) {
  const secret = process.env.PUSH_SECRET;
  if (!secret || req.headers.get("x-push-secret") !== secret) return Response.json({ error: "forbidden" }, { status: 403 });
  if (!mailConfigured()) return Response.json({ error: "email_not_configured" }, { status: 503 });

  const { to, template, data } = (await req.json().catch(() => ({}))) as { to?: string; template?: string; data?: unknown };
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return Response.json({ error: "invalid_recipient" }, { status: 400 });
  const isBilling = !!template && Object.hasOwn(BILLING, template);
  const known = !!template && (isBilling || Object.hasOwn(TEMPLATES, template));
  if (!known || !data) return Response.json({ error: "unknown_template" }, { status: 400 });

  const mail = isBilling ? billing(template, data as Billing) : TEMPLATES[template](data);
  if (!(await sendMail({ to, ...mail }))) return Response.json({ error: "send_failed" }, { status: 502 });
  return Response.json({ sent: 1 });
}
