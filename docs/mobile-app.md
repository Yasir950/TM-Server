# Mobile app (iOS and Android)

The mobile app in [mobile/](../mobile) is a native React Native client built with Expo (SDK 58, React Native 0.88,
React 19.3, expo-router). It covers the signed-in app only; the marketing site stays on the web. It talks directly to the
same Supabase project as the web app, uses the web app's API routes for a few server-side features, and its calls
interoperate with web and desktop. Bundle id / package: `app.workchime.mobile`, URL scheme `workchime`.

## What users can do

Summarised from [mobile/README.md](../mobile/README.md) and the screens below:

- Sign in and sign up through the browser (email and an emailed code, no password; see [Authentication](authentication.md)); create a workspace, join with an invite, or find one by handle; belong to several workspaces, choosing one on the workspace picker after signing in and switching back to it from Home (tap the workspace name) or the You tab, one workspace at a time.
- Home with search, Threads, Saved, Reminders, Meetings, Projects, My tasks, then Starred / Channels / DMs with unread and mention badges.
- Conversations with realtime messages, formatting, threads, reactions, edit/delete/pin/save/mark unread, image/video/file
  uploads, voice clips, @mention and /command autocomplete, drafts, link previews, Block Kit and call summaries.
- Channel details, browse/create channels, incoming webhooks, Canvas with checklists.
- Meet calls and scheduled meetings, projects and tasks, company/admin/super admin tools, push notifications and an app icon badge.

### Feature parity with web

| Feature | Mobile | Notes |
| --- | --- | --- |
| [Channels and DMs](channels-and-dms.md), [Messaging](messaging.md) | Yes | Group DMs up to 9 people including you |
| [Slash commands](slash-commands.md) | Yes | [lib/commands.ts](../mobile/lib/commands.ts); `/summarize` calls `${WEB_URL}/api/ai/summarize` |
| [Clips](clips.md) | Partial | Voice clips recorded in-app; video clips via the system camera; no screen-recorded clips; no waveform peaks |
| [Canvas](canvas.md) | Yes | [canvas/[id].tsx](../mobile/app/canvas/[id].tsx) |
| [Huddles and calls](huddles-and-calls.md) | Yes (dev/EAS builds only) | Adds speaker toggle, flip camera, CallKit / full-screen Android ring |
| [Meetings](meetings.md) | Yes | |
| [Projects and tasks](projects-and-tasks.md) | Yes | Board shows one status column at a time. No automation settings, reports or development links; [integrations](integrations.md) are connected on the web |
| [Companies and members](companies-and-members.md) | Yes | Invite links shared from the phone |
| [Admin console](admin-console.md) | Yes | Plan and usage, analytics, roles, retention, workflows, DLP, Events API; upgrade request via `${WEB_URL}/api/contact` |
| [Super admin](super-admin.md) | Yes | |
| [AI features](ai-features.md) | `/summarize` only | Admin toggle for AI summaries is shown |
| [Employee tracking](employee-tracking.md) | No | No tracking code in `mobile/` |
| [Notifications](notifications.md) | Yes | Expo push, PushKit VoIP on iOS |

## How it works

### Startup and navigation

1. [index.js](../mobile/index.js) loads [lib/callkit.ts](../mobile/lib/callkit.ts) first (only when native calls are supported),
   so incoming-call pushes can be handled headless, then `expo-router/entry`.
2. [app/_layout.tsx](../mobile/app/_layout.tsx) keeps the splash screen up until the Inter font and the saved session are
   ready. If a saved session can't be renewed (no connection), it shows "Can't connect to Workchime" until it can, not
   `SignIn`. With no session it renders `SignIn`; otherwise `ChatProvider` → `CallProvider` → a `Stack` of all screens, plus
   `CallOverlays` (incoming call sheet and in-call bar) outside Expo Go. Expo Go shows a yellow banner
   "Expo Go preview: calls and push notifications are disabled."
3. `Signals` registers push (`enablePush`, not in Expo Go), accepts invite deep links `workchime://app?invite=<token>` via
   the `accept_invite` RPC, and routes tapped notifications: a call push still within `expires` opens `/call/<channel>?from=…`,
   an expired one opens the conversation.
4. [(tabs)/_layout.tsx](../mobile/app/(tabs)/_layout.tsx) defines four tabs: Home (titled with the company name, with a
   "+" header button), DMs (badge: unread DMs), Activity (badge) and You.

### Data layer

- [lib/supabase.ts](../mobile/lib/supabase.ts): Supabase client with `AsyncStorage` session persistence and
  `detectSessionInUrl: false`. Token auto-refresh runs only while the app is active, or during a call (`keepAuthForCall`) so
  the call's Realtime channel does not drop after about an hour. Also holds type mirrors of the web types and helpers
  (`meetingEnd`, `inDnd`, `fmtBytes`…).
- [lib/store.tsx](../mobile/lib/store.tsx): `ChatProvider`, "same queries as the web store". Loads profiles, memberships,
  `unread_counts`, `channel_previews`, companies, `company_directory`, `is_super_admin`, plans, channels (all company
  channels for super admins), DM members, `thread_unreads`. Realtime channels `global`, `online` (presence),
  `notifications`, `meetings`, `projects`. On return from background it catches up and re-reports presence. Like the web,
  it calls `fire_reminders` and `fire_meetings` while open. It also sets the app icon badge from unread DMs and mentions.
- [lib/calls.tsx](../mobile/lib/calls.tsx) / [calls-impl.tsx](../mobile/lib/calls-impl.tsx): call state (see [Huddles and calls](huddles-and-calls.md)).
- [lib/push.ts](../mobile/lib/push.ts): push registration and routing (see [Notifications](notifications.md)).

### `EXPO_PUBLIC_WEB_URL`

Required; the app throws at startup if it is missing or is not a bare HTTP(S) origin (no path, query or fragment).
`WEB_URL` is used for `/api/turn`, `/api/ai/summarize`, `/api/unfurl`, `/api/contact`, auth callbacks and shared links.
`webAppUrl()` appends `/app` only for `http:` origins (local development server), and uses the host root for `https:`
(production `https://app.workchime.app`).

### Expo Go vs development build

[lib/runtime.ts](../mobile/lib/runtime.ts):

| Flag | True when |
| --- | --- |
| `isExpoGo` | Running in the Expo Go store client (no dev launcher) |
| `supportsNativeCalls` | Not Expo Go, not web, and `NativeModules.WebRTCModule` exists |
| `supportsNativePush` | Not Expo Go and not web |

Expo Go runs the core screens; calls, CallKit/VoIP and push are disabled (the call route shows "Calls are unavailable in
Expo Go…"). A development build (`eas build --profile development`, then `npx expo start --dev-client`) enables everything.

## Screen map

| File | Route | Purpose |
| --- | --- | --- |
| `(tabs)/index.tsx` | `/` | Home: search bar, Threads/Saved/Reminders/Meetings/Projects/Tasks shortcuts, starred, channels, DMs |
| `(tabs)/dms.tsx` | `/dms` | Recent DMs with previews, and everyone else to start one with |
| `(tabs)/activity.tsx` | `/activity` | Mentions and task notifications timeline |
| `(tabs)/you.tsx` | `/you` | Status, pause notifications, profile, switch workspace, company, admin, super admin |
| `c/[id].tsx` | `/c/:id` | Conversation; `?m=` scrolls to a message |
| `t/[id].tsx` | `/t/:id` | Thread (parent + replies); `?c=` channel |
| `details/[id].tsx` | `/details/:id` | Channel details, members, pins, files, incoming webhooks |
| `member/[id].tsx` | `/member/:id` | Profile with Message button; admin tools for admins |
| `browse.tsx` | `/browse` | Browse and join channels |
| `new-channel.tsx` | `/new-channel` | Create a channel (modal) |
| `new-dm.tsx` | `/new-dm` | New 1:1, self or group DM (modal) |
| `search.tsx` | `/search` | Jump to conversation/person, full-text search with `from: in: before: after: on: has: is:` modifiers |
| `saved.tsx` | `/saved` | Saved messages |
| `threads.tsx` | `/threads` | Followed threads with unread reply counts |
| `reminders.tsx` | `/reminders` | Reminders (also via `/remind`) |
| `status.tsx` | `/status` | Set a status (modal) |
| `profile.tsx` | `/profile` | Edit profile, photo, email |
| `meetings.tsx` | `/meetings` | Meetings list |
| `schedule.tsx` | `/schedule` | Schedule a meeting (modal); `?c=` preselects |
| `call/[id].tsx` | `/call/:id` | Full-screen call; `?from=` shows Answer/Decline first, `?video=1` joins with the camera on |
| `canvas/[id].tsx` | `/canvas/:id` | Channel canvas with checklists |
| `projects.tsx` | `/projects` | Project list |
| `new-project.tsx` | `/new-project` | Create a project (modal) |
| `project/[id].tsx` | `/project/:id` | Project board (one status tab at a time, search, filters) |
| `project-settings/[id].tsx` | `/project-settings/:id` | Project people and details |
| `new-task.tsx` | `/new-task` | Create a task; `?p=` project, `?s=` status (modal) |
| `task/[id].tsx` | `/task/:id` | Task detail |
| `tasks.tsx` | `/tasks` | My tasks (assigned or reported) |
| `workspace.tsx` | `/workspace` | Add a company (modal) |
| `company.tsx` | `/company` | People directory and company settings |
| `invite.tsx` | `/invite` | Invite people: one single-use link per email (modal) |
| `admin.tsx` | `/admin` | Admin console port |
| `super-admin.tsx` | `/super-admin` | Platform-wide companies and users |

## Configuration

| Variable / file | Purpose |
| --- | --- |
| `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Same values as the web app ([.env.example](../mobile/.env.example)) |
| `EXPO_PUBLIC_WEB_URL` | Web app origin (see above); set it in the EAS build environment for cloud builds |
| `google-services.json` | FCM config; gitignored. [app.config.js](../mobile/app.config.js) reads it from the `GOOGLE_SERVICES_JSON` EAS file env var on cloud builds |
| `play-service-account.json` | Google Play submission key (eas.json) |
| `extra.eas.projectId` in [app.json](../mobile/app.json) | Written by `eas init`; used for Expo push tokens |

Backend prerequisites (from the README): migrations `20261111000000_mobile_push.sql` and `20261112000000_voip_push.sql`, a
deployed web app for `/api/push/send` (optional `EXPO_ACCESS_TOKEN`), APNs key and FCM v1 service account uploaded with
`eas credentials`, TURN keys on the web app, and `APNS_KEY_ID` / `APNS_TEAM_ID` / `APNS_PRIVATE_KEY` (and `APNS_TOPIC`) for
lock-screen calls on iOS. See [Setup and deployment](setup-and-deployment.md).

### Native configuration (app.json)

- iOS: iPhone only (`supportsTablet: false`; iPads run the iPhone app), background modes `audio`, `voip`, `remote-notification`; app group `group.app.workchime.mobile`;
  `RTCScreenSharingExtension = app.workchime.mobile.broadcast`; `ITSAppUsesNonExemptEncryption: false`.
- Android: permissions for mic, camera, Bluetooth, foreground services (microphone, media projection), full-screen intent,
  notifications, system alert window.
- Plugins: expo-router, datetimepicker, splash screen, expo-notifications (background remote notifications), image picker,
  expo-audio, `@config-plugins/react-native-webrtc`, `@bacons/apple-targets` (the [broadcast](../mobile/targets/broadcast)
  extension) and [plugins/withVoip.js](../mobile/plugins/withVoip.js).

### Builds and release ([eas.json](../mobile/eas.json))

| Profile | Output |
| --- | --- |
| `development` | Dev client, internal distribution |
| `preview` | Internal distribution, Android APK |
| `production` | Auto-incremented version (remote version source), Android app bundle |

Release: `eas build --profile production`, then `eas submit -p ios` / `-p android`. Android submission goes to the
`internal` track as a `draft`. Scripts in package.json: `start`, `android` (`expo run:android`), `ios`, `typecheck`.
Node 20+ is required; run `npx expo install --fix` after installing.

## Code map

- [mobile/app/](../mobile/app): expo-router screens (table above).
- [mobile/components/](../mobile/components): `SignIn`, `Composer`, `MessageRow`, `Conversation`, `BlockKit`, `CallOverlays`, `NativeCallScreen`, `Text`, `ui`.
- [mobile/lib/](../mobile/lib): `supabase.ts`, `store.tsx`, `runtime.ts`, `push.ts`, `commands.ts`, `calls.tsx`, `calls-impl.tsx`, `callkit.ts`.
- [mobile/plugins/withVoip.js](../mobile/plugins/withVoip.js), [mobile/targets/broadcast](../mobile/targets/broadcast): native glue.

## Limitations and notes

- The iPhone app shows no prices, upgrade buttons, pricing links or locked Pro features (`showsPlans` in [runtime.ts](../mobile/lib/runtime.ts)): Apple requires in-app purchase for those. Android shows them.
- Invite links are web URLs; opening them straight in the app needs universal links / app links, which are not set up.
- Orientation is locked to portrait and the UI style to light.
- app.json lists the app group entitlement and each `UIBackgroundModes` entry twice (harmless duplicates, likely from a plugin re-run).
- On Android 14+ users may need to allow "full-screen notifications" for the incoming-call screen the first time.
