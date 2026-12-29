# Workchime status page

A Cloudflare Worker that checks Workchime from outside every minute and shows the result. Workchime runs on Vercel and Supabase, so this page stays up when they don't. It uses the free `workers.dev` address on purpose: it keeps working if the DNS of workchime.app is the problem.

Checked: the website, the web app, sign-in, and messages and data (the API and the database). Calls and push notifications are not checked.

## Set up

In this folder, with a Cloudflare account:

1. `npx wrangler login`
2. `npx wrangler d1 create workchime-status`, then put the `database_id` it prints in `wrangler.jsonc`
3. `npx wrangler d1 execute workchime-status --remote --file schema.sql`
4. `npx wrangler deploy`, which prints the page's address
5. `npx wrangler secret put SUPABASE_URL` and `npx wrangler secret put SUPABASE_ANON_KEY`: the production values of `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Never the service role key.
6. On Vercel set `NEXT_PUBLIC_STATUS_URL` to the page's address and redeploy. The website footer then links to it.

Between steps 4 and 5 sign-in and data count as down. To start from clean figures, run
`npx wrangler d1 execute workchime-status --remote --command "delete from days; delete from latest; delete from incidents"`.

## Uptime

Uptime = checks that passed / checks that ran, over up to 90 days. Minutes without a check are not counted, and after 5 minutes without one the page says that checks are delayed. An incident opens at the second failed check in a row.

Don't advertise the 99.9% target until this page is live and has measured long enough to support it.
