# Workchime documentation

Workchime is a team messaging product: channels and DMs, threads, huddles and meetings, projects and tasks, and
admin tooling for companies. It is one Supabase backend shared by three clients:

- **Web** — Next.js 16 app in [`src/`](../src), served on three origins (public site, app, admin console).
- **Desktop** — Electron wrapper in [`desktop/`](../desktop) that loads the web app and adds tray, ringing and tracking.
- **Mobile** — Expo / React Native app in [`mobile/`](../mobile).

Database schema, security rules and server-side jobs live in [`supabase/migrations/`](../supabase/migrations).

## Start here

| Doc | What it covers |
| --- | --- |
| [Architecture](architecture.md) | How the pieces fit: clients, domains, state layer, realtime |
| [Setup and deployment](setup-and-deployment.md) | Local dev, every environment variable, Supabase, production deploy |
| [Database](database.md) | Migration timeline, tables, RLS, functions, triggers, storage |

## Features

### Accounts and organisations

| Doc | What it covers |
| --- | --- |
| [Authentication](authentication.md) | Sign up and sign in with an emailed code, desktop and mobile sign-in through the browser, account deletion |
| [Companies and members](companies-and-members.md) | Workspaces, invites, roles, removing users, SCIM |
| [Plans and billing](plans-and-billing.md) | Free and Pro limits, the trial, Stripe billing and upgrade prompts |

### Communication

| Doc | What it covers |
| --- | --- |
| [Channels and DMs](channels-and-dms.md) | Public/private channels, DMs, sidebar, unreads |
| [Messaging](messaging.md) | Composer, formatting, threads, reactions, mentions, files, saved, reminders, search |
| [Slash commands](slash-commands.md) | Every `/command`, its syntax and behaviour |
| [Huddles and calls](huddles-and-calls.md) | Audio/video huddles, ringing, screen share, TURN, native mobile calls |
| [Meetings](meetings.md) | Scheduled meetings |
| [Clips](clips.md) | Recorded clips |
| [Notifications](notifications.md) | In-app, desktop, Web Push, mobile and VoIP push |

### Work management

| Doc | What it covers |
| --- | --- |
| [Projects and tasks](projects-and-tasks.md) | Projects, tasks, assignees, task notifications |
| [Canvas](canvas.md) | Channel canvases |
| [AI features](ai-features.md) | Summaries and rewrite |

### Administration and platform

| Doc | What it covers |
| --- | --- |
| [Admin console](admin-console.md) | Company admin settings: members, guests, DLP, audit, retention, workflows |
| [Integrations](integrations.md) | Incoming webhooks, Block Kit, Events API, announcements, SCIM |
| [Super admin](super-admin.md) | Platform operator console on the admin origin |
| [Employee tracking](employee-tracking.md) | Activity tracker and screenshots |
| [Email](email.md) | Resend mailer, branded layout, Supabase Auth email |

### Clients and website

| Doc | What it covers |
| --- | --- |
| [Desktop app](desktop-app.md) | Electron app, preload bridge, builds and releases |
| [Mobile app](mobile-app.md) | Expo app, screens, Expo Go vs dev builds, EAS |
| [Public website](public-website.md) | Marketing pages, pricing, downloads, reviews, contact |

## Other contents of this folder

The numbered folders (`01_Source` … `06_Web_Assets`) and [`README.txt`](README.txt) are the Workchime brand kit:
logos, app icons, brand guidelines PDF, templates and web tokens. They are design assets, not code documentation.

## Keeping these docs current

Each feature doc ends with a **Code map** listing the files it describes. When you change one of those files, or add
a migration that touches a feature's tables, update the matching doc in the same commit.
