-- Stripe billing for Pro. Run after 20261229000000_pro_price_5.sql.
--
-- Stripe is the source of truth: /api/billing/webhook reads the subscription from Stripe and calls billing_apply(),
-- which stores it here and moves the company between Free and Pro. Enterprise is still set by a super admin.
-- Companies on Pro without a row here (gifts, companies from before billing) keep Pro until someone changes it.

create table public.company_billing (
  stripe_customer_id text primary key,
  -- Kept (as null) when a workspace is deleted, so the daily job can still find and cancel its subscription
  company_id uuid unique references public.companies on delete set null,
  stripe_subscription_id text,
  status text,                        -- Stripe's subscription status; null until the first payment
  billing_interval text check (billing_interval in ('month', 'year')),
  seats int,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.company_billing enable row level security;
create policy "admins read billing" on public.company_billing for select to authenticated
  using (company_id = current_company() and is_admin());
revoke all on public.company_billing from anon, authenticated;
grant select on public.company_billing to authenticated;
grant all on public.company_billing to service_role;

-- What the checkout and portal routes need, for an owner or admin of the workspace the request names
create or replace function public.billing_context() returns json
language plpgsql stable security definer set search_path = public as $$
declare co companies;
begin
  if not is_admin() then raise exception 'only admins can manage billing'; end if;
  select * into co from companies where id = current_company();
  return json_build_object(
    'company_id', co.id, 'company', co.name, 'plan', co.plan,
    'email', (select email from auth.users where id = auth.uid()),
    'members', (select count(*) from company_members where company_id = co.id and status = 'active'),
    'customer', (select stripe_customer_id from company_billing where company_id = co.id));
end $$;
revoke execute on function public.billing_context() from public, anon;
grant execute on function public.billing_context() to authenticated;

-- Stores a subscription as Stripe reports it now. Safe to call twice with the same data.
create or replace function public.billing_apply(
  p_customer text, p_company uuid, p_subscription text, p_status text, p_interval text, p_seats int,
  p_period_end timestamptz, p_cancel_at_period_end boolean
) returns void
language plpgsql security definer set search_path = public as $$
declare
  cid uuid;
  old company_billing;
  is_live boolean := p_status in ('active', 'trialing', 'past_due');
  was_live boolean;
begin
  select id into cid from companies where id = p_company for update;
  insert into company_billing (stripe_customer_id, company_id) values (p_customer, cid) on conflict (stripe_customer_id) do nothing;
  select * into old from company_billing where stripe_customer_id = p_customer for update;
  was_live := coalesce(old.status in ('active', 'trialing', 'past_due'), false);

  -- An old or never-paid subscription must not overwrite the one that is paying for the plan
  if old.stripe_subscription_id is distinct from p_subscription and was_live and not is_live then return; end if;

  update company_billing set stripe_subscription_id = p_subscription, status = p_status, billing_interval = p_interval,
    seats = p_seats, current_period_end = p_period_end, cancel_at_period_end = coalesce(p_cancel_at_period_end, false), updated_at = now()
  where stripe_customer_id = p_customer;

  if is_live then
    update companies set plan = 'pro', plan_changed_at = now(), upgrade_requested_at = null where id = old.company_id and plan = 'free';
  elsif was_live and p_status in ('canceled', 'unpaid', 'incomplete_expired') then
    update companies set plan = 'free', plan_changed_at = now() where id = old.company_id and plan = 'pro';
  end if;
end $$;

-- Subscriptions whose seat count no longer matches the workspace, or whose workspace is gone (company_id null)
create or replace function public.billing_seat_changes()
returns table (stripe_subscription_id text, company_id uuid, members int)
language sql stable security definer set search_path = public as $$
  select b.stripe_subscription_id, b.company_id, m.n
  from company_billing b
  cross join lateral (select count(*)::int as n from company_members cm where cm.company_id = b.company_id and cm.status = 'active') m
  where b.status in ('active', 'trialing', 'past_due') and (b.company_id is null or (m.n > 0 and m.n is distinct from b.seats));
$$;

revoke execute on function public.billing_apply(text, uuid, text, text, text, int, timestamptz, boolean) from public, anon, authenticated;
revoke execute on function public.billing_seat_changes() from public, anon, authenticated;
grant execute on function public.billing_apply(text, uuid, text, text, text, int, timestamptz, boolean) to service_role;
grant execute on function public.billing_seat_changes() to service_role;

-- Once a day the app brings seat counts in Stripe up to date (/api/billing/seats, same secret as push)
create or replace function public.billing_daily() returns void
language plpgsql security definer set search_path = public as $$
declare cfg push_config;
begin
  if to_regproc('net.http_post') is null then return; end if;
  select * into cfg from push_config;
  if not found then return; end if;
  perform net.http_post(
    url := rtrim(cfg.url, '/') || '/api/billing/seats',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Push-Secret', cfg.secret)
  );
end $$;
revoke execute on function public.billing_daily() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('tm-billing-daily', '30 5 * * *', 'select public.billing_daily()');
  end if;
end $$;
