# Email

Workchime sends two families of email. **Auth emails** (the sign-up and sign-in codes) are sent by Supabase Auth using the HTML templates in `supabase/templates/`. **App emails** (contact form, reviews, upgrade requests, invites, task assignments, activity digests, announcement campaigns) are sent by the Next.js server through [Resend](https://resend.com) using one mailer module and one branded HTML layout. There is no inbound email handling.

## What users can do

Users never configure email; they receive it:

| Email | Recipient | Trigger | Sender code |
| --- | --- | --- | --- |
| Your sign-up code | New user | Create an account (Supabase Auth, "Confirm signup") | [confirmation.html](../supabase/templates/confirmation.html) |
| Your sign-in code | User | Sign in (Supabase Auth, "Magic Link") | [magic_link.html](../supabase/templates/magic_link.html) |
| Company invite | Invitee | Admin sends email invites | [/api/invites/email](../src/app/api/invites/email/route.ts) |
| Task assigned | Assignee | Task assigned to someone else | `email_to()` -> [/api/email/send](../src/app/api/email/send/route.ts) |
| Task due, overdue, blocked or status changed | Whoever the rule names | A task automation rule with *Also email* | `email_to()` -> `/api/email/send` (`task_notice`) |
| Weekly / monthly project report | People who manage a project | `run_task_automation()` cron, when turned on | `email_to()` -> `/api/email/send` (`project_report`) |
| Activity tracker daily summary | Company owners/admins who opted in | `tracking_daily()` cron | `email_to()` -> `/api/email/send` |
| Contact / sales / upgrade request | `CONTACT_EMAIL` (team inbox) | Public contact form, Admin > Plan upgrade request | [/api/contact](../src/app/api/contact/route.ts) |
| New review | `CONTACT_EMAIL` | Review posted on the public site | [/api/reviews](../src/app/api/reviews/route.ts) |
| Campaign (e.g. Christmas 2026) | Every company owner | Super admin > Email | [/api/announce](../src/app/api/announce/route.ts) |

Related feature docs: [Authentication](authentication.md), [Companies and members](companies-and-members.md), [Projects and tasks](projects-and-tasks.md), [Employee tracking](employee-tracking.md), [Public website](public-website.md), [Integrations](integrations.md#announcement-emails).

## How it works

### Mailer ([mailer.ts](../src/lib/mailer.ts))

Server-only module. Every app email goes through it.

| Export | Behaviour |
| --- | --- |
| `EMAIL_FROM` | `process.env.EMAIL_FROM` or `"Workchime <info@workchime.app>"` |
| `mailConfigured()` | `true` when `RESEND_API_KEY` is set |
| `sendMail(mail)` | One `POST https://api.resend.com/emails`. Returns `true` if accepted. Never throws; logs errors. |
| `sendBatch(mails)` | Resend batch API, 100 emails per request with `x-batch-validation: permissive`, 600 ms between batches. If a whole batch request fails it falls back to one request per email, 550 ms apart (under Resend's 2/s limit). Returns `{sent, errors}`. |

`Mail` is `{to, subject, text, html?, replyTo?}`; each email has exactly one recipient.

### Layout ([email-layout.ts](../src/lib/email-layout.ts))

`renderEmail(content)` produces a table-based, inline-styled HTML email in the design of the mockups in [docs/html](html/): logo and eyebrow in the header, then the title, a details box with an icon, and the button, on a white card with a blue top edge. The logo loads from `${SITE_ORIGIN}/logo.png` and the icons from `${SITE_ORIGIN}/email/<icon>.png` ([public/email](../public/email/)), since Gmail drops inline SVG. The Supabase auth templates use the same design. `renderText(content)` produces the plain-text alternative. `EmailContent` fields:

| Field | Purpose |
| --- | --- |
| `icon` | Icon beside the details; a bell when not set |
| `eyebrow` | Short label opposite the logo |
| `title` | Heading (also the HTML `<title>`) |
| `intro` | Paragraph that opens the details box under the title |
| `rows` | Label/value table; empty values are dropped |
| `quote` | Quoted user text (message, review, task description) |
| `extraHtml` | Caller-escaped HTML placed above the rows |
| `button` | Primary call to action |
| `secondary` | Lighter second call to action in its own box |
| `footer` | Small print |

`esc()` HTML-escapes strings. `SITE_ORIGIN` comes from `NEXT_PUBLIC_SITE_URL` (default `https://workchime.app`); `ADMIN_ORIGIN` from `NEXT_PUBLIC_ADMIN_URL`, then `NEXT_PUBLIC_APP_URL`, then `${SITE_ORIGIN}/app`. Product name comes from `APP_NAME` in [brand.ts](../src/lib/brand.ts).

### Database-triggered email

Postgres cannot reach Resend directly, so it calls the app:

```mermaid
sequenceDiagram
  participant DB as Postgres trigger / cron
  participant API as /api/email/send
  participant R as Resend
  DB->>DB: email_to(user, template, data)
  DB->>API: net.http_post {to, template, data+app_url}, X-Push-Secret
  API->>API: check secret, render template
  API->>R: sendMail
```

`email_to(p_user, p_template, p_data)` ([20261104030000_task_notifications.sql](../supabase/migrations/20261104030000_task_notifications.sql)) looks up the user's address in `auth.users`, reads the `push_config` row (shared with Web Push, see [Notifications](notifications.md)) for the app URL and secret, and posts with pg_net. It does nothing if pg_net or `push_config` is missing. It is not executable by clients. Callers: the task assignment trigger (same migration) and `tracking_daily()` in [20261217000000_employee_tracking.sql](../supabase/migrations/20261217000000_employee_tracking.sql).

### Auth email templates

[confirmation.html](../supabase/templates/confirmation.html) and [recovery.html](../supabase/templates/recovery.html) link to `{{ .SiteURL }}/?token_hash={{ .TokenHash }}&type=email|recovery`; the app exchanges the hash (see [Authentication](authentication.md)). They contain a button only, with no copy-and-paste fallback link. [supabase/config.toml](../supabase/config.toml) wires them up for local Supabase only; for the hosted project they must be pasted into the dashboard.

## API routes

### `POST /api/email/send`

Internal; called only by the database.

| | |
| --- | --- |
| Auth | Header `X-Push-Secret` equal to `PUSH_SECRET`, else `403 {"error":"forbidden"}` |
| Body | `{"to": "a@b.co", "template": "task_assigned" \| "task_notice" \| "project_report" \| "tracking_digest", "data": {...}}` |
| `task_assigned` data | `actor, assignee, key, title, description, project, company, type, priority, status, due_date, path, app_url` |
| `tracking_digest` data | `company, members[{name, shots, active_minutes, idle_minutes}] (max 200 rendered), path, app_url` |
| Responses | `200 {"sent":1}`, `400 invalid_recipient / unknown_template`, `502 send_failed`, `503 email_not_configured` |

The other routes that send mail are documented with their features: `/api/contact` and `/api/reviews` in [Public website](public-website.md), `/api/invites/email` in [Companies and members](companies-and-members.md), `/api/announce` in [Integrations](integrations.md#announcement-emails).

## Configuration

| Variable | Default | Used for |
| --- | --- | --- |
| `RESEND_API_KEY` | none | All app emails |
| `EMAIL_FROM` | `Workchime <info@workchime.app>` | Sender; the domain must be verified in Resend |
| `CONTACT_EMAIL` | hard-coded fallback address in [contact/route.ts](../src/app/api/contact/route.ts) | Recipient of contact, upgrade and review emails |
| `PUSH_SECRET` | none | Authenticates `/api/email/send` (same value as in `push_config`) |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_ADMIN_URL` | see above | Links and logo in emails |

Setup steps (from [.env.example](../.env.example)):

1. In Resend, add and verify the sending domain, then create an API key.
2. Set `RESEND_API_KEY` (and optionally `EMAIL_FROM`, `CONTACT_EMAIL`).
3. For Supabase Auth email, set custom SMTP in the Supabase dashboard: host `smtp.resend.com`, port 465, user `resend`, password = Resend API key. Paste the two templates under Authentication > Emails.
4. For task and digest emails, enable pg_net and insert the `push_config` row (URL + `PUSH_SECRET`).

### Behaviour without `RESEND_API_KEY`

| Sender | Result |
| --- | --- |
| `sendMail` | Logs a warning, returns `false` |
| `/api/contact` | Request is still saved to `contact_requests` (visible in Super admin > Requests); returns `{ok:true, emailed:false}`. Fails with 503 only if both saving and emailing fail. |
| `/api/reviews` | Review is saved; the notification email is skipped silently |
| `/api/invites/email` | `503 "Email isn't set up on this server"` (invite links still work) |
| `/api/email/send` | `503 email_not_configured`; the database does not retry |
| `/api/announce` | `503 "RESEND_API_KEY is not set on the server"` |

## Code map

- [src/lib/mailer.ts](../src/lib/mailer.ts) — Resend client (`sendMail`, `sendBatch`)
- [src/lib/email-layout.ts](../src/lib/email-layout.ts) — branded HTML and text rendering
- [src/lib/brand.ts](../src/lib/brand.ts) — `APP_NAME`
- [src/app/api/email/send/route.ts](../src/app/api/email/send/route.ts) — database-triggered templates
- [src/app/api/contact/route.ts](../src/app/api/contact/route.ts), [src/app/api/reviews/route.ts](../src/app/api/reviews/route.ts), [src/app/api/invites/email/route.ts](../src/app/api/invites/email/route.ts), [src/app/api/announce/route.ts](../src/app/api/announce/route.ts) — other senders
- [src/lib/campaigns.ts](../src/lib/campaigns.ts) — campaign content
- [supabase/templates/](../supabase/templates/) — Supabase Auth templates

## Limitations and notes

- No unsubscribe links or preference centre; the digest footer points to Admin > Tracking.
- No delivery tracking, bounces handling or retry queue; failures are only logged on the server.
- `CONTACT_EMAIL` falls back to a hard-coded personal address if unset; set it explicitly in production.
- Auth templates must be kept in sync by hand between the repo and the Supabase dashboard.
