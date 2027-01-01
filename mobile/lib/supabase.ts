import "react-native-url-polyfill/auto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import { createClient } from "@supabase/supabase-js";

// The workspace this device is working in, sent with every database request so the database's current_company()
// answers for this device even when another one has switched elsewhere (supabase/migrations/*_multi_workspace.sql).
// Same as src/lib/supabase.ts; set by the store (lib/store.tsx).
export const COMPANY_HEADER = "x-workchime-company";
let activeCompany: string | null = null;
export const setActiveCompany = (id: string | null) => {
  activeCompany = id;
};
// Forgets which workspace was launched on this device (the store's tm-company:<user> keys), so the next start with
// several workspaces opens the picker. Called on signing in and out.
export async function forgetWorkspaceChoice() {
  const keys = await AsyncStorage.getAllKeys().catch(() => [] as readonly string[]);
  const ours = keys.filter((k) => k.startsWith("tm-company:"));
  if (ours.length) await AsyncStorage.multiRemove(ours).catch(() => {});
}

// For the web app's API routes that act on the caller's workspace
export const companyHeaders = (): Record<string, string> => (activeCompany ? { [COMPANY_HEADER]: activeCompany } : {});
const companyFetch: typeof fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
  if (!activeCompany || !url.includes("/rest/v1/")) return fetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set(COMPANY_HEADER, activeCompany);
  return fetch(input, { ...init, headers });
};

export const supabase = createClient(process.env.EXPO_PUBLIC_SUPABASE_URL!, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
  global: { fetch: companyFetch },
});

// Tokens only refresh while the app is in the foreground, or while a call runs in the background:
// an expired token would drop the call's Realtime channel after about an hour
let inCall = false;
const refreshAuth = () => (AppState.currentState === "active" || inCall ? supabase.auth.startAutoRefresh() : supabase.auth.stopAutoRefresh());
AppState.addEventListener("change", refreshAuth);
export function keepAuthForCall(on: boolean) {
  inCall = on;
  refreshAuth();
}

const configuredWebUrl = process.env.EXPO_PUBLIC_WEB_URL;
if (!configuredWebUrl) throw new Error("Set EXPO_PUBLIC_WEB_URL to the Workchime app origin.");

const webUrl = new URL(configuredWebUrl);
if ((webUrl.protocol !== "https:" && webUrl.protocol !== "http:") || webUrl.pathname !== "/" || webUrl.search || webUrl.hash) {
  throw new Error("EXPO_PUBLIC_WEB_URL must be an HTTP(S) origin without a path, query, or fragment.");
}
export const WEB_URL = webUrl.origin;
const localWebAppPath = webUrl.protocol === "http:" ? "/app" : "";
export const webAppUrl = (query = "") => `${WEB_URL}${localWebAppPath || "/"}${query}`;

// Mirrors src/lib/supabase.ts (the fields the mobile app uses)
export type Profile = {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  status_emoji: string;
  status_text: string;
  status_expires_at: string | null;
  dnd_until: string | null;
  current_company_id: string | null;
  // Role in the current company, merged in from company_members
  role: Role;
};
export const isAdmin = (p?: Profile) => p?.role === "owner" || p?.role === "admin";
// The same rule as role_can() in the database, so nobody is shown a button that will be refused. A Free workspace has no
// roles or permissions to set: everyone but the owner is a member there, and channels are open to all members.
const NEEDS = { create_channels: "member", remove_members: "admin", change_settings: "admin", remove_from_channels: "member", remove_owner: "owner" };
export function can(p: Profile, c: Company | null | undefined, what: keyof typeof NEEDS) {
  const need = (c?.plan !== "free" && c?.permissions?.[what]) || NEEDS[what];
  return p.role === "owner" || (p.role === "admin" && need !== "owner") || (p.role === "member" && need === "member");
}
export const OWNER_ONLY = "Only the owner can change this workspace's settings.";
export const inDnd = (p?: Profile) => !!p?.dnd_until && p.dnd_until > new Date().toISOString();
export const activeStatus = (p?: Profile) =>
  p && (p.status_emoji || p.status_text) && (!p.status_expires_at || p.status_expires_at > new Date().toISOString()) ? { emoji: p.status_emoji, text: p.status_text } : null;
export type Role = "owner" | "admin" | "member" | "guest";
export type PlanId = "free" | "pro";
export type Company = {
  id: string;
  name: string;
  handle: string;
  logo_url: string | null;
  email: string;
  phone: string;
  industry: string;
  size: string;
  website: string;
  address: string;
  description: string;
  owner_id: string | null;
  allow_join_requests: boolean;
  members_can_invite: boolean;
  plan: PlanId;
  created_at: string;
  upgrade_requested_at: string | null;
  retention_days: number | null;
  file_retention_days: number | null;
  // The lowest role that may do each thing (role_can() in the database); missing ones have their default
  permissions: { create_channels?: string; remove_members?: string; change_settings?: string; remove_from_channels?: string; remove_owner?: string };
  require_2fa: boolean;
  require_sso: "google" | "azure" | null;
  brand_color: string | null;
};
// The current workspace's plan, from workspace_plan(), as in src/lib/supabase.ts
export type PlanState = "free" | "trial" | "active" | "grace" | "downgraded";
export type Plan = {
  state: PlanState;
  // Pro given by Workchime, without a subscription
  complimentary: boolean;
  trial_ends_at: string | null;
  grace_ends_at: string | null;
  // For admins: someone removed now keeps access until then (null: it ends at once)
  paid_until: string | null;
  // The owner can start the workspace's one free trial
  can_start_trial: boolean;
  // False for people beyond the member limit after a downgrade: they read, but can't post
  can_post: boolean;
  // People one call can carry technically, whatever the plan
  call_capacity: number;
  members: number;
  channels: number;
  id: PlanId;
  name: string;
  price_cents: number;
  price_year_cents: number;
  max_members: number | null;
  max_channels: number | null;
  included_guests: number;
  // The whole workspace's quota: on Pro it grows with the paid seats
  storage_bytes: number | null;
  storage_per_seat: boolean;
  edit_window_minutes: number | null;
  max_group_call_minutes: number | null;
  group_screen_share: boolean;
  call_recording: boolean;
  meeting_scheduling: boolean;
  scheduled_messages: boolean;
  reminders: boolean;
  custom_emoji: boolean;
  file_versions: boolean;
  roles: boolean;
  sso: boolean;
  two_factor: boolean;
  data_export: boolean;
  branding: boolean;
  provisioning: boolean;
  priority_support: boolean;
  max_file_bytes: number | null;
  history_days: number | null;
  purge_days: number | null;
  max_call_participants: number | null;
  max_webhooks: number | null;
  max_workflows: number | null;
  guests: boolean;
  ai_summaries: boolean;
  events_api: boolean;
  dlp: boolean;
  audit_log: boolean;
  custom_retention: boolean;
  employee_tracking: boolean;
};
// A row of company_directory(): fields the viewer may not see come back null or empty
export type Member = {
  user_id: string;
  role: Role;
  status: "active" | "deactivated";
  designation: string;
  department: string;
  email: string | null;
  phone: string;
  phone_visible: boolean;
  joined_at: string;
  last_sign_in_at: string | null;
  // Removed or deactivated, with access until the end of the period already paid for
  leaves_at: string | null;
  leaves_how: "removed" | "deactivated" | null;
};
export const fmtBytes = (n: number) =>
  n >= 1024 ** 3 ? `${+(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
export type Channel = { id: string; name: string | null; topic: string; kind: "public" | "private" | "dm"; created_by: string | null; archived: boolean; company_id: string; created_at: string };
export type Membership = { channel_id: string; user_id: string; last_read_at: string; muted: boolean; starred: boolean; notify: "default" | "all" | "mentions" | "nothing"; hidden_at?: string | null };
// Recorded clips also carry their length in seconds
// versions: earlier versions of a replaced file. expired: deleted by the workspace's file retention (no path)
export type Attachment = { name: string; path: string; size: number; type: string; duration?: number; versions?: Attachment[]; expired?: boolean };
export type Message = {
  id: string;
  channel_id: string;
  user_id: string;
  parent_id: string | null;
  body: string;
  attachments: Attachment[];
  mentions: string[];
  reply_count: number;
  edited_at: string | null;
  deleted_at: string | null;
  also_in_channel: boolean;
  pinned_at: string | null;
  bot_name: string | null;
  // Bot Block Kit and call summaries; the mobile app shows call summaries only
  blocks: { type: string; duration?: number; people?: string[] }[] | null;
  created_at: string;
};
export type Reaction = { message_id: string; user_id: string; emoji: string; channel_id: string; created_at?: string };

export type Reminder = { id: string; user_id: string; text: string; remind_at: string; done_at: string | null; created_at: string };
export type Invitee = { user_id: string; response: "pending" | "accepted" | "declined" };
// A meetings row with its invitees and conversation embedded
export type Meeting = {
  id: string;
  channel_id: string;
  title: string;
  description: string;
  starts_at: string;
  duration_minutes: number;
  created_by: string;
  started_at: string | null;
  cancelled_at: string | null;
  meeting_invitees: Invitee[];
  channels: { name: string | null; kind: Channel["kind"]; company_id: string } | null;
};
export const meetingEnd = (m: Meeting) => Date.parse(m.starts_at) + m.duration_minutes * 60_000;
export const meetingLive = (m: Meeting, now = Date.now()) => !m.cancelled_at && Date.parse(m.starts_at) <= now && now < meetingEnd(m);

// Projects and tasks (supabase/migrations/*_projects_tasks.sql)
export type ProjectMember = { project_id: string; user_id: string; role: "admin" | "member"; added_at: string };
export type ProjectLabel = { project_id: string; name: string; color: string | null };
// A field the project adds to its tasks. Options are for "select".
export type FieldKind = "text" | "number" | "date" | "checkbox" | "select";
export type FieldOption = { id: string; name: string; color: string | null };
export type ProjectField = { id: string; project_id: string; name: string; kind: FieldKind; options: FieldOption[]; show_on_card: boolean; position: number };
export type FieldValue = string | number | boolean;
export type TaskAttachment = { id: string; task_id: string; uploaded_by: string; name: string; path: string; size: number; type: string; created_at: string };
export type ChecklistItem = { id: string; checklist_id: string; task_id: string; body: string; done: boolean; done_by: string | null; done_at: string | null; position: number };
export type Checklist = { id: string; task_id: string; title: string; position: number; task_checklist_items: ChecklistItem[] };
export type Project = { id: string; company_id: string; key: string; name: string; description: string; lead_id: string | null; created_by: string | null; archived: boolean; column_colors: Partial<Record<TaskStatus, string>>; created_at: string; project_members: ProjectMember[]; project_labels: ProjectLabel[]; project_fields: ProjectField[] };
export type TaskStatus = "todo" | "in_progress" | "in_review" | "done";
export type TaskPriority = "lowest" | "low" | "medium" | "high" | "highest";
export type TaskType = "task" | "bug" | "story" | "epic";
export type Task = {
  id: string;
  project_id: string;
  number: number;
  title: string;
  description: string;
  type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  // Everyone assigned. assignee_id is the first of them, kept in step by the database for older app versions.
  assignee_ids: string[];
  assignee_id: string | null;
  reporter_id: string | null;
  start_date: string | null;
  due_date: string | null;
  // The exact time, when one was given; due_date is then its day where it was set
  due_at: string | null;
  // How long before it is due to remind the assignees (null: no reminder)
  remind_minutes: number | null;
  // Counted by the database
  checklist_total: number;
  checklist_done: number;
  // Custom field values by field id
  fields: Record<string, FieldValue>;
  // Counted by the database
  attachment_count: number;
  // Shown at the top of the card: one of the task's own images, or a color
  cover_path: string | null;
  cover_color: string | null;
  // The card's background (COLUMN_COLORS in lib/tasks.ts), set by the project's lead and managers
  card_color: string | null;
  labels: string[];
  estimate: number | null;
  blocked: boolean;
  blocked_reason: string;
  // The chat message this task was made from (null: none, or it was deleted since)
  source_message_id: string | null;
  source_channel_id: string | null;
  position: number;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};
export type TaskComment = { id: string; task_id: string; user_id: string; body: string; edited_at: string | null; created_at: string };
export type TaskActivity = { id: number; task_id: string; user_id: string | null; field: string; old_value: string | null; new_value: string | null; created_at: string };

export const NOTIFICATION_LABEL: Record<string, string> = {
  task_assigned: "Task assigned to you",
  task_mention: "Mentioned you on a task",
  task_status: "Task status changed",
  task_blocked: "Task blocked",
  task_due: "Task due soon",
  task_overdue: "Task overdue",
  project_report: "Project report",
};

// A row of public.notifications (task updates and project reports)
export type AppNotification = { id: string; user_id: string; company_id: string | null; kind: string; actor_id: string | null; task_id: string | null; title: string; body: string; data?: { from?: string; to?: string }; read_at: string | null; created_at: string };

export const displayName = (p?: Profile) => (p ? p.full_name || p.username : "Unknown");

// Plain text with each @username swapped for that person's name, for notification and Activity text ("@368yasirtest1"
// read as noise there). Unknown handles and @everyone/@here stay as written. Port of withMentionNames on the web.
export function withMentionNames(text: string, profiles: Record<string, Profile>) {
  const byHandle = new Map(Object.values(profiles).map((p) => [p.username?.toLowerCase(), p]));
  return text.replace(/(^|[^\w@.])@([\w.-]+)/g, (m, pre: string, handle: string) => {
    const trimmed = handle.replace(/[.-]+$/, "");
    const p = byHandle.get(trimmed.toLowerCase());
    return p ? `${pre}@${displayName(p)}${handle.slice(trimmed.length)}` : m;
  });
}

// The company-wide channel every member is put in; it can't be left or renamed (the database refuses both)
export const isGeneral = (c?: Channel) => c?.kind === "public" && c.name?.toLowerCase() === "general";
// @channel is the old name of @everyone: messages already sent, and older mobile apps, still use it
export const mentionsMe = (m: Message, uid: string) => m.mentions.includes(uid) || /(^|\s)@(everyone|channel|here)\b/i.test(m.body);
