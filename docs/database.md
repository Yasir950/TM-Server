# Database

Workchime stores everything in one Supabase Postgres database. The schema is built only by the SQL files in [supabase/migrations/](../supabase/migrations/), applied in filename order. Authorization lives in the database: every public table has row level security (RLS), and privileged operations are `security definer` functions (RPCs) called from the web, desktop and mobile clients. This page is a map of the schema. Column-level detail is in the feature docs linked from each section.

## Migration timeline

| Migration | What it adds |
| --- | --- |
| [20261102000000_phase1_core_messaging](../supabase/migrations/20261102000000_phase1_core_messaging.sql) | Profiles, channels, DMs, threads, reactions, files, read cursors |
| [20261102010000_phase1_complete](../supabase/migrations/20261102010000_phase1_complete.sql) | Pins, saved items, threads view, search, status/DND, notification levels, DM to channel, previews, incoming webhooks |
| [20261102020000_phase2_collaboration](../supabase/migrations/20261102020000_phase2_collaboration.sql) | Roles and admin dashboard, message retention, reminders, slash-command support, pg_cron jobs |
| [20261102030000_thread_unreads](../supabase/migrations/20261102030000_thread_unreads.sql) | Thread read cursors and unread counts for followed threads |
| [20261102040000_phase3_platform](../supabase/migrations/20261102040000_phase3_platform.sql) | Block Kit messages, workflows, canvases, Events API, DLP rules, audit log |
| [20261102050000_phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql) | Companies, invitations, join requests, email domains, company and member profiles |
| [20261102060000_meetings](../supabase/migrations/20261102060000_meetings.sql) | Scheduled meetings and invitees |
| [20261103000000_push_notifications](../supabase/migrations/20261103000000_push_notifications.sql) | Web Push subscriptions and `push_config` |
| [20261103010000_cancel_ring](../supabase/migrations/20261103010000_cancel_ring.sql) | Push to stop ringing when the caller hangs up |
| [20261104000000_super_admin](../supabase/migrations/20261104000000_super_admin.sql) | Super admins (platform operators) |
| [20261104010000_plans](../supabase/migrations/20261104010000_plans.sql) | Plans (now Free and Pro), limits, usage, contact requests |
| [20261104020000_projects_tasks](../supabase/migrations/20261104020000_projects_tasks.sql) | Projects, tasks, comments, activity |
| [20261104030000_task_notifications](../supabase/migrations/20261104030000_task_notifications.sql) | In-app notifications and task assignment emails (`email_to`) |
| [20261104040000_remove_users](../supabase/migrations/20261104040000_remove_users.sql) | Removing people |
| [20261110000000_ring_handled](../supabase/migrations/20261110000000_ring_handled.sql) | Stop ringing on other devices once a call is answered/declined |
| [20261111000000_mobile_push](../supabase/migrations/20261111000000_mobile_push.sql) | Expo push tokens for the mobile app |
| [20261112000000_voip_push](../supabase/migrations/20261112000000_voip_push.sql) | iOS PushKit VoIP tokens for lock-screen calls |
| [20261112010000_one_company_per_user](../supabase/migrations/20261112010000_one_company_per_user.sql) | A person belongs to at most one company |
| [20261112020000_webhooks_super_admin](../supabase/migrations/20261112020000_webhooks_super_admin.sql) | Incoming webhooks become super-admin-only |
| [20261214000000_reviews](../supabase/migrations/20261214000000_reviews.sql) | Public customer reviews |
| [20261215000000_reviews_auto_publish](../supabase/migrations/20261215000000_reviews_auto_publish.sql) | Reviews publish on submit |
| [20261216000000_pro_per_user](../supabase/migrations/20261216000000_pro_per_user.sql) | Pro pricing moves to per user |
| [20261217000000_employee_tracking](../supabase/migrations/20261217000000_employee_tracking.sql) | Desktop screenshot/activity tracking |
| [20261221000000_invite_emails](../supabase/migrations/20261221000000_invite_emails.sql) | Email invites are actually emailed (`claim_invite_emails`) |
| [20261231100000_message_tasks](../supabase/migrations/20261231100000_message_tasks.sql) | Tasks made from chat messages |
| [20261231110000_task_automation](../supabase/migrations/20261231110000_task_automation.sql) | Blocked tasks, templates, repeating tasks and rules |
| [20261231120000_project_analytics](../supabase/migrations/20261231120000_project_analytics.sql) | Reports, target dates, scheduled reports |
| [20261231130000_integrations](../supabase/migrations/20261231130000_integrations.sql) | Google Calendar, Google Drive and GitHub |
| [20261231140000_task_details](../supabase/migrations/20261231140000_task_details.sql) | Several assignees, start dates, due times, reminders, label colors, checklists |
| [20261231150000_task_fields_files](../supabase/migrations/20261231150000_task_fields_files.sql) | Custom fields, attachments and covers on tasks |
| [20261231160000_task_file_limit](../supabase/migrations/20261231160000_task_file_limit.sql) | Files on tasks can be up to 1 MB |
| [20270101000000_task_comment_mentions](../supabase/migrations/20270101000000_task_comment_mentions.sql) | Mentions in task comments |
| [20270101010000_board_column_colors](../supabase/migrations/20270101010000_board_column_colors.sql) | Board column colors |
| [20270101020000_channel_creator_deletes](../supabase/migrations/20270101020000_channel_creator_deletes.sql) | A channel's creator can delete it |
| [20270101030000_task_card_colors](../supabase/migrations/20270101030000_task_card_colors.sql) | Task colors |

## Tables by domain

Migration prefixes refer to the table above.

| Domain | Table | Purpose | Defined in | Detail |
| --- | --- | --- | --- | --- |
| Users | `profiles` | One row per auth user: name, username, avatar, status, `current_company_id` | 20261102000000 | [Authentication](authentication.md) |
| | `super_admins` | Platform operators | 20261104000000 | [Super admin](super-admin.md) |
| Companies | `companies` | Workspace: name, handle, plan, owner | 20261102050000 | [Companies and members](companies-and-members.md) |
| | `company_members` | Membership with role (owner/admin/member/guest) and status | 20261102050000 | |
| | `company_invites` | Email invites and shareable links | 20261102050000 | |
| | `join_requests` | Requests to join, reviewed by admins | 20261102050000 | |
| | `company_domains` | Email domains that auto-join | 20261102050000 | |
| | `workspace_settings` | Workspace settings such as retention | 20261102020000 | [Admin console](admin-console.md) |
| Plans | `plans` | Limits and feature flags per plan | 20261104010000 | [Plans and billing](plans-and-billing.md) |
| | `contact_requests` | Contact form and upgrade requests | 20261104010000 | [Public website](public-website.md) |
| Messaging | `channels` | Public/private channels and DMs (`kind`) | 20261102000000 | [Channels and DMs](channels-and-dms.md) |
| | `channel_members` | Membership, read cursor, notification level, closed-DM time (`hidden_at`, 20261224010000) | 20261102000000 | |
| | `messages` | Messages, thread replies (`parent_id`), files, `blocks`, `bot_name` | 20261102000000 | [Messaging](messaging.md) |
| | `reactions` | Emoji reactions | 20261102000000 | |
| | `saved_items` | Saved messages | 20261102010000 | |
| | `thread_reads` | Per-thread read cursors | 20261102030000 | |
| | `reminders` | Reminders, posted into the user's self-DM when due | 20261102020000 | [Slash commands](slash-commands.md) |
| | `canvases` | One markdown canvas per channel | 20261102040000 | [Canvas](canvas.md) |
| Platform | `channel_webhooks`, `workflows`, `event_subscriptions` | Integrations | 20261102010000 / 20261102040000 | [Integrations](integrations.md) |
| | `dlp_rules` | Data loss prevention patterns | 20261102040000 | [Admin console](admin-console.md) |
| | `audit_log` | Admin-visible change log | 20261102040000 | [Admin console](admin-console.md) |
| Meetings | `meetings`, `meeting_invitees` | Scheduled Meets | 20261102060000 | [Meetings](meetings.md) |
| Notifications | `push_subscriptions` | Web Push endpoints | 20261103000000 | [Notifications](notifications.md) |
| | `push_config` | App URL and shared secret used by pg_net calls | 20261103000000 | |
| | `device_tokens` | Expo / VoIP tokens | 20261111000000 | [Mobile app](mobile-app.md) |
| | `notifications` | In-app activity items | 20261104030000 | [Notifications](notifications.md) |
| Projects | `projects`, `project_members`, `tasks`, `task_comments`, `task_activity`, `project_labels`, `task_checklists`, `task_checklist_items`, `task_reminders`, `project_fields`, `task_attachments` | Jira-style tracking | 20261104020000, 20261231140000, 20261231150000 | [Projects and tasks](projects-and-tasks.md) |
| Tracking | `tracking_settings`, `tracked_members`, `screenshots` | Activity tracker | 20261217000000 | [Employee tracking](employee-tracking.md) |
| Site | `reviews` | Public reviews | 20261214000000 | [Public website](public-website.md) |

```mermaid
erDiagram
  plans ||--o{ companies : "plan"
  companies ||--o{ company_members : has
  profiles ||--o{ company_members : "is"
  companies ||--o{ channels : owns
  channels ||--o{ channel_members : has
  profiles ||--o{ channel_members : joins
  channels ||--o{ messages : contains
  messages ||--o{ messages : "thread replies"
  messages ||--o{ reactions : has
  companies ||--o{ projects : owns
  projects ||--o{ tasks : contains
  tasks ||--o{ task_comments : has
  channels ||--o{ meetings : "booked in"
```

## RLS approach

RLS policies are written against a small set of `stable security definer` helper functions, so policies stay short and the helpers can read tables the caller cannot. The latest definitions:

| Helper | Meaning | Last defined in |
| --- | --- | --- |
| `current_company()` | `profiles.current_company_id` of `auth.uid()` | 20261102050000 |
| `company_role(cid)` | Caller's active role in a company; super admins get `owner` in every company | 20261104000000 |
| `is_company_admin(cid)` | Role is `owner` or `admin` | 20261102050000 |
| `is_admin()` | `is_company_admin(current_company())` | 20261102050000 |
| `is_member(channel)` | Caller is in `channel_members` and still active in the channel's company | 20261102050000 |
| `can_read(channel)` | Public channel for non-guests, or member, or super admin in their current company | 20261104000000 |
| `shares_company(uid)` | Caller and `uid` share an active company (profiles visibility) | 20261104000000 |
| `is_super_admin()` | Row in `super_admins` | 20261104000000 |
| `has_feature(cid, f)` / `channel_has_feature(ch, f)` | Boolean plan flag from `company_plan(cid)` | 20261104010000 |
| `in_history(channel, at)` | Message is inside the plan's `history_days` window | 20261104010000 |

Typical patterns: channel-scoped tables use `can_read` / `is_member`; company-scoped admin tables use `is_company_admin(company_id)`, often with `has_feature(...)` in `with check` for plan gating; platform tables use `is_super_admin()`; public-site tables allow `anon` inserts. Plan limits (members, guests, webhooks, workflows, uploads) are enforced by `before insert` triggers rather than policies.

## Key RPCs

| Function | Purpose |
| --- | --- |
| `handle_new_user()` | Trigger on `auth.users`: create profile, auto-join a company by verified email domain |
| `create_company`, `switch_company`, `find_company`, `request_join`, `review_join`, `leave_company`, `delete_company` | Company lifecycle |
| `invite_members`, `create_invite_link`, `accept_invite`, `invite_info`, `revoke_invite`, `pending_invites`, `claim_invite_emails` | Invitations |
| `set_member_role`, `set_member_status`, `remove_member`, `transfer_ownership`, `company_directory` | Member management |
| `create_channel`, `delete_channel` (20270101020000), `remove_channel_member` (20261231090000), `get_or_create_dm`, `convert_dm_to_channel`, `toggle_pin` | Channels and messages |
| `unread_counts`, `channel_previews`, `my_threads`, `thread_unreads`, `follows_thread` | Sidebar and threads |
| `fire_reminders`, `apply_retention`, `fire_meetings` | Background jobs (also callable by clients for their own data) |
| `schedule_meeting`, `respond_meeting`, `cancel_meeting` | Meetings |
| `post_webhook` | Incoming webhook insert (anon-callable) |
| `company_plan`, `company_usage`, `storage_used`, `can_upload`, `request_upgrade`, `set_company_plan` | Plans and usage |
| `admin_stats` | Admin dashboard figures |
| `platform_stats`, `platform_companies`, `platform_users`, `platform_company_channels`, `platform_delete_company`, `platform_delete_user`, `set_super_admin` | Super admin |
| `create_project`, `remove_project_member`, `can_access_project`, `can_manage_project`, `project_key_taken` and `project_archived` (20261224050000) | Projects |
| `save_push_subscription`, `delete_push_subscription`, `save_device_token`, `delete_device_token` | Device registration |
| `push_to`, `push_message`, `push_ring`, `push_cancel_ring`, `push_ring_handled`, `email_to` | Outbound push/email via pg_net (not client-callable where revoked) |
| `my_tracking`, `record_screenshot`, `tracking_overview`, `tracking_daily`, `tracking_expired`, `tracking_forget` | Activity tracker |

## Triggers

| Table | Triggers (function) | Migration |
| --- | --- | --- |
| `auth.users` | `on_auth_user_created` (`handle_new_user`) | 20261102000000 |
| `profiles` | `profiles_first_owner`, `profiles_guard_role`, `profiles_audit` | 20261102020000, 20261102040000 |
| `messages` | `messages_reply_count`, `messages_dlp` (`apply_dlp`), `messages_workflows`, `messages_events`, `messages_audit`, `messages_push` (`push_message`) | 20261102000000, 20261102040000, 20261103000000 |
| `channels`, `channel_members` | `*_audit`, `*_events`, `channel_members_workflows`, `channels_normalize_name` (`normalize_channel_name`) | 20261102040000, 20261224010000 |
| `companies` | `companies_plan_guard`, `companies_audit` | 20261104010000 |
| `company_members` | `company_members_guard`, `company_members_plan` (`enforce_member_limit`), `company_members_single_company` (`enforce_single_company`) | 20261102050000, 20261104010000, 20261112010000 |
| `company_invites` | `company_invites_plan` (`enforce_guest_invites`) | 20261104010000 |
| `channel_webhooks`, `workflows` | `*_plan` (`enforce_integration_limit`), `*_audit` | 20261104010000, 20261102040000 |
| `dlp_rules` | `dlp_rules_validate`, `dlp_audit` | 20261102040000 |
| `event_subscriptions`, `workspace_settings` | `events_audit`, `settings_audit` | 20261102040000 |
| `projects`, `tasks`, `task_comments` | `projects_guard`, `tasks_before`, `tasks_after`, `task_comments_before_update`, `task_comments_after`, `tasks_archived_guard` / `task_comments_archived_guard` (`archived_project_guard`) | 20261104020000 (`tasks_after` redefined in 20261104030000; archived guards added in 20261224050000) |
| `notifications` | `notifications_guard` | 20261104030000 |
| `contact_requests`, `reviews` | `contact_requests_throttle`, `reviews_throttle` | 20261104010000, 20261214000000 |

## Cron jobs

Scheduled with pg_cron only if the extension is available (the migrations check `pg_available_extensions` / `pg_extension` first).

| Job | Schedule | Runs | Migration |
| --- | --- | --- | --- |
| `tm-reminders` | every minute | `fire_reminders()` | 20261102020000 |
| `tm-retention` | `17 3 * * *` (daily 03:17) | `apply_retention()` | 20261102020000 |
| `tm-meetings` | every minute | `fire_meetings()` | 20261102060000 |
| `tm-tracking-daily` | `0 6 * * *` (daily 06:00) | `tracking_daily()` | 20261217000000 |
| `tm-task-automation` | every 15 minutes | `run_task_automation()` | 20261231110000, 20261231120000 |
| `tm-integrations` | every 5 minutes | `integrations_upkeep()` | 20261231130000 |
| `tm-task-reminders` | every minute | `fire_task_reminders()` | 20261231140000 |

## Storage buckets

| Bucket | Public | Size limit | Types | Migration |
| --- | --- | --- | --- | --- |
| `attachments` | no | 50 MB, raised to 1 GB | any | 20261102000000, 20261104010000. Paths are `<channel id>/<uuid>/<name>` |
| `task-files` | no | 1 MB | any | 20261231150000, 20261231160000. Paths are `<project id>/<task id>/<uuid>/<name>` |
| `avatars` | yes | 5 MB | jpeg, png, webp | 20261102050000 |
| `screenshots` | no | 3 MB | jpeg | 20261217000000 |

## Realtime publication

Tables added to `supabase_realtime`: `messages`, `reactions`, `channel_members`, `channels` (20261102000000); `profiles` (20261102010000); `canvases` (20261102040000); `company_members`, `join_requests` (20261102050000); `meetings`, `meeting_invitees` (20261102060000); `projects`, `project_members`, `tasks`, `task_comments`, `task_activity` (20261104020000); `notifications` (20261104030000); `project_fields` (20261231150000). Clients receive only rows their RLS policies allow.

## Extensions

- **pg_cron**: background jobs above.
- **pg_net**: Events API, Web/Expo push and database-triggered email. Functions check `to_regproc('net.http_post')` and silently do nothing without it.
- `extensions.gen_random_bytes` / `hmac` (pgcrypto) for tokens and signatures.

## Limitations and notes

- Many functions are redefined across several migrations (`handle_new_user` three times, `push_to` three times); the last file in order wins, so read the latest definition.
- Without pg_cron, reminders and meetings only fire when a client calls `fire_reminders` / `fire_meetings`, and retention and the tracking digest do not run.
- There is no down-migration; changes are forward-only.
