# Setup and deployment

How to run Workchime locally and deploy its parts: the Next.js web app (public site, app and super-admin console from one deployment), the Supabase backend, the Electron desktop app (built in GitHub Actions) and the Expo mobile app (built with EAS). See [Architecture](architecture.md) for how the parts fit together.

## Local development

### Prerequisites

- Node.js. CI builds the desktop app on Node 22.
- A Supabase project, hosted or local through the Supabase CLI (`supabase/config.toml`, `project_id = "TM-Server"`, Postgres 17).

### Web app

1. Apply **all** migrations in `supabase/migrations/` in filename order (24 files, `20261102000000_phase1_core_messaging.sql` to `20261221000000_invite_emails.sql`). Use `supabase db push` or the SQL editor.
2. Copy `.env.example` to `.env.local` and set at least `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Leave the domain variables blank for local work.
3. `npm install`, then `npm run dev`, and open `http://localhost:3000`. The app is at `/app`. Other scripts: `build`, `start`, `lint`.
4. For quick testing, turn off "Confirm email" (Auth > Providers > Email). The local `config.toml` already has `enable_confirmations = false`.

With no domain variables set, [proxy.ts](../src/proxy.ts) does nothing and everything is served from one origin: the site at `/`, the app at `/app`. See [Authentication](authentication.md).

### Desktop app

```
cd desktop
npm install
npm start          # builds the icon, then runs electron against WORKCHIME_URL (default http://localhost:3000/app)
```

### Mobile app

```
cd mobile
cp .env.example .env   # EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY, EXPO_PUBLIC_WEB_URL
npm install
npm start              # expo start; also android / ios / typecheck
```

`EXPO_PUBLIC_WEB_URL` is required, and the app throws at startup without it. It must be a bare origin. When it is `http:`, the app adds `/app` to links (local development). For device testing, point it at a development server the device can reach. See [Mobile app](mobile-app.md).

## Environment variables

### Web (Next.js), from `.env.example`

| Variable | Required | Read in | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | [src/lib/supabase.ts](../src/lib/supabase.ts), most API routes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | same | Public anon key |
| `NEXT_PUBLIC_SITE_URL` | Prod | [domains.ts](../src/lib/domains.ts), [layout.tsx](../src/app/layout.tsx), [email-layout.ts](../src/lib/email-layout.ts) | Public site origin |
| `NEXT_PUBLIC_APP_URL` | Prod | domains.ts, email-layout.ts, [invites/email](../src/app/api/invites/email/route.ts), [campaigns.ts](../src/lib/campaigns.ts) | App origin |
| `NEXT_PUBLIC_ADMIN_URL` | Prod | domains.ts, email-layout.ts | Super-admin console origin |
| `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` | Prod | domains.ts | Parent domain (e.g. `.workchime.app`) for a session shared across subdomains |
| `SUPABASE_SERVICE_ROLE_KEY` | For some features | [desktop-auth](../src/app/api/desktop-auth/route.ts), [scim](../src/app/api/scim/v2/Users/scim.ts), [tracking/cleanup](../src/app/api/tracking/cleanup/route.ts) | Server-only admin key |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | For card payments | [stripe.ts](../src/lib/stripe.ts), [billing/webhook](../src/app/api/billing/webhook/route.ts) | See [Plans and billing](plans-and-billing.md#stripe) |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `INTEGRATIONS_KEY` | For Google Calendar | [integrations.ts](../src/lib/integrations.ts) | See [Integrations](integrations.md#turning-integrations-on). Changing `INTEGRATIONS_KEY` means everyone has to connect again |
| `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` | For Google Drive | [Integrations.tsx](../src/components/chat/Integrations.tsx) | With the client ID above |
| `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` | For GitHub | integrations.ts | The GitHub App |
| `SCIM_TOKEN` | Optional | scim.ts | Bearer token for `/api/scim/v2/Users` |
| `RESEND_API_KEY` | For email | [mailer.ts](../src/lib/mailer.ts) | Without it, no app email is sent |
| `EMAIL_FROM` | Optional | mailer.ts | Defaults to `Workchime <info@workchime.app>` |
| `CONTACT_EMAIL` | Optional | [contact](../src/app/api/contact/route.ts), [reviews](../src/app/api/reviews/route.ts) | Where team notifications go |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | For Web Push | [push/send](../src/app/api/push/send/route.ts), [push.ts](../src/lib/push.ts) | Web Push keys |
| `PUSH_SECRET` | For push/email/cleanup | push/send, [email/send](../src/app/api/email/send/route.ts), tracking/cleanup | Shared secret for database-to-app calls; must match the `push_config` row |
| `EXPO_ACCESS_TOKEN` | Optional | push/send | Sent to the Expo push API when set (not in `.env.example`) |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_TOPIC` | For iOS VoIP calls | [apns.ts](../src/lib/apns.ts) | PushKit pushes |
| `GOOGLE_API_KEY`, `GEMINI_MODEL` | One AI provider | [ai.ts](../src/lib/ai.ts) | Gemini is used when the key is set |
| `ANTHROPIC_API_KEY` | One AI provider | ai.ts (read by the Anthropic SDK) | Fallback provider |
| `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN` | Optional | [turn](../src/app/api/turn/route.ts) | TURN relay credentials |
| `METERED_TURN_DOMAIN`, `METERED_TURN_API_KEY` | Optional | turn | Alternative TURN provider |
| `NEXT_PUBLIC_TURN_URL`, `NEXT_PUBLIC_TURN_USERNAME`, `NEXT_PUBLIC_TURN_CREDENTIAL` | Optional | [Huddle.tsx](../src/components/chat/Huddle.tsx) | Self-hosted TURN, baked into the bundle at build time |
| `NEXT_PUBLIC_DESKTOP_WIN_URL`, `NEXT_PUBLIC_DESKTOP_MAC_URL` | Optional | [brand.ts](../src/lib/brand.ts) | Installer links; default to `public/download/` |
| `NEXT_PUBLIC_PLAY_STORE_URL`, `NEXT_PUBLIC_APP_STORE_URL` | Optional | brand.ts | Store badges. App Store defaults to the live listing; Google Play shows "Coming soon" until set |

### Desktop

| Variable | Read in | Purpose |
|---|---|---|
| `WORKCHIME_URL` | `desktop/configure-url.mjs`, `desktop/main.js` | App origin the desktop app loads. Packaging writes it into the installer, and `configure-url.mjs` refuses to build without it. Development default is `http://localhost:3000/app` |

### Mobile (`mobile/.env.example`)

| Variable | Read in | Purpose |
|---|---|---|
| `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` | [mobile/lib/supabase.ts](../mobile/lib/supabase.ts) | Supabase client |
| `EXPO_PUBLIC_WEB_URL` | mobile/lib/supabase.ts | App origin for auth callbacks, API calls and shared links |

## Production deployment

### Web (one Next.js deployment, three hosts)

1. Point the apex (`@`), `app` and `admin` records at the hosting provider, with TLS on each. The reverse proxy must keep the `Host` header.
2. Set `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_ADMIN_URL` and `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN`, plus the feature variables above. `NEXT_PUBLIC_*` values are compiled in at build time.
3. [next.config.ts](../next.config.ts) enables `cacheComponents`, `partialPrefetching`, `experimental.agentUpgrade: "security"` and the Tailwind turbopack loader. It redirects `/home` to `/` (permanent) and rewrites `/call` to `/call.html`.

### Supabase

| Setting | Value / action |
|---|---|
| Auth > URL configuration | Site URL `https://app.workchime.app`; redirect allow-list `https://app.workchime.app/`, `https://admin.workchime.app/`, `https://app.workchime.app/desktop-auth` |
| Auth > Emails > Templates | Paste `supabase/templates/confirmation.html` and `recovery.html`. Hosted projects do not sync them. The logo loads from `{{ .SiteURL }}/logo.png` |
| Auth > SMTP | Resend: `smtp.resend.com`, port 465, user `resend`, a Resend API key as the password, sender `info@workchime.app` |
| Auth > Email | Turn on email confirmation if sign-ups should require it |
| Database > Extensions | `pg_net` (push, email, cleanup callbacks) and pg_cron (retention and other jobs) |
| SQL | `insert into push_config (url, secret) values ('https://app.workchime.app', '<PUSH_SECRET>');` The URL must be reachable from Supabase, so `localhost` will not work |
| Storage > Settings | Project upload limit of at least 1 GB (Pro file size; see [Plans and billing](plans-and-billing.md)) |

Notable local `config.toml` settings: `site_url = "http://127.0.0.1:3000/app"`, `jwt_expiry = 3600`, `email_sent = 2` per hour, SMTP disabled, `double_confirm_changes = true`, storage `file_size_limit = "50MiB"`, plus the two branded email templates.

### Desktop releases ([.github/workflows/desktop.yml](../.github/workflows/desktop.yml))

- **Triggers**: manual dispatch; a `desktop-v*` tag; pushes to `main` that touch `desktop/**`, `public/asset/AppIcon.svg` or the workflow file.
- **Matrix**: `windows-latest` (`dist:win`, giving `Workchime-Setup.exe`, a blockmap and `latest.yml`) and `macos-latest` (`dist:mac`, giving `Workchime.dmg`, `.zip`, a blockmap and `latest-mac.yml`). `fail-fast: false`.
- **Version**: a tag uses its own version. Other builds use `major.minor` from `desktop/package.json` plus `.<run_number>`, so the auto-updater always sees a newer version.
- `WORKCHIME_URL` comes from the repository variable `vars.WORKCHIME_URL`, defaulting to `https://app.workchime.app`.
- Mac signing and notarisation turn on only when the secrets `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` exist. Empty secrets are unset before the build.
- Windows signing (Azure Artifact Signing) turns on when the repository variable `WINDOWS_CERT_PROFILE` is set, and then needs the secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET`. See [Desktop app](desktop-app.md#signing-and-notarization-status).
- Artifacts go to the GitHub release named after the tag, or to `desktop-latest`, with `make_latest: true` because electron-updater reads `latest*.yml` from the latest release. Point `NEXT_PUBLIC_DESKTOP_*_URL` at these assets. See [Desktop app](desktop-app.md).

### Mobile builds ([mobile/eas.json](../mobile/eas.json))

| Profile | Settings |
|---|---|
| `development` | `developmentClient: true`, internal distribution |
| `preview` | Internal distribution, Android `apk` |
| `production` | `autoIncrement: true`, Android `app-bundle` |

`appVersionSource: "remote"`, EAS CLI `>= 16.0.0`. `eas submit --profile production` uploads to the Play **internal** track as a **draft**, using `./play-service-account.json`. That file is not in the repo and must be provided. Set `EXPO_PUBLIC_WEB_URL=https://app.workchime.app` (and the Supabase values) in the EAS build environment.

## Code map

- [README.md](../README.md): original setup notes, multi-domain, push and plans setup
- [.env.example](../.env.example), [mobile/.env.example](../mobile/.env.example): environment templates
- [next.config.ts](../next.config.ts), [src/proxy.ts](../src/proxy.ts), [src/lib/domains.ts](../src/lib/domains.ts): routing and domains
- [supabase/config.toml](../supabase/config.toml), [supabase/migrations/](../supabase/migrations/), [supabase/templates/](../supabase/templates/)
- [.github/workflows/desktop.yml](../.github/workflows/desktop.yml), [mobile/eas.json](../mobile/eas.json)

## Limitations and notes

- README.md is out of date in places. Its title is "True Meridian — Team Messaging", its setup step 1 runs only the phase 1 migration (all 24 are needed), and it says to "set all four domain values" where five domain-related variables exist.
- `EXPO_ACCESS_TOKEN` is read by `/api/push/send` but is missing from `.env.example`.
- `WORKCHIME_URL` in `.env.example` is only used by the desktop build. Next.js does not read it.
- No CI workflow builds or deploys the web app or runs the mobile EAS builds. Only desktop releases are automated.
