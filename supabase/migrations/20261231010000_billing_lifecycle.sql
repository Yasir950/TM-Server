-- Approved pricing, phase 2: Stripe billing for Pro. Run after 20261231000000_plan_states.sql.
--
-- * One subscription per workspace, one per-seat price, quantity = paid seats (billable_seats).
-- * Someone added mid-cycle is prorated onto the next invoice. Someone removed is never credited: their seat stops
--   billing at the next renewal, and they keep access until then unless an admin removes them at once.
-- * A failed payment starts a 7-day grace period on full Pro, counted from the first failure. Paying brings the
--   workspace back to active at any time; after the grace period it falls back to the Free limits. Nothing is deleted.
-- * Only the owner can pay, change or cancel.
-- The Stripe side is src/lib/stripe.ts and src/app/api/billing/*.

-- Members who are leaving --------------------------------------------------------------------------------------------

alter table public.company_members
  add column if not exists leaves_at timestamptz,          -- removed or deactivated, with access until the paid period ends
  add column if not exists leaves_how text check (leaves_how in ('removed', 'deactivated'));

-- Access ends the moment leaves_at passes, not when the job below tidies up
create or replace function public.company_role(cid uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select 'owner' from companies where id = cid and is_super_admin()),
    (select role from company_members where company_id = cid and user_id = auth.uid() and status = 'active'
       and (leaves_at is null or leaves_at > now()))
  );
$$;

create or replace function public.guard_company_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and coalesce(current_setting('app.company_rpc', true), '') <> 'on'
     and (new.role, new.status, new.leaves_at, new.leaves_how, new.joined_at) is distinct from (old.role, old.status, old.leaves_at, old.leaves_how, old.joined_at) then
    raise exception 'use the member management actions to change roles or status';
  end if;
  -- Admins may edit another member's designation and department, nothing else of theirs
  if auth.uid() is not null and new.user_id <> auth.uid() and coalesce(current_setting('app.company_rpc', true), '') <> 'on'
     and (new.phone is distinct from old.phone or new.phone_visible is distinct from old.phone_visible) then
    raise exception 'only the member can change their phone number';
  end if;
  return new;
end $$;

-- Paid seats: active members, plus guests beyond the ones Pro includes. p_next: as of the next renewal, without the
-- people who are leaving.
drop function public.billable_seats(uuid) cascade;
create function public.billable_seats(cid uuid, p_next boolean default false) returns int
language sql stable security definer set search_path = public as $$
  select greatest(1, count(*) filter (where role <> 'guest')
    + greatest(0, count(*) filter (where role = 'guest') - (select included_guests from plans where id = 'pro')))::int
  from company_members
  where company_id = cid and status = 'active' and (leaves_at is null or (leaves_at > now() and not p_next));
$$;
revoke execute on function public.billable_seats(uuid, boolean) from public, anon, authenticated;

-- Billing state ------------------------------------------------------------------------------------------------------

alter table public.company_billing
  add column if not exists next_interval text check (next_interval in ('month', 'year')), -- a switch at the next renewal
  add column if not exists next_seats int,             -- seats the next invoice will bill (seats: paid for this period)
  add column if not exists seats_dirty_at timestamptz, -- members changed and Stripe doesn't know yet
  add column if not exists lock_token uuid,            -- one billing operation per workspace at a time
  add column if not exists locked_until timestamptz;

-- Only what the plan card shows; the ids and locks stay on the server
revoke select on public.company_billing from authenticated;
grant select (company_id, status, billing_interval, seats, current_period_end, cancel_at_period_end, next_interval, next_seats)
  on public.company_billing to authenticated;

-- Every Stripe event is handled once. Stripe sends events again when it gets no answer, and sometimes twice anyway.
create table if not exists public.stripe_events (
  id text primary key,
  type text not null,
  status text not null default 'processing' check (status in ('processing', 'done', 'failed')),
  attempts int not null default 1,
  error text,
  started_at timestamptz not null default now(),
  done_at timestamptz
);
alter table public.stripe_events enable row level security;
revoke all on public.stripe_events from anon, authenticated;
grant all on public.stripe_events to service_role;

-- 'run': handle it now; 'done': already handled; 'busy': another request is on it (Stripe should ask again)
create or replace function public.stripe_event_begin(p_id text, p_type text) returns text
language plpgsql security definer set search_path = public as $$
declare e stripe_events;
begin
  insert into stripe_events (id, type) values (p_id, p_type) on conflict (id) do nothing;
  if found then return 'run'; end if;
  select * into e from stripe_events where id = p_id for update;
  if e.status = 'done' then return 'done'; end if;
  if e.status = 'processing' and e.started_at > now() - interval '2 minutes' then return 'busy'; end if;
  update stripe_events set status = 'processing', attempts = attempts + 1, started_at = now(), error = null where id = p_id;
  return 'run';
end $$;

create or replace function public.stripe_event_end(p_id text, p_error text default null) returns void
language sql security definer set search_path = public as $$
  update stripe_events set status = case when p_error is null then 'done' else 'failed' end, error = left(p_error, 500), done_at = now() where id = p_id;
  delete from stripe_events where started_at < now() - interval '90 days';
$$;

-- What the billing routes need, for the owner of the workspace the request names
create or replace function public.billing_context() returns json
language plpgsql stable security definer set search_path = public as $$
declare co companies; b company_billing;
begin
  select * into co from companies where id = current_company();
  if co.id is null or company_role(co.id) is distinct from 'owner' then raise exception 'Only the workspace owner can manage billing.'; end if;
  select * into b from company_billing where company_id = co.id;
  return json_build_object(
    'company_id', co.id, 'company', co.name, 'state', effective_state(co),
    'email', (select email from auth.users where id = co.owner_id),
    'seats', billable_seats(co.id, true),
    'customer', b.stripe_customer_id, 'subscription', b.stripe_subscription_id, 'status', b.status);
end $$;

create or replace function public.is_live_status(p_status text) returns boolean
language sql immutable as $$ select coalesce(p_status in ('active', 'trialing', 'past_due'), false) $$;

create or replace function public.email_owner(p_company uuid, p_template text, p_data jsonb default '{}') returns void
language sql security definer set search_path = public as $$
  select email_to(c.owner_id, p_template, jsonb_build_object('company', c.name, 'path', '/?billing=portal') || p_data)
  from companies c where c.id = p_company and c.owner_id is not null;
$$;

-- Stores a subscription as Stripe reports it now and moves the workspace between its states. Safe to repeat.
-- p_failed_at: when the invoice that isn't paid was first charged (past_due only).
drop function public.billing_apply(text, uuid, text, text, text, int, timestamptz, boolean);
create function public.billing_apply(
  p_customer text, p_company uuid, p_subscription text, p_status text, p_interval text, p_seats int,
  p_period_end timestamptz, p_cancel_at_period_end boolean, p_failed_at timestamptz default null,
  p_next_interval text default null, p_next_seats int default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  co companies;
  old company_billing;
  is_live boolean := is_live_status(p_status);
  was_live boolean;
  grace timestamptz;
begin
  select * into co from companies where id = p_company for update;
  insert into company_billing (stripe_customer_id, company_id) values (p_customer, co.id) on conflict do nothing;
  select * into old from company_billing where stripe_customer_id = p_customer for update;
  -- Another customer already pays for this workspace
  if old.stripe_customer_id is null then raise exception 'workspace % is billed to another customer', p_company; end if;
  was_live := is_live_status(old.status);

  -- An old or never-paid subscription must not overwrite the one that is paying for the plan
  if old.stripe_subscription_id is distinct from p_subscription and was_live and not is_live then return; end if;

  update company_billing set stripe_subscription_id = p_subscription, status = p_status, billing_interval = p_interval,
    seats = p_seats, next_seats = coalesce(p_next_seats, p_seats), current_period_end = p_period_end,
    cancel_at_period_end = coalesce(p_cancel_at_period_end, false), next_interval = p_next_interval, updated_at = now()
  where stripe_customer_id = p_customer;
  if old.company_id is null or co.id is null then return; end if;

  perform set_config('app.company_rpc', 'on', true);
  if p_status in ('active', 'trialing') then
    update companies set plan = 'pro', plan_state = 'active', complimentary = false, grace_ends_at = null, upgrade_requested_at = null,
      trial_ends_at = case when plan_state = 'trial' then least(trial_ends_at, now()) else trial_ends_at end,
      plan_changed_at = case when plan_state = 'active' and not complimentary then plan_changed_at else now() end
    where id = co.id;
    if co.plan_state in ('grace', 'downgraded') then perform email_owner(co.id, 'payment_recovered'); end if;
  elsif p_status = 'past_due' then
    -- Later failures of the same debt, or an event that arrives twice, don't extend the grace period
    if co.plan_state in ('grace', 'downgraded') and old.status = 'past_due' then return; end if;
    grace := coalesce(p_failed_at, now()) + interval '7 days';
    update companies set plan = 'pro', plan_state = 'grace', complimentary = false, grace_ends_at = grace, plan_changed_at = now() where id = co.id;
    perform email_owner(co.id, 'payment_failed', jsonb_build_object('grace_ends_at', grace));
  elsif was_live and p_status in ('canceled', 'unpaid', 'incomplete_expired', 'paused') then
    update companies set plan = 'free', plan_state = 'downgraded', grace_ends_at = null, plan_changed_at = now()
    where id = co.id and plan_state <> 'downgraded' and not complimentary;
    if found then perform email_owner(co.id, 'downgraded', jsonb_build_object('reason', p_status)); end if;
    -- The paid period ended with it, and so does the access of people who were leaving at its end
    update company_members set leaves_at = now() where company_id = co.id and leaves_at > now();
  end if;
end $$;

-- One billing operation at a time per workspace (checkout, seats, monthly/yearly). The lock expires by itself.
-- Answers the key to unlock it with, null while someone else has it, or 'none' when there is no billing to lock.
create or replace function public.billing_lock(p_customer text) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid := gen_random_uuid();
begin
  update company_billing set lock_token = t, locked_until = now() + interval '90 seconds'
  where stripe_customer_id = p_customer and (locked_until is null or locked_until < now());
  if found then return t; end if;
  return case when not exists (select 1 from company_billing where stripe_customer_id = p_customer) then 'none' end;
end $$;

create or replace function public.billing_unlock(p_token uuid) returns void
language sql security definer set search_path = public as $$
  update company_billing set lock_token = null, locked_until = null where lock_token = p_token;
$$;

-- The seats Stripe should have. Clears the mark that brought us here before counting, so a change made while Stripe is
-- being updated marks it again.
create or replace function public.billing_seats(p_company uuid) returns json
language plpgsql security definer set search_path = public as $$
declare b company_billing;
begin
  update company_billing set seats_dirty_at = null where company_id = p_company returning * into b;
  if not found or not is_live_status(b.status) then return null; end if;
  return json_build_object('subscription', b.stripe_subscription_id, 'now', billable_seats(p_company), 'next', billable_seats(p_company, true));
end $$;

create or replace function public.billing_mark(p_company uuid) returns void
language sql security definer set search_path = public as $$
  update company_billing set seats_dirty_at = coalesce(seats_dirty_at, now()) where company_id = p_company;
$$;

-- Subscriptions to look at: members changed, seats don't match, a renewal we never heard about, or a deleted workspace
drop function public.billing_seat_changes();
create function public.billing_seat_changes() returns table (stripe_subscription_id text, company_id uuid)
language sql stable security definer set search_path = public as $$
  select b.stripe_subscription_id, b.company_id from company_billing b
  where is_live_status(b.status) and b.stripe_subscription_id is not null and (
    b.company_id is null or b.seats_dirty_at is not null
    or billable_seats(b.company_id) > coalesce(b.seats, 0) or billable_seats(b.company_id, true) is distinct from b.next_seats
    or b.current_period_end < now() - interval '1 day' or b.status = 'past_due');
$$;

-- Tells the app to bring Stripe up to date (pg_net sends it once this transaction is committed)
create or replace function public.billing_ping(p_company uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare cfg push_config;
begin
  if to_regproc('net.http_post') is null then return; end if;
  select * into cfg from push_config;
  if not found then return; end if;
  perform net.http_post(
    url := rtrim(cfg.url, '/') || '/api/billing/seats',
    body := jsonb_strip_nulls(jsonb_build_object('company_id', p_company)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Push-Secret', cfg.secret)
  );
end $$;
create or replace function public.billing_daily() returns void
language sql security definer set search_path = public as $$ select billing_ping() $$;

-- Marked in the same transaction as the member change, so a change is never lost even if the message to the app is
create or replace function public.members_billing() returns trigger
language plpgsql security definer set search_path = public as $$
declare cid uuid := case when tg_op = 'DELETE' then old.company_id else new.company_id end;
begin
  update company_billing set seats_dirty_at = now() where company_id = cid and is_live_status(status) and seats_dirty_at is null;
  if found then perform billing_ping(cid); end if;
  return null;
end $$;
drop trigger if exists company_members_billing on public.company_members;
create trigger company_members_billing after insert or delete or update of status, role, leaves_at on public.company_members
for each row execute function public.members_billing();

-- Removing and deactivating ---------------------------------------------------------------------------------------------

-- When someone who leaves now loses access: at the end of the period already paid for, or null for at once
create or replace function public.paid_until(cid uuid) returns timestamptz
language sql stable security definer set search_path = public as $$
  select b.current_period_end from company_billing b join companies c on c.id = b.company_id
  where c.id = cid and effective_state(c) = 'active' and b.status = 'active' and b.current_period_end > now();
$$;

create or replace function public.take_out(p_company uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from channel_members where user_id = p_user and channel_id in (select id from channels where company_id = p_company and kind <> 'dm');
  delete from project_members where user_id = p_user and project_id in (select id from projects where company_id = p_company);
  delete from company_members where company_id = p_company and user_id = p_user;
  update profiles set current_company_id = (select company_id from company_members where user_id = p_user and status = 'active' limit 1)
  where id = p_user and (current_company_id = p_company or current_company_id is null);
end $$;

-- Answers when access ends, or null when it ended at once. p_now: don't wait for the paid period to end.
drop function public.remove_member(uuid, uuid);
create function public.remove_member(p_user uuid, p_company uuid default null, p_now boolean default false) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare co uuid := coalesce(p_company, current_company()); m company_members; ends timestamptz;
begin
  if coalesce(company_role(co), '') not in ('owner', 'admin') then raise exception 'admins only'; end if;
  if p_user = auth.uid() then raise exception 'use Leave company to remove yourself'; end if;
  select * into m from company_members where company_id = co and user_id = p_user for update;
  if not found then raise exception 'that person is not in this company'; end if;
  if m.role = 'owner' then raise exception 'the owner cannot be removed; transfer ownership first'; end if;
  ends := case when not p_now and m.status = 'active' then paid_until(co) end;
  if ends is null then perform take_out(co, p_user); return null; end if;
  perform set_config('app.company_rpc', 'on', true);
  update company_members set leaves_at = ends, leaves_how = 'removed' where company_id = co and user_id = p_user;
  return ends;
end $$;

-- p_active true reactivates someone, or keeps someone who was about to leave
drop function public.set_member_status(uuid, boolean);
create function public.set_member_status(p_user uuid, p_active boolean, p_now boolean default false) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare co uuid := current_company(); m company_members; ends timestamptz;
begin
  if not is_admin() then raise exception 'admins only'; end if;
  select * into m from company_members where company_id = co and user_id = p_user for update;
  if not found then raise exception 'that person is not in this company'; end if;
  if m.role = 'owner' then raise exception 'the owner cannot be deactivated'; end if;
  ends := case when not p_active and not p_now and m.status = 'active' then paid_until(co) end;
  perform set_config('app.company_rpc', 'on', true);
  update company_members set
    status = case when p_active or ends is not null then 'active' else 'deactivated' end,
    leaves_at = ends, leaves_how = case when ends is not null then 'deactivated' end
  where company_id = co and user_id = p_user;
  return ends;
end $$;
revoke execute on function public.remove_member(uuid, uuid, boolean), public.set_member_status(uuid, boolean, boolean) from public, anon;
grant execute on function public.remove_member(uuid, uuid, boolean), public.set_member_status(uuid, boolean, boolean) to authenticated;

-- Added again (an invite, a join request) while leaving: they stay
create or replace function public.stay_when_added() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'active' and old.status <> 'active' then new.leaves_at := null; new.leaves_how := null; end if;
  if new.status = 'deactivated' then new.leaves_at := null; new.leaves_how := null; end if;
  return new;
end $$;
create trigger company_members_stay before update of status on public.company_members
for each row execute function public.stay_when_added();

-- The directory also says who is leaving and when (to admins and the person)
drop function public.company_directory();
create function public.company_directory()
returns table (user_id uuid, role text, status text, designation text, department text, email text, phone text, phone_visible boolean,
               joined_at timestamptz, invited_by uuid, last_sign_in_at timestamptz, leaves_at timestamptz, leaves_how text)
language sql stable security definer set search_path = public as $$
  select m.user_id, m.role, m.status, m.designation, m.department,
         case when is_admin() or m.user_id = auth.uid() or company_role(m.company_id) <> 'guest' then u.email::text end,
         case when is_admin() or m.user_id = auth.uid() or (m.phone_visible and company_role(m.company_id) <> 'guest') then m.phone else '' end,
         m.phone_visible, m.joined_at,
         case when is_admin() then m.invited_by end,
         case when is_admin() then u.last_sign_in_at end,
         case when is_admin() or m.user_id = auth.uid() then m.leaves_at end,
         case when is_admin() or m.user_id = auth.uid() then m.leaves_how end
  from company_members m join auth.users u on u.id = m.user_id
  where m.company_id = current_company() and company_role(m.company_id) is not null
    and (is_admin() or (m.status = 'active' and (m.leaves_at is null or m.leaves_at > now())));
$$;
revoke execute on function public.company_directory() from public, anon;
grant execute on function public.company_directory() to authenticated;

-- Every 5 minutes: stores what has passed its deadline -------------------------------------------------------------------

create or replace function public.workspace_tick() returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  perform set_config('app.company_rpc', 'on', true);
  for r in select * from companies where plan_state = 'grace' and grace_ends_at <= now() for update skip locked loop
    update companies set plan_state = 'downgraded', plan = 'free', plan_changed_at = now() where id = r.id;
    perform email_owner(r.id, 'downgraded', jsonb_build_object('reason', 'grace_over'));
  end loop;
  for r in select * from companies where plan_state = 'trial' and trial_ends_at <= now() for update skip locked loop
    update companies set plan_state = 'free', plan = 'free', plan_changed_at = now() where id = r.id;
  end loop;
  for r in select * from company_members where leaves_at <= now() for update skip locked loop
    if r.leaves_how = 'removed' then perform take_out(r.company_id, r.user_id);
    else update company_members set status = 'deactivated' where company_id = r.company_id and user_id = r.user_id; end if;
  end loop;
  -- A message to the app that got lost, or a deleted workspace whose subscription is still running
  if exists (select 1 from company_billing b where is_live_status(b.status)
             and (b.company_id is null or b.seats_dirty_at < now() - interval '3 minutes')) then
    perform billing_ping();
  end if;
end $$;

revoke execute on function public.stripe_event_begin(text, text), public.stripe_event_end(text, text),
  public.billing_apply(text, uuid, text, text, text, int, timestamptz, boolean, timestamptz, text, int), public.billing_lock(text),
  public.billing_unlock(uuid), public.billing_seats(uuid), public.billing_mark(uuid), public.billing_seat_changes(), public.billing_ping(uuid),
  public.billing_daily(), public.members_billing(), public.email_owner(uuid, text, jsonb), public.paid_until(uuid), public.take_out(uuid, uuid),
  public.workspace_tick() from public, anon, authenticated;
grant execute on function public.stripe_event_begin(text, text), public.stripe_event_end(text, text),
  public.billing_apply(text, uuid, text, text, text, int, timestamptz, boolean, timestamptz, text, int), public.billing_lock(text),
  public.billing_unlock(uuid), public.billing_seats(uuid), public.billing_mark(uuid), public.billing_seat_changes() to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('tm-workspaces', '*/5 * * * *', 'select public.workspace_tick()');
  end if;
end $$;

-- For admins: until when someone removed now would keep access (null: it ends at once)
create or replace function public.workspace_plan() returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(p) || jsonb_build_object(
    'storage_bytes', storage_quota(c.id),
    'state', effective_state(c),
    'complimentary', c.complimentary,
    'trial_ends_at', case when effective_state(c) = 'trial' then c.trial_ends_at end,
    'grace_ends_at', case when effective_state(c) = 'grace' then c.grace_ends_at end,
    'paid_until', case when is_company_admin(c.id) then paid_until(c.id) end,
    'can_start_trial', company_role(c.id) = 'owner' and effective_state(c) = 'free' and c.trial_started_at is null,
    'can_post', can_post_in(c.id),
    'call_capacity', call_capacity(),
    'members', (select count(*) from company_members where company_id = c.id and status = 'active'),
    'channels', (select count(*) from channels where company_id = c.id and kind <> 'dm' and not archived))
  from companies c, company_plan(c.id) p
  where c.id = current_company() and company_role(c.id) is not null;
$$;
