# Integrations

Workchime connects to **Google Calendar**, **Google Drive** and **GitHub** (below). It also has four general ways to connect other systems: **incoming webhooks** (external systems post messages, optionally as Block Kit, into a channel), **workflows** (simple in-channel automations), the **outgoing Events API** (signed HTTPS callbacks when things happen) and a **SCIM** endpoint for identity providers. A super-admin-only **announcement** route also sends one-off campaign emails to company owners. Everything except the announcement route runs inside Postgres functions and triggers; the web app only provides the management UI.

## What users can do

| Integration | Who manages it | Where | Plan gating |
| --- | --- | --- | --- |
| Incoming webhooks | Super admins only (who are members of the channel) | Channel details > Integrations tab ([Modals.tsx](../src/components/chat/Modals.tsx)) | `plans.max_webhooks` per company (Free: 2) |
| Workflows | Any channel member (RLS) | Admin console > Workflows ([AdminPlatform.tsx](../src/components/chat/AdminPlatform.tsx)) | `plans.max_workflows` per company (Free: 2) |
| Events API | Company admins | Admin console > Events API ([AdminPlatform.tsx](../src/components/chat/AdminPlatform.tsx)) | `events_api` plan feature |
| SCIM | Server operator (env token) | `/api/scim/v2/Users` | none |
| Announcement emails | Super admins | Super admin > Email | none |

Plan limits are described in [Plans and billing](plans-and-billing.md); the admin screens in [Admin console](admin-console.md) and [Super admin](super-admin.md).

## Incoming webhooks

Each webhook belongs to one channel and has a random 48-hex-character `token` (`encode(gen_random_bytes(24), 'hex')`). The token *is* the credential: the URL `https://<app>/api/webhooks/<token>` can be called without a session. The Integrations tab shows the URL (built with `domainHref("app", ...)`), a copy button and a delete button (with confirmation).

### Request

```
POST /api/webhooks/<token>
Content-Type: application/json

{ "text": "Deploy finished", "username": "CI bot", "blocks": [ ... ] }
```

| Field | Required | Notes |
| --- | --- | --- |
| `text` | yes, unless `blocks` is given | Up to 40,000 characters. With blocks it is the notification/search fallback. Whitespace-only text counts as missing, and so does an empty `blocks` array. |
| `username` | no | Shown as the sender (`messages.bot_name`). Defaults to the webhook's name. |
| `blocks` | no | JSON array of Block Kit blocks, at most 50. |

The route ([route.ts](../src/app/api/webhooks/[token]/route.ts)) calls the `post_webhook(p_token, p_text, p_username, p_blocks)` RPC with the anon key. The RPC (security definer) looks up the token, validates, and inserts a message with `user_id = webhook creator` and `bot_name` set.

### Responses

| Status | Body | Cause |
| --- | --- | --- |
| 200 | `{"ok":true,"id":"<message uuid>"}` | Posted |
| 400 | `{"ok":false,"error":"invalid_json"}` | Body is not JSON |
| 400 | `invalid_payload`, `invalid_text`, `invalid_username`, `invalid_blocks` | JSON of the wrong shape: not an object, `text`/`username` not a string, `blocks` not an array |
| 404 | `{"ok":false,"error":"invalid_token"}` | Unknown token (deleted webhook) |
| 400 | `text_required`, `text_too_long`, `invalid_blocks`, `channel_archived` | Validation in `post_webhook`. `text_required` (blank text and no blocks) is also answered by the route itself, before the token is looked up. |
| 500 | `server_error` | Any other database error |

### Examples

```bash
# Plain text
curl -X POST https://app.example.com/api/webhooks/$TOKEN \
  -H 'Content-Type: application/json' \
  -d '{"text":"Build #42 passed"}'

# Block Kit with a fallback text and a custom sender name
curl -X POST https://app.example.com/api/webhooks/$TOKEN \
  -H 'Content-Type: application/json' \
  -d '{
    "text": "Release 1.4 is out",
    "username": "Release bot",
    "blocks": [
      {"type":"header","text":{"type":"plain_text","text":"Release 1.4"}},
      {"type":"section","text":{"type":"mrkdwn","text":"*3 fixes*, 2 features"},
       "fields":[{"type":"mrkdwn","text":"*Owner*\nAlex"},{"type":"mrkdwn","text":"*Env*\nprod"}]},
      {"type":"divider"},
      {"type":"actions","elements":[{"type":"button","text":{"type":"plain_text","text":"Changelog"},"url":"https://example.com/changelog","style":"primary"}]}
    ]
  }'
```

### Supported Block Kit blocks

[BlockKit.tsx](../src/components/chat/BlockKit.tsx) renders a subset; unknown block types are skipped silently. Text objects are `{type: "plain_text" | "mrkdwn", text}` and go through the same `renderBody` formatter as messages (no mention/channel linking). Only `http(s)` URLs are used for images and links.

| Block | Rendered fields |
| --- | --- |
| `header` | `text` as a large bold line |
| `divider` | horizontal rule |
| `section` | `text`, optional `fields` (two-column grid), optional `accessory.image_url` / `alt_text` thumbnail |
| `context` | `elements`: text objects or `{type:"image", image_url, alt_text}` icons |
| `image` | `image_url`, `alt_text`, optional `title` |
| `actions` | `elements` rendered as link buttons: `text.text`, `url`, `style` (`primary`, `danger`, or default). Buttons only open the URL; there is no interactivity callback. |

## Workflows

A workflow is a row in `workflows`: `channel_id`, `name` (1-80), `trigger` (`member_joined` or `keyword`), `keyword`, `reply` (1-4000), `enabled`. The `run_workflows()` trigger fires:

- after insert on `channel_members` for `member_joined` workflows, and
- after insert on `messages` where `bot_name is null` for `keyword` workflows. The keyword is matched case-insensitively as a whole word (regex special characters escaped).

The reply is posted as a bot message named after the workflow, in the same thread if the trigger was a thread reply. `{user}` in the reply becomes `@username` of the person who triggered it. Because bot messages (including webhook posts) never trigger workflows, workflows cannot loop.

## Events API (outgoing)

Company admins register an HTTPS `url` and a set of `events` from `message.posted`, `channel.created`, `member.joined`. Each subscription gets a random `secret`. The `emit_event()` trigger on `messages`, `channels` and `channel_members` sends, via `net.http_post` (pg_net):

```json
{ "type": "event_callback", "event_time": 1766300000,
  "event": { "type": "message.posted", "channel": "<uuid>", "user": "<uuid>", "text": "...",
             "ts": "...", "thread_ts": null, "bot_name": null, "id": "<uuid>" } }
```

`channel.created` events carry `{channel: {id, name, kind, creator}}`; `member.joined` carries `{channel, user}`. The header `X-TM-Signature` is the hex HMAC-SHA256 of the body with the subscription secret. DM activity is never emitted. Since [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) subscriptions are per company and events are only sent when the company has the `events_api` feature.

Verifying a signature (Node):

```js
const sig = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
if (sig !== req.headers["x-tm-signature"]) return res.status(401).end();
```

## SCIM

`GET/POST /api/scim/v2/Users` and `GET/PATCH/PUT /api/scim/v2/Users/{id}`, authenticated with `Bearer $SCIM_TOKEN`. Only user creation and the `active` flag (ban/unban) are supported. See [Companies and members](companies-and-members.md#api-routes) for the full table.

## Announcement emails

[`/api/announce`](../src/app/api/announce/route.ts) sends campaigns defined in [campaigns.ts](../src/lib/campaigns.ts) (currently one: `christmas-2026`, which grants Pro).

| Method | Auth | Behaviour |
| --- | --- | --- |
| `GET ?campaign=<id>` | none | HTML preview rendered for "Alex" (falls back to the first campaign) |
| `POST {campaign, mode}` | `Authorization: Bearer <user JWT>`; super admin enforced by the `platform_users` RPC | `mode:"test"` mails the caller only. `mode:"all"` first moves every Free company to Pro via `set_company_plan` (when `grantsPro`), then emails each distinct company owner once using `sendBatch`. Returns `{sent, total, upgraded, errors}`. `503` if `RESEND_API_KEY` is missing. |

See [Email](email.md) for the mailer.

## Google Calendar

People connect their own calendar in **Meetings**. Meetings they're invited to and haven't declined are copied to it, and follow changes, cancellations and answers. Their other Google events for the next 14 days show in Meetings; these are read live, only for them, and never stored. Changes made in Google don't change the Workchime meeting.

- Sign-in: OAuth code flow with PKCE. The state works once, for 10 minutes, in the browser that started it. Scopes: `openid email calendar.events.owned`.
- The refresh token is encrypted with `INTEGRATIONS_KEY` (AES-256-GCM) in `integration_tokens`, which no client can read.
- A changed meeting is queued in `calendar_queue`, and the database calls `/api/integrations/calendar/sync`. Failures are retried every 5 minutes, up to 10 times.
- Disconnecting, by the person or an admin, removes the coming copied meetings and revokes Google's permission. Someone who leaves the workspace is disconnected at once; meetings already copied stay in their calendar.

## Google Drive

The folder button in the composer opens Google's file picker and puts links to the chosen files in the message. It uses the `drive.file` scope, which covers only the files picked. The access token stays in the page and never reaches Workchime. Who can open a file is still decided in Drive.

## GitHub

Pull requests, issues and commits that mention a task's key (`WEB-12`, in a title, description, branch name or commit message) show on the task under **Development**, with their state. A repository can also post pull requests, issues and default-branch pushes to a channel.

1. An admin installs the GitHub App on their repositories, then presses **Choose repositories** in Admin > Integrations.
2. Workchime asks GitHub once which of them that person *administers*, and drops the token. Being able to read a repository isn't enough.
3. Webhooks signed with `GITHUB_WEBHOOK_SECRET` do the rest. Repeated deliveries are ignored.

Titles of private repositories' pull requests are visible to everyone in the task's project.

## Turning integrations on

All three are off until a workspace admin turns them on in **Admin > Integrations**, where they also choose whether members or only admins can use Calendar and Drive. An option stays greyed out until the server has its keys (`.env.example`).

**Google** (Google Cloud console): enable the Calendar, Drive and Picker APIs. Create a *Web application* OAuth client with the app's origin and the redirect address `https://app.workchime.app/api/integrations/calendar/callback`. Create an API key limited to the Picker API and to your site plus `https://docs.google.com/*`. Google may have to verify the app before anyone outside your test users can connect a calendar.

**GitHub** (Settings > Developer settings > GitHub Apps): callback address `https://app.workchime.app/api/integrations/github/callback`, webhook address `https://app.workchime.app/api/integrations/github/webhook` with a secret. Repository permissions: Contents, Issues and Pull requests, all read-only. Events: Push, Issues, Pull request.

**Database**: calendar sync needs pg_net, pg_cron and the `push_config` row, as push notifications do.

## Data model

| Object | Defined in |
| --- | --- |
| `channel_webhooks` table | [20261102010000_phase1_complete.sql](../supabase/migrations/20261102010000_phase1_complete.sql); RLS made super-admin-only in [20261112020000_webhooks_super_admin.sql](../supabase/migrations/20261112020000_webhooks_super_admin.sql) |
| `post_webhook()` (blocks), `messages.blocks`, `workflows`, `run_workflows()`, `event_subscriptions`, `emit_event()` | [20261102040000_phase3_platform.sql](../supabase/migrations/20261102040000_phase3_platform.sql) |
| `post_webhook()` refuses whitespace-only text with no or empty blocks | [20261224060000_p3_ai_admin_ui.sql](../supabase/migrations/20261224060000_p3_ai_admin_ui.sql) |
| `enforce_integration_limit()` triggers, `event_subscriptions.company_id`, company-scoped `emit_event()` | [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) |

Inserts, deletes and updates on `channel_webhooks`, `workflows` and `event_subscriptions` are recorded in `audit_log`.

## Configuration

| Item | Needed for |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Webhook and announce routes |
| `pg_net` extension enabled in Supabase | Events API (without it `emit_event` returns early and events are silently dropped) |
| `SCIM_TOKEN` | SCIM endpoint |
| `RESEND_API_KEY` | Announcement emails |

## Code map

- [Integrations.tsx](../src/components/chat/Integrations.tsx), [integrations.ts](../src/lib/integrations.ts), [github-events.ts](../src/lib/github-events.ts), [api/integrations](../src/app/api/integrations/), [20261231130000_integrations.sql](../supabase/migrations/20261231130000_integrations.sql): Google Calendar, Google Drive and GitHub
- [src/app/api/webhooks/[token]/route.ts](../src/app/api/webhooks/[token]/route.ts) — incoming webhook endpoint
- [src/components/chat/BlockKit.tsx](../src/components/chat/BlockKit.tsx) — Block Kit renderer
- [src/components/chat/Modals.tsx](../src/components/chat/Modals.tsx) — `Webhooks` tab in channel details
- [src/components/chat/AdminPlatform.tsx](../src/components/chat/AdminPlatform.tsx) — workflows, Events API and audit log screens
- [src/app/api/announce/route.ts](../src/app/api/announce/route.ts), [src/lib/campaigns.ts](../src/lib/campaigns.ts) — campaign emails
- [src/app/api/scim/v2/Users/](../src/app/api/scim/v2/Users/) — SCIM

## Limitations and notes

- Webhook tokens cannot be rotated; delete and recreate the webhook instead.
- Webhook messages are attributed (`user_id`) to the super admin who created the webhook; if that profile is deleted the webhook is deleted with it (cascade).
- Events are fire-and-forget: no retries, no delivery log, no URL verification handshake.
- `actions` buttons are plain links; there is no interactive callback.
- Workflow RLS lets any channel member create or edit workflows, although the UI lives in the admin console.
