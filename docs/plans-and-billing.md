# Plans and billing

Every company is on one of three plans: Free, Pro or Enterprise. The plan sets limits on members, storage, file size, message history, call size and integrations, and switches some features on or off. The limits are rows in `public.plans` and are enforced in the database with triggers, RLS and RPCs, plus a few client-side checks. Pro is paid by card through Stripe from Admin > Plan. Enterprise, and upgrade requests from the mobile app, are switched by a super admin by hand.

## What users can do

### Plan limits (as seeded in the database)

| Limit / feature | Free | Pro | Enterprise |
|---|---|---|---|
| `price_cents` (per user per month) | 0 | 500 ($5) | null (custom) |
| `max_members` (active members, guests included) | 10 | 250 | unlimited |
| `storage_bytes` (per company) | 1 GB | 25 GB | unlimited |
| `max_file_bytes` | 10 MB | 250 MB | 250 MB |
| `history_days` (older messages hidden) | 90 | unlimited | unlimited |
| `purge_days` (older messages deleted) | 365 | none | none |
| `max_call_participants` | 2 (1:1) | 10 | 10 |
| `max_webhooks` / `max_workflows` | 2 / 2 | unlimited | unlimited |
| `guests`, `ai_summaries`, `events_api`, `dlp`, `audit_log`, `custom_retention` | no | yes | yes |
| `employee_tracking` | no | yes | yes |

The public pricing page (`src/lib/plans.ts`) shows the same numbers. It lists Pro at `$5` per user per month or `$50` per user per year (`YEARLY_SAVING` works out to 17%). It also lists Enterprise extras such as SCIM and dedicated support, which are not plan columns.

Pro has a fair-use limit of 1,000 video minutes per user per month, pooled across the company (`PRO_VIDEO_MINUTES` in `src/lib/plans.ts`, shown on the pricing page and in the terms). It is a written term only: the app does not measure or enforce it.

### Admin > Plan (`PlanCard`)

Owners and admins see:
- The plan name and price ("$0 forever", "$X / user / month" or "custom pricing"). If `upgrade_requested_at` is set, they also see "Upgrade requested <date>".
- Usage meters for members, file storage, webhooks and workflows, from `company_usage()`. A meter turns amber at 70% and red at 90%. Meters refresh when the `tm-usage-changed` window event fires (`usageChanged()`).
- History, call size, largest file ("unlimited" when the plan has no limit), and a checklist of which features are on ("AI summaries and writing help" is the one `ai_summaries` flag).
- **Upgrade to Pro** on Free, or **Set up payment** on Pro without a subscription: choose monthly or yearly, see the total, and continue to Stripe Checkout. **Manage billing** opens the Stripe portal (card, invoices, monthly/yearly, cancel).
- **Talk to us about Enterprise** on Pro opens an optional note field (max 2000 characters) and posts `{ kind: "upgrade", plan, message }` to `/api/contact`. The mobile app still uses this for Pro too. "Compare plans" opens `/pricing`.
- The `Locked` component shows a dashed "PRO" card in place of admin tools the plan does not include; see [Admin console](admin-console.md).

### What hitting a limit looks like

| Situation | Message (raised by) |
|---|---|
| Adding an active member over the cap | "The <Plan> plan allows up to N members. Upgrade to add more people." (`enforce_member_limit`) |
| Inviting or adding a guest on Free | "Guests are available on the Pro plan" (`enforce_guest_invites`, `enforce_member_limit`) |
| Uploading a file bigger than `max_file_bytes` | "<file> is X. Files on the <Plan> plan can be up to Y." (client, [Composer.tsx](../src/components/chat/Composer.tsx)) |
| Company storage full | Upload refused by storage RLS (`can_upload`); the client says the company has used all of its file storage |
| Joining a full call | "This call is full. The <Plan> plan allows up to N people in a call…" (client, [store.tsx](../src/components/chat/store.tsx)) |
| Third webhook or workflow on Free | "The Free plan allows up to 2 webhooks/workflows. Upgrade to add more." (`enforce_integration_limit`) |
| Setting retention without `custom_retention` | "Custom message retention is available on the Pro plan" (`guard_company_plan`) |
| AI summary or rewrite without `ai_summaries` | Not offered by the web app (the buttons say it is part of Pro); refused by the API route through `channel_feature_access` (402) |

## How it works

```mermaid
sequenceDiagram
  participant A as Admin (PlanCard)
  participant C as POST /api/contact
  participant DB as Postgres
  participant S as Super admin
  A->>C: kind=upgrade, plan, message (Bearer JWT)
  C->>DB: rpc request_upgrade(p_plan, p_message)
  DB->>DB: companies.upgrade_requested_at = now(); insert contact_requests
  C-->>A: ok (and emails the request)
  S->>DB: rpc set_company_plan(company, plan)
  DB->>DB: plan, plan_changed_at = now(), upgrade_requested_at = null
```

- The client gets the current plan from the chat store (`plan` in [store.tsx](../src/components/chat/store.tsx)). It looks the plan up in `plans` by `company.plan`.
- **Plan columns are guarded.** The `companies_plan_guard` trigger rejects user edits to `plan`, `plan_changed_at` or `upgrade_requested_at` unless the edit comes through an RPC that sets `app.company_rpc`. Only `set_company_plan` (super admins) and `request_upgrade` (admins) do that.
- **History**: the restrictive RLS policy "plan history" on `messages` hides rows older than `history_days` (`in_history`). Hidden messages come back if the company upgrades.
- **Retention**: `apply_retention()` deletes unpinned messages older than `least(retention_days if custom_retention, purge_days)`. The pg_cron job `tm-retention` runs it daily at 03:17 for every company (scheduled in [phase2_collaboration](../supabase/migrations/20261102020000_phase2_collaboration.sql)). Admins can also call it for their own company.
- **Storage**: `storage_used(cid)` adds up the sizes of `attachments` objects under the company's channel folders. The bucket's `file_size_limit` is 250 MB, the largest plan's limit. Lower per-plan limits are checked in the client and by the `attachments_size_limit` trigger on `storage.objects`.
- **Feature flags**: `has_feature(cid, f)` reads a boolean column from the company's plan. `channel_has_feature(channel, f)` also checks `can_read`. The AI routes use it ([AI features](ai-features.md)). DLP, the Events API and the audit log are scoped to a company and depend on the plan (`apply_dlp`, `emit_event`, `audit` in the plans migration).
- When the plans migration ran, every existing company was moved to `pro`.

## Stripe

- `POST /api/billing/checkout` and `/portal` (owners and admins, checked by `billing_context()`) return the URL of a Stripe page. Checkout refuses a second subscription, and refuses to run if the Stripe price differs from `plans.ts`.
- `POST /api/billing/webhook` handles `customer.subscription.created/updated/deleted`. It re-reads the subscription and calls `billing_apply()`, which stores it in `company_billing`. Active, trialing and past due mean Pro. Cancelled or unpaid moves the company back to Free, but only if that subscription was the one paying.
- `POST /api/billing/seats` runs daily (`billing_daily()`, pg_cron 05:30 UTC, `PUSH_SECRET`). Seats are active members, guests included. It updates changed seat counts with proration and cancels subscriptions of deleted workspaces.
- Pro without a `company_billing` subscription (gifts, or from before billing) is never downgraded automatically.
- Moving a paying company to Enterprise in Super admin does not stop its Pro subscription: cancel it in Stripe.

Setup, once per Stripe account (sandbox and live):
1. Run the migrations `20261229000000_pro_price_5.sql` and `20261229010000_stripe_billing.sql`.
2. Set `STRIPE_SECRET_KEY`, then run `node --env-file=.env.local scripts/stripe-setup.mjs https://app.workchime.app` (add `--live` for a live key). It creates the product, prices, portal settings and webhook, and prints `STRIPE_WEBHOOK_SECRET`.
3. On the host set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY` and `PUSH_SECRET`.
4. In Stripe, Billing > Revenue recovery: after failed retries, cancel the subscription.

Testing on localhost: use a sandbox key, set `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`, and keep `node --env-file=.env.local scripts/stripe-forward.mjs` running, since Stripe cannot reach localhost. If the database is shared with production, delete the test rows from `company_billing` before going live: sandbox customers do not exist in the live account.

## Data model

| Object | Notes | Defined in |
|---|---|---|
| `plans` | Columns from the table above, plus `name`, `sort`. RLS: readable by `anon` and `authenticated` | [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql); `employee_tracking` added in [20261217000000_employee_tracking.sql](../supabase/migrations/20261217000000_employee_tracking.sql); Pro price per user in [20261216000000_pro_per_user.sql](../supabase/migrations/20261216000000_pro_per_user.sql), raised to $5 in [20261229000000_pro_price_5.sql](../supabase/migrations/20261229000000_pro_price_5.sql) |
| `companies.plan` (default `free`), `plan_changed_at`, `upgrade_requested_at`, `retention_days` (≥ 1) | `workspace_settings` was dropped; its retention value moved to each company | plans |
| `contact_requests` | Written by `/api/contact` and `request_upgrade`. Super admins read and update it. Limited to 5 per email per hour (`throttle_contact`) | plans |

| Function / trigger | Role |
|---|---|
| `company_plan(cid)`, `has_feature(cid, f)`, `channel_has_feature(channel, f)` | Plan lookups |
| `guard_company_plan` (trigger `companies_plan_guard`) | Protects plan columns; gates retention |
| `set_company_plan(company, plan)` | Super admins only |
| `request_upgrade(plan, message)` | Admins; `plan` must be `pro` or `enterprise`; returns name, email, company, handle, plan and member count |
| `enforce_member_limit` (trigger `company_members_plan`) | Member cap and guest gate on insert, or on update of status/role |
| `enforce_guest_invites` (trigger `company_invites_plan`) | No guest invites without `guests` |
| `storage_used`, `can_upload`, storage policy "members upload" | Storage quota |
| `in_history`, policy "plan history" | History window |
| `apply_retention()` | Purge job |
| `enforce_integration_limit` (triggers `workflows_plan`, `webhooks_plan`) | Webhook/workflow caps |
| `company_usage()` | Admin usage meters |
| `platform_companies()` | Super admin company list with plan details ([Super admin](super-admin.md)) |

## API routes

`POST /api/contact` (owned by the public site and contact feature; see [Public website](public-website.md)). With a Bearer token and `kind: "upgrade"`, it calls `request_upgrade` and then emails the request.

## Configuration

- To change a limit, update `public.plans`, and change [src/lib/plans.ts](../src/lib/plans.ts) to match. The two are kept in sync by hand.
- Dashboard > Storage > Settings: the project-wide upload limit must be at least 250 MB (see the comment in the plans migration).
- pg_cron must be enabled for the daily retention job.

## Platform differences

- **Web/desktop**: `PlanCard` in Admin; client-side file-size and call-size checks.
- **Mobile**: [mobile/app/admin.tsx](../mobile/app/admin.tsx) and [Composer.tsx](../mobile/components/Composer.tsx) read the plan's `max_file_bytes`. [calls-impl.tsx](../mobile/lib/calls-impl.tsx) reads `max_call_participants`.

## Code map

- [src/lib/plans.ts](../src/lib/plans.ts): pricing page tiers, comparison table, FAQs, `PRO_PRICE`, `PRO_PRICE_YEARLY`, `PRO_VIDEO_MINUTES`
- [src/components/chat/Plan.tsx](../src/components/chat/Plan.tsx): `PlanCard`, `Meter`, `Locked`, `usageChanged`
- [src/components/chat/store.tsx](../src/components/chat/store.tsx): `plan` in context, call cap
- [src/components/chat/Composer.tsx](../src/components/chat/Composer.tsx): per-file and storage checks
- [src/app/api/contact/route.ts](../src/app/api/contact/route.ts): upgrade requests
- Migrations: [plans](../supabase/migrations/20261104010000_plans.sql), [pro_per_user](../supabase/migrations/20261216000000_pro_per_user.sql), [pro_price_5](../supabase/migrations/20261229000000_pro_price_5.sql), [employee_tracking](../supabase/migrations/20261217000000_employee_tracking.sql)

## Limitations and notes

- The plans migration's header comment still describes Pro as "$100/month per company". Since `pro_per_user`, `price_cents` is per user per month; `pro_price_5` sets it to 500 ($5).
- Per-plan call size is checked only in the client. The storage bucket allows 250 MB for every company; the per-plan file size comes from a trigger, which runs after the bytes are uploaded.
- The storage quota is soft: the last upload may push the company over it.
- The pricing FAQ in `plans.ts` says one person can belong to several companies. Since [one_company_per_user](../supabase/migrations/20261112010000_one_company_per_user.sql) that is not true; see [Companies and members](companies-and-members.md).
