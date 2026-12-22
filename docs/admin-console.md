# Admin console

The Admin console is the company-level settings page for owners and admins. It shows the company's plan and
usage, activity analytics, the member list with role controls, message retention, activity tracking settings, and
the platform tools: Workflow Builder, data loss prevention (DLP), the outgoing Events API and the audit log. It exists on the web/desktop app ([Admin.tsx](../src/components/chat/Admin.tsx),
[AdminPlatform.tsx](../src/components/chat/AdminPlatform.tsx)) and as a port in the mobile app
([mobile/app/admin.tsx](../mobile/app/admin.tsx)).

Incoming webhooks are not managed here: they live in each channel's details panel and are super-admin only (see
[Incoming webhooks management](#incoming-webhooks-management) below and [Integrations](integrations.md)).

## What users can do

### Who can open it

| Platform | Entry point | Shown when |
|---|---|---|
| Web / desktop | "Admin" button (wrench icon) in the left rail, `view === "admin"` ([Chat.tsx](../src/components/chat/Chat.tsx)) | `isAdmin(me)`: the viewer's role in the current company is `owner` or `admin` |
| Mobile | "Admin" row on the You tab, routes to `/admin` ([you.tsx](<../mobile/app/(tabs)/you.tsx>)) | a company is selected and `isAdmin(me)` |

`isAdmin` is defined in [src/lib/supabase.ts](../src/lib/supabase.ts) as `role === "owner" || role === "admin"`.
The `role` on a profile in the client store is the person's company role from `company_directory()`; a super admin
is shown as `owner` for themselves ([store.tsx](../src/components/chat/store.tsx)). In the database, `company_role()`
returns `owner` for super admins in every company ([20261104000000_super_admin.sql](../supabase/migrations/20261104000000_super_admin.sql)),
so every admin/owner check passes for them.

The view itself does no permission check. Every action is enforced in Postgres (RPCs raising `admins only`, or RLS
policies based on `is_admin()` / `is_company_admin()`), so a non-admin who reached the view would get errors, not data.

### Sections, in page order (web)

1. **Plan** card ([Plan.tsx](../src/components/chat/Plan.tsx)): plan name and price, upgrade request, usage meters.
2. **Analytics**: four counters and two charts.
3. **Members**: role selector per member.
4. **Message retention** (Pro and Enterprise only).
5. **Activity tracking** settings ([Tracking.tsx](../src/components/chat/Tracking.tsx) `TrackingSettingsCard`,
   documented in [Employee tracking](employee-tracking.md)).
6. **Workflow Builder**.
7. **Data loss prevention** and **Events API** side by side (Pro and Enterprise only).
8. **Audit log** (plans with `audit_log`; a locked card otherwise).

Results of every action are shown in a single notice (the `notice` state) floating at the bottom of the window, so
it is visible wherever the page is scrolled; it fades after a few seconds.

### Plan gating

Locked sections are replaced by a dashed "PRO" card (`Locked` in [Plan.tsx](../src/components/chat/Plan.tsx); a
copy lives in the mobile file). The flags come from the company's row in `public.plans`
([20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql)):

| Setting | Plan flag / limit | Free | Pro | Enterprise | Enforced in the database by |
|---|---|---|---|---|---|
| Custom message retention | `custom_retention` | no | yes | yes | `guard_company_plan()` trigger on `companies` |
| Data loss prevention | `dlp` | no | yes | yes | `dlp_rules` RLS `with check`, and `apply_dlp()` skips companies without it |
| Events API | `events_api` | no | yes | yes | `event_subscriptions` RLS `with check`, and `emit_event()` skips companies without it |
| Audit log | `audit_log` | no | yes | yes | `audit_log` select policy |
| Guests | `guests` | no | yes | yes | `enforce_member_limit()` and `enforce_guest_invites()` triggers |
| Workflows | `max_workflows` | 2 | unlimited | unlimited | `enforce_integration_limit()` trigger on `workflows` |
| Incoming webhooks | `max_webhooks` | 2 | unlimited | unlimited | `enforce_integration_limit()` trigger on `channel_webhooks` |
| Activity tracking | `employee_tracking` | no | yes | yes | see [Employee tracking](employee-tracking.md) |

Workflow and webhook limits count all rows in the company (joined through `channels.company_id`), not per channel.
Plans and their other limits (members, storage, history) are covered in [Plans and billing](plans-and-billing.md).

### Plan card

- Shows the plan name and price (`price_cents` is per user per month since
  [20261216000000_pro_per_user.sql](../supabase/migrations/20261216000000_pro_per_user.sql); `null` means custom
  pricing).
- If `companies.upgrade_requested_at` is set, a line says the upgrade was requested and when.
- "Upgrade to Pro" (on Free) or "Talk to us about Enterprise" (on Pro) opens a form with an optional note (max 2000
  characters). Sending it POSTs `{kind: "upgrade", plan, message}` to `/api/contact` with the user's bearer token.
  The plan is not changed automatically; a super admin switches it (see [Super admin](super-admin.md)).
- "Compare plans" links to `/pricing` (web) or `${WEB_URL}/pricing` (mobile).
- Usage meters from the `company_usage()` RPC: members, file storage, webhooks, workflows, each against the plan
  limit. On web, the meters reload when anything dispatches the `tm-usage-changed` window event (`usageChanged()`),
  which the Workflow Builder and channel webhooks panel do after adding or deleting.
- A summary line (history days, call size, largest file) and a checklist of the six feature flags.

### Analytics

From the `admin_stats()` RPC, scoped to the current company:

| Field | Meaning |
|---|---|
| Members | active `company_members` rows |
| Channels | non-DM, non-archived channels |
| Messages · 7 days | all messages (including DMs and bot messages) in the last 7 days |
| Active members · 7 days | distinct authors of non-bot messages in the last 7 days |
| Messages per day · last 14 days | bar chart; the client fills in days with no messages |
| Busiest channels · 30 days | top 5 non-DM channels by message count |

### Members and roles

- Lists every profile in the store, sorted by display name, with avatar, name and `@username`.
- The owner's row and your own row show the role as text and cannot be changed here.
- Everyone else gets a role selector that calls `set_member_role(p_user, p_role)`:
  - Web and mobile offer **Member**, **Admin** and **Guest**.
- `set_member_role` (in [20261102050000_phase4_companies.sql](../supabase/migrations/20261102050000_phase4_companies.sql))
  requires `is_admin()`, accepts `admin`, `member` or `guest`, refuses to change the owner, and sets the
  `app.company_rpc` flag so the `guard_company_member()` trigger lets the role change through.
- Making someone a guest on a plan without `guests` fails with "Guests are available on the Pro plan"
  (`enforce_member_limit()`).

Inviting people, deactivating members, guests' channel access, join requests, ownership transfer and company
profile settings are handled in the Company / Members views, not in the Admin console. See
[Companies and members](companies-and-members.md).

### Guests

The Admin console touches guests only through the role selector and the "Guest accounts" line on the Plan
card. What a guest can do is decided by database helpers from the phase 4 migration: `can_read()` only lets
`owner`/`admin`/`member` read public channels they have not joined, `create_channel()` raises
`guests cannot create channels`, and `add_company_member()` does not put guests in `#general`. Details are in
[Companies and members](companies-and-members.md).

### Message retention

Shown only when the plan has `custom_retention`; otherwise a locked card explains the plan's own window ("messages
older than `history_days` days are hidden and deleted after `purge_days` days").

- **Delete messages older than N days**: saving writes `companies.retention_days` directly
  (`supabase.from("companies").update(...)`, allowed by the "admins edit company" policy). An empty field saves `null`
  (keep forever). The value is floored and clamped to at least 1 on the client; the column check also requires `>= 1`.
- **Run now**: calls `apply_retention()` for the current company and reports how many messages were deleted. Disabled
  (web) or hidden (mobile) while the field is empty. On web it asks for confirmation first ("Delete messages", red),
  and if the field differs from the saved period it asks you to save first, since `apply_retention()` uses the saved
  `retention_days`, not the typed value.
- Pinned messages (`pinned_at is not null`) are never deleted.
- The daily job is the pg_cron schedule `tm-retention` at `17 3 * * *` (03:17 UTC), created in
  [20261102020000_phase2_collaboration.sql](../supabase/migrations/20261102020000_phase2_collaboration.sql) only if
  the `pg_cron` extension is available.
- Effective window per company: `least(retention_days if custom_retention, plans.purge_days)`. So on Free the 365-day
  purge applies even though the setting is locked; on Pro/Enterprise only the company's own setting applies.
- Setting a non-null value on a plan without `custom_retention` raises "Custom message retention is available on the
  Pro plan" from `guard_company_plan()`.
- Changes to `retention_days` (or `plan`) are written to the audit log as `settings.changed`.

### Workflow Builder

Automatic replies in channels. Shown on every plan (the Free limit is 2 workflows per company).

- The channel picker lists non-DM, non-archived channels the admin is a member of.
- Fields: channel, name (1-80 chars), trigger, keyword (when trigger is keyword), reply (1-4000 chars).
- Triggers:
  - **Member joins** (`member_joined`): fires on every insert into `channel_members` for that channel.
  - **Keyword** (`keyword`): fires when a non-bot message's body contains the keyword as a whole word,
    case-insensitive (`~*` with `\m...\M` word boundaries; regex metacharacters in the keyword are escaped).
- `{user}` in the reply becomes `@username` of whoever triggered it (`@someone` if unknown).
- Each workflow can be enabled/disabled (checkbox / switch) and deleted. There is no edit form.
- The list shows all workflows the viewer can see (RLS: channels they are a member of).

How the reply is posted: see [Workflows (how they run)](#workflows-how-they-run).

### Data loss prevention

Pro and Enterprise. Each rule has a name (1-80 chars), a regex pattern and an action:

- **Block**: a message whose body matches is rejected with the error
  `Blocked by data loss prevention policy "<name>"`.
- **Redact**: every match is replaced with `[redacted]` before the row is stored.

Rules can be toggled and deleted. Patterns are PostgreSQL regular expressions, matched case-insensitively. An invalid
pattern is rejected on save by the `validate_dlp_pattern()` trigger (Postgres raises the regex error). The
placeholder suggests a card-number pattern: `\b\d{4}([ -]?\d{4}){3}\b`.

### Events API

Pro and Enterprise. Subscriptions send signed HTTPS callbacks to an external endpoint.

- Enter an `https://` URL (the Subscribe button is disabled otherwise; the column has `check (url ~ '^https://')`).
- Pick one or more events: `message.posted`, `channel.created`, `member.joined`.
- Each subscription gets a random secret (`encode(gen_random_bytes(24), 'hex')`, 48 hex characters), revealed with
  the "Secret" button. There is no way to rotate it other than deleting and re-creating the subscription.
- Subscriptions can be toggled and deleted.

Payload shapes, signing and delivery are documented in [Integrations](integrations.md#outgoing-events-api).

### Audit log

Shown to the company's owners and admins when the plan has `audit_log` (Pro and Enterprise, as the pricing page
says); other plans see a locked card. The query is filtered to the company being viewed, since super admins pass the
`audit_log` select policy for every company. The mobile app still shows it to super admins only.

- Shows 50 entries at a time, newest first; "Load older" pages by `created_at`.
- Filter by action prefix: `channel`, `member`, `role`, `message`, `settings`, `workflows`, `dlp_rules`,
  `event_subscriptions`, `channel_webhooks`.
- **Export** downloads the loaded rows as `audit-log.jsonl` (web) or opens the share sheet with the JSON lines
  (mobile). Only rows already loaded are exported.

Logged actions (from the `audit()` trigger function, last defined in
[20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql)):

| Action | Source | Target | Details |
|---|---|---|---|
| `channel.created` / `channel.deleted` / `channel.archived` / `channel.unarchived` / `channel.renamed` | `channels` (DMs skipped) | channel name | – |
| `member.added` / `member.removed` | `channel_members` insert/delete | channel id | `{user}` |
| `role.changed` | `profiles.role` update | username | `{from, to}` |
| `message.deleted` | `messages.deleted_at` set | channel id | `{message, author}` |
| `settings.changed` | `companies.plan` or `retention_days` update | – | `{plan, retention_days}` |
| `workflows.insert/update/delete` | `workflows` | workflow name | – |
| `dlp_rules.insert/update/delete` | `dlp_rules` | rule name | – |
| `event_subscriptions.insert/update/delete` | `event_subscriptions` | URL | – |
| `channel_webhooks.insert/delete` | `channel_webhooks` | webhook name | – |

`actor` is `auth.uid()` at the time (null, shown as "System", for cron and other service-role writes). Rows are
tagged with the company they belong to; changes caused by deleting a whole company are not logged.

### Incoming webhooks management

Not part of the Admin page, but admin-adjacent: since
[20261112020000_webhooks_super_admin.sql](../supabase/migrations/20261112020000_webhooks_super_admin.sql) only
super admins can see, add or delete a channel's incoming webhooks, and only for channels they are a member of. The UI
is the "Integrations" tab of the channel details panel (web: `Webhooks` in
[Modals.tsx](../src/components/chat/Modals.tsx); mobile: `Webhooks` in
[details/[id].tsx](<../mobile/app/details/[id].tsx>)), which is only added for non-DM channels when `superAdmin`
is true. Existing webhooks keep posting regardless of who created them. The Plan card's "Webhooks" meter counts them.
Request format and behaviour are in [Integrations](integrations.md#incoming-webhooks).

## How it works

```mermaid
flowchart LR
  A[Admin.tsx] -->|rpc admin_stats| DB[(Postgres)]
  A -->|rpc set_member_role| DB
  A -->|update companies.retention_days| DB
  A -->|rpc apply_retention| DB
  P[Plan.tsx] -->|rpc company_usage| DB
  P -->|POST /api/contact| API[Next.js route]
  AP[AdminPlatform.tsx] -->|select/insert/update/delete| T1[workflows]
  AP --> T2[dlp_rules]
  AP --> T3[event_subscriptions]
  AP -->|select| T4[audit_log]
```

All Admin cards talk to Supabase directly from the client with the user's session; there are no admin-specific API
routes. The tables are protected by RLS, and the behaviour (DLP, workflows, events, audit) is implemented as
Postgres triggers, so it applies no matter which client writes the row.

### Workflows (how they run)

`run_workflows()` ([20261102040000_phase3_platform.sql](../supabase/migrations/20261102040000_phase3_platform.sql)),
a `security definer` trigger function:

- `channel_members_workflows`: after insert on `channel_members` runs `member_joined` workflows of that channel.
- `messages_workflows`: after insert on `messages` `when (new.bot_name is null)` runs `keyword` workflows. Bot
  messages (webhooks, workflows, reminders) never trigger workflows, so a workflow cannot loop on itself.
- For each match it inserts a message with `user_id = workflow.created_by`, `bot_name = workflow.name` and the reply
  text. If the triggering message was a thread reply, the reply goes into the same thread (`parent_id`).
- Because the reply is a normal `messages` insert, DLP and the Events API apply to it too.

### DLP

`apply_dlp()` runs `before insert or update of body on messages` (trigger `messages_dlp`). It looks up the channel's
company, returns immediately if the company's plan lacks `dlp` or the body is empty, then loops over that company's
enabled rules in no particular order: a `block` match raises, a `redact` match rewrites `new.body` with
`regexp_replace(..., '[redacted]', 'gi')`. Edits are checked too. Only `body` is inspected; Block Kit `blocks`,
attachments and file names are not.

### Events API

`emit_event()` triggers after insert on `messages`, `channels` and `channel_members`. See
[Integrations](integrations.md#outgoing-events-api) for the delivery details.

### Retention

`apply_retention()`: called by a signed-in user it requires `is_admin()` and only processes the current company;
called with no user (pg_cron) it processes every company. It deletes non-pinned messages older than the effective
window and returns the number deleted.

## Data model

| Object | Kind | Defined / last changed in | Notes |
|---|---|---|---|
| `plans` | table | [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) (+ `employee_tracking` in [20261217000000_employee_tracking.sql](../supabase/migrations/20261217000000_employee_tracking.sql)) | feature flags and limits; readable by anyone |
| `companies.retention_days` | column | [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) | replaced the single-row `workspace_settings` table (dropped there) |
| `company_members.role` | column | [20261102050000_phase4_companies.sql](../supabase/migrations/20261102050000_phase4_companies.sql) | `owner`, `admin`, `member`, `guest` |
| `workflows` | table | [20261102040000_phase3_platform.sql](../supabase/migrations/20261102040000_phase3_platform.sql) | `channel_id`, `name`, `trigger`, `keyword`, `reply`, `enabled`, `created_by` |
| `dlp_rules` | table | phase 3; `company_id` added in plans migration | `name`, `pattern`, `action` (`block`/`redact`), `enabled`, `company_id` (defaults to `current_company()`) |
| `event_subscriptions` | table | phase 3; `company_id` added in plans migration | `url`, `events text[]`, `secret`, `enabled`, `company_id` |
| `audit_log` | table | phase 3; `company_id` added in plans migration | `actor`, `action`, `target`, `details jsonb`, `company_id`, `created_at`; indexed on `(company_id, created_at desc)` |
| `channel_webhooks` | table | [20261102010000_phase1_complete.sql](../supabase/migrations/20261102010000_phase1_complete.sql); policies in [20261112020000_webhooks_super_admin.sql](../supabase/migrations/20261112020000_webhooks_super_admin.sql) | `channel_id`, `name`, `token`, `created_by` |

### RLS policies

| Table | Policy | Rule |
|---|---|---|
| `workflows` | select / insert / update / delete | `is_member(channel_id)`; insert also needs `created_by = auth.uid()` |
| `dlp_rules` | "admins manage dlp" (all) | using `is_company_admin(company_id)`; with check also `has_feature(company_id, 'dlp')` |
| `event_subscriptions` | "admins manage events" (all) | using `is_company_admin(company_id)`; with check also `has_feature(company_id, 'events_api')` |
| `audit_log` | "admins read audit" (select) | `is_company_admin(company_id) and has_feature(company_id, 'audit_log')`; no insert/update/delete policies (only the trigger writes) |
| `companies` | "admins edit company" (update) | `is_company_admin(id)` |
| `channel_webhooks` | super admins see / add / remove | `is_super_admin() and is_member(channel_id)`; insert also `created_by = auth.uid()` |

### Functions and triggers

| Name | Type | Migration | Role |
|---|---|---|---|
| `admin_stats()` | RPC | phase 4 | analytics JSON; admins only |
| `company_usage()` | RPC | plans | usage meters; admins only |
| `set_member_role(p_user, p_role)` | RPC | phase 4 | role changes; admins only, owner protected |
| `apply_retention()` | RPC / cron | plans (replaces phase 2 version) | deletes old non-pinned messages |
| `guard_company_plan()` | trigger on `companies` | plans | blocks plan field edits and gated retention |
| `enforce_integration_limit()` | triggers `workflows_plan`, `webhooks_plan` | plans | `max_workflows` / `max_webhooks` |
| `run_workflows()` | triggers `channel_members_workflows`, `messages_workflows` | phase 3 | posts workflow replies |
| `validate_dlp_pattern()` | trigger `dlp_rules_validate` | phase 3 | rejects invalid regexes |
| `apply_dlp()` | trigger `messages_dlp` | plans (replaces phase 3 version) | block/redact |
| `emit_event()` | triggers `messages_events`, `channels_events`, `channel_members_events` | plans (replaces phase 3 version) | Events API delivery |
| `audit()` | triggers `channels_audit`, `channel_members_audit`, `profiles_audit`, `messages_audit`, `webhooks_audit`, `workflows_audit`, `dlp_audit`, `events_audit`, `companies_audit` | plans (replaces phase 3 version) | writes `audit_log` |
| `is_admin()`, `is_company_admin(cid)`, `company_role(cid)` | helpers | phase 4; `company_role` changed in super admin migration | permission checks |
| `has_feature(cid, f)` | helper | plans | reads a boolean flag from the company's plan |

## API routes

The Admin console owns no API routes. It calls `/api/contact` for upgrade requests (see
[Plans and billing](plans-and-billing.md)).

## Configuration

| Requirement | Needed for |
|---|---|
| `pg_cron` extension | daily retention run (`tm-retention`); without it, only "Run now" deletes |
| `pg_net` extension | Events API delivery; without it events are silently skipped |

Both are enabled by the migrations only if they are available in the Supabase project (`pg_available_extensions`).

## Platform differences

| | Web / desktop | Mobile |
|---|---|---|
| Role options | Member, Admin, Guest | Member, Admin, Guest |
| After a role change | notice only, no `reload()` | `reload()` |
| Activity tracking card | yes | no |
| Usage meters refresh on `tm-usage-changed` | yes | no (loaded once) |
| Workflow add/delete updates usage meters | yes | no |
| Audit log export | downloads `audit-log.jsonl` | system share sheet |
| Events API hint | mentions "Requires pg_net" | does not |
| Pro price on upgrade button | `PRO_PRICE` from [src/lib/plans.ts](../src/lib/plans.ts) | hard-coded `PRO_PRICE = 1` |

The desktop app loads the web app, so it behaves like web (see [Desktop app](desktop-app.md)).

## Code map

- [src/components/chat/Admin.tsx](../src/components/chat/Admin.tsx) — Admin view: analytics, members, retention; composes the other cards.
- [src/components/chat/AdminPlatform.tsx](../src/components/chat/AdminPlatform.tsx) — Workflow Builder, DLP, Events API, audit log.
- [src/components/chat/Plan.tsx](../src/components/chat/Plan.tsx) — Plan card, `Locked` card, `usageChanged()`.
- [src/components/chat/Tracking.tsx](../src/components/chat/Tracking.tsx) — `TrackingSettingsCard`.
- [src/components/chat/Chat.tsx](../src/components/chat/Chat.tsx) — rail button and view routing.
- [src/components/chat/Modals.tsx](../src/components/chat/Modals.tsx) — channel details "Integrations" tab (webhooks).
- [src/components/chat/store.tsx](../src/components/chat/store.tsx) — `plan`, `company`, `superAdmin`, profile roles.
- [src/lib/supabase.ts](../src/lib/supabase.ts) — `isAdmin`, `Plan`, `Workflow` types.
- [mobile/app/admin.tsx](../mobile/app/admin.tsx) — mobile port of the whole Admin view.
- [mobile/app/(tabs)/you.tsx](<../mobile/app/(tabs)/you.tsx>) — mobile entry point.
- [mobile/app/details/[id].tsx](<../mobile/app/details/[id].tsx>) — mobile channel webhooks.
- [supabase/migrations/20261102040000_phase3_platform.sql](../supabase/migrations/20261102040000_phase3_platform.sql) — workflows, DLP, events, audit log.
- [supabase/migrations/20261102050000_phase4_companies.sql](../supabase/migrations/20261102050000_phase4_companies.sql) — company roles, `set_member_role`, `admin_stats`, `is_admin`.
- [supabase/migrations/20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) — plan gating, per-company scoping, retention, usage.
- [supabase/migrations/20261112020000_webhooks_super_admin.sql](../supabase/migrations/20261112020000_webhooks_super_admin.sql) — webhooks restricted to super admins.

## Limitations and notes

- **`role.changed` audit entries are no longer produced for company role changes.** The `profiles_audit` trigger
  watches `profiles.role`, but `set_member_role` updates `company_members.role` and there is no audit trigger on
  `company_members`. The "role" filter therefore only shows legacy entries.
- **Audit log on mobile.** The web app shows the audit log to company admins on plans with `audit_log` (what RLS
  allows); the mobile port still renders it for super admins only.
- **Workflows are not admin-only in the database.** RLS lets any member of a channel create, edit or delete that
  channel's workflows; the UI just happens to live in the Admin console. The Admin list only shows workflows in
  channels the viewer has joined.
- A workflow keeps posting as its creator (`created_by`) even after that person's role changes. If the creator's
  profile is deleted the workflow is deleted (`on delete cascade`).
- `member_joined` workflows also fire when a channel's creator is added at creation time and when people are added
  to `#general` on joining the company.
- After a downgrade, existing DLP rules and event subscriptions stay visible and deletable (the RLS `using` clause
  only checks admin), but toggling them fails (the `with check` requires the feature), and the triggers ignore them.
- DLP rule order is not defined (no `order by` in `apply_dlp()`), so with several matching rules the first block or
  redact to run depends on table order. A blocked webhook post surfaces as `server_error` (HTTP 500) from
  `/api/webhooks/[token]`, not a specific code.
- The web Admin view does not call `reload()` after a role change, so the selector relies on realtime updates to
  `company_members` to reflect the change.
- Event subscription secrets cannot be rotated; delete and re-add the subscription.
- Retention "Run now" on Pro/Enterprise with an empty field is disabled; on Free the card is locked, so a Free
  company cannot trigger the purge itself (the cron job still applies `purge_days`).
- The mobile retention notice prints the raw RPC result (`${data} messages deleted`) without pluralisation.
