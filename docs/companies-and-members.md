# Companies and members

A company is a workspace, the equivalent of a Slack workspace. It owns channels, DMs, projects and settings. People join a company in one of four ways: by creating it, through an invite (an email invite or a shareable link), through an admin-approved join request, or automatically when their email domain is approved. One account can belong to any number of companies and switch between them; each device (and each browser tab) works in one at a time. Company management is available on web/desktop ([Company.tsx](../src/components/chat/Company.tsx)) and on mobile (`mobile/app/company.tsx` and related screens). An optional SCIM endpoint lets identity providers provision and deactivate accounts.

## What users can do

### Roles

| Role | Can |
|---|---|
| `owner` | Everything an admin can do. Also: change the URL handle, manage approved email domains, transfer ownership, delete the company. Cannot leave, be removed, be deactivated or have their role changed. |
| `admin` | Edit the company profile and logo, invite as admin/member/guest, create and revoke invite links, approve or decline join requests, change roles, deactivate/reactivate and remove members, toggle join settings |
| `member` | Use the workspace. Can invite members/guests by email only when `members_can_invite` is on. |
| `guest` | Sees only the channels they were added to. Cannot create channels and is not added to `#general`. Other members' email and phone are hidden from guests. Guests need the Pro plan (see [Plans and billing](plans-and-billing.md)). |

`company_role()` treats super admins as the owner of every company; see [Super admin](super-admin.md).

### Workspaces: one at a time (as in Slack)

- **Picker first**: someone in several workspaces chooses one before the app opens (`WorkspacePicker` in `Company.tsx`; mobile `components/WorkspacePicker.tsx`): "Welcome back!", one row per workspace with its member count, "New messages" or a mention count, and an **Open** button. With one workspace (or as a super admin) the app opens straight in it. Until a workspace is open no workspace's presence, rings or call rooms run.
- **Opening a workspace starts the app over in it**: web reloads the page (`enterCompany` in the store), mobile unmounts every screen and the workspace's presence and call rooms until the new workspace has loaded (`entering`). Nothing of the previous workspace (open panes, a call, realtime subscriptions) carries over. This also applies to opening the workspace that was already loaded behind the picker.
- **Switching**: the workspace menu (web: the workspace name in the top bar, which lists only the workspace you're in, "Company details" and **Switch workspace…**; mobile: tap the workspace name on Home, or You > Switch workspace) goes back to the picker. It asks first when you're in a call. There is no list for hopping between workspaces in place.
- **Creating or joining another company** is offered on the picker ("Create or join a company"), not in the workspace menu. Invite links (`?invite=`) still work from inside the app.
- The choice is remembered per tab and device (see "How it works") and forgotten on sign-in and sign-out, so the picker comes first after signing in.

### Onboarding (no company yet)

The `Onboarding` screen has these tabs. The workspace picker also opens it as "Create or join a company". Creating or joining a company opens it on that device (the app starts over in it). Errors clear when you switch tabs or edit a field, and the button shows "Creating…"/"Joining…" while the request runs.
- **Create**: company name and handle. The handle is filled in from the name and must match `^[a-z0-9][a-z0-9-]{1,38}$`. Calls `create_company`, which makes the caller the owner.
- **Join with invite**: paste a link or a bare token. Everything after `invite=` is used. Calls `accept_invite`.
- **Find** (super admins only): look up a company by handle with `find_company` and send a `request_join`. The search has its own field, separate from the Create tab's handle.

### Invites

- **Email invites** ("Invite people", shown to admins, and to members only when `members_can_invite` is on): enter addresses separated by commas or new lines (`Name <address>` is accepted), or "Import CSV" (only the file's cells containing `@` are added), then pick a role. Anything that isn't an email address stops the send and is listed so it can be fixed. `invite_members` skips addresses that already belong to an active member of the company (no invite is made; the dialog lists them as "Already in the company"), and otherwise creates one single-use invite per address (`max_uses = 1`, expires in 30 days), or, when the address already has a pending invite, reuses it (same link, new role and inviter; returned with `existing = true`). The client (web and mobile) then calls `POST /api/invites/email` to send them; an invite is emailed at most once every 10 minutes, and a failed send clears `emailed_at` again (`release_invite_emails`). The modal shows a copyable link per address and whether it was emailed.
- **Pending invitations** in the Members view (`pending_invites`) list unused email invites with "Resend email" and "Copy link". Admins also get "Revoke". A member who can invite sees only the invites they sent. Invites for addresses that have since joined the company another way are left out. The list refetches when the member list changes and when the window regains focus.
- **Invite links** (admins, Company view > "Invitations and invite links"): role member or guest, expiry of 1, 7 or 30 days, optional max uses. These are made by `create_invite_link`. The list hides used-up invites and, like the join requests, refetches when the member list changes and when the window regains focus. "Revoke" asks for confirmation.
- **Opening a link**: `?invite=<token>` is saved to `localStorage["tm-invite"]` before sign-in (see [Authentication](authentication.md)). After sign-in, `InviteFromUrl` shows the company name, logo and role from `invite_info`, with "Join <company>" or "Not now".
- An email invite only works for the address it was sent to. `accept_invite` fails with a clear message when the person is already a member of that company, was deactivated in it, or the invite is revoked, expired or used up. Belonging to other companies doesn't matter.

### Company view (web: `CompanyView`)

- **Company details**: shows the owner and other details. The website is linked as typed when it has an `http(s)` scheme, with `https://` added when it has none, and shown as plain text otherwise.
- **Edit company profile** (admins): name, handle (owner only), email, phone, industry, size, website, address, description (max 500 characters) and logo upload.
- **Join requests** (admins): approve or decline (`review_join`).
- **Join settings** (admins): "allow join requests" and "members can invite". Approved email domains: the owner adds or removes them (removing asks for confirmation), and anyone who signs up with a matching domain joins automatically.
- **Danger zone**: non-owners can "Leave" (`leave_company`). The owner can "Delete company" after typing the handle to confirm (`delete_company`); the red "Delete company" button in that dialog stays disabled until the handle matches. This removes every channel, message and file.

### Members directory (`MembersView`) and member card

- Filter by role, department and status (active/deactivated). Presence dots show who is online.
- The member card (`MemberCard`) shows contact and about details. Actions: message (opens a DM), change role, deactivate/reactivate, remove, transfer ownership (owner only). Deactivate, remove and transfer ownership ask for confirmation.
- Edit profile (`ProfileModal`): full name, username, designation, phone and phone visibility. Changing the email sends a confirmation through `supabase.auth.updateUser({ email })`.

## How it works

- **Current company** ([multi_workspace](../supabase/migrations/20261227000000_multi_workspace.sql)): each client sends the workspace it shows in the `x-workchime-company` header on every database request (a `fetch` wrapper in `src/lib/supabase.ts` and `mobile/lib/supabase.ts`), and on calls to the API routes that act on a workspace (`/api/invites/email`, `/api/contact`, `/api/ai/*`, which pass it on through `asCaller` in `src/lib/company-header.ts`). `current_company()`, which most RPCs act on, returns that company when the caller is active in it (or is a super admin), else `profiles.current_company_id`. So two devices or tabs can sit in different workspaces, and a forged header can't reach a company the caller isn't in. `profiles.current_company_id` is the account's last-used workspace: `switch_company` sets it, and it is what a new device opens on and what requests without the header (Realtime, Storage, older app builds) use.
- **Which workspace a client shows**: the web store keeps it per tab (`sessionStorage`, with `localStorage` as the default for new tabs), the mobile store per device (AsyncStorage), under `tm-company:<user id>`. Each reload first loads the user's companies, keeps the remembered one if the user is still active there, else the account's last-used one, else the first. If the workspace on screen goes away (left, removed, deactivated, deleted) the client moves to another one and closes what was open. Both stores set `me.current_company_id` to the workspace on screen, so screens that read it follow the device's choice.
- **Links and notifications from another workspace**: opening a conversation, thread, task or call ring that belongs to another of the user's workspaces asks "Switch to <workspace>?" first, and then starts the app over there with the link (web: `openLink` in the store; mobile: `PushSignals` in `app/_layout.tsx` and `app/c/[id].tsx`). Behind the picker, with no workspace open yet, it opens straight away. A call answered on the phone's own call screen opens its workspace without asking, since answering already chose it (`lib/calls-impl.tsx`). Declining a call from the phone's call screen uses the call's own company room (`lib/callkit.ts`).
- **Unread in other workspaces**: `company_unreads()` returns, per company the caller is active in, everything new there: conversations with unread messages and followed threads with unread replies (muted ones left out), unread task notifications, and how many of all those are aimed at them. The web top bar shows a dot on the workspace logo and beside "Switch workspace…"; on mobile the Home header's workspace name and the You tab's "Switch workspace" row show it. The picker shows the counts per workspace. Both refresh on reload and, batched, when a message arrives somewhere outside the workspace on screen, a notification arrives or is read, or a thread is read on another device.
- **`add_company_member`** is internal (execute revoked from clients). Every way of joining goes through it. It upserts the membership (reactivating it if needed), adds non-guests to `#general` (creating the channel if it does not exist), and marks any join request as approved. It sets the person's last-used company only when they did it themselves (create, accept an invite) or have none yet, so an approved join request or a verified domain doesn't move anyone.
- **Guard trigger** `company_members_guard`: role and status can only change through the RPCs, which set `app.company_rpc = on`. Admins may edit another member's designation and department, but only the member can change their own phone number.
- **Several companies per user**: the one-company trigger (`company_members_single_company`, from [one_company_per_user](../supabase/migrations/20261112010000_one_company_per_user.sql)) was dropped in [multi_workspace](../supabase/migrations/20261227000000_multi_workspace.sql).
- **Plan limits** (from [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql)): the triggers `company_members_plan` and `company_invites_plan` enforce the member cap and Pro-only guests. Signing up with an approved domain swallows these errors, so the account is created but does not join the company.
- **Removing people**: `remove_member` (owner/admin) deletes the user's channel memberships (excluding DMs), project memberships and company membership. Their messages stay. `platform_delete_user` (super admins) deletes the `auth.users` row, which cascades. It refuses if the user still owns a company.
- **Invite emails**: `/api/invites/email` calls `claim_invite_emails` with the caller's JWT. The function returns only invites the caller created that still have an email address and are usable. It stamps `emailed_at`, so each invite is emailed at most once every 10 minutes. Mail goes out through `src/lib/mailer` (see [Email](email.md)).

## Data model

| Table | Key columns | Defined in |
|---|---|---|
| `companies` | `name`, `handle` (unique), `logo_url`, profile fields, `owner_id`, `allow_join_requests` (default true), `members_can_invite` (default false); plan columns added by plans migration | [phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql) |
| `company_members` | PK (`company_id`, `user_id`), `role`, `status` (`active`/`deactivated`), `designation`, `department`, `phone`, `phone_visible`, `invited_by`, `joined_at` | phase4_companies |
| `company_invites` | `email` (null for a link), `role`, `token` (unique), `max_uses`, `uses`, `expires_at` (default +30 days), `revoked_at`, `emailed_at` | phase4_companies; `emailed_at` in [invite_emails](../supabase/migrations/20261221000000_invite_emails.sql) |
| `join_requests` | PK (`company_id`, `user_id`), `status` (`pending`/`approved`/`declined`), `reviewed_by` | phase4_companies |
| `company_domains` | `domain` (PK), `company_id` | phase4_companies |
| `profiles.current_company_id`, `channels.company_id` | | phase4_companies |

**RLS** (phase4): members read their company; admins update it; co-members read `company_members`; members update their own row and admins update any row (the guard trigger limits which columns); admins read `company_invites`; the requester and admins read `join_requests`, and the requester can delete (withdraw) their own; members read `company_domains`, and only the owner can insert or delete them. In storage, avatars live at `<user id>/...` and logos at `company/<company id>/...`. `profiles` are readable only when the reader shares a company with the profile (`shares_company`).

**RPCs**: `create_company`, `switch_company`, `invite_members`, `create_invite_link`, `revoke_invite`, `invite_info`, `accept_invite` and `request_join` (last changed in [multi_workspace](../supabase/migrations/20261227000000_multi_workspace.sql)), `find_company`, `company_unreads` (last changed in [threads_per_workspace](../supabase/migrations/20261231040000_threads_per_workspace.sql)), `review_join`, `pending_join_requests`, `set_member_role`, `set_member_status`, `transfer_ownership` (the old owner becomes admin), `leave_company`, `delete_company`, `company_directory` (masks email/phone by viewer role; `invited_by` and `last_sign_in_at` are shown to admins only), `remove_member` and `platform_delete_user` ([remove_users](../supabase/migrations/20261104040000_remove_users.sql)), `claim_invite_emails` (invite_emails), `invite_members` and `pending_invites` (last changed in [p3_onboarding](../supabase/migrations/20261224000000_p3_onboarding.sql), which skips and hides addresses of active members through the internal helper `is_member_email`).

**Helpers**: `current_company()`, `company_role(cid)`, `is_company_admin(cid)`, `is_admin()` (admin of the current company), `shares_company(uid)`, `is_member(cid)`, `can_read(cid)`.

## API routes

| Method | Path | Auth | Request / response |
|---|---|---|---|
| POST | `/api/invites/email` | Bearer user JWT | `{ tokens: string[] }` (max 200) returns `{ sent, failed }`. `401` without JWT, `400` with no tokens or an RPC error, `503` (`"Email isn't set up on this server"`) when mail is not configured |
| GET | `/api/scim/v2/Users` | `Bearer $SCIM_TOKEN` | SCIM ListResponse; supports `startIndex`, `count` (max 200), `filter=userName eq "x"` |
| POST | `/api/scim/v2/Users` | same | Creates a confirmed auth user from `emails[0].value` or `userName`, plus `name`. `201`, or `409` if it already exists |
| GET | `/api/scim/v2/Users/{id}` | same | SCIM user, or `404` |
| PATCH / PUT | `/api/scim/v2/Users/{id}` | same | Only `active` is honoured. `active: false` bans the user for 876000 hours, `true` lifts the ban |
| DELETE | `/api/scim/v2/Users/{id}` | same | Deactivates (bans) the user, does not delete. `204` |

The join link in invite emails is `NEXT_PUBLIC_APP_URL/?invite=<token>`. Without `NEXT_PUBLIC_APP_URL` it is `<request origin>/app/?invite=<token>`.

## Configuration

| Env var | Used by |
|---|---|
| `NEXT_PUBLIC_APP_URL` | Join links in invite emails and `inviteUrl()` |
| Mail settings read by `src/lib/mailer` | `/api/invites/email`; see [Email](email.md) and [Setup and deployment](setup-and-deployment.md) |
| `SCIM_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY` | SCIM routes. Both must be set or every request returns `401` |

## Platform differences

- **Web/desktop**: the full feature set in `Company.tsx`. Invite modal with CSV import, and the email is sent automatically.
- **Mobile**: [company.tsx](../mobile/app/company.tsx) ports `MembersView` and `CompanyView`. Its tabs are "Members", plus "Settings" for admins or "Leave" for others. [invite.tsx](../mobile/app/invite.tsx) creates invites with `invite_members` and offers "Share link" through the system share sheet. It does **not** call `/api/invites/email`, so invites created on mobile are not emailed. [WorkspaceForm.tsx](../mobile/components/WorkspaceForm.tsx), opened from [workspace.tsx](../mobile/app/workspace.tsx), ports `Onboarding`. Web and mobile show "Invite" only when `members_can_invite` is on (or to admins). Mobile does not list "Already in the company" addresses: `invite_members` skips them and returns no row.

## Code map

- [Company.tsx](../src/components/chat/Company.tsx): `Onboarding`, `WorkspacePicker`, `InviteFromUrl`, `CompanySwitcher` (the workspace menu), `MembersView`, `InviteModal`, `emailInvites`, `MemberCard`, `ProfileModal`, `CompanyView`
- [api/invites/email/route.ts](../src/app/api/invites/email/route.ts): sends invitation emails
- [api/scim/v2/Users/](../src/app/api/scim/v2/Users/scim.ts): SCIM helpers and routes
- [mobile/app/company.tsx](../mobile/app/company.tsx), [invite.tsx](../mobile/app/invite.tsx), [workspace.tsx](../mobile/app/workspace.tsx), [WorkspaceForm.tsx](../mobile/components/WorkspaceForm.tsx)
- Migrations: [phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql), [remove_users](../supabase/migrations/20261104040000_remove_users.sql), [one_company_per_user](../supabase/migrations/20261112010000_one_company_per_user.sql), [invite_emails](../supabase/migrations/20261221000000_invite_emails.sql), [invite_dedupe](../supabase/migrations/20261221010000_invite_dedupe.sql), [p3_onboarding](../supabase/migrations/20261224000000_p3_onboarding.sql)

## Limitations and notes

- Realtime events, Storage requests and in-app call rings use the account's last-used workspace or the one on screen. A call from another workspace rings through push notifications (and the phone's call screen), not the in-app ring of a web tab showing a different workspace.
- Join requests are reachable only through the super-admin-only "Find" tab, so regular users cannot send them from the UI.
- SCIM works on Supabase auth users across the whole platform. It does not assign company membership or roles, and it ignores profile updates other than `active`. A banned user stays a company member.
- SCIM list filtering runs on a single page of `listUsers` results, so `userName eq` may miss users on other pages.
- Invites created on mobile are not emailed (see Platform differences).
