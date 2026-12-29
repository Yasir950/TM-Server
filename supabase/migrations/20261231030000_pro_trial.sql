-- The 14-day Pro trial: started by the owner when they choose, once per workspace, no card. While it runs the workspace
-- has the Pro limits (plan_state = 'trial', see 20261231000000_plan_states.sql); the moment trial_ends_at passes it has
-- the Free limits again, with nothing deleted.

create or replace function public.start_trial() returns timestamptz
language plpgsql security definer set search_path = public as $$
declare co companies; ends timestamptz := now() + interval '14 days';
begin
  -- Locked, so two clicks (or a payment arriving at the same moment) can't both change the workspace
  select * into co from companies where id = current_company() for update;
  if not found or company_role(co.id) is distinct from 'owner' then raise exception 'Only the workspace owner can start the trial'; end if;
  if co.trial_started_at is not null then raise exception 'This workspace has already used its free trial'; end if;
  if effective_state(co) <> 'free' then raise exception 'The free trial is for workspaces on the Free plan'; end if;
  perform set_config('app.company_rpc', 'on', true);
  update companies set plan_state = 'trial', plan = 'pro', trial_started_at = now(), trial_ends_at = ends, plan_changed_at = now() where id = co.id;
  insert into audit_log (actor, action, target, details, company_id) values (auth.uid(), 'trial.started', co.name, jsonb_build_object('ends_at', ends), co.id);
  return ends;
end $$;
revoke execute on function public.start_trial() from public, anon;
grant execute on function public.start_trial() to authenticated;

-- Which workspaces were told that their trial is about to end. No policies: only the job below uses it.
create table public.trial_notices (
  company_id uuid primary key references public.companies(id) on delete cascade,
  sent_at timestamptz not null default now()
);
alter table public.trial_notices enable row level security;
revoke all on public.trial_notices from anon, authenticated;

-- As in 20261231010000_billing_lifecycle.sql, plus the emails before and at the end of a trial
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
    perform email_owner(r.id, 'trial_ended');
  end loop;
  for r in insert into trial_notices (company_id)
           select id from companies where plan_state = 'trial' and trial_ends_at > now() and trial_ends_at <= now() + interval '3 days'
           on conflict do nothing returning company_id loop
    perform email_owner(r.company_id, 'trial_ending', (select jsonb_build_object('trial_ends_at', trial_ends_at) from companies where id = r.company_id));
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
