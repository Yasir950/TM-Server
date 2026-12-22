# Architecture

Workchime (npm package `tm-server`) is a Slack-style team messaging product. One Next.js 16 deployment serves the
public website, the web app and the super-admin console. An Electron desktop app wraps that hosted web app, and an
Expo/React Native app is a separate native client. All three clients talk directly to one Supabase project (Auth,
Postgres with row-level security, Realtime, Storage). This page explains how the pieces fit together; each feature
has its own document, linked below.

## System overview

```mermaid
flowchart LR
  subgraph Clients
    WEB["Web app (browser / installed PWA)<br/>src/app/app + src/components/chat"]
    DESK["Desktop app (Electron)<br/>desktop/main.js loads the hosted web app"]
    MOB["Mobile app (Expo)<br/>mobile/"]
    SW["Service worker<br/>public/sw.js"]
  end

  subgraph Next["Next.js deployment (Vercel)"]
    PROXY["src/proxy.ts<br/>host-based routing"]
    SITE["(site) route group<br/>public website"]
    APP["/app page<br/>ChatProvider + Chat"]
    DAUTH["/desktop-auth page"]
    API["src/app/api/*<br/>route handlers"]
  end

  subgraph Supabase
    AUTH["Auth"]
    DB["Postgres + RLS<br/>RPCs, triggers, pg_cron"]
    RT["Realtime<br/>postgres_changes, presence, broadcast"]
    ST["Storage<br/>attachments, avatars, screenshots"]
  end

  EXT["External services<br/>Web Push, Expo push, APNs,<br/>Resend, Gemini / Anthropic, TURN"]

  WEB --> PROXY
  DESK -->|"loads WORKCHIME_URL"| PROXY
  PROXY --> SITE & APP & DAUTH & API
  WEB & DESK & MOB -->|"supabase-js (anon key + user JWT)"| AUTH & DB & RT & ST
  MOB -->|"EXPO_PUBLIC_WEB_URL"| API
  DB -->|"pg_net: push_config.url + X-Push-Secret"| API
  API --> EXT
  EXT -->|"Web Push"| SW
  SW -->|"postMessage / openWindow"| WEB
```

Key points:

- **No application server between clients and data.** The web, desktop and mobile clients query tables and call RPCs
  with `supabase-js` and the signed-in user's JWT. Authorization lives in RLS policies and `security definer`
  functions in [supabase/migrations](../supabase/migrations). See [Database](database.md).
- **API routes are for things the browser cannot do itself**: holding secrets (AI keys, TURN, Resend, VAPID, service
  role key), calling third parties, and receiving callbacks from the database over `pg_net`.
- **The database drives background delivery.** Triggers and `pg_cron` jobs call `push_to()`, `email_to()` and
  `tracking_daily()`, which `net.http_post` to `/api/push/send`, `/api/email/send` and `/api/tracking/cleanup` on the
  URL stored in the single `push_config` row, authenticated with the shared `PUSH_SECRET`. See
  [Notifications](notifications.md), [Email](email.md) and [Setup and deployment](setup-and-deployment.md).

## The three clients

| Client | Code | How it gets the UI | Talks to Supabase | Uses Next.js API routes |
| --- | --- | --- | --- | --- |
| Web | [src/app](../src/app), [src/components](../src/components) | Served by Next.js | Directly, [src/lib/supabase.ts](../src/lib/supabase.ts) | Same origin, relative `/api/...` |
| Desktop | [desktop/](../desktop) | `BrowserWindow` loading the hosted app URL (`runtime-config.json` or `WORKCHIME_URL`, default `http://localhost:3000/app`) | Through the loaded web app | Through the loaded web app; `main.js` itself polls `/api/version` |
| Mobile | [mobile/](../mobile) | Native React Native screens, bundled in the app | Directly, `mobile/lib/supabase.ts` (`EXPO_PUBLIC_SUPABASE_URL` / `_ANON_KEY`) | `EXPO_PUBLIC_WEB_URL` + `/api/turn`, `/api/ai/summarize`, `/api/unfurl`, `/api/contact`, `/api/webhooks/...` |

The desktop app is a thin shell: it adds a tray icon, a `workchime://` protocol for browser sign-in, an incoming-call
window, a taskbar/dock badge, auto-update (electron-updater) and the activity-tracker screen capture. The web app
detects it through `window.workchime` (exposed by `desktop/preload.js`; the type is declared in
[src/lib/push.ts](../src/lib/push.ts)) and feature-detects each bridge method, because older desktop builds lack some.
See [Desktop app](desktop-app.md).

The mobile app reimplements the UI natively but shares the database, RPCs, realtime channel names and call
signalling with the web app, so calls and messages interoperate. See [Mobile app](mobile-app.md).

## Next.js app structure

Next.js 16 with the App Router. Note that `src/proxy.ts` is this version's middleware file (the older name was
`middleware.ts`); read `node_modules/next/dist/docs/` before changing framework-level code (see
[AGENTS.md](../AGENTS.md)).

```
src/
  proxy.ts                 host-based routing (middleware)
  app/
    layout.tsx             root layout: Inter + Geist Mono fonts, metadata, viewport/theme colour
    globals.css            Tailwind v4 + brand tokens
    manifest.ts            PWA manifest
    icon.svg, apple-icon.png, opengraph-image.tsx
    not-found.tsx          404 with the site header/footer
    (site)/                public website: /, /features, /pricing, /download, /contact, /reviews,
                           /privacy, /terms, /delete-account
    app/                   the web app: page.tsx (auth gate + ChatProvider + Chat), loading.tsx
    desktop-auth/          browser half of desktop sign-in
    api/                   route handlers (table below)
  components/
    Auth.tsx               sign in / sign up / reset / desktop sign-in button
    ui.tsx, icons.tsx      shared UI primitives and inline icon set
    site/                  public website components
    chat/                  everything inside the app (store, layout, feature views)
  lib/                     shared modules (supabase client and types, domains, push, mailer, AI, plans, ...)
public/
  sw.js                    service worker (Web Push)
  call.html                shell page for the pop-out call window (served at /call)
  asset/                   app icon and logos
```

### Route groups and pages

| Route | File | Purpose | Doc |
| --- | --- | --- | --- |
| `(site)` group | [src/app/(site)/layout.tsx](../src/app/(site)/layout.tsx) | Public marketing pages with shared header/footer. Mounts `AppOnly`, which forwards the desktop app, installed PWAs and old `/?c=…`-style links to the app origin. | [Public website](public-website.md) |
| `/app` | [src/app/app/page.tsx](../src/app/app/page.tsx) | The web app. On production app/admin hosts it is reached at `/` through a rewrite. | [Authentication](authentication.md) |
| `/desktop-auth` | [src/app/desktop-auth/page.tsx](../src/app/desktop-auth/page.tsx) | Signs the user in in the browser, calls `/api/desktop-auth`, then opens `workchime://auth?state=…&token_hash=…`. | [Desktop app](desktop-app.md) |
| `/call` | [public/call.html](../public/call.html) via rewrite in [next.config.ts](../next.config.ts) | Blank window the app fills in when a call is popped out. | [Huddles and calls](huddles-and-calls.md) |
| `/home` | [next.config.ts](../next.config.ts) | Permanent redirect to `/`. | |

### What `/app` does on load

[src/app/app/page.tsx](../src/app/app/page.tsx) is a client component wrapped in `Suspense`:

1. If the URL has `?token_hash=…&type=…` (links from the auth email templates), it calls `supabase.auth.verifyOtp`
   itself, so emails only ever link to the app's own domain. A recovery token switches to the "set new password"
   screen. If `localStorage["tm-after-confirm"]` holds a same-origin URL (sign-up started on `/desktop-auth`), it
   returns there.
2. It reads the session and subscribes to auth changes.
3. Signed-out visitors on a host that is not the app/admin host, with no query/hash, outside the desktop app and not
   in standalone PWA mode, are sent to the public site (`/`).
4. Signed-in users: it calls `is_super_admin()`. Super admins on the app host are moved to the admin origin; everyone
   else on the admin host is moved to the app origin (query and hash preserved). If the target origin is not
   configured, it shows an error with a Sign out button.
5. Otherwise it renders `<ChatProvider session><Chat/></ChatProvider>`, keyed by user id so switching accounts
   remounts everything.

### API routes

All route handlers live under [src/app/api](../src/app/api). Details are in the feature docs.

| Route | Caller | Auth | Feature doc |
| --- | --- | --- | --- |
| `POST /api/ai/summarize`, `POST /api/ai/rewrite` | Web, mobile | User JWT (Bearer) | [AI features](ai-features.md) |
| `GET /api/turn` | Web, mobile | User JWT | [Huddles and calls](huddles-and-calls.md) |
| `GET /api/unfurl` | Web, mobile | None (private-address guard) | [Messaging](messaging.md) |
| `POST /api/webhooks/[token]` | External systems | Token in URL | [Integrations](integrations.md) |
| `GET/POST /api/scim/v2/Users`, `GET/PATCH/PUT/DELETE /api/scim/v2/Users/[id]` | Identity providers | `SCIM_TOKEN` | [Integrations](integrations.md) |
| `POST /api/push/send` | Database (`pg_net`) | `X-Push-Secret` | [Notifications](notifications.md) |
| `POST /api/email/send` | Database (`pg_net`) | `X-Push-Secret` | [Email](email.md) |
| `POST /api/tracking/cleanup` | Database (`pg_net`) | `X-Push-Secret` | [Employee tracking](employee-tracking.md) |
| `POST /api/invites/email` | Web | User JWT | [Companies and members](companies-and-members.md) |
| `POST /api/contact` | Site form, in-app upgrade request, mobile | | [Plans and billing](plans-and-billing.md), [Public website](public-website.md) |
| `POST /api/reviews` | Site review form | | [Public website](public-website.md) |
| `GET/POST /api/announce` | Super admin console | Super-admin RPC checks | [Super admin](super-admin.md) |
| `POST /api/desktop-auth` | `/desktop-auth` page | User JWT, needs service role key | [Desktop app](desktop-app.md) |
| `GET /api/version` | Desktop `main.js` | None | This page |

#### `GET /api/version`

[src/app/api/version/route.ts](../src/app/api/version/route.ts) returns
`{ "version": <string|null> }` with `Cache-Control: no-store`. The value is the first of `VERCEL_DEPLOYMENT_ID`,
`VERCEL_GIT_COMMIT_SHA`, `NEXT_DEPLOYMENT_ID`, or `null` (local development). The desktop app polls it (every five
minutes, see `desktop/main.js`) and reloads its window while the user is idle when the deployed version changes, so
desktop users pick up new web deployments without reinstalling.

## Multi-domain routing

Production uses three origins from one deployment:

| Section | Env var | Production value (from `.env.example`) | Serves |
| --- | --- | --- | --- |
| `site` | `NEXT_PUBLIC_SITE_URL` | `https://workchime.app` | Public website |
| `app` | `NEXT_PUBLIC_APP_URL` | `https://app.workchime.app` | The web app at `/` |
| `admin` | `NEXT_PUBLIC_ADMIN_URL` | `https://admin.workchime.app` | The same app, gated to super admins |

### `src/lib/domains.ts`

[src/lib/domains.ts](../src/lib/domains.ts) parses those variables:

- `getDomainUrls()` returns each configured origin, or `null` when unset. It throws if a value is not `http(s)` or has
  a path, query or fragment.
- `getDomainSection(host)` maps a request host to `site` / `app` / `admin`, or `null` when no origin matches (for
  example `localhost:3000` with the variables blank).
- `domainHref(section, path)`, `appPath(path)` and `appHref(path)` build links. `appPath` prefixes `/app` only when
  no app origin is configured, so production links use the app-domain root and local development keeps `/app`.
- `getAuthCookieDomain()` validates `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` (must look like `.workchime.app`).

### `src/proxy.ts`

[src/proxy.ts](../src/proxy.ts) runs on every request except `_next/static`, `_next/image` and `favicon.ico`.
When the host matches no configured section it does nothing, which is the local-development case.

```mermaid
flowchart TD
  R[Request] --> S{getDomainSection host}
  S -- null --> N[pass through]
  S -- site --> A{path is /app, /desktop-auth, /call,<br/>/manifest.webmanifest, /sw.js?}
  A -- yes --> RA[redirect to app origin<br/>/app becomes /]
  A -- no --> Q{path is / with a query?}
  Q -- yes --> RQ[redirect to app origin, keep query]
  Q -- no --> N
  S -- app or admin --> B{path is /app?}
  B -- yes --> RB[redirect to same origin /]
  B -- no --> P{public path?<br/>/features /pricing /contact /download<br/>/privacy /delete-account /reviews}
  P -- yes --> RP[redirect to site origin]
  P -- no --> H{path is /?}
  H -- yes --> RW[rewrite to /app]
  H -- no --> N
```

The admin host serves the same `/app` page. [Chat.tsx](../src/components/chat/Chat.tsx) checks
`getDomainSection(location.host) === "admin"`: non-super-admins see "Super-admin access is required for this domain",
and super admins land on the platform overview (`SuperAdminView standalone`) until they choose to open a company.

### Shared session across subdomains

When `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` is set, [src/lib/supabase.ts](../src/lib/supabase.ts) gives the Supabase client
a custom storage adapter that keeps the session in cookies on that parent domain instead of `localStorage`:

- Cookie names `workchime-auth-<key>-<n>` plus a `-count` cookie; values are URI-encoded and split into 3000-character
  chunks, at most 20 chunks (it throws if the session is larger).
- `Path=/; Max-Age=31536000; SameSite=Lax`, plus `Secure` over HTTPS.
- Not `HttpOnly`, because the browser client must read it. Any script on any subdomain can read the session, so only
  set this when every subdomain is trusted.

This is what lets the role-based redirect between `app.` and `admin.` keep the user signed in. Without the variable,
the client uses the supabase-js default (`localStorage`, per origin).

## Client state layer

### `src/lib/supabase.ts`

[src/lib/supabase.ts](../src/lib/supabase.ts) is imported by almost every client file. It:

- Creates the single browser `supabase` client from `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- Exports `openedFromRecoveryLink`, computed before supabase-js consumes the URL hash.
- Saves `?invite=<token>` to `localStorage["tm-invite"]` so an invite survives sign-up and email confirmation
  (accepted later by `InviteFromUrl` in [Company.tsx](../src/components/chat/Company.tsx)).
- Declares the shared row types: `Profile`, `Role`, `Company`, `Plan`/`PlanId`, `Member`, `Channel`, `Membership`,
  `Message`, `Attachment`, `Block` (Block Kit subset plus a `call` summary block), `Reaction`, `Reminder`, `Meeting`,
  `Invitee`, `Project`, `ProjectMember`, `Task`, `TaskComment`, `TaskActivity`, `AppNotification`, `Webhook`,
  `Workflow`.
- Small helpers: `isAdmin`, `displayName`, `activeStatus`, `inDnd`, `mentionsMe`, `meetingEnd`, `meetingLive`,
  `fmtBytes`, and `uploadImage` (JPG/PNG/WebP up to 5 MB into the public `avatars` bucket).

### `ChatProvider` and `useChat`

[src/components/chat/store.tsx](../src/components/chat/store.tsx) is a React context that holds the whole signed-in
session's state. Components read it with `useChat()`. There is no external state library.

**Initial load (`reload`)** runs in parallel: `profiles`, the user's `channel_members` rows, RPCs `unread_counts`,
`channel_previews`, `company_directory`, `is_super_admin`, `thread_unreads`, plus `companies` and `plans`. It then
loads the current company's channels (all of them for super admins, otherwise only the ones the user is a member of)
and DM membership lists. Only the current company's people and conversations are kept. Super admins get role `owner`
in their own profile. `reload` is called again on membership/company changes and after `switchCompany` (RPC
`switch_company`).

**State it exposes** (abridged): `me`, `profiles`, `company`, `plan`, `companies`, `members`, `superAdmin`,
`channels`, `memberships`, `dmMembers`, `unread`, `threadUnread`, `previews`, `online`, `away`, `activeId`, `thread`,
`focusId`, `view`, `query`, call state (`huddle`, `huddles`, `ring`, `ringing`, `huddleResume`, `huddleElsewhere`),
`toasts`, `meetings`, `projects`, `projectId`, `taskId`, `notifications`, and the right-pane selections `memberCard`
and `channelDetails`. Actions include `setActive`, `setThread`, `setView`, `markRead`, `markUnread`,
`markThreadRead`, `updateMembership`, `switchCompany`, `setHuddle`, `inviteToHuddle`, `dismissRing`, `openProject`,
`openTask`, `markNotificationsRead`, `reloadMeetings`, `reloadProjects` and `channelTitle`.

**Views.** The main pane shows either the active conversation or one full-pane `View`:

`threads`, `saved`, `search`, `reminders`, `meetings`, `projects`, `tasks`, `admin`, `tracking`, `members`,
`company`, `platform`.

`setView` clears the thread and channel-details pane; `setActive` clears the view and remembers the conversation in
`localStorage["tm:active"]`, which is reopened on the next load.

**Deep links.** After the first load, `openLink` reads `?c=<channel>&m=<message>&t=<thread>`, `?task=<id>` and
`?ring=<channel>&from=<user>&where=<label>` (push-notification clicks and shared links), then replaces the URL with
`appPath("/")`. The service worker forwards notification clicks to an open window with `postMessage({type:"open"})`,
which goes through the same `openLink`.

**Realtime subscriptions** opened by the provider:

| Channel name | Kind | Purpose |
| --- | --- | --- |
| `global` | `postgres_changes` on `messages` (INSERT/UPDATE), `channel_members` (own rows), `channels` (UPDATE), `profiles`, `company_members` | Unread counts, previews, thread unread, in-app toasts and system notifications, membership/profile refresh |
| `online` | Presence keyed by user id, payload `{ away }` | Online and away sets; `away` follows `document.visibilityState` |
| `huddles` | Presence (`{ channel, tab, at }`) and broadcast events `ring`, `decline`, `cancel`, `ring-handled`, `leave-call` | Who is in which call, ringing, multi-tab/device hand-off |
| `meetings` | `postgres_changes` on `meetings`, `meeting_invitees` | Reload meetings |
| `projects` | `postgres_changes` on `projects`, `project_members` | Reload projects |
| `notifications` | `postgres_changes` INSERT/UPDATE on `notifications` for the user | Task-assignment notifications |

Per-conversation subscriptions live in the views:

- [useMessages.ts](../src/components/chat/useMessages.ts) loads 50 messages per page (or a whole thread) and
  subscribes to `msgs:<channel>:<thread|root>` for `messages` INSERT/UPDATE and `reactions` INSERT/DELETE.
- [ChannelView.tsx](../src/components/chat/ChannelView.tsx) and [ThreadPanel.tsx](../src/components/chat/ThreadPanel.tsx)
  share a broadcast channel `typing:<channelId>` ([typing.tsx](../src/components/chat/typing.tsx), joined per view and
  removed when the last leaves); thread keystrokes carry `thread`. A keystroke broadcasts at most every 2.5 s; a typer
  is shown for 4 s, or until they post a message.

**Other provider behaviour.**

- Calls `enablePush()` on mount (see below) and listens for service-worker messages.
- Polls `fire_reminders()` and `fire_meetings()` every 30 s, so reminders and meeting announcements work even where
  `pg_cron` is not scheduled.
- Checks meetings every 5 s to give a heads-up 5 minutes before and ring invitees at the start (within 10 minutes).
- Coordinates calls across tabs of one browser with a `BroadcastChannel`, and saves the call in `sessionStorage`
  (`tm:huddle-resume`, valid 60 s) so a reload rejoins it.
- Sets `document.title` to `(<mentions>) Workchime` or `• Workchime` for unread.
- Plays a generated two-note chime (Web Audio) for alerts; no audio asset is used.

Feature details: [Messaging](messaging.md), [Channels and DMs](channels-and-dms.md),
[Huddles and calls](huddles-and-calls.md), [Meetings](meetings.md), [Notifications](notifications.md),
[Projects and tasks](projects-and-tasks.md).

## Layout: `Chat.tsx`

[src/components/chat/Chat.tsx](../src/components/chat/Chat.tsx) is the app frame. Before the frame it handles three
special cases: admin host without super-admin rights (error), super admin without a company or on the admin host
(platform console, [Super admin](super-admin.md)), and a user with no company (`Onboarding`,
[Companies and members](companies-and-members.md)).

```mermaid
flowchart TB
  subgraph Chat["Chat (dark RAIL background)"]
    DUB[DesktopUpdateBar]
    AT[ActivityTracker]
    TB["TopBar: app menu, search (Ctrl/Cmd+G) + switcher button (Ctrl/Cmd+K),<br/>profile menu (status, pause notifications, sign out)"]
    subgraph Row
      RAIL["Rail: company logo, Home, DMs, Activity,<br/>Tasks, Saved, Reminders, Tracker*, Admin*"]
      SB["Sidebar: lists for the selected tab"]
      MAIN["main: View or ChannelView or Empty"]
      PANE["Right pane: ThreadPanel | ChannelDetails | MemberCard"]
    end
    OVER["Overlays: QuickSwitcher (Ctrl/Cmd+K), TaskDialog,<br/>Huddle, HuddleElsewhere, IncomingHuddle,<br/>InviteFromUrl, Toasts"]
  end
```

- **Rail.** A Slack-style app rail with three tabs that switch the sidebar (`home`, `dms`, `activity`) and buttons
  that open views (`tasks`, `saved`, `reminders`, and for admins `admin`; `tracking` for admins on a plan with
  `employee_tracking`, or for a tracked member). It computes badge counts (DM unread, mentions including thread
  mentions and unread task notifications, a dot for other unread channels) and passes them to the desktop
  taskbar/dock badge via `window.workchime.badge`. Muted and archived channels are excluded.
- **Responsive behaviour.** On phones one pane is visible at a time and the rail becomes a bottom tab bar. From `md`
  up the rail is a left column. The right pane docks beside `main` from `lg` up and replaces it below `lg`. Safe-area
  insets are respected (`viewportFit: "cover"` in the root layout).
- **TopBar app menu** offers the desktop installers (`DESKTOP_WIN_URL` / `DESKTOP_MAC_URL` in
  [src/lib/brand.ts](../src/lib/brand.ts)); `DesktopUpdateBar` asks desktop builds older than
  `DESKTOP_AUTO_UPDATE_SINCE` (1.5.0) to install once from `DESKTOP_RELEASE`.
- **Sidebar** shows an "Enable notifications" banner while the browser permission is still `default`.

Main-pane components per feature: `Views.tsx` (threads, saved, search, reminders, quick switcher, status),
`Meetings.tsx`, `Projects.tsx`, `Admin.tsx` / `AdminPlatform.tsx` / `Plan.tsx`, `Tracking.tsx`, `SuperAdmin.tsx`,
`Company.tsx`, `ChannelView.tsx` with `Composer.tsx`, `RichEditor.tsx`, `MessageItem.tsx`, `BlockKit.tsx`,
`Canvas.tsx`, `Clips.tsx`, `Summarize.tsx`, `ThreadPanel.tsx`, and `Huddle.tsx` / `InCall.tsx` for calls.

## Shared UI: `ui.tsx` and `icons.tsx`

[src/components/ui.tsx](../src/components/ui.tsx):

- Branding: `Logo` (horizontal logo, `light` variant for dark backgrounds), `Mark` (app icon, optional animated
  sweep), `LoadingScreen`, `AppSkeleton`.
- People: `Avatar` (photo or initials on a colour picked from the user id, online/away dot), `StatusBadge`,
  `mentionUsers`.
- Containers: `Modal`, `SidePanel` (the docked right pane), `Tabs`.
- Dialog replacements: `askText`, `askConfirm`, `showAlert`. These replace `window.prompt/confirm/alert`, which
  Electron does not support (`prompt`) and which browsers can silently suppress.
- Loading placeholders: `Skeleton`, `MessageSkeleton`, `CardSkeleton`, `RowSkeleton`.
- `EmojiPopover` (emoji-picker-react), `useSignedUrl(path)` (signed URLs for private storage objects).
- Class-name constants `btn`, `btnGhost`, `input`.

[src/components/icons.tsx](../src/components/icons.tsx) holds inline Lucide-style stroke icons on a 24 px grid
(`Icon`, `IconName`), plus `ChannelIcon`/`channelIcon` (hash for public, lock for private, bubble for DMs). No icon
package is installed.

## Styling and theming

- Tailwind CSS v4 through `@tailwindcss/turbopack` (configured in [next.config.ts](../next.config.ts)).
- Colors follow [docs/DESIGN-PROPOSAL.md](DESIGN-PROPOSAL.md). [src/app/globals.css](../src/app/globals.css)
  registers the brand/role colors with `@theme inline` as `tm-*` utilities that read `--tm-*` variables
  (`tm-navy`, `tm-rail`, `tm-brand` `#0678f5`, `tm-blue` primary `#0563ce`, `tm-blue-dark`, `tm-blue-light`,
  `tm-on-blue`, `tm-cyan`, `tm-indigo`, `tm-ink`, `tm-card`, `tm-surface`, `tm-page`, `tm-line`, `tm-ring`,
  `tm-me`, and `tm-green` for status only). Tailwind's own `zinc-*` greys (and a few status tints) are overridden
  as variables too, so existing `text-zinc-500`-style classes follow the theme. Fonts are Inter (`--font-sans`) and
  JetBrains Mono (`--font-mono`) from `next/font/google` in [layout.tsx](../src/app/layout.tsx).
- Variable scopes: `:root` (light), `[data-theme="dark"]` on `<html>` (dark), `.tm-sidebar` (the navy sidebar:
  white names, `#c7cbf0` secondary text), `.tm-float` (menus and popovers get the page palette back, even inside
  the sidebar) and `.tm-light` (always light). Use `bg-tm-card` rather than `bg-white` for surfaces, and
  `text-tm-on-blue` for text on `bg-tm-blue`.
- Base layer gives every clickable element a pointer cursor; thin custom scrollbars; keyframe animations
  (`tm-fade-up`, `tm-fade`, `tm-pop`, `tm-slide-in`, `tm-rise` for call reactions) and helper classes such as
  `tm-raised`.
- The app chrome (top bar, rail, sidebar) is `bg-tm-rail`: `#0b105f` in light mode, `#080c3a` in dark.
  `RAIL = "#0b105f"` in [brand.ts](../src/lib/brand.ts) is still the PWA `theme_color`/`background_color` and the
  root viewport `themeColor`.
- Light and dark themes: Profile menu > Theme offers Light, Dark and System (System follows the device setting live,
  and is the default); the sun/moon button at the foot of the app rail flips between light and dark. The choice is
  remembered per device in `localStorage["tm-theme"]` (no key means System) ([lib/theme.ts](../src/lib/theme.ts)).
  Only the app route is themed; the public site stays light. [lib/theme-script.ts](../src/lib/theme-script.ts)
  applies a saved or system dark theme before first paint, and [app/app/page.tsx](../src/app/app/page.tsx) keeps it
  applied (not `<Chat>`, which unmounts while the app reloads, so its loading screen stays dark too).
- Dark-mode contrast: a remapped color is either text or a fill, not both. Solid red and `tm-green` fills under
  `text-white` get a deep shade in dark mode (globals.css), and text on a fill whose color isn't remapped (the
  amber badges) uses an unremapped dark color (`slate-950`).
- Touch screens: small icon buttons carry `tm-hit`, which gives them an invisible tap area of at least 44px under
  `(pointer: coarse)` without changing how they look.
- Brand source files are in `docs/01_Source` to `docs/06_Web_Assets`.

## PWA: manifest and service worker

[src/app/manifest.ts](../src/app/manifest.ts) makes the app installable: `display: "standalone"`, `start_url` from
`appPath("/")` (`/` in production, `/app` locally), icons from `public/asset/`. Installing matters on iOS, which only
delivers Web Push to home-screen apps.

[src/lib/push.ts](../src/lib/push.ts) `enablePush()` registers [public/sw.js](../public/sw.js) (scope `/`,
`updateViaCache: "none"`) once notification permission is granted, subscribes with `NEXT_PUBLIC_VAPID_PUBLIC_KEY`
(re-subscribing if the key changed), and saves the subscription with RPC `save_push_subscription`. It does nothing in
the desktop app (`window.workchime` present) or without a VAPID key. `signOut()` deletes the subscription
(`delete_push_subscription`) before signing out.

The service worker:

- `push` events with `kind` `call` show a ringing notification (Answer/Decline actions, vibration) until
  `expires`, then replace it with "Missed call"; `cancel` stops ringing and leaves a missed call; `handled` stops
  ringing when another device answered or declined. Other payloads become a normal notification with the given `tag`.
  Nothing is shown when an app window is focused, because the open app shows its own toast.
- `notificationclick` focuses an existing app window and posts `{type:"open", url}`, or opens a new window. Late
  answers open the conversation instead of ringing.
- It decides the app path by protocol: `/` on HTTPS, `/app` otherwise (local development).

See [Notifications](notifications.md).

## Build configuration: `next.config.ts`

[next.config.ts](../next.config.ts):

| Setting | Effect |
| --- | --- |
| `experimental.agentUpgrade: "security"` | Enables the Next.js CLI upgrade-reminder workflow described in [AGENTS.md](../AGENTS.md) |
| `cacheComponents: true` | Cache Components. [app/page.tsx](../src/app/app/page.tsx) notes that the page can stay alive hidden after a redirect, which is why it reads the query from `useSearchParams` |
| `partialPrefetching: true` | Partial prefetching of routes |
| `redirects` | `/home` to `/` (permanent) |
| `rewrites` | `/call` to `/call.html` |
| `turbopack.rules` | Runs `*.css` through `@tailwindcss/turbopack` |

## Code map

- [src/proxy.ts](../src/proxy.ts) — host-based redirects and rewrites.
- [src/lib/domains.ts](../src/lib/domains.ts) — origin parsing, link builders, cookie-domain validation.
- [src/lib/supabase.ts](../src/lib/supabase.ts) — Supabase client, cross-subdomain cookie storage, shared types.
- [src/lib/brand.ts](../src/lib/brand.ts) — app name, colours, desktop/store download URLs.
- [src/lib/push.ts](../src/lib/push.ts) — Web Push subscription, sign-out, `window.workchime` type.
- [src/app/layout.tsx](../src/app/layout.tsx) — root layout, fonts, metadata, viewport.
- [src/app/app/page.tsx](../src/app/app/page.tsx) — auth gate, email token verification, role-based host redirect.
- [src/app/desktop-auth/page.tsx](../src/app/desktop-auth/page.tsx) — browser half of desktop sign-in.
- [src/app/manifest.ts](../src/app/manifest.ts) — PWA manifest.
- [src/app/api/version/route.ts](../src/app/api/version/route.ts) — deployment id for desktop auto-reload.
- [src/components/chat/store.tsx](../src/components/chat/store.tsx) — `ChatProvider` / `useChat`, realtime, presence.
- [src/components/chat/useMessages.ts](../src/components/chat/useMessages.ts) — paged, live message lists.
- [src/components/chat/Chat.tsx](../src/components/chat/Chat.tsx) — app frame: rail, sidebar, panes, overlays.
- [src/components/ui.tsx](../src/components/ui.tsx), [src/components/icons.tsx](../src/components/icons.tsx) — shared UI.
- [src/app/globals.css](../src/app/globals.css) — Tailwind and brand tokens.
- [public/sw.js](../public/sw.js) — service worker.
- [next.config.ts](../next.config.ts) — framework configuration.

## Feature documents

| Area | Doc |
| --- | --- |
| Local setup, env vars, Supabase, deployment | [setup-and-deployment.md](setup-and-deployment.md) |
| Tables, RLS, RPCs, migrations | [database.md](database.md) |
| Sign-in, sign-up, password reset | [authentication.md](authentication.md) |
| Companies, invites, members, roles | [companies-and-members.md](companies-and-members.md) |
| Plans and limits | [plans-and-billing.md](plans-and-billing.md) |
| Channels and DMs | [channels-and-dms.md](channels-and-dms.md) |
| Messages, threads, reactions, files | [messaging.md](messaging.md) |
| Slash commands | [slash-commands.md](slash-commands.md) |
| Calls (Meet) | [huddles-and-calls.md](huddles-and-calls.md) |
| Scheduled meetings | [meetings.md](meetings.md) |
| Voice and video clips | [clips.md](clips.md) |
| Projects and tasks | [projects-and-tasks.md](projects-and-tasks.md) |
| Canvas | [canvas.md](canvas.md) |
| AI summaries and rewrite | [ai-features.md](ai-features.md) |
| Company admin console | [admin-console.md](admin-console.md) |
| Webhooks, workflows, Events API, SCIM | [integrations.md](integrations.md) |
| Platform operators | [super-admin.md](super-admin.md) |
| Activity tracker | [employee-tracking.md](employee-tracking.md) |
| Push and in-app notifications | [notifications.md](notifications.md) |
| Outgoing email | [email.md](email.md) |
| Marketing site | [public-website.md](public-website.md) |
| Electron app | [desktop-app.md](desktop-app.md) |
| Expo app | [mobile-app.md](mobile-app.md) |

## Limitations and notes

- The proxy's `publicPaths` set does not include `/terms`, so `/terms` on the app or admin host renders the site
  page there instead of redirecting to the site origin like the other public pages.
- `brand.ts` defaults the desktop installer links to `/download/Workchime-Setup.exe` and `/download/Workchime.dmg`,
  but there is no `public/download/` directory; without `NEXT_PUBLIC_DESKTOP_WIN_URL` / `_MAC_URL` those links 404.
- `DESKTOP_RELEASE` in `brand.ts` is a hard-coded GitHub releases URL, not configurable by env.
- The AI provider for Anthropic is hard-coded in [src/lib/ai.ts](../src/lib/ai.ts); see [AI features](ai-features.md).
- `useMessages` subscribes to reaction DELETE events without a channel filter, so every open conversation receives
  every reaction deletion the user can see and filters it client-side.
- `/api/unfurl` is unauthenticated. It checks only the first hostname against private ranges and then fetches with
  `redirect: "follow"`, so a redirect to a private address is not re-checked.
- All state lives in one context; any state change re-renders `useChat` consumers. There is no selector layer.
