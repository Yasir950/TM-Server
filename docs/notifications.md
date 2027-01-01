# Notifications

Workchime tells people about new messages, thread replies, mentions, task assignments, task comments, incoming calls and meetings that are about to start. What they see depends on whether the app is open. An open app shows in-app toasts or system notifications. A closed app gets a push: Web Push in browsers, Expo push on the mobile app, and PushKit VoIP pushes for iPhone calls. The desktop app (Electron) has no push service, so it stays running in the tray. The database chooses who gets a push, using the same rules the open app uses.

## What users can do

### Turn notifications on

| Platform | How |
| --- | --- |
| Web | A banner in the sidebar reads "Enable notifications for DMs, mentions and calls, even when Workchime is closed". It only appears while the browser permission is still `default`. Clicking it calls `Notification.requestPermission()`, and when permission is granted it subscribes the browser to Web Push (`enablePush()`). The `x` hides the banner. |
| Desktop | Uses the same web app inside Electron. Its native notifications come from the HTML5 `Notification` API. Web Push is turned off there on purpose (see [Platform differences](#platform-differences)). |
| Mobile | The app asks for notification permission once the user is signed in (`enablePush()` in `mobile/lib/push.ts`). **You > Notification settings** opens the operating system's settings for the app. |
| iOS home-screen web app | iOS only delivers Web Push to web apps added to the home screen. The `/download` page explains how, and [manifest.ts](../src/app/manifest.ts) is what makes the app installable. |

### Control what notifies you

- **Per conversation level** (Channel details > About > Notifications): `Default`, `All`, `Mentions` or `Off` (stored as `nothing`). With `Default`, DMs behave like `All` and channels behave like `Mentions`. The setting is stored in `channel_members.notify`.
- **Mute** (Channel details): sets `channel_members.muted`. A muted conversation never notifies. It is also left out of the unread badge counts in the tab title, the rail, the desktop dock or taskbar badge and the mobile icon badge.
- **Pause notifications (Do Not Disturb)**: on the web it is in the avatar menu (30 minutes, 1 hour, 8 hours or 24 hours, or Resume notifications). On mobile it is under **You > Notifications**. Pausing sets `profiles.dnd_until`. Until that time passes:
  - no toasts, system notifications or chimes for messages or task assignments
  - no pushes for messages, thread replies, task assignments, task comments or calls
  - incoming calls still open the in-app ring dialog, but silently ("Ringing silently · notifications paused"), and the desktop incoming-call window does not open
  - meeting heads-up and meeting-start notifications are skipped
  - the saved notification row for a task assignment is still created and the assignment email is still sent (see [Task notifications](#task-notifications))

  While paused, the avatar menu says until when ("Notifications paused until 3:00 PM"). Other people see it too, on the web: a "z" in the person's presence dot, and a moon (with the same "until" tooltip) next to their name in the DM header and channel member lists, as well as on their profile. Paused notifications and custom statuses end on time without a reload: each avatar or status badge re-renders when its `dnd_until` or `status_expires_at` passes (`useExpiry()` in [ui.tsx](../src/components/ui.tsx)).

### Who is notified about what

| Event | Who | Open app (web/desktop) | Closed app (push) |
| --- | --- | --- | --- |
| New top-level message, or a thread reply also sent to the channel | Channel members other than the sender (bot messages also notify the user they were posted for), filtered by mute, DND and notify level | Toast, or a system notification if the window is not focused. A chime plays either way. | `push_message()` trigger |
| Thread reply | Thread followers: the parent's author, anyone who replied, anyone mentioned in the thread, and every channel member once a reply says `@everyone`. Skipped when the conversation is muted, set to `Off`, or the user is in DND. | Toast or system notification ("X replied in a thread [in #channel]"), only when the reply raises that thread's unread count | `push_message()` trigger, follower branch |
| `@everyone` / `@here` / direct `@mention` | Members whose level is `Mentions` (or `Default` in a channel) | As above | As above. The regex is `(^|\s)@(everyone|channel|here)\M`, plus `new.mentions`. Capitals count too. `@channel` is the old name of `@everyone` |
| Task assigned to someone else | The new assignee | Saved notification, plus a toast or system notification | Push (unless DND) and email |
| Task status changed, blocked, due soon or overdue | Whoever the [automation rules](projects-and-tasks.md#automation) name, except the person who made the change | Saved notification, plus a toast or system notification | Push (unless DND), and email if the rule says so |
| Weekly or monthly project report (off by default) | People who manage a project | Saved notification, plus a toast or system notification | Push (unless DND) and email |
| Mention in a task comment | The person mentioned, if they can open the project | Saved notification, plus a toast or system notification | Push (unless DND) |
| Comment on a task | The task's assignees and reporter, except the commenter, anyone mentioned and anyone in DND | Nothing in the open app (no saved notification row) | Push only |
| Incoming call (Meet/huddle ring) | People rung by the caller who are active members of the call's company and not in DND | In-app ring dialog. Desktop shows its incoming-call window. A system notification appears if the window is not focused (web only). | `push_ring()` RPC |
| Caller hangs up before anyone answers | The people who were rung | Ring dialog closes | `push_cancel_ring()`: the ringing notification turns into "Missed call from …" |
| Call answered or declined on one device | The callee's own other devices | Stops ringing (realtime) | `push_ring_handled()`: the service worker closes the ring and says "Answered/Declined on another device" |
| Scheduled meeting about to start or starting | Invitees who have not declined | Heads-up system notification and a chime shortly before the start. A ring dialog at the start time. | No dedicated push. Meeting announcements posted as bot messages notify through `push_message()` like any message. |
| Reminder due | The reminder's owner | A bot message ("Reminders") lands in their DM and notifies like any DM | `push_message()` (bot messages notify their own user) |

The Activity list on web and mobile combines two kinds of item, newest first (on the web the message preview is plain text and bots show the app mark): messages that mention you (`@you`, or `@everyone` / `@here` as a whole word in a channel, the same test as above; the latest 50 in the current company on the web) and saved notifications (currently task assignments only, the latest 100, filtered to the current company). Clicking a task notification marks it read and opens the task. **Mark all read** marks every unread saved notification in the company. Opening a task by any route also marks that task's notifications read ([Projects.tsx](../src/components/chat/Projects.tsx)). Unread saved notifications count toward the mentions badge on the rail and on the desktop dock or taskbar.

## How it works

### In-app toasts and system notifications (web and desktop)

All of this lives in [store.tsx](../src/components/chat/store.tsx):

- The `global` realtime channel listens for `INSERT` on `messages`. For each message it updates the unread count, then works out the notify level: `notify === "default"` becomes `all` for a DM or `mentions` for a channel. A message is "important" when the channel is a DM or `mentionsMe()` is true ([supabase.ts](../src/lib/supabase.ts)). No notification is shown when the conversation is muted, the user is in DND (`inDnd()`), the message is their own (unless a bot posted it), or the conversation is open and the tab is visible.
- `alert()` plays a two-tone chime through the Web Audio API (`chime()`). When the document has no focus and permission is `granted`, it shows a `new Notification(title, { tag: msg.id })`. Clicking it calls `focusApp()` (which also pulls the desktop window out of the tray) and opens the message. Otherwise it pushes a toast (`pushToast()`). At most 3 toasts are shown at once, a toast with the same id replaces the earlier one, and each is auto-dismissed after 7 seconds; the timer pauses while the pointer or keyboard focus is on the card.
- `onThreadReply()` handles thread replies the same way, after calling `loadThreadUnread()` to confirm the reply is new to this user.
- Toasts are rendered by `Toasts()` in [Chat.tsx](../src/components/chat/Chat.tsx), top right below the conversation header (at the bottom they covered the message box's Send button), with the sender's avatar (the app mark for bots). In dark mode they get a lighter fill than the message area behind them (`.tm-toast` in [globals.css](../src/app/globals.css)).
- Saved notifications: a separate `notifications` realtime channel listens for `INSERT`/`UPDATE` on `public.notifications` filtered to `user_id`, and `announce()` shows a toast or system notification. The system notification uses tag `task:<task_id>`, the same as the Web Push, so a push and a local notification replace each other instead of doubling up.
- Rings: the `huddles` broadcast channel's `ring` event sets the ring dialog, calls `window.workchime.ring(...)` on desktop, and on web (not desktop 1.3.0+) shows a `requireInteraction` system notification tagged `huddle:<channel>`, closed after 30 seconds or when the ring ends.
- Meetings: a 5-second interval gives a heads-up (`meeting-soon:<id>`) shortly before the start and rings at the start (`meeting:<id>`). See [Meetings](meetings.md).
- `enablePush()` runs on every load to keep this browser's Web Push subscription current. A `message` listener on `navigator.serviceWorker` handles `{type: "open", url}` from the service worker by calling `openLink()`.
- `openLink()` understands the link formats every notification uses: `?c=<channel>&m=<message>[&t=<thread>]`, `?task=<id>` and `?ring=<channel>&from=<user>&where=<title>`.
- The tab title shows `(N) Workchime` for unread mentions and DMs, or `• Workchime` for other unread messages. Muted conversations are excluded.

### Server push pipeline

The database decides who to notify. `push_to()` gathers every Web Push subscription and device token for those users and posts them in a single request to `/api/push/send` over `pg_net`. The route then fans out to the browser push services, Expo and Apple.

```mermaid
sequenceDiagram
    participant C as Sender's client
    participant DB as Postgres (Supabase)
    participant API as /api/push/send (Next.js)
    participant WP as Browser push service
    participant EX as Expo push service
    participant AP as APNs (VoIP)
    participant SW as public/sw.js
    participant M as Mobile app

    C->>DB: insert into messages
    DB->>DB: trigger messages_push -> push_message()<br/>(mute, DND, notify level, thread followers)
    DB->>DB: push_to(recipients, payload)<br/>reads push_subscriptions + device_tokens + push_config
    DB-)API: net.http_post {subscriptions, devices, payload}<br/>header X-Push-Secret
    API->>API: check PUSH_SECRET, trim body to 140-char plain text
    par Web Push (VAPID)
        API->>WP: webpush.sendNotification (TTL 86400, or 30 for calls)
        WP->>SW: push event
        SW->>SW: skip if an app window is focused, else showNotification
    and Expo
        API->>EX: POST exp.host/--/api/v2/push/send (batches of 100)
        EX->>M: APNs / FCM notification
    and VoIP (calls only)
        API->>AP: HTTP/2 POST /3/device/<token> (apns-push-type voip)
        AP->>M: PushKit wakes app -> CallKit
    end
    API->>DB: drop_push_subscriptions / drop_device_tokens (gone endpoints)
```

Calls follow the same path, except the caller's client invokes the RPCs `push_ring`, `push_cancel_ring` and `push_ring_handled` directly instead of relying on a trigger.

#### Payload kinds

| `kind` | Sent by | Service worker behaviour ([sw.js](../public/sw.js)) |
| --- | --- | --- |
| `message` | `push_message()`, `tasks_after()`, `task_comments_after()` | `showNotification(title, {body, tag, icon, data.url})`, unless an app window is focused |
| `call` | `push_ring()` | `ring()`: a `requireInteraction` notification with Answer/Decline actions and vibration. It rings until `expires` (30 s), then becomes "Missed call from …". If delivered after it expired, it shows the missed call straight away. |
| `cancel` | `push_cancel_ring()` | Closes the ringing notification and shows "Missed call from …" (unless an app window is focused) |
| `handled` | `push_ring_handled()` | Closes the ringing notification and, if something was ringing, shows a silent "Answered/Declined on another device" |

On `notificationclick`, the service worker focuses an existing app window and posts `{type: "open", url}` to it, or opens a new window if there is none. `decline` just closes the notification. An Answer clicked after the ring expired is rewritten to open the conversation (`?c=`) instead. `APP` is `/` on https (the production app domain) and `/app` on http (local development). Older payloads that link to `/?…` are rewritten to `APP`.

#### What `/api/push/send` does per platform

- **Web Push**: only runs when both `NEXT_PUBLIC_VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are set. Calls (`call`/`cancel`) use TTL 30 and `urgency: high`. Everything else uses TTL 86400 and `normal`. HTTP 404/410 responses mark the endpoint as gone.
- **Expo** (`sendExpo`): Android gets `call`, `cancel` and `handled` as data-only, high-priority, TTL 30 messages, so the app's background task can show and take down its own full-screen call screen. iPhones without a VoIP token get an ordinary notification for `call`, and `cancel`/`handled` are skipped for them. Normal messages use the Android channel `messages` and calls use `calls`. Tickets that come back with `DeviceNotRegistered` mark the token as gone. If `EXPO_ACCESS_TOKEN` is set, it is sent as a Bearer token.
- **VoIP** (`sendVoip` in [apns.ts](../src/lib/apns.ts)): only for ring kinds, and only when `voipConfigured()` (`APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`). It signs an ES256 provider JWT (reused for 50 minutes) and posts to `api.push.apple.com` with topic `<APNS_TOPIC>.voip`, priority 10 and a 30-second expiration. On `BadDeviceToken` it retries on the sandbox host, because development builds have sandbox tokens. The channel id is used as the CallKit call UUID. Responses of 410, `BadDeviceToken` or `Unregistered` mark the token as gone. An iPhone that has a VoIP token on the same installation (`device_id`) gets no Expo push for ring kinds, so it does not ring twice.
- The response is `{sent, dropped}`. Gone endpoints and tokens are deleted through the `drop_push_subscriptions` and `drop_device_tokens` RPCs, which require the secret.

### Mobile (Expo)

[mobile/lib/push.ts](../mobile/lib/push.ts):

- `setNotificationHandler` shows banners and list entries while the app is open, but without sound or badge.
- `enablePush()` does nothing in Expo Go, on web or in a simulator (`supportsNativePush`, `Device.isDevice`). On Android it creates the channels `messages` (HIGH) and `calls` (MAX). It requests permission, gets an Expo push token for the EAS project id and calls `save_device_token(token, platform, device)`. `device` is a per-installation UUID kept in AsyncStorage under `tm:device`. On iOS it also registers a PushKit VoIP token through `setVoipTokenHandler` ([callkit.ts](../mobile/lib/callkit.ts)) as `platform = 'ios_voip'`.
- `signOut()` deletes both tokens (`delete_device_token`) before signing out. It signs out this device only.
- `routeFor(url)` maps push links to screens: `?task=` goes to `/task/<id>`, `?ring=` to `/call/<channel>`, `?t=` to `/t/<thread>?c=`, `?m=` to `/c/<channel>?m=`, and `?c=` to `/c/<channel>`.
- `PushSignals` in [mobile/app/_layout.tsx](../mobile/app/_layout.tsx) handles a tapped notification. A `call` push opens the ring screen while it is still live and the conversation after that. Any other push goes through `routeFor`.
- The app icon badge is set by `Notifications.setBadgeCountAsync()` in [mobile/lib/store.tsx](../mobile/lib/store.tsx). It counts unread DMs plus channel mentions plus thread mentions, excluding muted conversations.
- The mobile store keeps the saved-notifications list current over realtime but shows no toasts. While the app is open, the OS banner from the handler covers that.

### Desktop tray behaviour

[desktop/main.js](../desktop/main.js) and [preload.js](../desktop/preload.js):

- Closing the window hides it to the tray. Only **Quit Workchime** in the tray menu, or quitting from the OS, actually exits. The app opens at login by default and starts hidden (`--hidden` or macOS `wasOpenedAsHidden`).
- `backgroundThrottling: false` keeps realtime and ring timers running at full speed while hidden. `autoplayPolicy: no-user-gesture-required` lets ringtones play even if the window was never clicked.
- `window.workchime.show()` (called by `focusApp()`) brings the window out of the tray.
- `window.workchime.ring(info)` flashes the frame and, unless the main window is visible and focused, opens a frameless, always-on-top incoming-call window centred on the display nearest the cursor. Its Answer and Decline buttons come back through `onRingAction`. `ringEnd()` closes it, and a 45-second safety timer also closes it.
- `window.workchime.badge(count, dot)` shows a dock badge on macOS (`99+` cap, `•` for a dot), `app.setBadgeCount` on Linux, and an overlay icon drawn in the preload on Windows (`9+` cap). The tray tooltip shows the unread label. The badge is fed from the rail in [Chat.tsx](../src/components/chat/Chat.tsx): unread DMs plus mentions plus unread saved notifications, or a dot for other unread channels.

## Task notifications

Task assignment is the only event that creates a saved notification row. When a task is created or its assignee changes, `tasks_after()` ([20261104030000_task_notifications.sql](../supabase/migrations/20261104030000_task_notifications.sql)) does three things, but only if the new assignee is not the person making the change:

1. Inserts a row into `notifications` (`kind = 'task_assigned'`, title "<actor> assigned you <KEY-n>", body = task title). This happens even during DND.
2. Calls `push_to()` with tag `task:<id>` and URL `/?task=<id>`, unless the assignee is in DND.
3. Calls `email_to(assignee, 'task_assigned', …)`, which posts to `/api/email/send`. This happens regardless of DND. See [Email](email.md).

`task_comments_after()` ([20261104020000_projects_tasks.sql](../supabase/migrations/20261104020000_projects_tasks.sql)) pushes "<name> commented on <KEY-n>" to the assignee and reporter. For the task feature itself, see [Projects and tasks](projects-and-tasks.md).

## Data model

| Object | Defined in | Notes |
| --- | --- | --- |
| `channel_members.muted` (bool), `channel_members.notify` (`default`/`all`/`mentions`/`nothing`) | `20261102000000_phase1_core_messaging.sql`, `20261102010000_phase1_complete.sql` | Per-conversation settings |
| `profiles.dnd_until` (timestamptz) | `20261102010000_phase1_complete.sql` | DND is active while `dnd_until > now()` |
| `push_subscriptions` (`endpoint` PK, `user_id`, `p256dh`, `auth`) | [20261103000000_push_notifications.sql](../supabase/migrations/20261103000000_push_notifications.sql) | RLS: users select their own rows. Writes only through RPCs. |
| `push_config` (single row: `url`, `secret`) | same | RLS on with no policies, so clients cannot read it. You insert the row by hand. |
| `device_tokens` (`token` PK, `user_id`, `platform` in `ios`/`android`/`ios_voip`, `device_id`) | [20261111000000_mobile_push.sql](../supabase/migrations/20261111000000_mobile_push.sql), [20261112000000_voip_push.sql](../supabase/migrations/20261112000000_voip_push.sql) | RLS: users select their own rows |
| `notifications` (`user_id`, `company_id`, `kind` = `task_assigned`, `actor_id`, `task_id`, `title`, `body`, `read_at`) | [20261104030000_task_notifications.sql](../supabase/migrations/20261104030000_task_notifications.sql) | RLS: select, update and delete own rows. The `notifications_guard` trigger lets only `read_at` change. Added to the `supabase_realtime` publication. |

Functions:

| Function | Migration (latest definition) | Purpose |
| --- | --- | --- |
| `save_push_subscription`, `delete_push_subscription` | 20261103000000 | Called by the browser. An endpoint belongs to whoever signed in on that browser last. |
| `drop_push_subscriptions(secret, endpoints)` | 20261103000000 | Called by `/api/push/send` (granted to `anon`, checks the secret) |
| `save_device_token(token, platform, device)`, `delete_device_token` | 20261112000000 / 20261111000000 | Called by the mobile app |
| `drop_device_tokens(secret, tokens)` | 20261111000000 | Called by `/api/push/send` |
| `push_to(users[], payload)` | 20261112000000 | Does nothing without `pg_net` or a `push_config` row. Revoked from every client role. |
| `push_name(id)` | 20261103000000 | Display name used in titles |
| `push_message()` + trigger `messages_push` (after insert on `messages`) | 20261103000000 | Message and thread-reply pushes |
| `push_ring(channel, to[])` | 20261103000000 | Call ring. The caller must be a channel member. Callees must be active company members and not in DND. |
| `push_cancel_ring(channel, to[])` | 20261103010000_cancel_ring.sql | Missed call |
| `push_ring_handled(channel, answered)` | 20261110000000_ring_handled.sql | Pushes only to the caller's own devices |
| `tasks_after()`, `task_comments_after()` | 20261104030000 / 20261104020000 | Task pushes, the saved notification and the email |
| `email_to(user, template, data)` | 20261104030000 | Posts to `/api/email/send`. See [Email](email.md). |

## API routes

### `POST /api/push/send`

[route.ts](../src/app/api/push/send/route.ts). Only the database calls it, through `pg_net`.

- Auth: the `X-Push-Secret` header must equal `PUSH_SECRET`. Otherwise it returns `403 {"error":"forbidden"}`, including when `PUSH_SECRET` is unset.
- Body: `{ subscriptions: PushSubscription[], devices: ({token, platform, device} | string)[], payload }`. A bare string device is an old row and is treated as Android.
- For `kind: "message"`, the body is converted to plain text and cut to 140 characters (`plainText()`), or becomes "Sent an attachment" when it is empty and the message has attachments.
- Response: `{sent, dropped}`, or `{sent: 0}` when there is nothing to send.

## Configuration

| Variable | Used by | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | browser (`src/lib/push.ts`) and route | Generate with `npx web-push generate-vapid-keys`. Without it, browsers don't subscribe. |
| `VAPID_PRIVATE_KEY` | route | |
| `VAPID_SUBJECT` | route | Defaults to `mailto:admin@workchime.app` |
| `PUSH_SECRET` | route | Must match `push_config.secret`. Also guards `/api/email/send` and `/api/tracking/cleanup`. |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_TOPIC` | `src/lib/apns.ts` | `APNS_TOPIC` defaults to `app.workchime.mobile`. The private key may use `\n` escapes. |
| `EXPO_ACCESS_TOKEN` | route | Optional. Sent to Expo if set. Not listed in `.env.example`. |

Database setup (README "Push notifications"):

1. Enable the `pg_net` extension. `20261102040000_phase3_platform.sql` creates it when it is available.
2. Run the push migrations.
3. `insert into push_config (url, secret) values ('https://app.workchime.app', '<PUSH_SECRET>');`

The URL must be reachable from Supabase, so pushes cannot reach a `localhost` dev server. Use a deployed app or a tunnel.

Mobile: the Expo/EAS project id comes from `mobile/app.json` (`extra.eas.projectId`). Android FCM needs `google-services.json` (or `GOOGLE_SERVICES_JSON` in `mobile/app.config.js`). The iOS `voip` background mode is declared in `app.json`. See [Mobile app](mobile-app.md).

## Platform differences

| | Web | Desktop (Electron) | Mobile (Expo) |
| --- | --- | --- | --- |
| App closed | Web Push through `sw.js` | Not supported: `pushSupported()` returns false when `window.workchime` exists. The app keeps running in the tray instead. | Expo push (APNs/FCM). VoIP/CallKit on iPhone. Data-only call messages on Android. |
| App open, unfocused | System `Notification` | System `Notification` (Electron native) | OS banner, no sound |
| Incoming call | Ring dialog and system notification | Separate always-on-top ring window | Ring screen, CallKit (iOS) or full-screen screen (Android) |
| Badge | Tab title | Dock, taskbar overlay or Linux count, plus tray tooltip | App icon badge |
| Expo Go | n/a | n/a | No push or native calls (`isExpoGo`) |

## Code map

- [store.tsx](../src/components/chat/store.tsx): toasts, system notifications, chime, ring handling, saved notifications, meeting alerts, tab title
- [Chat.tsx](../src/components/chat/Chat.tsx): `Toasts`, the enable-notifications banner, DND menu (`pauseNotifications`), rail and desktop badge, `ActivityList`
- [Modals.tsx](../src/components/chat/Modals.tsx): per-conversation notify level and mute
- [Huddle.tsx](../src/components/chat/Huddle.tsx): ring dialog (silent in DND), desktop ring actions
- [Projects.tsx](../src/components/chat/Projects.tsx): marks a task's notifications read when the task is opened
- [src/lib/push.ts](../src/lib/push.ts): `enablePush`, `signOut`, `focusApp`, `window.workchime` typings
- [src/lib/supabase.ts](../src/lib/supabase.ts): `inDnd`, `mentionsMe`, `AppNotification`
- [public/sw.js](../public/sw.js): service worker for push display, rings and click routing
- [src/app/api/push/send/route.ts](../src/app/api/push/send/route.ts): fan-out to Web Push, Expo and APNs
- [src/lib/apns.ts](../src/lib/apns.ts): PushKit VoIP sender
- [src/app/manifest.ts](../src/app/manifest.ts): makes the web app installable (iOS Web Push)
- [mobile/lib/push.ts](../mobile/lib/push.ts): token registration, Android channels, `routeFor`
- [mobile/app/_layout.tsx](../mobile/app/_layout.tsx): `Signals` / `PushSignals` (tap handling)
- [mobile/app/(tabs)/activity.tsx](<../mobile/app/(tabs)/activity.tsx>): Activity tab
- [mobile/app/(tabs)/you.tsx](<../mobile/app/(tabs)/you.tsx>): pause and resume notifications, OS settings link
- [mobile/lib/store.tsx](../mobile/lib/store.tsx): saved notifications, icon badge
- [mobile/lib/callkit.ts](../mobile/lib/callkit.ts): VoIP token handler, CallKit
- [desktop/main.js](../desktop/main.js), [desktop/preload.js](../desktop/preload.js): tray, ring window, badge bridge
- Migrations: [20261103000000_push_notifications.sql](../supabase/migrations/20261103000000_push_notifications.sql), [20261103010000_cancel_ring.sql](../supabase/migrations/20261103010000_cancel_ring.sql), [20261110000000_ring_handled.sql](../supabase/migrations/20261110000000_ring_handled.sql), [20261111000000_mobile_push.sql](../supabase/migrations/20261111000000_mobile_push.sql), [20261112000000_voip_push.sql](../supabase/migrations/20261112000000_voip_push.sql), [20261104030000_task_notifications.sql](../supabase/migrations/20261104030000_task_notifications.sql)

## Limitations and notes

- **Push needs a reachable URL.** `push_to()` and `email_to()` return without doing anything when `pg_net` is missing or `push_config` has no row, so local setups get no pushes and no errors.
- **`pg_net` is fire-and-forget.** The database never sees whether `/api/push/send` succeeded. Failures only show up in the Next.js server logs and the `net._http_response` table.
- **Rules are implemented twice.** The client (`store.tsx`) and the database (`push_message()`) each implement the mute, DND and notify-level rules. A change to one must be mirrored in the other.
- **Thread replies differ slightly.** In the database follower branch, `cm.notify <> 'nothing'` applies even when the level is `default`. The client checks `mem.notify === "nothing"` the same way. Thread replies therefore ignore the `mentions` level and notify all followers.
- **Task comments are push-only.** They create no saved notification and no in-app toast.
- **Meetings have no push ring.** Meeting starts ring only in clients that are open. Closed apps only see the bot announcement message if it mentions them.
- **The Activity list is capped.** It shows only the latest 50 mention messages and 100 saved notifications. Saved notifications are never deleted automatically. Users can delete their own under RLS, but no UI does this.
- **DND doesn't stop email.** A task assignment during DND still sends the assignment email and creates the saved notification. Only the push and toast are suppressed.
- **Undocumented env var.** `EXPO_ACCESS_TOKEN` is read by the push route but is missing from `.env.example`.
- **No permission banner on mobile.** Mobile requests permission on its own after sign-in. If the user denies it, nothing asks again. They have to use **You > Notification settings**.
