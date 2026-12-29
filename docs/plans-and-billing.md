# Plans and billing

A workspace is on **Free** ($0) or **Pro** ($5 per active member a month, or $50 a year). There is no third plan. The limits are rows in `public.plans` and are enforced in the database (triggers, RLS and RPCs); the apps only explain them. Pro is paid by card through Stripe from Admin > Plan by the workspace owner.

## States

`companies.plan_state`, read through `effective_state()` so a deadline counts the moment it passes, not when a job runs:

| State | Limits | Ends |
|---|---|---|
| `free` | Free | |
| `trial` | Pro | `trial_ends_at`, then `free` |
| `active` | Pro | when the subscription ends, then `downgraded` |
| `grace` | Pro | `grace_ends_at` (7 days after the failed payment), then `downgraded`; a payment returns it to `active` |
| `downgraded` | Free | when Pro is paid for again |

`complimentary` marks Pro given by a super admin without a subscription. `workspace_tick()` (pg_cron, every 5 minutes) stores passed deadlines, emails the owner and takes out people whose paid period ended.

## Limits

| | Free | Pro |
|---|---|---|
| Members | 10, owner included | unlimited |
| Workspaces an account can own | 1 | unlimited |
| Guests | none | 5 free, then a paid seat each |
| Channels (public and private, not archived) | 5 | unlimited |
| History and search | 90 days, older messages hidden | unlimited |
| Edit and delete own messages | 15 minutes | any time |
| Storage / largest file | 5 GB / 10 MB | 100 GB per paid seat, pooled / 1 GB |
| Group calls | 3 people, 30 minutes, no screen sharing | 10 people at launch, no time limit (100 when the media server lands) |
| Webhooks / workflows | 2 / 2 | unlimited |
| Roles, permissions, required SSO and 2FA, retention, export, audit log, provisioning, branding, scheduled messages, reminders, meetings, custom emoji, file versions, recording, AI, DLP, Events API, employee tracker | no | yes |

Calls launch at 10 people, and that is the number we sell. `public.plans` already holds 100 for Pro, but `call_capacity()` caps every call at 10. When a paying customer or call demand justifies a media server, raise it together with `CALL_CAPACITY` in [plans.ts](../src/lib/plans.ts); full enforcement of the call limits comes with it.

Nothing is deleted when a workspace goes back to the Free limits: old messages are hidden, files are read-only above 5 GB, members beyond the first 10 can read but not post, and the owner can still export.

A refused action raises `P0001` with the hint `upgrade:<limit>` (`plan_limit()`). The apps read the hint, never the text.

## Trial

`start_trial()`: owner only, once per workspace (`trial_started_at` is never cleared), 14 days, no card. The owner is emailed 3 days before the end and at the end.

## Upgrade prompts

[Upgrade.tsx](../src/components/chat/Upgrade.tsx) holds the text for each cap. `promptUpgrade(cap)` opens the dialog for something a person just tried (accepting the 11th member, a full call, full storage); `UpgradeNote` shows the same text in place (invite dialog, new channel, the start of visible history, a search older than 90 days). `PlanBanner` tells the owner about a failed payment, the last 3 days of a trial, or a downgrade. The iPhone app shows no prices or upgrade wording (`showsPlans`).

## Billing

One subscription per workspace, one price per member, quantity = paid seats (`billing_seats()`: active members plus guests beyond 5).

- **Someone joins**: Stripe prorates and the amount goes on the next invoice, never charged right away.
- **Someone is removed or deactivated**: they keep access until the paid period ends (`leaves_at`), unless an admin ends it at once. The seat isn't billed at the renewal. No credits or refunds.
- **Monthly/yearly** switches at the next renewal (`/api/billing/interval`).

| Route | Role |
|---|---|
| `POST /api/billing/checkout`, `/portal`, `/interval` | Owner only. Checkout refuses a second subscription and a Stripe price that differs from `plans.ts` |
| `POST /api/billing/webhook` | Verifies the signature, handles each event once (`stripe_event_begin`), re-reads the subscription from Stripe and stores it with `billing_apply()`, so late or out-of-order events are safe |
| `POST /api/billing/seats` | Called by the database when members change, and daily (`PUSH_SECRET`). Brings Stripe's quantity in line |

### Setup, once per Stripe account (sandbox and live)

1. Run all migrations, in order, **before** deploying the apps.
2. Set `STRIPE_SECRET_KEY`, then run `node --env-file=.env.local scripts/stripe-setup.mjs https://app.workchime.app` (add `--live` for a live key). It creates or updates the product, prices, portal settings and webhook, and prints `STRIPE_WEBHOOK_SECRET`.
3. On the host set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY` and `PUSH_SECRET`.
4. In Stripe, Billing > Revenue recovery: retry for at least 2 weeks, then cancel the subscription.
5. In Supabase: Storage > Settings, an upload limit of at least 1 GB; enable `pg_cron` and `pg_net`; Authentication > MFA, enable TOTP.

Checking a sandbox: `node --env-file=.env.local scripts/stripe-check.mjs` plays the renewals on a Stripe test clock with the app's own seat code (joining, leaving, a failed payment, switching between monthly and yearly) and says what doesn't match this page. It refuses live keys and uses no database.

Testing on localhost: use a sandbox key (outside production the app refuses a live one), set `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`, and keep `node --env-file=.env.local scripts/stripe-forward.mjs` running, since Stripe cannot reach localhost. Don't use the production database with sandbox customers.

## Support

Free: help center and email, 2 business days. Pro: email and WhatsApp, first reply within 4 business hours. No live chat, and instant replies are not promised anywhere. Pro workspaces get a WhatsApp button under Contact support; the number is in `src/lib/brand.ts` and `mobile/app/support.tsx`.

The [status page](../status/README.md) runs on Cloudflare, apart from the app. The 99.9% uptime target is not advertised until that page is live and measuring.

## Migrations

- [20261231000000_plan_states.sql](../supabase/migrations/20261231000000_plan_states.sql): states, limits and their enforcement
- [20261231010000_billing_lifecycle.sql](../supabase/migrations/20261231010000_billing_lifecycle.sql): events, seats, grace, leaving at the period end
- [20261231020000_pro_admin.sql](../supabase/migrations/20261231020000_pro_admin.sql): roles, sign-in rules, retention, export, branding, scheduled messages, custom emoji
- [20261231030000_pro_trial.sql](../supabase/migrations/20261231030000_pro_trial.sql): the trial

## Known limits

- Calls connect people directly, so time and size limits are applied by the server when joining and by the apps during the call; a modified app already in a call can't be cut off.
- Google and Microsoft sign-in at launch. SAML follows when a customer needs it: Supabase makes a new account for a SAML sign-in even when the email already has one, so existing members have to be migrated.
- Per-workspace SCIM is not built. SCIM uses one token for the whole installation.
- Exports leave out direct messages the exporter isn't in, and their file links work for 7 days.
