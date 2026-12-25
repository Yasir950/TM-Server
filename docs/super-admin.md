# Super admin console

The super admin console is the platform operator's view of every company and user on Workchime. Super admins can see
platform statistics, change a company's plan, open any company as its owner (including private channels and DMs), delete
companies and accounts, grant or revoke super admin access, handle contact and upgrade requests, moderate public reviews
and send one-off email campaigns to company owners. It runs in the web app (and therefore the desktop app, which loads
the web app), usually on its own admin origin, and a smaller port exists in the mobile app.

## What users can do

Only accounts listed in `public.super_admins` see any of this. Everyone else gets a "Super-admin access is required for
this domain" message on the admin origin, and the platform RPCs return nothing or raise `super admins only`.

### Where the console appears

| Context | What is shown |
| --- | --- |
| Admin origin (`NEXT_PUBLIC_ADMIN_URL`) | The standalone console: its own frame with a header ("Super admin" badge) and a left sidebar of sections. It stays there until the super admin clicks **Open** on a company, which switches to that company's normal workspace for the rest of the page session. |
| Any origin, super admin with no current company | The same standalone console, instead of the onboarding screen. |
| Inside a company workspace | A **Super admin** entry in the sidebar opens the console as a normal view: platform stat cards and chart at the top, then tabs for the sections. The Overview's plan breakdown and "most active companies" panels are only shown in the standalone layout. |
| Mobile app | **You > Super admin** opens a screen with stats, the 30-day chart and four tabs: Companies, Users, Requests, Reports. |

### Sections

| Section | Contents and actions |
| --- | --- |
| Overview | Greeting, new companies and users in the last 30 days, a badge counting companies with a pending upgrade request. Stat cards: registered companies (+30 days), users (+30 days), messages in 7 days (and all time), active users in 7 days (and channel count). Bar chart of new companies per day for the last 30 days (hover shows the day's count). Plan breakdown (Free / Pro / Enterprise counts and percentages). Top 5 companies by messages in the last 7 days. |
| Companies | Searchable list (name, handle, owner name or email, plan). Each row shows logo, name, handle, owner and owner email, created date, "Viewing" if it is the current company, "Upgrade requested" if flagged, and metrics: active members, channels, messages in 7 days (tooltip shows all-time), last message date, file storage used. Actions: plan dropdown (Free, Pro, Enterprise, with a confirm), **Open** (switch into the company), delete (must type the handle). Expanding a row lists every conversation in the company, channels first then DMs (with the people in each), with member count, message count and last activity; **View** opens that company directly in that conversation. |
| Users | Searchable list (name, username, email, company names). Each row shows avatar (amber ring for super admins), names, email, joined date, last sign-in, and a chip per company membership with role (deactivated memberships are red and struck through). Clicking a chip switches to that company. The "x" on a chip removes the user from that company (not shown for owners or for yourself). Per-user buttons (not shown on your own row): **Make super admin** / **Remove super admin**, and delete account (must type the user's email). |
| Requests | Up to the 200 newest rows of `contact_requests`: the public contact form and in-app upgrade requests. Labelled Enterprise (`sales`), Upgrade (`upgrade`) or Question (`general`), with name, mailto link, company, team size, date and message. **Mark handled** / **Reopen** toggles `handled_at`. Handled ones are hidden unless "Show handled" is checked. |
| Reports | Messages and people reported in every company, open ones first shown; closed ones behind a checkbox. **Delete message** removes it for everyone and closes the report; **Close report** only closes it. See [Reporting and blocking](channels-and-dms.md#reporting-and-blocking). |
| Reviews | Up to 300 newest public reviews, filtered by "On the site", "Hidden" or "All". Each shows name, star rating, company, company size, country and text. **Hide** / **Show on site** toggles `approved_at`; delete removes it after a confirm. Both then call `PUT /api/reviews` so the public pages drop their cached list. |
| Email | One hard-coded campaign (`christmas-2026`, "Christmas 2026: 3 months of Pro, free"). Shows an iframe preview, **Send test to me** (only to the signed-in super admin) and **Send to company owners** (with a confirm warning that it moves every Free company to Pro and that sending twice emails everyone twice). |

Elsewhere in the app, super admin status also unlocks:

- The **Integrations** tab (incoming webhooks) in a channel's details. Since
  [20261112020000_webhooks_super_admin.sql](../supabase/migrations/20261112020000_webhooks_super_admin.sql), only super
  admins who are members of the channel can see, add or remove webhooks. See [Integrations](integrations.md).
- The **Audit log** in Admin, shown only to super admins (and only when the company's plan includes it). See
  [Admin console](admin-console.md).
- A **Find** tab in the "Create or join a company" dialog (Onboarding, and the workspace picker), to search a company by handle and send a join request.

### Acting as owner

Super admins are treated as the owner of every company (`company_role()` returns `'owner'` for them). After **Open**,
every owner/admin check passes, so they can use Admin, change settings, remove members and so on. In the company they are
currently viewing they can also read private channels and DMs and see the profiles of its members, even without being a
member. The web and mobile stores load every channel of the current company for a super admin so any of them can be
opened, while the sidebar still lists only the channels they belong to.

### How someone becomes a super admin

There is no sign-up path. The first super admin is granted by hand in the Supabase SQL editor (as in the migration
header):

```sql
insert into public.super_admins (user_id) select id from auth.users where email = 'you@example.com';
```

After that, super admins grant and revoke each other from **Users** (`set_super_admin`). A super admin cannot remove their
own access.

## How it works

### Admin-origin routing

The deployment serves three origins configured by env vars and parsed in [domains.ts](../src/lib/domains.ts):
`site` (`NEXT_PUBLIC_SITE_URL`), `app` (`NEXT_PUBLIC_APP_URL`) and `admin` (`NEXT_PUBLIC_ADMIN_URL`). Each value must be
a bare `http(s)` origin; `getOrigin()` throws otherwise. `getDomainSection(host)` maps the request host to a section, or
`null` when none is configured (local development).

[proxy.ts](../src/proxy.ts) (Next.js 16 middleware, matching everything except `_next/static`, `_next/image` and
`favicon.ico`) does the following for the admin origin, which it treats the same as the app origin:

1. `/app` or `/app/` redirects to the root of the same origin.
2. Public pages (`/features`, `/pricing`, `/contact`, `/download`, `/privacy`, `/delete-account`, `/reviews`) redirect to
   the site origin.
3. `/` is rewritten internally to `/app`, the client page that hosts the whole app.

On an unconfigured host the proxy does nothing and the app lives at `/app`.

The role check happens client-side in [src/app/app/page.tsx](../src/app/app/page.tsx). Once there is a session it calls
`rpc("is_super_admin")`:

- A super admin on the app origin is moved (`location.replace`, keeping query and hash) to the admin origin.
- A non-super admin on the admin origin is moved to the app origin.
- If the destination origin is not configured, an error is shown ("This account belongs on another Workchime domain, but
  that domain is not configured.").
- If the RPC fails or returns a non-boolean, an error is shown instead of the app.

Sessions survive the hop because the auth cookie is set on `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` (see
[Authentication](authentication.md)).

Then [Chat.tsx](../src/components/chat/Chat.tsx) decides what to render:

```
isAdminHost && !superAdmin                      -> "Super-admin access is required for this domain."
superAdmin && (!company || (isAdminHost && !adminWorkspace)) -> <SuperAdminView standalone />
otherwise                                       -> normal workspace; view "platform" renders <SuperAdminView /> (tabbed)
```

`adminWorkspace` is local React state, set by the console's `onOpenWorkspace` callback when a company is opened on the
admin host. It is not persisted, so a reload on the admin origin goes back to the standalone console.

### Client

[SuperAdmin.tsx](../src/components/chat/SuperAdmin.tsx) exports `SuperAdminView({ standalone, onOpenWorkspace })` and
contains one component per section: `Overview`, `Companies`, `Users`, `Requests`, `Reviews`, `EmailCampaigns`. All data
comes straight from Supabase with the user's own session:

| Section | Reads | Writes |
| --- | --- | --- |
| Overview | `rpc("platform_stats")`, `rpc("platform_companies")` (standalone only) | none |
| Companies | `rpc("platform_companies")`, `rpc("platform_company_channels", { p_company })` | `rpc("set_company_plan")`, `rpc("platform_delete_company")`, `rpc("switch_company")` via the store's `switchCompany` |
| Users | `rpc("platform_users")` | `rpc("set_super_admin")`, `rpc("remove_member", { p_user, p_company })`, `rpc("platform_delete_user")` |
| Requests | `from("contact_requests").select()` | `update({ handled_at })` |
| Reviews | `from("reviews").select()` | `update({ approved_at })`, `delete()`, then `PUT /api/reviews` |
| Email | `GET /api/announce?campaign=...` (iframe) | `POST /api/announce` |

`superAdmin` in the chat store ([store.tsx](../src/components/chat/store.tsx)) comes from `rpc("is_super_admin")` in
`reload()`. The store also gives a super admin the role `owner` on their own profile entry, so UI checks such as
`isAdmin(me)` pass.

The 30-day chart fills in missing days client-side from `daily_companies`, using UTC dates (`toISOString().slice(0, 10)`).

### Where requests come from

- Public contact form: `/api/contact` inserts a `general` or `sales` row with the anon key. See
  [Public website](public-website.md).
- In-app upgrade request: `/api/contact` with a bearer token and kind `upgrade` calls `request_upgrade(p_plan, p_message)`,
  which sets `companies.upgrade_requested_at` and inserts a `contact_requests` row (`upgrade` for Pro, `sales` for
  Enterprise). See [Plans and billing](plans-and-billing.md).
- `set_company_plan` clears `upgrade_requested_at`, which removes the "Upgrade requested" badge. The matching request in
  Requests still has to be marked handled by hand.

### Email campaigns

Campaigns are defined in code in [campaigns.ts](../src/lib/campaigns.ts) (`CAMPAIGNS`, `findCampaign`, `renderCampaign`).
The web UI hard-codes the single campaign id `christmas-2026`. `POST /api/announce` creates a Supabase client with the
caller's bearer token and:

1. Calls `platform_users`. In `test` mode it finds the caller's row and sends the email to that address only.
2. In `all` mode, calls `platform_companies`. If the campaign has `grantsPro`, it calls `set_company_plan(..., 'pro')`
   for every company on `free`, stopping at the first error.
3. Emails each distinct owner email once (`sendBatch`), with the owner's first name.
4. Returns `{ sent, total, upgraded, errors }` (first 10 errors).

Moving companies back to Free after the promotion is manual, in Companies. See [Email](email.md).

## Data model

| Object | Kind | Defined in | Notes |
| --- | --- | --- | --- |
| `public.super_admins` | table | [20261104000000_super_admin.sql](../supabase/migrations/20261104000000_super_admin.sql) | `user_id` (PK, FK `profiles`, cascade), `granted_by` (FK `profiles`, set null), `created_at`. RLS: a user can select only their own row. No insert/update/delete policies; writes go through `set_super_admin`. |
| `is_super_admin()` | function, `security definer`, stable | same | `exists (select 1 from super_admins where user_id = auth.uid())`. |
| `company_role(cid)` | function | same (redefined) | Returns `'owner'` for super admins for any existing company, else the caller's active membership role. |
| `can_read(cid)` | function | same (redefined) | Adds: super admins can read any channel of their `current_company()`. |
| `shares_company(uid)` | function | same (redefined) | Adds: super admins can see profiles of members of their `current_company()`. |
| `transfer_ownership`, `leave_company` | functions | same (redefined) | Now look at the real `company_members` row, because `company_role()` no longer means "my membership" for super admins. |
| `platform_stats()` | RPC, plpgsql | same | Raises `super admins only`. Returns JSON with `companies`, `companies_30d`, `users`, `users_30d`, `channels` (non-DM), `messages`, `messages_7d`, `active_7d` (distinct non-bot senders in 7 days), `daily_companies` (`[{day, count}]`, last 30 days). |
| `platform_companies()` | RPC, sql | last changed in [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) | Rows filtered by `where is_super_admin()`. Columns: id, name, handle, logo_url, created_at, owner_id, owner_name, owner_email, members (active), channels (non-DM), messages, messages_7d, last_activity, plan, upgrade_requested_at, storage_bytes (`storage_used(c.id)`). Ordered by pending upgrade request first, then newest. |
| `platform_company_channels(p_company)` | RPC, sql | [20261104000000_super_admin.sql](../supabase/migrations/20261104000000_super_admin.sql) | Every channel and DM of a company with member count, message count, last activity and (for DMs) member names. Channels first, then by last activity. |
| `platform_users()` | RPC, sql | same | Every profile joined to `auth.users`: email, last_sign_in_at, `super_admin` flag, and `companies` JSON (`id`, `name`, `role`, `status`). Filtered by `where is_super_admin()`. |
| `platform_delete_company(p_company)` | RPC | same | Raises unless super admin. Deletes the company (cascade) and resets `current_company_id` for profiles left without one. |
| `set_super_admin(p_user, p_on)` | RPC | same | Raises unless super admin; refuses to remove your own access. Inserts with `granted_by = auth.uid()` or deletes. |
| `platform_delete_user(p_user)` | RPC | [20261104040000_remove_users.sql](../supabase/migrations/20261104040000_remove_users.sql) | Raises unless super admin; refuses self; refuses if the user owns any company ("transfer ownership or delete the company first"). Deletes from `auth.users`; profile data cascades. Executable by `authenticated` only. |
| `remove_member(p_user, p_company)` | RPC | same | Owner/admin of the company (super admins qualify). Not self, not the owner. Removes channel and project memberships and the company membership; messages stay. |
| `set_company_plan(p_company, p_plan)` | RPC | [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) | Raises unless super admin; plan must exist in `plans`. Sets `plan`, `plan_changed_at = now()`, clears `upgrade_requested_at`. The `companies_plan_guard` trigger blocks any other client change to these columns. |
| `public.contact_requests` | table | same | `kind` (`sales`/`upgrade`/`general`), name, email, company, team_size, message, company_id, user_id, `handled_at`, created_at. RLS: anyone may insert (with checks); only super admins select and update. Trigger `contact_requests_throttle`: 5 per email per hour. |
| `public.reviews` | table | [20261214000000_reviews.sql](../supabase/migrations/20261214000000_reviews.sql), [20261215000000_reviews_auto_publish.sql](../supabase/migrations/20261215000000_reviews_auto_publish.sql) | Public can read rows with `approved_at` set; super admins read all, update and delete. Since the auto-publish migration the insert trigger stamps `approved_at = now()`, so new reviews are live immediately and "Hide" is the moderation tool. |
| `channel_webhooks` policies | RLS | [20261112020000_webhooks_super_admin.sql](../supabase/migrations/20261112020000_webhooks_super_admin.sql) | Drops the member policies; select/insert/delete require `is_super_admin() and is_member(channel_id)` (insert also `created_by = auth.uid()`). Existing webhooks keep posting because `post_webhook()` is security definer. |

## API routes

| Method and path | Auth | Request | Response |
| --- | --- | --- | --- |
| `GET /api/announce?campaign=<id>` | None (sample data only, name "Alex") | Query `campaign`; unknown ids fall back to the first campaign | `text/html` email preview |
| `POST /api/announce` | `Authorization: Bearer <access token>`; super admin enforced by the RPCs it calls | `{ campaign, mode: "test" \| "all" }` | `test`: `{ sent: 1, to }`. `all`: `{ sent, total, upgraded, errors }`. Errors: 401 no token, 400 bad body, 503 `RESEND_API_KEY is not set on the server`, 403 when `platform_users` errors, 500 on plan change failure, 502 if Resend refuses the test. `maxDuration = 300`. |
| `PUT /api/reviews` | None | none | `{ ok: true }`. Revalidates the reviews cache tag, `/` and `/reviews`. |

Source: [announce/route.ts](../src/app/api/announce/route.ts), [reviews/route.ts](../src/app/api/reviews/route.ts).

## Configuration

| Variable | Used for |
| --- | --- |
| `NEXT_PUBLIC_ADMIN_URL` | Admin origin, e.g. `https://admin.workchime.app`. Without it, super admins use the app origin (or `/app` locally) and the console appears in the sidebar or when they have no company. Also used as `ADMIN_ORIGIN` in email links ([email-layout.ts](../src/lib/email-layout.ts)), falling back to the app URL, then `<site>/app`. |
| `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SITE_URL` | The other two origins, needed for the redirects described above. |
| `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` | Parent domain (e.g. `.workchime.app`) so the session survives the app/admin redirect. |
| `RESEND_API_KEY` | Required by `POST /api/announce`. |

Setup steps:

1. Apply the migrations.
2. Grant the first super admin with the SQL insert shown above.
3. Point the admin hostname at the same Next.js deployment and set `NEXT_PUBLIC_ADMIN_URL`.

## Platform differences

| | Web / desktop | Mobile ([super-admin.tsx](../mobile/app/super-admin.tsx)) |
| --- | --- | --- |
| Entry | Admin origin, or sidebar "Super admin" | You tab > Super admin (route `/super-admin`) |
| Overview | Stat cards, chart, plan breakdown, top companies | Stat cards and chart only |
| Companies | Yes | Yes. Delete asks for the handle inline. **Open** / tapping a conversation switches company, dismisses the stack and pushes `/c/<id>`. |
| Users | Yes | Yes. **Remove** is shown for every membership, including owners and yourself; the RPC rejects those cases. |
| Requests | Yes | Yes |
| Reviews, Email | Yes | Not available |
| Confirms | In-app dialogs | Native `Alert.alert` |

The desktop app has no separate console; it loads the web app (see [Desktop app](desktop-app.md)).

## Code map

- [SuperAdmin.tsx](../src/components/chat/SuperAdmin.tsx): the console, all sections.
- [Chat.tsx](../src/components/chat/Chat.tsx): admin-host gate, standalone vs workspace switch, sidebar "Super admin" entry.
- [src/app/app/page.tsx](../src/app/app/page.tsx): `is_super_admin` check after sign-in and redirect between app and admin origins.
- [proxy.ts](../src/proxy.ts): per-origin redirects and the `/` to `/app` rewrite.
- [domains.ts](../src/lib/domains.ts): origin parsing, `getDomainSection`, `appHref`, cookie domain validation.
- [store.tsx](../src/components/chat/store.tsx): loads `superAdmin`, gives super admins all channels of the current company and the owner role.
- [Company.tsx](../src/components/chat/Company.tsx): "Find" tab for super admins in onboarding.
- [Modals.tsx](../src/components/chat/Modals.tsx): channel Integrations tab for super admins.
- [AdminPlatform.tsx](../src/components/chat/AdminPlatform.tsx): audit log shown to super admins only.
- [announce/route.ts](../src/app/api/announce/route.ts) and [campaigns.ts](../src/lib/campaigns.ts): email campaigns.
- [reviews/route.ts](../src/app/api/reviews/route.ts): review form and cache refresh.
- [mobile/app/super-admin.tsx](../mobile/app/super-admin.tsx), [mobile/lib/store.tsx](../mobile/lib/store.tsx), [mobile/app/(tabs)/you.tsx](../mobile/app/(tabs)/you.tsx): mobile port and entry.
- Migrations: [20261104000000_super_admin.sql](../supabase/migrations/20261104000000_super_admin.sql), [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql), [20261104040000_remove_users.sql](../supabase/migrations/20261104040000_remove_users.sql), [20261112020000_webhooks_super_admin.sql](../supabase/migrations/20261112020000_webhooks_super_admin.sql), [20261214000000_reviews.sql](../supabase/migrations/20261214000000_reviews.sql), [20261215000000_reviews_auto_publish.sql](../supabase/migrations/20261215000000_reviews_auto_publish.sql).

## Limitations and notes

- **Privacy reach.** A super admin who opens a company can read every private channel and DM in it. This is by design
  (`can_read`), and nothing is logged specifically for super admin access.
- **The admin origin is not a security boundary.** Access depends on `is_super_admin()` in the database. The admin-host
  gate in `Chat.tsx` and the redirect in `page.tsx` are UI routing only.
- `platform_users`, `platform_companies` and `platform_company_channels` are SQL functions filtered with
  `where is_super_admin()`. For other users they return an empty set rather than raising. The comment in
  `POST /api/announce` says `platform_users` "raises super admins only", but it does not. For a non-super admin the route
  returns 400 ("Your account has no email address") in test mode, or `{ sent: 0, total: 0, upgraded: 0 }` in `all` mode.
  Nothing is sent or changed, but the 403 path is never reached.
- Email campaigns are code, not data: adding one means editing `CAMPAIGNS` and the hard-coded `CAMPAIGN` id in
  `SuperAdmin.tsx`. Nothing records that a campaign was sent, so sending twice emails everyone twice.
- The Christmas campaign moves every Free company to Pro. Nothing moves them back after 3 months; that is manual.
- Marking a company's plan does not mark its upgrade request handled in Requests (separate tables).
- Requests and Reviews show at most the newest 200 / 300 rows; there is no paging.
- Users and Companies load the whole platform in one RPC call with client-side search, which will get slow as the
  platform grows.
- `platform_delete_user` refuses users who own a company; transfer ownership or delete the company first.
- On the admin origin, "opened a company" (`adminWorkspace`) is in-memory state, so a reload returns to the standalone
  console.
- `reviews.sql` comments still describe reviews as waiting for approval; `reviews_auto_publish.sql` superseded that.
- `/api/reviews` falls back to a hard-coded personal email address when `CONTACT_EMAIL` is unset.
- Mobile lacks the Reviews and Email sections, and shows a "Remove" action on rows where the web hides it.
