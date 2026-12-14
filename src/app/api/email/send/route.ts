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

export async function POST(req: NextRequest) {
  const secret = process.env.PUSH_SECRET;
  if (!secret || req.headers.get("x-push-secret") !== secret) return Response.json({ error: "forbidden" }, { status: 403 });
  if (!mailConfigured()) return Response.json({ error: "email_not_configured" }, { status: 503 });

  const { to, template, data } = (await req.json().catch(() => ({}))) as { to?: string; template?: string; data?: unknown };
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return Response.json({ error: "invalid_recipient" }, { status: 400 });
  if (template !== "task_assigned" || !data) return Response.json({ error: "unknown_template" }, { status: 400 });

  const mail = taskAssigned(data as TaskAssigned);
  if (!(await sendMail({ to, ...mail }))) return Response.json({ error: "send_failed" }, { status: 502 });
  return Response.json({ sent: 1 });
}
