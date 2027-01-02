# Public website

The marketing site (home, features, pricing, download, reviews, contact and legal pages) lives in the `src/app/(site)` route group of the same Next.js app that serves the product. Pages are server components with no app code shipped; only the contact and review forms are client components. On production the site and the app can run on separate domains; see [Architecture](architecture.md) for how `src/proxy.ts` routes them.

## What users can do

| Path | Page | Notes |
| --- | --- | --- |
| `/` | Home ([page.tsx](../src/app/(site)/page.tsx)) | Hero, product mockups, `#projects`, feature rows (Meet, AI, `#tracking` employee tracking, automation), `#admin` section, latest reviews, closing CTA |
| `/features` | Features ([features/page.tsx](../src/app/(site)/features/page.tsx)) | Feature groups with anchors: `#tasks`, `#messaging`, `#meet`, `#collaborate`, `#automate`, `#tracking` (employee tracking), `#platforms` (web, desktop, mobile, sign-in, workspaces), `#admin` |
| `/pricing` | Pricing ([pricing/page.tsx](../src/app/(site)/pricing/page.tsx)) | Plan cards from `src/lib/plans.ts`; monthly/yearly toggle done with two radio inputs and CSS (`group-has-[...]`), no client JS. See [Plans and billing](plans-and-billing.md). |
| `/download` | Download ([download/page.tsx](../src/app/(site)/download/page.tsx)) | Desktop installers and store badges; see [Desktop app](desktop-app.md), [Mobile app](mobile-app.md) |
| `/reviews` | Reviews ([reviews/page.tsx](../src/app/(site)/reviews/page.tsx)) | All published reviews, then the review form (`#write-review`) |
| `/contact` | Contact ([contact/page.tsx](../src/app/(site)/contact/page.tsx)) | Contact form; `?topic=sales` preselects the sales topic |
| `/privacy`, `/terms` | Legal pages | Terms note they describe manual plan changes and no card billing, and should be reviewed. Both describe passwordless sign-in (emailed codes); the privacy policy lists Cloudflare Turnstile and Google Gemini (AI summaries and writing help) as processors |
| `/delete-account` | Account deletion | What is deleted and kept; prefilled contact form. Used as the Google Play account-deletion URL |
| any unknown path | [not-found.tsx](../src/app/not-found.tsx) | 404 with site header/footer |

Header and footer ([Site.tsx](../src/components/site/Site.tsx)) link to sign in (`appHref("/?signin")`) and sign up (`appHref("/?signup")`), so auth forms live in the app, not on the site. The footer carries the store badges; a badge without a configured store URL shows dimmed as "Coming soon".

### Visitors who belong in the app

[AppOnly.tsx](../src/components/site/AppOnly.tsx) runs on every site page and redirects to the app (keeping query and hash) when:

- the page is open in the desktop app (`window.workchime` exists) or an installed PWA (`display-mode: standalone`), or
- the path is `/` with a query or hash, which covers old message/task/call/invite links (`/?c=`, `/?task=`, `/?invite=`), `/?signin`, and email confirmation callbacks.

### Reviews

Anyone (signed in or not) can submit a review with a 1-5 star rating, name, optional company and company size, country (from `Intl.DisplayNames`, see [reviews.ts](../src/lib/reviews.ts)) and a 10-2000 character description. Reviews are **published immediately**; super admins can hide (set `approved_at = null`) or delete them in Super admin > Reviews ([Super admin](super-admin.md)). The home page shows the latest approved reviews; `/reviews` shows up to 60.

### Contact form

Topics: `general` (message required) and `sales`. Each request is saved to `contact_requests` and emailed to `CONTACT_EMAIL` with the visitor as reply-to. Super admins see requests under Super admin > Requests. The same route also handles in-app **upgrade requests** from Admin > Plan (see [Plans and billing](plans-and-billing.md)).

Both forms include a hidden `website` honeypot field; if it is filled the API returns `{ok:true}` and does nothing.

### Keeping the site in step with the product

The site describes the product in plain copy, so a feature change usually needs a copy change too. Plan numbers come from [plans.ts](../src/lib/plans.ts) (kept equal to `public.plans`). Feature claims follow the feature docs: [Employee tracking](employee-tracking.md) (Pro, desktop capture only), [Authentication](authentication.md) (email codes, Turnstile, browser sign-in for apps), [Companies and members](companies-and-members.md) (several workspaces per account, one open at a time), [AI features](ai-features.md) (summaries everywhere, rewrite on web), [Mobile app](mobile-app.md) (parity table). Wording about mobile store availability depends on `NEXT_PUBLIC_PLAY_STORE_URL` / `NEXT_PUBLIC_APP_STORE_URL`.

## How it works

- [layout.tsx](../src/app/(site)/layout.tsx) sets the site metadata: title template `%s | Workchime`, default title "Workchime: where your team talks, meets and gets work done", description, Open Graph and Twitter `summary_large_image` cards.
- [opengraph-image.tsx](../src/app/opengraph-image.tsx) renders a 1200x630 PNG share image with `next/og` (icon paths copied from `public/asset/AppIcon.svg`). The `(site)` group re-exports it from [its own opengraph-image.tsx](../src/app/(site)/opengraph-image.tsx), because a layout that sets `openGraph` would otherwise drop the inherited image.
- [manifest.ts](../src/app/manifest.ts) makes the app installable: `start_url` is the app path, `display: standalone`, Midnight (`#0b105f`) theme colour, SVG/192/512 icons. Installation matters for iOS Web Push ([Notifications](notifications.md)).
- Review list caching ([Reviews.tsx](../src/components/site/Reviews.tsx)): `getApprovedReviews()` uses `"use cache"`, `cacheLife("minutes")` and `cacheTag("reviews")`, so the home page stays prerendered. `/api/reviews` calls `revalidateTag("reviews", {expire: 0})` and `revalidatePath` for `/` and `/reviews` after changes. A missing table or outage hides the list but keeps the form.

## API routes

### `POST /api/reviews` ([route.ts](../src/app/api/reviews/route.ts))

No auth. Body `{rating, name, company?, company_size?, country, description, website?}`. Inserts with the anon key, refreshes the cache, then emails `CONTACT_EMAIL` (failure to email is ignored).

| Status | Meaning |
| --- | --- |
| 200 `{ok:true}` | Saved (or honeypot hit) |
| 400 | Invalid JSON, rating not 1-5, missing name/country, description under 10 chars |
| 429 | Throttle trigger: 30 reviews site-wide in the last hour |
| 503 | Supabase env vars missing or insert failed |

### `PUT /api/reviews`

No auth. Only drops the review cache; called by Super admin > Reviews after hide/restore/delete.

### `POST /api/contact` ([route.ts](../src/app/api/contact/route.ts))

| Case | Body | Behaviour |
| --- | --- | --- |
| Public form | `{kind: "general"\|"sales", name, email, company?, team_size?, message, website?}` | Insert into `contact_requests` (anon), then email. 400 on bad name/email or empty general message; 429 after 5 requests per email per hour; 503 only if both save and email fail. Returns `{ok, emailed}`. |
| Upgrade request | `{kind: "upgrade", plan: "pro", message}` with `Authorization: Bearer <JWT>` | Calls `request_upgrade` RPC (admins only), emails the team with company details. |

Example:

```bash
curl -X POST https://workchime.app/api/contact -H 'Content-Type: application/json' \
  -d '{"kind":"sales","name":"Sam","email":"sam@example.com","company":"Acme","team_size":"51-250","message":"Pricing for 200 seats?"}'
```

## Data model

| Object | Purpose | Migration |
| --- | --- | --- |
| `reviews` | `rating`, `name`, `company`, `company_size`, `country`, `description`, `user_id`, `approved_at`, `created_at` | [20261214000000_reviews.sql](../supabase/migrations/20261214000000_reviews.sql) |
| RLS on `reviews` | anyone inserts (own `user_id` only); anyone reads rows with `approved_at`; super admins read all, update and delete | same, insert policy relaxed in [20261215000000_reviews_auto_publish.sql](../supabase/migrations/20261215000000_reviews_auto_publish.sql) |
| `throttle_reviews()` trigger | 30 reviews per hour site-wide; stamps `approved_at = now()` (auto-publish) | [20261215000000_reviews_auto_publish.sql](../supabase/migrations/20261215000000_reviews_auto_publish.sql) |
| `contact_requests`, `throttle_contact()`, `request_upgrade()` | Contact and upgrade requests; 5 per email per hour | [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql) |

## Configuration

| Variable | Used for |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Reading and writing reviews and contact requests |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL` | Site/app origins (links, redirects) |
| `NEXT_PUBLIC_DESKTOP_WIN_URL`, `NEXT_PUBLIC_DESKTOP_MAC_URL` | Installer links (default: `Workchime-Setup.exe` and `Workchime.dmg` on the GitHub `desktop-latest` release) |
| `NEXT_PUBLIC_PLAY_STORE_URL`, `NEXT_PUBLIC_APP_STORE_URL` | Store badges. App Store defaults to the live listing; Google Play shows "Coming soon" until set |
| `RESEND_API_KEY`, `CONTACT_EMAIL` | Notification emails ([Email](email.md)) |

## Code map

- [src/app/(site)/](../src/app/(site)/) — site pages and layout
- [src/components/site/Site.tsx](../src/components/site/Site.tsx) — header, footer, buttons, store badges, CTA band
- [src/components/site/Mockups.tsx](../src/components/site/Mockups.tsx) — static product illustrations
- [src/components/site/AppOnly.tsx](../src/components/site/AppOnly.tsx) — redirect to the app
- [src/components/site/Reviews.tsx](../src/components/site/Reviews.tsx), [ReviewForm.tsx](../src/components/site/ReviewForm.tsx), [Stars.tsx](../src/components/site/Stars.tsx) — reviews
- [src/components/site/ContactForm.tsx](../src/components/site/ContactForm.tsx) — contact form
- [src/lib/reviews.ts](../src/lib/reviews.ts) — review type, cache tag, company sizes, countries
- [src/app/manifest.ts](../src/app/manifest.ts), [src/app/opengraph-image.tsx](../src/app/opengraph-image.tsx), [src/app/not-found.tsx](../src/app/not-found.tsx)

## Limitations and notes

- Reviews are auto-published with no moderation queue; the header comment of `20261214000000_reviews.sql` still describes the old approval flow.
- `PUT /api/reviews` is unauthenticated, so anyone can force a cache refresh (harmless but uncached reads hit the database).
- Spam protection is only the honeypot field plus the hourly throttles; there is no CAPTCHA.
- The `/delete-account` form is a request handled by a person. Signed-in people can delete their account themselves in the apps (see [Authentication](authentication.md)).
