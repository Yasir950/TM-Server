import { createClient, type Session } from "@supabase/supabase-js";
import { getAuthCookieDomain } from "@/lib/domains";
import { COMPANY_HEADER } from "@/lib/company-header";

// Keep an invite token from the URL through sign-in; components/chat/Company.tsx accepts it
if (typeof window !== "undefined") {
  const invite = new URLSearchParams(window.location.search).get("invite");
  try {
    if (invite) localStorage.setItem("tm-invite", invite);
  } catch {}
}

function createCrossSubdomainStorage() {
  const domain = getAuthCookieDomain();
  if (!domain || typeof document === "undefined") return undefined;

  const cookiePrefix = "workchime-auth";
  const cookieOptions = `; Domain=${domain}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  const getCookie = (name: string) => {
    const entry = document.cookie.split("; ").find((cookie) => cookie.startsWith(`${name}=`));
    return entry ? entry.slice(name.length + 1) : null;
  };
  const setCookie = (name: string, value: string) => {
    document.cookie = `${name}=${value}${cookieOptions}`;
  };
  const removeCookie = (name: string) => {
    document.cookie = `${name}=; Domain=${domain}; Path=/; Max-Age=0; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  };

  return {
    getItem(key: string) {
      const prefix = `${cookiePrefix}-${key.replace(/[^a-z\d-]/gi, "-")}`;
      const count = Number(getCookie(`${prefix}-count`) ?? 0);
      if (!Number.isInteger(count) || count < 1 || count > 20) return null;
      const chunks = Array.from({ length: count }, (_, index) => getCookie(`${prefix}-${index}`));
      if (chunks.some((chunk) => chunk === null)) return null;
      return decodeURIComponent(chunks.join(""));
    },
    setItem(key: string, value: string) {
      const prefix = `${cookiePrefix}-${key.replace(/[^a-z\d-]/gi, "-")}`;
      const chunks = encodeURIComponent(value).match(/.{1,3000}/g) ?? [""];
      if (chunks.length > 20) throw new Error("The Supabase session is too large for shared subdomain storage.");
      const previousCount = Number(getCookie(`${prefix}-count`) ?? 0);
      chunks.forEach((chunk, index) => setCookie(`${prefix}-${index}`, chunk));
      if (Number.isInteger(previousCount) && previousCount >= 0 && previousCount <= 20) {
        for (let index = chunks.length; index < previousCount; index++) removeCookie(`${prefix}-${index}`);
      }
      setCookie(`${prefix}-count`, String(chunks.length));
    },
    removeItem(key: string) {
      const prefix = `${cookiePrefix}-${key.replace(/[^a-z\d-]/gi, "-")}`;
      const count = Number(getCookie(`${prefix}-count`) ?? 0);
      if (Number.isInteger(count) && count > 0 && count <= 20) {
        for (let index = 0; index < count; index++) removeCookie(`${prefix}-${index}`);
      }
      removeCookie(`${prefix}-count`);
    },
  };
}

// The workspace this tab is working in. Sent with every database request (x-workchime-company), so the database's
// current_company() answers for this tab even when another tab or device has switched to a different workspace
// (supabase/migrations/20261227000000_multi_workspace.sql). Set by the chat store once it knows the workspace.
let activeCompany: string | null = null;
export const setActiveCompany = (id: string | null) => {
  activeCompany = id;
};
// Forgets which workspace was launched on this device (the chat store's tm-company:<user> keys), so the next start
// with several workspaces opens the picker. Called on signing in and out.
export function forgetWorkspaceChoice() {
  try {
    for (const store of [localStorage, sessionStorage])
      for (const key of Object.keys(store)) if (key.startsWith("tm-company:")) store.removeItem(key);
  } catch {}
}

// For the app's own API routes that act on the caller's workspace (they pass it on to the database)
export const companyHeaders = (): Record<string, string> => (activeCompany ? { [COMPANY_HEADER]: activeCompany } : {});

// Only REST (PostgREST) requests carry it: Auth and Storage don't read it
const companyFetch: typeof fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!activeCompany || !url.includes("/rest/v1/")) return fetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set(COMPANY_HEADER, activeCompany);
  return fetch(input, { ...init, headers });
};

const crossSubdomainStorage = createCrossSubdomainStorage();
export const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: crossSubdomainStorage ? { storage: crossSubdomainStorage } : undefined,
  global: { fetch: companyFetch },
});

// Right after a sign-in with Apple the session carries Apple's refresh token, once. The server keeps it so that deleting
// the account can revoke it, which Apple requires (/api/account/delete). Never rejects: sign-in goes on without it.
let savedAppleToken: { token: string; done: Promise<void> } | null = null;
export function saveAppleToken(session: Session | null): Promise<void> {
  // Apple is the only provider there is, so any provider token is Apple's
  const token = session?.provider_refresh_token;
  if (!token) return Promise.resolve();
  if (savedAppleToken?.token !== token) {
    const done = Promise.resolve(supabase.rpc("save_apple_token", { p_token: token })).then(
      ({ error }) => {
        if (error) console.error("Couldn't save the Apple token:", error.message);
      },
      () => {},
    );
    savedAppleToken = { token, done };
  }
  return savedAppleToken.done;
}
// In a timeout: supabase-js holds its lock during this callback, and the request needs it
if (typeof window !== "undefined") supabase.auth.onAuthStateChange((_, s) => void setTimeout(() => saveAppleToken(s), 0));

export type Profile = {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  status_emoji: string;
  status_text: string;
  status_expires_at: string | null;
  dnd_until: string | null;
  // Role in the current company, merged in from company_members
  role: Role;
  current_company_id: string | null;
};

export type Role = "owner" | "admin" | "member" | "guest";

export const isAdmin = (p?: Profile) => p?.role === "owner" || p?.role === "admin";
// The same rule as role_can() in the database, so nobody is shown a button that will be refused. A Free workspace has no
// roles or permissions to set: everyone but the owner is a member there, and channels are open to all members.
const NEEDS = { create_channels: "member", remove_members: "admin", change_settings: "admin", remove_from_channels: "member", remove_owner: "owner" };
export function can(p: Profile, c: Company | null | undefined, what: keyof typeof NEEDS) {
  const need = (c?.plan !== "free" && c?.permissions?.[what]) || NEEDS[what];
  return p.role === "owner" || (p.role === "admin" && need !== "owner") || (p.role === "member" && need === "member");
}
export const OWNER_ONLY = "Only the owner can change this workspace's settings.";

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
  created_at: string;
  plan: PlanId;
  plan_changed_at: string | null;
  upgrade_requested_at: string | null;
  retention_days: number | null;
  file_retention_days: number | null;
  // The lowest role that may do each thing (role_can() in the database); missing ones have their default
  permissions: { create_channels?: string; remove_members?: string; change_settings?: string; remove_from_channels?: string; remove_owner?: string };
  require_2fa: boolean;
  require_sso: "google" | "azure" | null;
  brand_color: string | null;
};

// The current workspace's plan, from workspace_plan(): its row of public.plans (null limits are unlimited) plus where
// the workspace stands. The database enforces all of it; the app only shows it.
export type PlanId = "free" | "pro";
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

export const fmtBytes = (n: number) =>
  n >= 1024 ** 3 ? `${+(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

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
  invited_by: string | null;
  last_sign_in_at: string | null;
  // Removed or deactivated, with access until the end of the period already paid for
  leaves_at: string | null;
  leaves_how: "removed" | "deactivated" | null;
};

// Uploads an image to the public avatars bucket and returns its URL
export async function uploadImage(folder: string, file: File) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("Use a JPG, PNG or WebP image");
  if (file.size > 5 * 1024 * 1024) throw new Error("Images must be 5 MB or smaller");
  const path = `${folder}/${crypto.randomUUID()}.${file.type.split("/")[1]}`;
  const { error } = await supabase.storage.from("avatars").upload(path, file);
  if (error) throw new Error(friendlyError(error));
  return supabase.storage.from("avatars").getPublicUrl(path).data.publicUrl;
}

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
  created_at: string;
  meeting_invitees: Invitee[];
  channels: Pick<Channel, "name" | "kind" | "company_id"> | null;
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

export type Project = {
  id: string;
  company_id: string;
  key: string;
  name: string;
  description: string;
  lead_id: string | null;
  created_by: string | null;
  archived: boolean;
  // When the project should be finished; past it with open tasks, Reports calls it delayed
  target_date: string | null;
  // Board column backgrounds (COLUMN_COLORS in lib/tasks.ts); a column not in it has the default
  column_colors: Partial<Record<TaskStatus, string>>;
  next_number: number;
  created_at: string;
  project_members: ProjectMember[];
  project_labels: ProjectLabel[];
  project_fields: ProjectField[];
};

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

// A pull request, issue or commit on GitHub that mentions a task (supabase/migrations/*_integrations.sql)
export type TaskLink = { id: string; task_id: string; kind: "pull_request" | "issue" | "commit"; url: string; ref: string; repo: string; title: string; state: "" | "open" | "draft" | "merged" | "closed"; author: string; updated_at: string };

export type NotificationKind = "task_assigned" | "task_status" | "task_blocked" | "task_due" | "task_overdue" | "project_report" | "task_mention";
export const NOTIFICATION_LABEL: Record<NotificationKind, string> = {
  task_assigned: "Task assigned to you",
  task_mention: "Mentioned you on a task",
  task_status: "Task status changed",
  task_blocked: "Task blocked",
  task_due: "Task due soon",
  task_overdue: "Task overdue",
  project_report: "Project report",
};

// A row of public.notifications (supabase/migrations/*_task_notifications.sql)
export type AppNotification = {
  id: string;
  user_id: string;
  company_id: string | null;
  kind: NotificationKind;
  actor_id: string | null;
  task_id: string | null;
  title: string;
  body: string;
  // project_report: the period it covers
  data?: { from?: string; to?: string };
  read_at: string | null;
  created_at: string;
};

export const activeStatus = (p?: Profile) =>
  p && (p.status_emoji || p.status_text) && (!p.status_expires_at || p.status_expires_at > new Date().toISOString())
    ? { emoji: p.status_emoji, text: p.status_text }
    : null;

export const inDnd = (p?: Profile) => !!p?.dnd_until && p.dnd_until > new Date().toISOString();

export type Webhook = { id: string; channel_id: string; name: string; token: string; created_by: string; created_at: string };

export type Channel = {
  id: string;
  name: string | null;
  topic: string;
  kind: "public" | "private" | "dm";
  created_by: string | null;
  archived: boolean;
  company_id: string;
  created_at: string;
};

export type Membership = {
  channel_id: string;
  user_id: string;
  last_read_at: string;
  muted: boolean;
  starred: boolean;
  notify: "default" | "all" | "mentions" | "nothing";
  // DMs only: when this person closed the conversation. It shows again once a newer message arrives or it is opened.
  hidden_at?: string | null;
};

// Recorded clips also carry their length in seconds and a 0-1 waveform (voice only)
// at and versions: a file that was replaced keeps its earlier versions, newest first. expired: deleted by the
// workspace's file retention (then there is no path).
export type Attachment = { name: string; path: string; size: number; type: string; duration?: number; peaks?: number[]; at?: string; versions?: Attachment[]; expired?: boolean };

export type Message = {
  id: string;
  channel_id: string;
  user_id: string;
  parent_id: string | null;
  body: string;
  attachments: Attachment[];
  mentions: string[];
  reply_count: number;
  last_reply_at: string | null;
  edited_at: string | null;
  deleted_at: string | null;
  pinned_at: string | null;
  pinned_by: string | null;
  also_in_channel: boolean;
  bot_name: string | null;
  blocks: Block[] | null;
  created_at: string;
};

// Subset of Block Kit that messages render
type BkText = { type: "plain_text" | "mrkdwn"; text: string };
export type Block =
  | { type: "header"; text: BkText }
  | { type: "section"; text?: BkText; fields?: BkText[]; accessory?: { type: "image"; image_url: string; alt_text?: string } }
  | { type: "divider" }
  | { type: "context"; elements: (BkText | { type: "image"; image_url: string; alt_text?: string })[] }
  | { type: "image"; image_url: string; alt_text?: string; title?: BkText }
  | { type: "actions"; elements: { type: "button"; text: BkText; url?: string; style?: "primary" | "danger" }[] }
  // Not Block Kit: the summary the last person out of a call posts (components/chat/Huddle.tsx)
  | { type: "call"; duration: number; people?: string[] };

export type Workflow = {
  id: string;
  channel_id: string;
  name: string;
  trigger: "member_joined" | "keyword";
  keyword: string | null;
  reply: string;
  enabled: boolean;
  created_by: string;
  created_at: string;
};

// @channel is the old name of @everyone: messages already sent, and older mobile apps, still use it
export const mentionsMe = (m: Message, uid: string) => m.mentions.includes(uid) || /(^|\s)@(everyone|channel|here)\b/i.test(m.body);

export type Reaction = { message_id: string; user_id: string; emoji: string; channel_id: string; created_at?: string };

export const displayName = (p?: Profile) => (p ? p.full_name || p.username : "Unknown");

// Plain text with each @username swapped for that person's name, for toasts and the Activity list ("@368yasirtest1"
// read as noise there). Unknown handles and @everyone/@here stay as written.
export function withMentionNames(text: string, profiles: Record<string, Profile>) {
  const byHandle = new Map(Object.values(profiles).map((p) => [p.username?.toLowerCase(), p]));
  return text.replace(/(^|[^\w@.])@([\w.-]+)/g, (m, pre: string, handle: string) => {
    const p = byHandle.get(handle.replace(/[.-]+$/, "").toLowerCase());
    return p ? `${pre}@${displayName(p)}${handle.slice(handle.replace(/[.-]+$/, "").length)}` : m;
  });
}

// Database errors in words people understand. Messages the database raises on purpose (`raise exception`, code
// P0001) are already written for people and pass through; constraint, permission and network errors don't.
export function friendlyError(error: { message?: string; code?: string; details?: string } | null | undefined): string {
  if (!error) return "";
  const msg = error.message ?? "";
  const text = `${msg} ${error.details ?? ""}`;
  if (/failed to fetch|network|load failed/i.test(msg)) return "Couldn't reach the server. Check your connection and try again.";
  if (/jwt|session/i.test(msg)) return "Your session has expired. Sign in again.";
  switch (error.code) {
    case "23505":
      if (/handle/.test(text)) return "That handle is already taken. Try another one.";
      if (/domain/.test(text)) return "That domain is already used by a company.";
      if (/username/.test(text)) return "That username is taken. Try another one.";
      return "That already exists.";
    case "23514":
      if (/handle/.test(text)) return "Handles are 2–39 lowercase letters, numbers and dashes, starting with a letter or number.";
      if (/domain/.test(text)) return "Enter a domain like acme.com.";
      if (/name/.test(text)) return "Enter a name.";
      if (/description/.test(text)) return "The description can be at most 500 characters.";
      if (/max_uses/.test(text)) return "Max uses must be 1 or more, or left empty for no limit.";
      return "Some of the values aren't allowed. Check them and try again.";
    case "23502":
      return "Fill in the required fields.";
    case "22P02":
      return "That link or code isn't valid.";
    case "42501":
      return "You don't have permission to do that. Your access may have changed: reload the page.";
    case "P0001": {
      if (msg === "admins only") return "Only admins can do that.";
      const t = msg.trim();
      return t ? t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".") : "Something went wrong. Please try again.";
    }
  }
  if (/row-level security|permission denied/i.test(msg)) return "You don't have permission to do that. Your access may have changed: reload the page.";
  return "Something went wrong. Please try again.";
}
