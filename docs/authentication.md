# Authentication

Workchime uses Supabase Auth with email and password. The web app, the desktop app and the mobile app all sign in against the same Supabase project. The web app does email confirmation and password reset itself. The desktop app signs in through the browser and gets its own session through a one-time token. Account deletion is a request form on the public site, not a self-service action.

## What users can do

| Flow | Web | Desktop | Mobile |
|---|---|---|---|
| Sign in (email + password) | Yes | Through the browser | Yes |
| Create an account (full name, email, password) | Yes | Through the browser | Yes |
| Forgot password / send reset link | Yes | Through the browser | Yes (link opens the web app) |
| Choose a new password (from reset email) | Yes | Through the browser | Web app only |
| Resend confirmation email | Yes | Through the browser | No |
| Show/hide password toggle | Yes | Through the browser | No |

- **Sign-in screen** ([Auth.tsx](../src/components/Auth.tsx)) has four modes: `signin`, `signup`, `forgot`, `reset`. Passwords need at least 6 characters (`minLength={6}`). In reset mode the user types the password twice, and the two must match.
- **Duplicate sign-up blocking** (commit 3e92d29): if Supabase returns a user with an empty `identities` array, the email is already registered. Supabase sends no email in this case. The form switches to Sign in, keeps the email, clears the password and shows "`<email>` is already registered. Sign in instead, or reset your password if you've forgotten it." Web and mobile behave the same way.
- **Unconfirmed accounts**: if sign-up returns no session, or sign-in fails with "not confirmed", the web form shows a "Resend confirmation email" button that calls `supabase.auth.resend({ type: "signup" })`.
- **Expired or used links**: the app puts the error in the URL hash as `#error_description=…`. The form then opens in `forgot` mode with the message "… Request a new link below."
- **"Back to home"** goes to the public site. It is shown only in a normal browser tab: not in the desktop app, not in an installed PWA (`display-mode: standalone`), not during a reset, and not when the form is used inside `/desktop-auth`.
- **Account deletion**: `/delete-account` ([page.tsx](../src/app/(site)/delete-account/page.tsx)) is a public page with a contact form prefilled with "Please delete my Workchime account and all of its data." It lists what gets deleted and what is kept: the request record for up to 12 months, backups that are overwritten within 30 days, and shared company content, which loses its link to the profile. The page is linked from the privacy policy and is the deletion URL given to Google Play. Staff do the deletion by hand.

## How it works

### Email links (confirmation and reset)

The custom templates in `supabase/templates/` link to the app's own domain, not to `supabase.co`:

- `confirmation.html`: `{{ .SiteURL }}/?token_hash={{ .TokenHash }}&type=email`
- `recovery.html`: `{{ .SiteURL }}/?token_hash={{ .TokenHash }}&type=recovery`

When the app loads, [src/app/app/page.tsx](../src/app/app/page.tsx) checks the URL for `token_hash`. If it is there, the page:

1. Removes `token_hash` and `type` from the URL and calls `supabase.auth.verifyOtp({ token_hash, type })`.
2. On error, writes `#error_description=…` into the URL. `Auth` then shows the error in forgot mode.
3. On a `recovery` link, shows `<Auth recovery>` (mode `reset`). The user sets a new password with `supabase.auth.updateUser({ password })`, or chooses "Cancel and sign out".
4. If `localStorage["tm-after-confirm"]` is set to a URL on the same origin, redirects there. Sign-ups started on `/desktop-auth` use this to return to that page.

The page also switches to reset mode on the `PASSWORD_RECOVERY` auth event. A second check, `openedFromRecoveryLink` in [src/lib/supabase.ts](../src/lib/supabase.ts), catches hash-style `type=recovery` links.

`redirectTo` / `emailRedirectTo` default to `appHref("/")` (see [domains.ts](../src/lib/domains.ts)). The mobile app uses `webAppUrl()`, which builds the link from `EXPO_PUBLIC_WEB_URL`.

### Invite token carry-over

When `src/lib/supabase.ts` loads, it copies any `?invite=` query parameter into `localStorage["tm-invite"]`. The token therefore survives sign-up and email confirmation. [Company.tsx](../src/components/chat/Company.tsx) accepts it later (see [Companies and members](companies-and-members.md)).

### Desktop sign-in

```mermaid
sequenceDiagram
  participant D as Desktop app (DesktopSignIn)
  participant B as Browser /desktop-auth?state=…
  participant A as POST /api/desktop-auth
  D->>B: window.workchime.signIn() opens browser
  B->>B: Auth form if no session
  B->>A: Bearer <browser access token>
  A->>A: admin.generateLink(magiclink) (no email sent)
  A-->>B: { token_hash }
  B->>D: workchime://auth?state=…&token_hash=…
  D->>D: takeAuth() -> verifyOtp({ token_hash, type: "magiclink" })
```

- `DesktopSignIn` in [Auth.tsx](../src/components/Auth.tsx) shows "Sign in with your browser". It listens for `window.workchime.onAuth` and calls `takeAuth()` to get the token hash that `desktop/main.js` kept. See [Desktop app](desktop-app.md).
- [desktop-auth/page.tsx](../src/app/desktop-auth/page.tsx) has no `state` handling of its own. Without `?state` it tells the user to start from the desktop app. If the browser has no session, it renders `<Auth redirectTo={window.location.href}>` so that confirmation and reset links come back to this page. "Use a different account" signs out with `scope: "local"`, so the desktop session that was just issued stays valid.

### Profile auto-creation

The trigger `on_auth_user_created` (after insert on `auth.users`) runs `public.handle_new_user()`:

1. It builds a username from `raw_user_meta_data.username`, or from the part of the email before the `@`. The name is lowercased and stripped to `[a-z0-9_.-]`, with `user` as the fallback. On a clash it appends a random number below 10000.
2. It inserts the `profiles` row, with `full_name` taken from sign-up metadata.
3. If the email domain matches a `company_domains` row, it calls `add_company_member(cid, id, 'member', null)`. Errors here are swallowed, for example when the company has no seats left, so sign-up still works.

### Domains, cookies and redirects

- [domains.ts](../src/lib/domains.ts) reads `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_ADMIN_URL`. Each must be a bare http(s) origin, or the code throws. `appPath()` adds `/app` only when no app origin is set (local development).
- `getAuthCookieDomain()` reads `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN`, which must look like `.workchime.app`. When it is set, the browser Supabase client stores its session in `workchime-auth*` cookies on that parent domain instead of in localStorage (`createCrossSubdomainStorage` in `src/lib/supabase.ts`). Cookies use `Max-Age` of 1 year, `SameSite=Lax`, and `Secure` on https. This lets the site, app and admin subdomains share one session.
- [proxy.ts](../src/proxy.ts) (the Next.js middleware):
  - On the **site** host, it redirects app paths (`/app`, `/desktop-auth`, `/call`, `/manifest.webmanifest`, `/sw.js`) to the app origin, and `/app` becomes `/`. It also sends `/?…` with a query string to the app origin, so email links that land on the site still reach the app.
  - On the **app/admin** hosts, it redirects `/app` to `/` and public pages (`/features`, `/pricing`, `/contact`, `/download`, `/privacy`, `/delete-account`, `/reviews`) to the site origin. It rewrites `/` to `/app`.
  - It does nothing when the host matches none of the configured origins (local development).

## Data model

| Object | Defined in |
|---|---|
| `profiles` row per auth user | [20261102000000_phase1_core_messaging.sql](../supabase/migrations/20261102000000_phase1_core_messaging.sql) |
| `handle_new_user()` + `on_auth_user_created` trigger | Created in phase1; last redefined in [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) (domain auto-join, error-tolerant) |
| `company_domains` lookup used by the trigger | [20261102050000_phase4_companies.sql](../supabase/migrations/20261102050000_phase4_companies.sql) |

## API routes

| Method | Path | Auth | Response |
|---|---|---|---|
| POST | `/api/desktop-auth` | `Authorization: Bearer <access token>` | `200 { token_hash }` (`cache-control: no-store`); `401` with no or invalid token; `503` if `SUPABASE_SERVICE_ROLE_KEY` is missing; `500` if `generateLink` fails |

## Configuration

| Setting | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser client |
| `SUPABASE_SERVICE_ROLE_KEY` | Needed by `/api/desktop-auth` |
| `NEXT_PUBLIC_SITE_URL` / `NEXT_PUBLIC_APP_URL` / `NEXT_PUBLIC_ADMIN_URL` | Domain split and email redirect targets |
| `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` | Session shared across subdomains |
| `EXPO_PUBLIC_WEB_URL` | Mobile: where email links land |

Supabase dashboard: copy both templates into Auth > Email Templates. The `config.toml` comment says that hosted projects do not read them from the repo. Set Site URL to the app origin and add `/desktop-auth` URLs to the redirect allow-list. Locally, `supabase/config.toml` has `site_url = "http://127.0.0.1:3000/app"`, `enable_confirmations = false`, `email_sent = 2` per hour and SMTP disabled.

## Platform differences

- **Web**: all flows; the session is in localStorage, or in parent-domain cookies when `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` is set.
- **Desktop**: there is no form in the app. Sign-in goes through the browser handshake above, and the session belongs to the desktop app alone.
- **Mobile** ([SignIn.tsx](../mobile/components/SignIn.tsx)): sign in, sign up and forgot only. There is no reset mode, no resend button and no password toggle. The session is stored in AsyncStorage with `detectSessionInUrl: false`. Tokens refresh only while the app is in the foreground or a call is running (`keepAuthForCall`).

## Code map

- [Auth.tsx](../src/components/Auth.tsx): web form, `DesktopSignIn`
- [src/app/app/page.tsx](../src/app/app/page.tsx): token_hash verification, recovery switch
- [src/lib/supabase.ts](../src/lib/supabase.ts): client, cookie storage, invite carry-over, `openedFromRecoveryLink`
- [domains.ts](../src/lib/domains.ts): origins, `appHref`, cookie domain
- [proxy.ts](../src/proxy.ts): host-based redirects and rewrites
- [desktop-auth/page.tsx](../src/app/desktop-auth/page.tsx), [api/desktop-auth/route.ts](../src/app/api/desktop-auth/route.ts): desktop handshake
- [confirmation.html](../supabase/templates/confirmation.html), [recovery.html](../supabase/templates/recovery.html): email templates
- [mobile/components/SignIn.tsx](../mobile/components/SignIn.tsx), [mobile/lib/supabase.ts](../mobile/lib/supabase.ts): mobile
- [delete-account/page.tsx](../src/app/(site)/delete-account/page.tsx): deletion request page

## Limitations and notes

- There is no OAuth/SSO, magic-link or MFA sign-in for users. The only magic link is the internal one used for the desktop handshake.
- Account deletion is manual: a contact form request that staff handle within 30 days.
- On mobile, reset links open in the web app. The password is changed there, not in the native app.
- The email templates have to be copied into the hosted Supabase dashboard by hand.
- The duplicate-email check depends on Supabase's "empty identities" behaviour. That behaviour applies when email confirmation is enabled.
