-- Approved pricing, phase 1: two plans (Free, Pro), workspace plan states, and every Free/Pro limit enforced here.
-- The limits are rows of public.plans and nothing else; docs/plans-and-billing.md has the approved numbers.
--
-- A workspace is in one of five states (companies.plan_state):
--   free        never paid (or its trial is over)           -> Free limits
--   trial       the one 14-day trial, until trial_ends_at    -> Pro limits
--   active      paid, or complimentary (set by a super admin)-> Pro limits
--   grace       a payment failed, until grace_ends_at        -> Pro limits
--   downgraded  was paid; grace ran out or it was cancelled  -> Free limits, nothing deleted, the owner can export
-- effective_state() applies the two deadlines the moment they pass; workspace_tick() (pg_cron) stores the result later.
-- companies.plan keeps saying 'free' or 'pro' for app versions that only know that column.
--
-- Errors about a plan limit carry a hint 'upgrade:<limit>', which the apps turn into an upgrade prompt.

-- Plans -----------------------------------------------------------------------------------------------------------

alter table public.plans
  add column if not exists price_year_cents int,
  add column if not exists max_channels int,                -- public and private, archived ones not counted
  add column if not exists included_guests int not null default 0, -- guests beyond this are paid seats
  add column if not exists storage_per_seat boolean not null default false, -- storage_bytes is per paid seat, pooled
  add column if not exists edit_window_minutes int,         -- authors can edit/delete for this long; null = always
  add column if not exists max_group_call_minutes int,      -- calls with 3 or more people; null = no limit
  add column if not exists group_screen_share boolean not null default false,
  add column if not exists call_recording boolean not null default false,
  add column if not exists meeting_scheduling boolean not null default false,
  add column if not exists scheduled_messages boolean not null default false,
  add column if not exists reminders boolean not null default false,
  add column if not exists custom_emoji boolean not null default false,
  add column if not exists file_versions boolean not null default false,
  add column if not exists roles boolean not null default false,
  add column if not exists sso boolean not null default false,
  add column if not exists two_factor boolean not null default false,
  add column if not exists data_export boolean not null default false,
  add column if not exists branding boolean not null default false,
  add column if not exists provisioning boolean not null default false,
  add column if not exists priority_support boolean not null default false;

update public.plans set
  price_cents = 0, price_year_cents = 0, max_members = 10, max_channels = 5, included_guests = 0,
  storage_bytes = 5368709120, storage_per_seat = false, max_file_bytes = 10485760,
  history_days = 90, purge_days = null,                     -- hidden, never deleted
  edit_window_minutes = 15, max_call_participants = 3, max_group_call_minutes = 30
where id = 'free';

update public.plans set
  price_cents = 500, price_year_cents = 5000, max_members = null, max_channels = null, included_guests = 5,
  storage_bytes = 107374182400, storage_per_seat = true, max_file_bytes = 1073741824,
  history_days = null, purge_days = null, edit_window_minutes = null, max_call_participants = 100, max_group_call_minutes = null,
  guests = true, group_screen_share = true, call_recording = true, meeting_scheduling = true, scheduled_messages = true,
  reminders = true, custom_emoji = true, file_versions = true, roles = true, sso = true, two_factor = true,
  data_export = true, branding = true, provisioning = true, priority_support = true
where id = 'pro';

-- The largest plan's file size. The project-wide limit (Dashboard > Storage > Settings) must be at least this too.
update storage.buckets set file_size_limit = 1073741824 where id = 'attachments';

-- States ----------------------------------------------------------------------------------------------------------

alter table public.companies
  add column if not exists plan_state text not null default 'free'
    check (plan_state in ('free', 'trial', 'active', 'grace', 'downgraded')),
  add column if not exists complimentary boolean not null default false, -- Pro without a subscription, given by a super admin
  add column if not exists trial_started_at timestamptz,                 -- set once, ever: one trial per workspace
  add column if not exists trial_ends_at timestamptz,
  add column if not exists grace_ends_at timestamptz;

-- Workspaces on Pro or Enterprise keep Pro. Those without a live subscription are marked complimentary, so they can be
-- found and changed in Super admin.
update public.companies c set
  plan_state = case when exists (select 1 from public.company_billing b where b.company_id = c.id and b.status = 'past_due') then 'grace' else 'active' end,
  grace_ends_at = case when exists (select 1 from public.company_billing b where b.company_id = c.id and b.status = 'past_due') then now() + interval '7 days' end,
  complimentary = not exists (select 1 from public.company_billing b where b.company_id = c.id and b.status in ('active', 'trialing', 'past_due')),
  plan = 'pro'
where c.plan <> 'free' and c.plan_state = 'free';
delete from public.plans where id = 'enterprise';

create or replace function public.effective_state(c public.companies) returns text
language sql stable set search_path = public as $$
  select case
    when c.plan_state = 'trial' and c.trial_ends_at <= now() then 'free'
    when c.plan_state = 'grace' and c.grace_ends_at <= now() then 'downgraded'
    else c.plan_state end;
$$;

create or replace function public.workspace_state(cid uuid) returns text
language sql stable security definer set search_path = public as $$
  select effective_state(c) from companies c where c.id = cid;
$$;

create or replace function public.is_pro(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(workspace_state(cid) in ('trial', 'active', 'grace'), false);
$$;

create or replace function public.company_plan(cid uuid) returns public.plans
language sql stable security definer set search_path = public as $$
  select p.* from companies c join plans p on p.id = case when effective_state(c) in ('trial', 'active', 'grace') then 'pro' else 'free' end
  where c.id = cid;
$$;

-- Raised for every plan limit: the text is for people, the hint for the apps
create or replace function public.plan_limit(p_limit text, p_message text) returns void
language plpgsql set search_path = public as $$
begin
  raise exception '%', p_message using hint = 'upgrade:' || p_limit;
end $$;

-- Plan fields only change through functions that set app.company_rpc; retention needs a plan that allows it
create or replace function public.guard_company_plan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and coalesce(current_setting('app.company_rpc', true), '') <> 'on'
     and (new.plan, new.plan_changed_at, new.upgrade_requested_at, new.plan_state, new.complimentary, new.trial_started_at,
          new.trial_ends_at, new.grace_ends_at, new.owner_id)
      is distinct from
         (old.plan, old.plan_changed_at, old.upgrade_requested_at, old.plan_state, old.complimentary, old.trial_started_at,
          old.trial_ends_at, old.grace_ends_at, old.owner_id) then
    raise exception 'the plan and the owner can''t be changed here';
  end if;
  if new.retention_days is not null and new.retention_days is distinct from old.retention_days and not has_feature(new.id, 'custom_retention') then
    perform plan_limit('retention', 'Message and file retention policies are part of Pro.');
  end if;
  return new;
end $$;

-- Super admins: Pro as a gift, or back to Free. Never touches a workspace that pays through Stripe.
create or replace function public.set_company_plan(p_company uuid, p_plan text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_super_admin() then raise exception 'super admins only'; end if;
  if p_plan not in ('free', 'pro') then raise exception 'unknown plan'; end if;
  if exists (select 1 from company_billing where company_id = p_company and status in ('active', 'trialing', 'past_due')) then
    raise exception 'This workspace pays through Stripe. Change or cancel its subscription there.';
  end if;
  perform set_config('app.company_rpc', 'on', true);
  update companies set plan = p_plan, plan_state = case when p_plan = 'pro' then 'active' else 'free' end,
    complimentary = (p_plan = 'pro'), grace_ends_at = null, plan_changed_at = now(), upgrade_requested_at = null
  where id = p_company;
end $$;

create or replace function public.request_upgrade(p_plan text, p_message text default '') returns json
language plpgsql security definer set search_path = public as $$
declare co companies; who record;
begin
  if not is_admin() then raise exception 'only admins can change the plan'; end if;
  if p_plan <> 'pro' then raise exception 'unknown plan'; end if;
  select * into co from companies where id = current_company();
  select coalesce(nullif(p.full_name, ''), p.username) as name, u.email into who
  from profiles p join auth.users u on u.id = p.id where p.id = auth.uid();
  perform set_config('app.company_rpc', 'on', true);
  update companies set upgrade_requested_at = now() where id = co.id;
  insert into contact_requests (kind, name, email, company, message, company_id)
  values ('upgrade', who.name, who.email, co.name,
          format('Requested plan: %s (currently %s). %s', p_plan, co.plan, coalesce(p_message, '')), co.id);
  return json_build_object('name', who.name, 'email', who.email, 'company', co.name, 'handle', co.handle, 'plan', co.plan,
                           'members', (select count(*) from company_members where company_id = co.id and status = 'active'));
end $$;

-- Seats and storage -------------------------------------------------------------------------------------------------

-- Paid seats: active members, plus guests beyond the ones Pro includes
create or replace function public.billable_seats(cid uuid) returns int
language sql stable security definer set search_path = public as $$
  select greatest(1, count(*) filter (where role <> 'guest')
    + greatest(0, count(*) filter (where role = 'guest') - (select included_guests from plans where id = 'pro')))::int
  from company_members where company_id = cid and status = 'active';
$$;

create or replace function public.storage_quota(cid uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select p.storage_bytes * case when p.storage_per_seat then billable_seats(cid) else 1 end from company_plan(cid) p;
$$;

-- Members ---------------------------------------------------------------------------------------------------------

create or replace function public.enforce_member_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare p plans := company_plan(new.company_id); n int;
begin
  if new.status <> 'active' then return new; end if;
  -- add_company_member upserts; the update half of the upsert is checked on its own
  if tg_op = 'INSERT' and exists (select 1 from company_members where company_id = new.company_id and user_id = new.user_id) then
    return new;
  end if;
  if new.role = 'guest' and not coalesce(p.guests, false)
     and (tg_op = 'INSERT' or old.role <> 'guest' or old.status <> 'active') then
    perform plan_limit('guests', 'Guest accounts are part of Pro.');
  end if;
  if p.max_members is not null and (tg_op = 'INSERT' or old.status <> 'active') then
    -- One at a time per workspace, so two people can't both take the last place
    perform pg_advisory_xact_lock(hashtext('members:' || new.company_id::text));
    select count(*) into n from company_members where company_id = new.company_id and status = 'active';
    if n >= p.max_members then
      if new.user_id = auth.uid() then
        raise exception 'This workspace already has % members, the most the Free plan allows. Ask its owner to upgrade to Pro, then open your invitation again.', p.max_members;
      end if;
      perform plan_limit('members', format('The %s plan allows up to %s members, the owner included.', p.name, p.max_members));
    end if;
  end if;
  return new;
end $$;

create or replace function public.enforce_guest_invites() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role = 'guest' and not has_feature(new.company_id, 'guests') then
    perform plan_limit('guests', 'Guest accounts are part of Pro.');
  end if;
  if new.role = 'admin' and not has_feature(new.company_id, 'roles') then
    perform plan_limit('roles', 'The Admin role is part of Pro.');
  end if;
  return new;
end $$;
drop trigger if exists company_invites_plan on public.company_invites;
create trigger company_invites_plan before insert or update of role on public.company_invites
for each row execute function public.enforce_guest_invites();

-- After a downgrade everyone stays, but only the first 10 (the owner, then by joining date) can post. Guests can't.
create or replace function public.can_post_in(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when p.max_members is null then true
      when me.user_id is null then is_super_admin()
      when me.role = 'guest' then false
      when me.role = 'owner' then true
      else (select count(*) from company_members o
            where o.company_id = cid and o.status = 'active' and o.role <> 'guest'
              and (o.role = 'owner' or (o.joined_at, o.user_id) < (me.joined_at, me.user_id))) < p.max_members end
    from company_plan(cid) p
    left join company_members me on me.company_id = cid and me.user_id = auth.uid() and me.status = 'active'), true);
$$;

-- One workspace per owner account on Free. Someone who pays for a workspace can own any number.
create or replace function public.can_own_another(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from super_admins where user_id = p_user)
    or not exists (select 1 from companies where owner_id = p_user)
    or exists (select 1 from companies c where c.owner_id = p_user and effective_state(c) in ('active', 'grace'));
$$;

create or replace function public.create_company(p_name text, p_handle text) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  perform pg_advisory_xact_lock(hashtext('owner:' || auth.uid()::text));
  if not can_own_another(auth.uid()) then
    perform plan_limit('workspaces', 'On the Free plan you can own one workspace. Upgrade it to Pro to create more.');
  end if;
  insert into companies (name, handle, owner_id) values (trim(p_name), lower(trim(p_handle)), auth.uid()) returning id into cid;
  perform add_company_member(cid, auth.uid(), 'owner', null);
  return cid;
end $$;

create or replace function public.transfer_ownership(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare co uuid := current_company();
begin
  if company_role(co) is distinct from 'owner' then raise exception 'only the owner can transfer ownership'; end if;
  if (select role from company_members where company_id = co and user_id = p_user and status = 'active') is null then
    raise exception 'the new owner must be an active member';
  end if;
  if workspace_state(co) not in ('active', 'grace') and not can_own_another(p_user) then
    raise exception 'That person already owns a workspace. On the Free plan an account can own one.';
  end if;
  perform set_config('app.company_rpc', 'on', true);
  update company_members set role = 'admin' where company_id = co and role = 'owner';
  update company_members set role = 'owner' where company_id = co and user_id = p_user;
  update companies set owner_id = p_user where id = co;
end $$;

-- Channels --------------------------------------------------------------------------------------------------------

create or replace function public.enforce_channel_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare p plans; n int;
begin
  if new.kind = 'dm' or new.archived or new.company_id is null then return new; end if;
  -- Only when it starts to count: created, unarchived, or turned from a DM into a channel
  if tg_op = 'UPDATE' and not old.archived and old.kind <> 'dm' then return new; end if;
  -- Every workspace has #general (names are unique, so there is only one); it counts, but is never refused
  if tg_op = 'INSERT' and new.kind = 'public' and lower(new.name) = 'general' then return new; end if;
  p := company_plan(new.company_id);
  if p.max_channels is null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('channels:' || new.company_id::text));
  select count(*) into n from channels where company_id = new.company_id and kind <> 'dm' and not archived and id <> new.id;
  if n >= p.max_channels then
    perform plan_limit('channels', format('The %s plan allows up to %s channels, public and private together.', p.name, p.max_channels));
  end if;
  return new;
end $$;
drop trigger if exists channels_plan on public.channels;
create trigger channels_plan before insert or update of archived, kind on public.channels
for each row execute function public.enforce_channel_limit();

-- Message history -------------------------------------------------------------------------------------------------

create or replace function public.in_history(p_channel uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select p_at > now() - make_interval(days => p.history_days)
    from channels ch join companies c on c.id = ch.company_id
    join plans p on p.id = case when effective_state(c) in ('trial', 'active', 'grace') then 'pro' else 'free' end
    where ch.id = p_channel), true);
$$;

-- These read messages past RLS, so they apply the history window (and workspace access) themselves
create or replace function public.channel_previews()
returns table (channel_id uuid, body text, user_id uuid, created_at timestamptz, bot_name text)
language sql stable security definer set search_path = public as $$
  select m.channel_id, l.body, l.user_id, l.created_at, l.bot_name
  from channel_members m
  cross join lateral (
    select body, user_id, created_at, bot_name from messages
    where channel_id = m.channel_id and (parent_id is null or also_in_channel) and deleted_at is null
    order by created_at desc limit 1
  ) l
  where m.user_id = auth.uid() and in_history(m.channel_id, l.created_at)
    and (channel_company(m.channel_id) is null or company_role(channel_company(m.channel_id)) is not null);
$$;

create or replace function public.thread_unreads()
returns table (message_id uuid, channel_id uuid, unread bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select p.id, p.channel_id,
         count(r.id),
         count(r.id) filter (where auth.uid() = any (r.mentions))
  from messages p
  join channel_members cm on cm.channel_id = p.channel_id and cm.user_id = auth.uid()
  left join thread_reads tr on tr.message_id = p.id and tr.user_id = auth.uid()
  join messages r on r.parent_id = p.id and r.deleted_at is null
    and (r.user_id <> auth.uid() or r.bot_name is not null)
    and not (r.bot_name is null and exists (select 1 from user_blocks b where b.blocker_id = auth.uid() and b.blocked_id = r.user_id))
    and r.created_at > coalesce(
      tr.last_read_at,
      (select max(created_at) from messages o where (o.id = p.id or o.parent_id = p.id) and o.user_id = auth.uid()),
      '-infinity'
    )
  where p.reply_count > 0 and p.parent_id is null and follows_thread(p.id) and in_history(p.channel_id, p.created_at)
  group by p.id, p.channel_id;
$$;

-- Whether a conversation has messages the plan hides, so the app can say so where the visible ones end
create or replace function public.has_archived_messages(p_channel uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select can_read(p_channel) and exists (
    select 1 from messages m, company_plan(channel_company(p_channel)) p
    where m.channel_id = p_channel and p.history_days is not null and m.deleted_at is null
      and m.created_at <= now() - make_interval(days => p.history_days));
$$;

-- On Free, authors can edit and delete for 15 minutes
create or replace function public.in_edit_window(p_channel uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_at > now() - make_interval(mins => (company_plan(channel_company(p_channel))).edit_window_minutes), true);
$$;

-- Files: hidden with the message they belong to (files are uploaded as their message is sent)
drop policy if exists "readers download" on storage.objects;
create policy "readers download" on storage.objects for select to authenticated using (
  bucket_id = 'attachments'
  and public.can_read(((storage.foldername(name))[1])::uuid)
  and public.in_history(((storage.foldername(name))[1])::uuid, created_at)
);

-- Deleting your own files keeps to the same time limit as deleting your own messages
drop policy if exists "uploaders delete own attachments" on storage.objects;
create policy "uploaders delete own attachments" on storage.objects for delete to authenticated using (
  bucket_id = 'attachments' and owner_id = (select auth.uid())::text
  and public.in_edit_window(((storage.foldername(name))[1])::uuid, created_at)
);

-- Uploads stop at the workspace's quota. Over it (after a downgrade) storage is read-only.
create or replace function public.can_upload(p_channel uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select can_post_in(c.company_id) and storage_used(c.company_id) < storage_quota(c.company_id) from channels c where c.id = p_channel),
    true);
$$;

create or replace function public.enforce_attachment_size() returns trigger
language plpgsql security definer set search_path = public as $$
declare folder text := split_part(new.name, '/', 1); sz bigint; lim bigint; cid uuid; quota bigint; used bigint;
begin
  if new.bucket_id <> 'attachments' or new.metadata is null then return new; end if;
  sz := coalesce(nullif(new.metadata ->> 'size', ''), nullif(new.metadata ->> 'contentLength', ''))::bigint;
  if sz is null or folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return new; end if;
  cid := channel_company(folder::uuid);
  if cid is null then return new; end if;
  lim := (company_plan(cid)).max_file_bytes;
  if lim is not null and sz > lim then
    raise exception 'file_too_large: this file is % bytes; files on this plan can be up to % bytes', sz, lim
      using errcode = '22023', hint = 'upgrade:file_size';
  end if;
  -- Not again for a file already stored (its metadata being rewritten), or it would block on its own size
  if tg_op = 'UPDATE' and (old.metadata ->> 'size') is not null then return new; end if;
  quota := storage_quota(cid);
  used := storage_used(cid);
  if quota is not null and used + sz > quota then
    raise exception 'storage_full: this workspace has used % of % bytes', used, quota using errcode = '22023', hint = 'upgrade:storage';
  end if;
  return new;
end $$;

-- Retention: only a policy the workspace set, on a plan that has them. Nothing is deleted for being on Free.
create or replace function public.apply_retention() returns bigint
language plpgsql security definer set search_path = public as $$
declare n bigint := 0; k bigint; co record;
begin
  if auth.uid() is not null and not is_admin() then raise exception 'admins only'; end if;
  for co in
    select c.id, c.retention_days as days from companies c
    where c.retention_days is not null and has_feature(c.id, 'custom_retention')
      and (auth.uid() is null or c.id = current_company())
  loop
    delete from messages m using channels ch
    where ch.id = m.channel_id and ch.company_id = co.id
      and m.created_at < now() - make_interval(days => co.days) and m.pinned_at is null;
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  return n;
end $$;

-- Sending, editing, deleting --------------------------------------------------------------------------------------

create or replace function public.enforce_message_plan() returns trigger
language plpgsql set search_path = public as $$
begin
  -- Only what people do themselves; the database's own functions (moderation, retention, counters) aren't limited
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    -- Stamped by the server, so an edit window can't be stretched with a made-up date
    new.created_at := now();
    if not can_post_in(channel_company(new.channel_id)) then
      perform plan_limit('post', 'This workspace is over the Free plan''s 10 members, so you can read but not post. The owner can upgrade to Pro or remove members.');
    end if;
  elsif (new.body is distinct from old.body or (new.deleted_at is not null and old.deleted_at is null))
        and not in_edit_window(old.channel_id, old.created_at) then
    perform plan_limit('edit', 'On the Free plan, messages can be edited or deleted for 15 minutes after sending.');
  end if;
  return new;
end $$;
drop trigger if exists messages_plan on public.messages;
create trigger messages_plan before insert or update on public.messages
for each row execute function public.enforce_message_plan();

-- Reminders and meetings --------------------------------------------------------------------------------------------

alter table public.reminders add column if not exists company_id uuid references public.companies on delete cascade default public.current_company();

create or replace function public.enforce_reminder_plan() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'UPDATE' then
    new.company_id := old.company_id;
    -- Ticking one off is always possible; moving or rewording one is setting a new reminder
    if new.text is not distinct from old.text and new.remind_at is not distinct from old.remind_at
       and (new.done_at is not null or old.done_at is null) then return new; end if;
    if new.company_id is null then new.company_id := current_company(); end if;
  end if;
  if company_role(new.company_id) is null then raise exception 'open a workspace first'; end if;
  if not has_feature(new.company_id, 'reminders') then perform plan_limit('reminders', 'Reminders are part of Pro.'); end if;
  return new;
end $$;
drop trigger if exists reminders_plan on public.reminders;
create trigger reminders_plan before insert or update on public.reminders
for each row execute function public.enforce_reminder_plan();

create or replace function public.enforce_meeting_plan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not has_feature(channel_company(new.channel_id), 'meeting_scheduling') then
    perform plan_limit('meetings', 'Scheduling meetings is part of Pro. You can still start a call at any time.');
  end if;
  return new;
end $$;
drop trigger if exists meetings_plan on public.meetings;
create trigger meetings_plan before insert on public.meetings
for each row execute function public.enforce_meeting_plan();

-- Calls -----------------------------------------------------------------------------------------------------------

-- People one call can carry technically, whatever the plan. Calls connect every person to every other person, which
-- stops working well beyond about 10. Raise this to 100 once calls run through a media server (SFU).
create or replace function public.call_capacity() returns int
language sql immutable as $$ select 10 $$;

alter table public.call_sessions
  add column if not exists group_since timestamptz,  -- when a third person first joined
  add column if not exists over_at timestamptz;      -- the plan's time for group calls ran out

create or replace function public.call_people(p_channel uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(distinct user_id)::int from call_participants where channel_id = p_channel and seen_at > now() - interval '45 seconds';
$$;
revoke execute on function public.call_people(uuid) from public, anon, authenticated;

create or replace function public.call_has_room(p_channel uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from call_participants
                 where channel_id = p_channel and user_id = auth.uid() and seen_at > now() - interval '45 seconds')
    or (not exists (select 1 from call_sessions where channel_id = p_channel and over_at is not null)
        and (select count(distinct user_id) from call_participants
             where channel_id = p_channel and user_id <> auth.uid() and seen_at > now() - interval '45 seconds')
            < least(call_capacity(), coalesce((company_plan(channel_company(p_channel))).max_call_participants, call_capacity())));
$$;

-- Joining a call, and the heartbeat while in it (every 20 s). Refuses a full call. Answers when a group call must end
-- (group_ends_at) and whether it has (over): the clients then leave.
drop function if exists public.join_call(uuid, text);
create function public.join_call(p_channel uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); pl plans := company_plan(channel_company(p_channel)); s call_sessions; here int; ends timestamptz;
begin
  if uid is null or not can_read(p_channel) then raise exception 'you can''t join this call'; end if;
  if p_key is null or p_key not like uid::text || ':%' then raise exception 'invalid call key'; end if;
  -- One join at a time per call, so two people can't both take the last place
  perform pg_advisory_xact_lock(hashtext('call:' || p_channel::text));
  -- Log calls that ended unlogged, and forget an earlier call here that was already logged, so this starts a new one
  perform close_stale_calls();
  delete from call_sessions cs where cs.channel_id = p_channel and cs.closed_at is null
    and not exists (select 1 from call_participants p where p.channel_id = p_channel and p.seen_at > now() - interval '45 seconds')
    and (cs.over_at is not null or exists (select 1 from messages m where m.channel_id = p_channel and m.parent_id is null
                and m.created_at >= cs.started_at and m.blocks @> '[{"type": "call"}]'::jsonb));
  -- A pair still talking after a group call's time ran out isn't cut off by someone else coming back to it
  if pl.max_group_call_minutes is not null
     and exists (select 1 from call_sessions where channel_id = p_channel and group_since + make_interval(mins => pl.max_group_call_minutes) <= now())
     and not exists (select 1 from call_participants where channel_id = p_channel and user_id = uid and seen_at > now() - interval '45 seconds')
     and call_people(p_channel) >= 2 then
    perform plan_limit('call_time', format('This call is full. Group calls on the %s plan last up to %s minutes, and this one is over.', pl.name, pl.max_group_call_minutes));
  end if;
  if not call_has_room(p_channel) then
    if exists (select 1 from call_sessions where channel_id = p_channel and over_at is not null) then
      perform plan_limit('call_time', format('This call is full. Group calls on the %s plan last up to %s minutes, and this one is over.', pl.name, pl.max_group_call_minutes));
    elsif pl.max_call_participants <= call_capacity() then
      perform plan_limit('call_size', format('This call is full. Group calls on the %s plan are limited to %s people.', pl.name, pl.max_call_participants));
    end if;
    raise exception 'This call is full. Calls can hold up to % people right now.', call_capacity();
  end if;
  insert into call_participants (channel_id, key, user_id) values (p_channel, p_key, uid)
  on conflict (channel_id, key) do update set seen_at = now();
  here := call_people(p_channel);
  insert into call_sessions (channel_id, people, last_user) values (p_channel, array[uid], uid)
  on conflict (channel_id) do update
    set people = case when uid = any(call_sessions.people) then call_sessions.people else call_sessions.people || uid end,
        last_user = uid, closed_at = null, group_since = coalesce(call_sessions.group_since, case when here >= 3 then now() end)
  returning * into s;
  if pl.max_group_call_minutes is not null and s.group_since is not null then
    ends := s.group_since + make_interval(mins => pl.max_group_call_minutes);
    -- Two people left in it is a one-to-one call again, which has no limit
    if s.over_at is null and ends <= now() and here >= 3 then
      update call_sessions set over_at = now() where channel_id = p_channel returning * into s;
    end if;
    if here < 3 then ends := null; end if;
  end if;
  return jsonb_build_object('group_ends_at', ends, 'over', s.over_at is not null);
end $$;
revoke execute on function public.join_call(uuid, text) from public, anon;
grant execute on function public.join_call(uuid, text) to authenticated;

-- Asked by the clients before sharing a screen or recording; the media itself never passes through the server
create or replace function public.call_permissions(p_channel uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'share', can_read(p_channel) and (p.group_screen_share or call_people(p_channel) <= 2),
    'record', can_read(p_channel) and p.call_recording)
  from company_plan(channel_company(p_channel)) p;
$$;
revoke execute on function public.call_permissions(uuid) from public, anon;
grant execute on function public.call_permissions(uuid) to authenticated;

-- What the apps show --------------------------------------------------------------------------------------------------

-- The current workspace's plan for any of its members: the limits (a plans row), the state and its dates
create or replace function public.workspace_plan() returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(p) || jsonb_build_object(
    'storage_bytes', storage_quota(c.id),
    'state', effective_state(c),
    'complimentary', c.complimentary,
    'trial_ends_at', case when effective_state(c) = 'trial' then c.trial_ends_at end,
    'grace_ends_at', case when effective_state(c) = 'grace' then c.grace_ends_at end,
    'can_start_trial', company_role(c.id) = 'owner' and effective_state(c) = 'free' and c.trial_started_at is null,
    'can_post', can_post_in(c.id),
    'call_capacity', call_capacity(),
    'members', (select count(*) from company_members where company_id = c.id and status = 'active'),
    'channels', (select count(*) from channels where company_id = c.id and kind <> 'dm' and not archived))
  from companies c, company_plan(c.id) p
  where c.id = current_company() and company_role(c.id) is not null;
$$;

create or replace function public.company_usage() returns json
language plpgsql stable security definer set search_path = public as $$
declare co uuid := current_company();
begin
  if not is_admin() then raise exception 'admins only'; end if;
  return json_build_object(
    'members', (select count(*) from company_members where company_id = co and status = 'active'),
    'guests', (select count(*) from company_members where company_id = co and status = 'active' and role = 'guest'),
    'seats', billable_seats(co),
    'channels', (select count(*) from channels where company_id = co and kind <> 'dm' and not archived),
    'storage_bytes', storage_used(co),
    'storage_quota', storage_quota(co),
    'webhooks', (select count(*) from channel_webhooks w join channels c on c.id = w.channel_id where c.company_id = co),
    'workflows', (select count(*) from workflows w join channels c on c.id = w.channel_id where c.company_id = co)
  );
end $$;

create or replace function public.enforce_integration_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare cid uuid; p plans; lim int; n int; what text;
begin
  select company_id into cid from channels where id = new.channel_id;
  p := company_plan(cid);
  if TG_TABLE_NAME = 'workflows' then
    lim := p.max_workflows; what := 'workflows';
    select count(*) into n from workflows w join channels c on c.id = w.channel_id where c.company_id = cid;
  else
    lim := p.max_webhooks; what := 'webhooks';
    select count(*) into n from channel_webhooks w join channels c on c.id = w.channel_id where c.company_id = cid;
  end if;
  if lim is not null and n >= lim then
    perform plan_limit(what, format('The %s plan allows up to %s %s.', p.name, lim, what));
  end if;
  return new;
end $$;

-- Helpers that answer about any workspace by id are for the functions and policies here, not for clients
revoke execute on function public.workspace_state(uuid), public.is_pro(uuid), public.billable_seats(uuid), public.storage_quota(uuid),
  public.can_own_another(uuid) from public, anon, authenticated;
revoke execute on function public.has_archived_messages(uuid), public.workspace_plan() from public, anon;
