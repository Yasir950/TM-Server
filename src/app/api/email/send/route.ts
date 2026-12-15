import type { NextRequest } from "next/server";
import { APP_NAME } from "@/lib/brand";
import { mailConfigured, sendMail } from "@/lib/mailer";
import { renderEmail } from "@/lib/email-layout";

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
  path: string;
  app_url: string;
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
const due = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function taskAssigned(d: TaskAssigned) {
  const url = `${d.app_url}${d.path}`;
  const subject = `${d.actor} assigned you ${d.key}: ${d.title}`;
  const rows: [string, string][] = [
    ["Project", d.company ? `${d.project} · ${d.company}` : d.project],
    ["Type", cap(d.type)],
    ["Priority", cap(d.priority)],
    ["Status", cap(d.status)],
    ...(d.due_date ? ([["Due", due(d.due_date)]] as [string, string][]) : []),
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
    eyebrow: "Activity tracker",
    title: `${d.company}: last 24 hours`,
    intro: "Active time recorded by the desktop app for the members you track. Screenshots are only viewable in the app.",
    rows,
    button: { label: "Open activity tracker", url },
    footer: `You're getting this because you're an owner or admin of ${d.company} in ${APP_NAME}. Turn it off in Admin > Activity tracking.`,
  });
  return { subject, text, html };
}

export async function POST(req: NextRequest) {
  const secret = process.env.PUSH_SECRET;
  if (!secret || req.headers.get("x-push-secret") !== secret) return Response.json({ error: "forbidden" }, { status: 403 });
  if (!mailConfigured()) return Response.json({ error: "email_not_configured" }, { status: 503 });

  const { to, template, data } = (await req.json().catch(() => ({}))) as { to?: string; template?: string; data?: unknown };
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return Response.json({ error: "invalid_recipient" }, { status: 400 });
  if ((template !== "task_assigned" && template !== "tracking_digest") || !data) return Response.json({ error: "unknown_template" }, { status: 400 });

  const mail = template === "tracking_digest" ? trackingDigest(data as TrackingDigest) : taskAssigned(data as TaskAssigned);
  if (!(await sendMail({ to, ...mail }))) return Response.json({ error: "send_failed" }, { status: 502 });
  return Response.json({ sent: 1 });
}
