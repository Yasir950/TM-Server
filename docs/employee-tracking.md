# Employee activity tracking

The activity tracker lets a company's owners and admins choose members whose screens are captured by the Workchime
desktop app every few minutes while they are active, together with active and idle time. Owners and admins review the
screenshots in the **Activity tracker** view of the app. Tracked members see their own screenshots and are always told
they are tracked. Capture happens only in the Electron desktop app. Settings, viewing and the daily summary email work
in the web app, which the desktop app loads. The feature is gated to the Pro plan.

## What users can do

### Owners and admins

**Admin > Activity tracking** (`TrackingSettingsCard`) is shown as a "Locked" upsell card when the plan lacks
`employee_tracking`. On Pro it offers:

| Setting | Options | Default |
| --- | --- | --- |
| Tracking on | checkbox | off |
| Every | 5, 10, 15, 20, 30, 60 minutes | 10 |
| Keep for | 7, 14, 30, 60, 90, 180, 365 days | 30 |
| Daily summary email to owners and admins (hours only) | checkbox | on |
| Tracked members | one checkbox per member (deactivated members are excluded), plus **Track everyone** | none |

Each change saves immediately (upsert into `tracking_settings`, insert or delete in `tracked_members`) and shows a notice.
The card warns admins to check that tracking is allowed where the team works and to tell people before turning it on.

**Activity tracker view** (rail button "Tracker", eye icon, `view === "tracking"`):

- A date picker (today or earlier), a refresh button and, for today, "Updates every N min". While today is shown, the
  view refreshes once per capture interval and whenever the window regains focus.
- If tracking is off for the company, an amber banner links to Admin.
- Left column: every tracked member with active time and screenshot count for the chosen day and time of last capture,
  sorted by active time.
- Right column: the selected member's screenshots for that day, grouped by hour. Each thumbnail shows time, "% active"
  (green at 50% or more, amber below) and "N screens" when several displays were captured.
- Clicking a thumbnail opens a viewer with every display's image (each links to the full-size image), the active and
  idle time since the previous capture, previous/next buttons, and **Delete** (admins only).

### Tracked members

- A blue banner at the top of the app: "<Company> has turned on activity tracking for you: while this app (or the
  Workchime desktop app) is running and you're active, it takes a screenshot of your screen every N minutes. Owners and
  admins can see them; they're deleted after N days." It has a **See my screenshots** button and can be dismissed. It
  comes back whenever tracking starts again or the interval changes (key `tm:tracking-ack:<company>:<interval>` in
  `localStorage`).
- On macOS, if Screen Recording permission is denied or restricted, the banner instead explains how to allow it and
  cannot be dismissed.
- The desktop app shows a system notification "Activity tracking is on" once per company and interval (remembered in
  `tracking-notice.json`, so launching at login does not repeat it). While tracking runs, the tray tooltip says
  "Activity tracking on" and the tray menu has a disabled item "Activity tracking on (every N min)".
- The rail shows the "Tracker" button to tracked members too. They see only their own day (no member list, no delete).

### Who can do what

| Action | Owner / admin | Tracked member | Other member |
| --- | --- | --- | --- |
| See whether tracking is on and the interval/retention (`tracking_settings`) | yes | yes | yes |
| Change settings, choose who is tracked | yes (plan permitting) | no | no |
| See the tracked list | full list | own row only | own row only (empty) |
| View screenshots | all in the company | own only | own only (none) |
| Delete screenshots | yes | no | no |
| Receive daily summary email | yes (if enabled) | no | no |

Super admins count as owner of every company (see [Super admin](super-admin.md)), so the same rules let them see a
company's tracking data once they open it.

## How it works

```mermaid
sequenceDiagram
  participant W as Web app (Tracking.tsx)
  participant D as Desktop main.js
  participant S as Supabase
  W->>S: rpc my_tracking (on load, every 5 min, on focus)
  W->>D: tracker.configure({on, intervalMin, company})
  D-->>W: {on, permission}
  loop every 15 s
    D->>D: sampleActivity (active vs idle)
  end
  D->>W: tracker-shot {images[], active, idle} (each interval)
  W->>S: storage.upload screenshots/<company>/<user>/<ts>-<i>.jpg
  W->>S: rpc record_screenshot(paths, active, idle)
  Note over S: 06:00 UTC pg_cron tracking_daily()
  S->>S: email_to(owner/admin, 'tracking_digest')
  S->>W: POST /api/tracking/cleanup (X-Push-Secret)
```

### Web side

`ActivityTracker` in [Tracking.tsx](../src/components/chat/Tracking.tsx) is mounted once by
[Chat.tsx](../src/components/chat/Chat.tsx) inside the workspace:

1. `sync()` calls `rpc("my_tracking")`. When `tracked` is true and there is a company, it calls
   `window.workchime.tracker.configure({ on: true, intervalMin, company })`, otherwise `{ on: false }`. It runs on mount,
   every 5 minutes (`SYNC_EVERY`) and on window focus. It reruns when the company or user changes.
2. `onShot` receives `{ images, active, idle }`. For each JPEG it uploads to bucket `screenshots` at
   `<company_id>/<user_id>/<Date.now()>-<i>.jpg`, then calls `rpc("record_screenshot", { p_paths, p_active_seconds,
   p_idle_seconds })`. Failures are logged with the `tracker:` prefix, which the desktop app copies into its tracker log.
3. On unmount (sign-out, company switch) it calls `configure({ on: false })`.
4. It reports `tracked` to `Chat`, which shows the rail button.

The Activity tracker view reads `tracking_settings` (for `enabled` and `interval_min`), calls
`rpc("tracking_overview", { p_from, p_to })` for admins, and selects `screenshots` rows for one member and one local
calendar day (converted to a UTC `[start, end)` range). Images are shown through signed URLs from
`createSignedUrls(paths, 3600)`, requested in batches of 200. On refresh it signs only new paths unless the earlier
URLs are more than 45 minutes old. Delete removes the storage files first, then the row.

### Desktop side

In [desktop/main.js](../desktop/main.js) (`configureTracker`, `startTracker`, `sampleActivity`, `takeScreenshot`,
`noticeTracking`), bridged by [preload.js](../desktop/preload.js) as `window.workchime.tracker`
(`configure` uses the IPC `tracker-config` handler and `onShot` listens for `tracker-shot`). The IPC handler only accepts
calls from the app's own window (`fromApp`).

| Behaviour | Detail |
| --- | --- |
| Validation | `on` only if `intervalMin` is an integer from 5 to 60. The company id is truncated to 64 characters. |
| Activity sampling | Every 15 s (`SAMPLE_EVERY`). Counts as active if the screen is not locked and system idle time is under 60 s (`IDLE_AFTER`), otherwise idle. |
| Stale stop | If the web app has not called `configure` for 20 minutes (`TRACKER_STALE`), tracking stops (covers sign-out, crash, page gone). |
| First capture | After a restart, when the last capture (from `tracker-state.json`) is one interval old, but at least 60 s after start and at most one interval. |
| Skips | No window; under 30 s active in the interval; screen locked; macOS Screen Recording `denied`/`restricted`. On macOS `not-determined` still captures, which triggers the OS prompt. |
| Retries | When the system returns no screen image or the capture fails: again after 15 s, up to 4 times, keeping the active time counted so far. Then it waits for the next interval. |
| Capture | `desktopCapturer.getSources({ types: ["screen"] })` with thumbnails scaled to fit 1600x1000, up to 6 displays, JPEG quality 60 (code comment: about 100-300 KB each). |
| Log | `<userData>/tracker.log` (`%APPDATA%\Workchime` on Windows), rotated to `tracker.log.old` past about 200 KB. Includes `tracker:` console messages from the web app. |

The images go to the web page over IPC and are uploaded with the member's own Supabase session. The desktop process holds
no credentials for this.

### Daily job and retention

If `pg_cron` is installed, the migration schedules `tm-tracking-daily` at `0 6 * * *` (06:00 UTC) to run
`tracking_daily()`:

1. For each company with tracking enabled, `daily_email` on and the plan feature, it builds per-member rows for the last
   24 hours (name, shots, active minutes, idle minutes) and calls `email_to(user, 'tracking_digest', ...)` for every active
   owner and admin. Companies with no tracked members are skipped. `email_to` posts to `/api/email/send`, which renders
   "Activity summary for <company>: last 24 hours" with active time and screenshot count per person and a link to the
   app. No images are included. See [Email](email.md).
2. It then `net.http_post`s to `<push_config.url>/api/tracking/cleanup` with header `X-Push-Secret`.

The cleanup route uses the service role key to call `tracking_expired(secret, 1000)` up to 10 times. Each call returns
screenshot rows older than the company's `retention_days` (30 if the company has no settings row), one row per file path,
plus orphaned objects in the bucket that are older than 1 day and referenced by no row. The route deletes the files
through the Storage API in chunks of 100, then deletes the rows with `tracking_forget(secret, ids)`. The comment explains
that Supabase refuses direct deletes from `storage.objects`, hence the round trip through Next.js.

## Data model

All objects are in [20261217000000_employee_tracking.sql](../supabase/migrations/20261217000000_employee_tracking.sql).

| Object | Notes |
| --- | --- |
| `plans.employee_tracking` | boolean, default false; set true for `pro`. Read via `has_feature(cid, 'employee_tracking')`. |
| `tracking_settings` | PK `company_id`. `enabled` (false), `interval_min` (10, check 5-60), `retention_days` (30, check 1-365), `daily_email` (true), `updated_by`, `updated_at`. |
| `tracked_members` | PK `(company_id, user_id)`, `added_by`, `added_at`. |
| `screenshots` | `id`, `company_id`, `user_id`, `taken_at` (default now), `paths text[]` (1-6, one JPEG per display), `active_seconds`, `idle_seconds` (each 0-7200, time since the previous capture). Indexes on `(company_id, user_id, taken_at desc)` and `(taken_at)`. |
| Storage bucket `screenshots` | Private, 3 MB per file (`3145728`), `image/jpeg` only. Path `<company uuid>/<user uuid>/<file>`. |

RLS policies:

| Table | Select | Insert | Update | Delete |
| --- | --- | --- | --- | --- |
| `tracking_settings` | any company member (`company_role` not null) | admin and plan feature | admin; new row must still have the plan feature | none |
| `tracked_members` | admin, or own row | admin and plan feature | none | admin |
| `screenshots` | admin, or own rows | none (only via `record_screenshot`) | none | admin |
| `storage.objects` (bucket `screenshots`) | admin of the path's company, or path owner who is still in the company | path owner = caller and `tracking_active(company, caller)` | none | admin of the path's company |

Functions:

| Function | Purpose |
| --- | --- |
| `tracking_active(cid, uid)` | Plan has the feature, settings `enabled`, user is in `tracked_members`, and the membership is `active`. |
| `screenshot_company(name)`, `screenshot_owner(name)` | Parse the first and second UUID of a `<uuid>/<uuid>/<file>` path, null otherwise. |
| `my_tracking()` | JSON `{ company_id, tracked, interval_min, retention_days }` for the caller's current company (defaults 10/30). |
| `record_screenshot(p_paths, p_active_seconds, p_idle_seconds)` | Requires `tracking_active`; 1-6 paths, each in the caller's company/user folder and already present in storage; rejects with `too soon` if the caller has a capture newer than half the interval; clamps seconds to 0-7200; inserts and returns the id. |
| `tracking_overview(p_from, p_to)` | Admins of the current company: per tracked member, shots, active and idle seconds in the range, and the last capture time ever. |
| `tracking_expired(p_secret, p_limit)` | Checks `push_config.secret`. Returns expired `(screenshot_id, name)` and orphaned `(null, name)`, each part limited to `p_limit`. Granted to `anon`. |
| `tracking_forget(p_secret, p_ids)` | Checks the secret, deletes screenshot rows. Granted to `anon`. |
| `tracking_daily()` | Daily digest and cleanup trigger, described above. Execute revoked from `public`, `anon` and `authenticated`. |

## API routes

| Method and path | Auth | Request | Response |
| --- | --- | --- | --- |
| `POST /api/tracking/cleanup` | Header `X-Push-Secret` must equal `PUSH_SECRET` | none (body ignored) | `{ files, rows }`. 403 `forbidden`, 503 if `SUPABASE_SERVICE_ROLE_KEY` is missing, 500 `{ error, files, rows }` on a storage or RPC error. `maxDuration = 300`. |
| `POST /api/email/send` (template `tracking_digest`) | `X-Push-Secret` | `{ to, template, data: { company, members[], path, app_url } }` | Owned by [Email](email.md); listed here because the digest goes through it. |

Source: [cleanup/route.ts](../src/app/api/tracking/cleanup/route.ts), [email/send/route.ts](../src/app/api/email/send/route.ts).

## Configuration

| Item | Needed for |
| --- | --- |
| `PUSH_SECRET` (server env) and a matching `push_config (url, secret)` row | Authenticates the database's calls to `/api/tracking/cleanup` and `/api/email/send`. `url` must be the deployment's app origin. Shared with push notifications; see [Notifications](notifications.md). |
| `SUPABASE_SERVICE_ROLE_KEY` (server env) | Storage deletes in the cleanup route. |
| `pg_cron` and `pg_net` extensions | The schedule is created only if `pg_cron` exists when the migration runs. `tracking_daily`/`email_to` do nothing if `net.http_post` is missing. |
| `RESEND_API_KEY` | Sending the daily digest. |
| Desktop app | Members must run the Workchime desktop app, signed in, for anything to be captured. macOS needs Screen Recording permission. |

## Platform differences

| Platform | Behaviour |
| --- | --- |
| Desktop (Electron) | The only place screenshots are taken. Shows the notification, tray tooltip and tray menu item. |
| Web browser | Settings, the Activity tracker view and the member banner work. Nothing is captured (`window.workchime` is absent); the banner refers to "the Workchime desktop app". |
| Mobile (Expo) | No tracking code in `mobile/`: no capture, settings or viewer. |

## Privacy

From the code comments, the in-app texts and the privacy policy ([privacy/page.tsx](../src/app/(site)/privacy/page.tsx),
section "Activity tracking"):

- Tracking is off by default. The company decides to use it and is responsible for telling people and having a lawful
  basis. The admin card repeats this.
- Members never choose whether they are tracked; `tracked_members` has no member write access.
- Captured: screenshots of each display at the chosen interval, plus active and idle seconds based on system idle time.
  Not captured: keystroke content, camera and microphone. Nothing is captured while the screen is locked, when the
  member was active for less than 30 s in the interval, or from web and mobile.
- Members are told: banner, desktop notification, tray indicator. They can see their own screenshots.
- Screenshots are never emailed; the daily email has hours only. Images are viewed through signed URLs that last 1 hour.
- Deleted automatically after the retention period. The privacy policy says 7 to 365 days, 30 by default; admins can
  delete sooner.

The pricing data in [plans.ts](../src/lib/plans.ts) lists the tracker on Pro ("Screenshots every 5 to 60
minutes", "Screenshot retention: Up to 1 year"). See [Plans and billing](plans-and-billing.md).

## Code map

- [Tracking.tsx](../src/components/chat/Tracking.tsx): `ActivityTracker` (sync, upload, member banner), `TrackingSettingsCard` (Admin), `TrackingView` and `MemberDay` (viewer).
- [Chat.tsx](../src/components/chat/Chat.tsx): mounts `ActivityTracker`, rail "Tracker" button, routes `view === "tracking"`.
- [Admin.tsx](../src/components/chat/Admin.tsx): places `TrackingSettingsCard` in Admin.
- [desktop/main.js](../desktop/main.js): timer, activity sampling, capture, notification, tray state, tracker log.
- [desktop/preload.js](../desktop/preload.js): `window.workchime.tracker.configure` / `onShot` bridge.
- [cleanup/route.ts](../src/app/api/tracking/cleanup/route.ts): retention and orphan cleanup.
- [email/send/route.ts](../src/app/api/email/send/route.ts): `tracking_digest` email template.
- [20261217000000_employee_tracking.sql](../supabase/migrations/20261217000000_employee_tracking.sql): schema, RLS, bucket, RPCs, daily job.
- [20261104030000_task_notifications.sql](../supabase/migrations/20261104030000_task_notifications.sql): `email_to()`, used by the digest.
- [plans.ts](../src/lib/plans.ts), [privacy/page.tsx](../src/app/(site)/privacy/page.tsx): public pricing and privacy text.

## Limitations and notes

- The migration comment says `tracking_expired` also expires captures from companies whose tracking was "turned off by
  plan change". The query only compares `taken_at` with `retention_days`. Screenshots from a downgraded or disabled
  company are kept until their normal retention passes. They stay readable to admins through RLS, but the UI hides the
  viewer when the plan lacks the feature.
- Retention is applied only by the daily job. If `pg_cron`, `pg_net`, the `push_config` row, `PUSH_SECRET` or
  `SUPABASE_SERVICE_ROLE_KEY` is missing, nothing is deleted automatically, and nothing reports this.
- Each cleanup run handles at most 10 rounds of up to 1000 expired plus 1000 orphaned entries. The code accepts that a
  large backlog takes several days to clear.
- Changing `retention_days` takes effect at the next daily run, both for shorter and longer periods.
- A tracked member who never runs the desktop app produces no data; the overview shows "No activity". Their web banner
  still says they are tracked.
- `record_screenshot` throttles to one capture per half interval per member. An upload that succeeded before a failed
  `record_screenshot` leaves an orphan file, which the cleanup removes after a day.
- Members cannot delete their own screenshots (no RLS policy, and the UI passes `canDelete={false}`).
- The day view uses the viewer's local time zone. The daily email covers the 24 hours before 06:00 UTC.
- "Track everyone" lists everyone in the store's `profiles` that is not deactivated, including owners and admins
  themselves.
- `tracking_overview`'s `last_at` is the last capture ever, not within the chosen day. The UI shows it as a date when
  it is not today.
