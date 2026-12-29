# Authentication

Workchime signs people in with their email address and a one-time code, or with Apple once that is switched on. There are no passwords. The web app shows the form itself. The desktop and mobile apps send the person to the web app in a browser, the way Slack does, and get a session of their own back through a one-time token. Account deletion is a request form on the public site, not a self-service action.

## What users can do

| Flow | Web | Desktop (Windows, macOS) | Mobile (iOS, Android) |
|---|---|---|---|
| Create an account (email, then emailed code) | Yes | In the browser | In the browser sheet |
| Sign in (email, then emailed code) | Yes | In the browser | In the browser sheet |
| Continue with Apple (when `NEXT_PUBLIC_APPLE_SIGN_IN=1`) | Yes | In the browser | In the browser sheet |
| Send a new code (after 60 s) | Yes | In the browser | In the browser sheet |
| "Continue as …" when the browser is already signed in | n/a | Yes | Yes |

- **Sign-in screen** ([Auth.tsx](../src/components/Auth.tsx)) has two modes, `signin` and `signup`, and two steps: email, then code.
  - Sign in calls `signInWithOtp({ email, options: { shouldCreateUser: false } })`. For an address with no account Supabase sends nothing and returns an error; the form says "There's no Workchime account for … yet" and offers "Create an account with this email".
  - Create an account calls the same with `shouldCreateUser: true`. An address that already has an account just gets a sign-in code, so the person ends up signed in either way.
  - The code step takes 6 to 10 digits (`autocomplete="one-time-code"`), calls `verifyOtp({ email, token, type: "email" })`, and offers "Use a different email" and "Send a new code" (enabled after 60 seconds).
  - Wrong or expired codes and rate limits are shown in plain words (`codeError`).
- **Continue with Apple** calls `signInWithOAuth({ provider: "apple" })` and comes back to the same page with a session. It is on the shared page, so the desktop and mobile apps need no code of their own. It shows on every platform: someone who signed up with Apple on an iPhone needs it on Windows too.
  - It creates the account when there is none, in either mode.
  - Supabase links it to an existing account with the same verified email. With Apple's "Hide My Email" the address is a relay one, so it becomes a separate account that doesn't match invitations or a company's email domain.
  - On `/desktop-auth`, a flag in `sessionStorage` (`takeAppleReturn`) lets a fresh Apple sign-in go straight back to the app, without "Continue as …".
- **Full name** is no longer asked for at sign-up. The profile starts with a username taken from the email address (see Profile auto-creation); people set their name in Edit profile.
- **Old emailed links**: confirmation and reset links sent before the switch to codes still work. [src/app/app/page.tsx](../src/app/app/page.tsx) verifies `?token_hash=…&type=…` and signs the person in. A reset link no longer asks for a new password.
- **"Back to home"** goes to the public site. It is shown only in a normal browser tab: not in the desktop app, not in an installed PWA, and not on `/desktop-auth`.
- **Account deletion**: `/delete-account` ([page.tsx](../src/app/(site)/delete-account/page.tsx)) explains it and has a contact form for people who can't sign in; staff handle those by hand. In the apps, **Edit profile > Delete account** (also on the no-company screen) does it at once: the web asks the person to type DELETE, mobile confirms twice.
  - `POST /api/account/delete` ([route.ts](../src/app/api/account/delete/route.ts)) takes the caller's token. It removes their files through the Storage API with the service role key (`my_account_files`), then calls `delete_my_account`. If a file can't be removed, the account stays and the person can try again.
  - For someone who signed in with Apple it also revokes their Apple token ([apple.ts](../src/lib/apple.ts)). The web page saves that token in `apple_tokens` right after the sign-in (`saveAppleToken` in [supabase.ts](../src/lib/supabase.ts)); only the server can read it. A failed revocation is logged and doesn't stop the deletion.
  - Refused for super admins, and for the owner of a company that has other active members (transfer or delete it first). A company only they are in is deleted with the account.
  - Threads they started go with all replies. Webhooks, workflows and their posts pass to the company owner.

## How it works

### Emailed codes

Both email templates carry only the code (`{{ .Token }}`), never a link. Codes are typed into the page that asked for them, so a desktop or mobile sign-in stays in its own browser tab, and mail scanners that open links can't use a code up.

| Supabase template | Sent when | File |
|---|---|---|
| Confirm signup | A new account is created (when email confirmation is on) | [confirmation.html](../supabase/templates/confirmation.html) |
| Magic Link | An existing account signs in (and new accounts when confirmation is off) | [magic_link.html](../supabase/templates/magic_link.html) |

Mail apps run no scripts, so an email can't copy the code itself and the templates have no copy button. Tapping the code selects all of it, Gmail adds its own "Copy code" button to code emails (the subjects say "code" to help it recognise them), and iPhone and Mac offer the code "From Mail" on the sign-in field (`autocomplete="one-time-code"`).

Codes expire after 10 minutes (`otp_expiry = 600`) and are 6 digits long (`otp_length = 6`; on the hosted project set Authentication > Sign In / Providers > Email > Email OTP Length to 6). The web app shows `NEXT_PUBLIC_AUTH_CODE_LENGTH` boxes, default 6, so the two must match. Supabase limits how often codes are sent and verified per address and IP (Auth > Rate limits).

### Bot check (Cloudflare Turnstile)

Before a sign-in or sign-up code is sent (Continue, "Create an account with this email", "Request a new code"), the page runs a Cloudflare Turnstile check (`useCaptcha` in [turnstile.ts](../src/lib/turnstile.ts)) and passes its single-use token to `signInWithOtp` as `captchaToken`. The widget is "interaction-only": most people never see it; when Cloudflare wants a tick, it appears under the form. Supabase verifies the token with the secret key, so with captcha protection on, a code request without a valid token is refused, including direct calls to Supabase that skip the page. Desktop and mobile sign in through this same page, so they get the check too. A failed check is retried with a fresh widget, up to 3 tries, because phones often fail once and then pass. After that the page says "We couldn't check that you're human. Try again." with a code: [Cloudflare's error code](https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/), or `load` (the script didn't load), `timeout` (no answer in 20 seconds), `expired`, or `refused` (Supabase turned the token down). Supabase's captcha support covers Turnstile and hCaptcha only, not Google reCAPTCHA.

### App sign-in through the browser (desktop and mobile)

```mermaid
sequenceDiagram
  participant D as App (desktop or mobile)
  participant B as Browser /desktop-auth?state=…
  participant A as POST /api/desktop-auth
  D->>B: opens the page with a random state (mobile adds &app=mobile)
  B->>B: email + code form if the browser has no session
  B->>A: Bearer <browser access token>
  A->>A: admin.generateLink(magiclink) (no email sent)
  A-->>B: { token_hash }
  B->>D: workchime://auth?state=…&token_hash=…
  D->>D: state matches? verifyOtp({ token_hash, type: "magiclink" })
```

- **Desktop**: `DesktopSignIn` in [Auth.tsx](../src/components/Auth.tsx) shows "Sign in with your browser". [desktop/main.js](../desktop/main.js) keeps the state on disk, checks it when the `workchime://auth` link arrives (15-minute window, one use) and hands the token to `takeAuth()`. See [Desktop app](desktop-app.md).
- **Mobile**: [SignIn.tsx](../mobile/components/SignIn.tsx) has "Sign in with your browser" and "Create an account" (which opens the page with `&signup`). [browserSignIn.ts](../mobile/lib/browserSignIn.ts) saves the state in AsyncStorage, opens the page with `expo-web-browser`'s `openAuthSessionAsync` (ASWebAuthenticationSession on iOS, a Custom Tab on Android), and checks the returned link the same way as the desktop app (15 minutes, one use). If Android closed the app while the browser was open, the link cold-starts it and `SignIn` picks it up with `Linking.useURL()`. A `workchime://auth` link that arrives while already signed in opens [app/auth.tsx](../mobile/app/auth.tsx), which goes home.
- [desktop-auth/page.tsx](../src/app/desktop-auth/page.tsx): without `?state` it tells the person to start from the app. If the browser has no session it shows `<Auth>` in place, so the code is entered on that page. If it already has one, it asks "Continue as …" first. "Use a different account" signs out with `scope: "local"`. If the browser blocks the automatic jump back to the app, an "Open Workchime" button does it.

### Profile auto-creation

The trigger `on_auth_user_created` runs `public.handle_new_user()`: it builds a username from the part of the email before the `@` (lowercased, `[a-z0-9_.-]`, `user` as fallback, a random number on a clash), inserts the `profiles` row, and joins the company whose approved domain matches the address (errors swallowed).

### Domains, cookies and redirects

Unchanged by the switch to codes: [domains.ts](../src/lib/domains.ts) reads the site, app and admin origins; `NEXT_PUBLIC_AUTH_COOKIE_DOMAIN` shares the session across subdomains through `workchime-auth*` cookies; [proxy.ts](../src/proxy.ts) routes between hosts.

## API routes

| Method | Path | Auth | Response |
|---|---|---|---|
| POST | `/api/desktop-auth` | `Authorization: Bearer <access token>` | `200 { token_hash }` (`cache-control: no-store`); `401` with no or invalid token; `503` if `SUPABASE_SERVICE_ROLE_KEY` is missing; `500` if `generateLink` fails. Used by both desktop and mobile sign-in |

## Configuration

| Setting | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser client |
| `SUPABASE_SERVICE_ROLE_KEY` | Needed by `/api/desktop-auth`, so needed for desktop and mobile sign-in |
| `EXPO_PUBLIC_WEB_URL` | Mobile: the web app origin whose `/desktop-auth` page it opens |
| `NEXT_PUBLIC_APPLE_SIGN_IN` | `1` shows "Continue with Apple". Read at build time |
| `APPLE_SIGN_IN_KEY_ID`, `APPLE_SIGN_IN_PRIVATE_KEY`, `APPLE_TEAM_ID`, `APPLE_SIGN_IN_CLIENT_ID` | Server only: revoke Apple tokens on account deletion ([apple.ts](../src/lib/apple.ts)). The team falls back to `APNS_TEAM_ID`, the client ID to `app.workchime.signin` |
| `NEXT_PUBLIC_REVIEW_EMAIL` | Store reviewers' demo account, which signs in with a password. Read at build time |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Turnstile site key for the bot check; unset turns the check off (local development) |

**Hosted Supabase dashboard** (the repo's templates and `config.toml` are not synced to it):

1. Authentication > Emails: paste [confirmation.html](../supabase/templates/confirmation.html) into "Confirm signup" and [magic_link.html](../supabase/templates/magic_link.html) into "Magic Link", with the subjects from `config.toml`. Until this is done, the emails contain links instead of codes and the code step can't be completed.
2. Authentication > Providers > Email: set the email OTP expiry to 600 seconds and the length to 6.
3. Check Authentication > Rate limits for emails sent per hour: every sign-in now sends an email.
4. Authentication > Attack Protection: turn on captcha protection, choose Turnstile, and paste the Turnstile secret key. Deploy the site key (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`) first: once protection is on, a page without the key can't send codes.

**Sign in with Apple** (once; needs an Admin or the Account Holder on the Apple team):

1. Apple Developer > Identifiers: the App ID `app.workchime.mobile` with the Sign in with Apple capability.
2. Identifiers > Services IDs: create one (for example `app.workchime.signin`), turn on Sign in with Apple, choose that App ID as primary, and set the domain `<project-ref>.supabase.co` and the return URL `https://<project-ref>.supabase.co/auth/v1/callback`.
3. Keys: create a key with Sign in with Apple and download the `.p8` (Apple offers it once).
4. Supabase > Authentication > Providers > Apple: turn it on, enter the Services ID as the client ID and the secret generated from the key. **The secret lasts at most 6 months**; Apple sign-in stops working until a new one is entered.
5. Supabase > Authentication > URL Configuration > Redirect URLs: allow the app origin (`https://app.workchime.app/**`), which covers `/desktop-auth?state=…`.
6. For codes sent to "Hide My Email" addresses, register the sender domain in Apple Developer > Services > Sign in with Apple for Email Communication.
7. Set `NEXT_PUBLIC_APPLE_SIGN_IN=1` in the web deployment and redeploy.
8. Run `20261230000000_apple_tokens.sql` and set `APPLE_SIGN_IN_KEY_ID`, `APPLE_SIGN_IN_PRIVATE_KEY` (the `.p8` from step 3) and `APPLE_TEAM_ID` on the web host, so deleting an account revokes its Apple token.

**Store reviewers' account** (App Store and Google Play reviewers can't read an emailed code):

1. Supabase > Authentication > Users > Add user: an address of your own, a long password, "Auto Confirm User" on. Never use a super admin or a real person's account.
2. Set `NEXT_PUBLIC_REVIEW_EMAIL` to that address in the web deployment and redeploy. Only this address gets a password field; Supabase checks the password and limits the tries.
3. Sign in as it, create a company with sample channels and messages, and add a second user to message and call.
4. Put the email and password in App Store Connect > App Review Information (and Play Console > App access).

## Limitations and notes

- Older app builds still show the password form. Passwords set before the switch keep working there until the Email provider's password sign-in is turned off; new accounts have no password.
- Signing in with an unknown address says there is no account, so it reveals whether an address is registered (the old duplicate sign-up check did too).
- Apple is the only OAuth provider. There is no SSO or MFA for users.
- Accounts that signed in with Apple before `20261230000000_apple_tokens.sql` have no saved token to revoke until they sign in with Apple again. Accounts removed by a super admin aren't revoked at Apple either.

## Google, Microsoft and two-step sign-in

- **Google and Microsoft** buttons appear when `NEXT_PUBLIC_GOOGLE_SIGN_IN` / `NEXT_PUBLIC_MICROSOFT_SIGN_IN` are set (see `.env.example`) and the providers are enabled in Supabase > Authentication > Providers (Microsoft is "Azure").
- A Pro workspace can require one of them, or two-step sign-in (TOTP), in Admin. Until a session meets the rule, `company_role()` returns null for that workspace, so the database gives no access to it; other workspaces are unaffected. `workspace_gates()` tells the app what is missing and `SecurityGate` shows it.
- The desktop and mobile apps sign in through the browser. `sso_handoff()` and `claim_sign_in()` carry over which provider was used.
- Whoever sets a rule must meet it first, so an owner can't lock themselves out. The rules rest while a workspace has the Free limits.
- Someone who loses their authenticator needs their factor removed in Supabase > Authentication > Users.
