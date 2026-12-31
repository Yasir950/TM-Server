-- Workflow automation for tasks. Run after 20261231100000_message_tasks.sql.
--
-- * Rules (task_automations): when a task's status changes, it is blocked, it is due soon or it is overdue, notify the
--   assignee, reporter or managers, or create tasks from a template. A rule covers one project or the whole workspace.
--   Workspace rules are managed by its owner and admins, project rules by the project's admins as well.
-- * Templates (task_templates): one or more tasks to create together, by hand, by a rule, or on a schedule.
-- * run_task_automation() does the daily part (due, overdue, repeating templates) once a day per workspace, from its
--   chosen hour in its own time zone. It needs pg_cron.
-- * Being assigned a task always notifies, as before.
-- * Tasks can be marked as blocked, with a reason.

alter table public.tasks
  add column if not exists blocked boolean not null default false,
  add column if not exists blocked_reason text not null default '' check (length(blocked_reason) <= 500);

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('task_assigned', 'task_status', 'task_blocked', 'task_due', 'task_overdue', 'project_report'));
alter table public.notifications add column if not exists data jsonb not null default '{}';

-- Tables ------------------------------------------------------------------------------------------------------------

create table public.automation_settings (
  company_id uuid primary key references public.companies on delete cascade,
  timezone text not null default 'UTC',
  -- Local hour from which the daily run goes out
  send_hour int not null default 9 check (send_hour between 0 and 23),
  weekly_report boolean not null default false,
  monthly_report boolean not null default false,
  -- Kept by run_task_automation()
  last_run_on date,
  last_week date,
  last_month date
);

create table public.task_templates (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  name text not null check (length(trim(name)) between 1 and 80),
  -- [{title, description, type, priority, assignee_id, due_in_days, labels}], checked by task_templates_before()
  items jsonb not null,
  repeat text check (repeat in ('daily', 'weekly', 'monthly')),
  every int not null default 1 check (every between 1 and 52),
  starts_on date,
  next_run_on date,
  last_run_on date,
  enabled boolean not null default true,
  created_by uuid references public.profiles on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (repeat is null or starts_on is not null)
);
create index task_templates_project_idx on public.task_templates (project_id);
create index task_templates_due_idx on public.task_templates (next_run_on) where repeat is not null and enabled;

create table public.task_automations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies on delete cascade,
  -- Null: every project in the workspace
  project_id uuid references public.projects on delete cascade,
  trigger text not null check (trigger in ('status_changed', 'blocked', 'due_soon', 'overdue')),
  -- status_changed: only when moved to this status (null: any)
  to_status text check (to_status in ('todo', 'in_progress', 'in_review', 'done')),
  -- due_soon: how many days before
  days int not null default 1 check (days between 0 and 30),
  action text not null default 'notify' check (action in ('notify', 'create_tasks')),
  recipients text[] not null default '{}' check (recipients <@ array['assignee', 'reporter', 'managers']),
  email boolean not null default false,
  template_id uuid references public.task_templates on delete cascade,
  enabled boolean not null default true,
  created_by uuid references public.profiles on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (action <> 'notify' or cardinality(recipients) > 0),
  check (action <> 'create_tasks' or (trigger = 'status_changed' and template_id is not null and project_id is not null))
);
create index task_automations_company_idx on public.task_automations (company_id);

-- What a rule has already done for a task, so it is done once (per due date, for due and overdue)
create table public.automation_log (
  rule_id uuid not null references public.task_automations on delete cascade,
  task_id uuid not null references public.tasks on delete cascade,
  on_date date not null default 'epoch',
  primary key (rule_id, task_id, on_date)
);
create index automation_log_task_idx on public.automation_log (task_id);

-- Checks ------------------------------------------------------------------------------------------------------------

create or replace function public.company_today(cid uuid) returns date
language sql stable security definer set search_path = public as $$
  select (now() at time zone coalesce((select timezone from automation_settings where company_id = cid), 'UTC'))::date;
$$;

-- The first day after p_after on which something repeating from p_start falls. Counted from the start each time, so
-- "monthly on the 31st" goes back to the 31st after a shorter month.
create or replace function public.next_repeat(p_start date, p_repeat text, p_every int, p_after date) returns date
language plpgsql immutable set search_path = public as $$
declare k int; d date; unit interval := case p_repeat when 'daily' then interval '1 day' when 'weekly' then interval '7 days' else interval '1 month' end;
begin
  if p_repeat is null or p_start is null then return null; end if;
  if p_start > p_after then return p_start; end if;
  k := greatest(0, case p_repeat when 'daily' then p_after - p_start when 'weekly' then (p_after - p_start) / 7
    else (extract(year from p_after) - extract(year from p_start))::int * 12 + (extract(month from p_after) - extract(month from p_start))::int - 1 end / p_every);
  loop
    d := (p_start + unit * (k * p_every))::date;
    if d > p_after then return d; end if;
    k := k + 1;
  end loop;
end $$;

create or replace function public.task_templates_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare i jsonb; today date;
begin
  if tg_op = 'UPDATE' then
    new.project_id := old.project_id;
    new.created_by := case when new.created_by is null then null else old.created_by end;
    new.created_at := old.created_at;
  end if;
  if jsonb_typeof(new.items) <> 'array' or jsonb_array_length(new.items) not between 1 and 30 then raise exception 'a template needs 1 to 30 tasks'; end if;
  for i in select * from jsonb_array_elements(new.items) loop
    if jsonb_typeof(i) <> 'object' or length(trim(coalesce(i ->> 'title', ''))) not between 1 and 300 then raise exception 'every task in a template needs a title (up to 300 characters)'; end if;
    if length(coalesce(i ->> 'description', '')) > 20000
       or coalesce(i ->> 'type', 'task') not in ('task', 'bug', 'story', 'epic')
       or coalesce(i ->> 'priority', 'medium') not in ('lowest', 'low', 'medium', 'high', 'highest')
       or coalesce(i ->> 'assignee_id', '00000000-0000-0000-0000-000000000000') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
       or coalesce(i ->> 'due_in_days', '0') !~ '^[0-9]{1,3}$'
       or coalesce(jsonb_typeof(i -> 'labels'), 'array') <> 'array' then
      raise exception 'this template has a task with invalid details';
    end if;
  end loop;
  if new.repeat is null then
    new.starts_on := null; new.next_run_on := null;
  elsif tg_op = 'INSERT' or (new.repeat, new.every, new.starts_on, new.enabled) is distinct from (old.repeat, old.every, old.starts_on, old.enabled) then
    -- From today on, but not twice on a day it already ran
    today := company_today((select company_id from projects where id = new.project_id));
    new.next_run_on := next_repeat(new.starts_on, new.repeat, new.every, greatest(today - 1, new.last_run_on));
  end if;
  return new;
end $$;
create trigger task_templates_before before insert or update on public.task_templates
  for each row execute function public.task_templates_before();

create or replace function public.task_automations_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    new.company_id := old.company_id;
    new.project_id := old.project_id;
    new.created_by := case when new.created_by is null then null else old.created_by end;
    new.created_at := old.created_at;
  end if;
  if new.project_id is not null then select company_id into new.company_id from projects where id = new.project_id; end if;
  if new.trigger <> 'status_changed' then new.to_status := null; end if;
  if new.action = 'notify' then new.template_id := null; else new.recipients := '{}'; new.email := false; end if;
  if new.template_id is not null and not exists (select 1 from task_templates where id = new.template_id and project_id = new.project_id) then
    raise exception 'pick a template from the same project';
  end if;
  return new;
end $$;
create trigger task_automations_before before insert or update on public.task_automations
  for each row execute function public.task_automations_before();

-- Security invoker: current_user is the client's role only for a write the client made itself
create or replace function public.automation_settings_before() returns trigger
language plpgsql set search_path = public as $$
declare today date;
begin
  if new.timezone is distinct from old.timezone then
    begin
      perform now() at time zone new.timezone;
    exception when others then raise exception 'unknown time zone';
    end;
  end if;
  if current_user in ('authenticated', 'anon') then
    new.company_id := old.company_id;
    new.last_run_on := old.last_run_on;
    today := (now() at time zone new.timezone)::date;
    -- A report turned on now starts with the current week or month, sent when that has ended
    new.last_week := case when new.weekly_report and not old.weekly_report then date_trunc('week', today)::date else old.last_week end;
    new.last_month := case when new.monthly_report and not old.monthly_report then date_trunc('month', today)::date else old.last_month end;
  end if;
  return new;
end $$;
create trigger automation_settings_before before update on public.automation_settings
  for each row execute function public.automation_settings_before();

-- Every workspace starts with three rules, which it can change, turn off or delete
create or replace function public.seed_task_automations() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into automation_settings (company_id) values (new.id) on conflict do nothing;
  insert into task_automations (company_id, trigger, recipients, created_by) values
    (new.id, 'due_soon', '{assignee}', null),
    (new.id, 'overdue', '{assignee,managers}', null),
    (new.id, 'status_changed', '{reporter}', null);
  return null;
end $$;
create trigger companies_seed_automations after insert on public.companies
  for each row execute function public.seed_task_automations();

insert into public.automation_settings (company_id) select id from public.companies on conflict do nothing;
insert into public.task_automations (company_id, trigger, recipients, created_by)
select c.id, r.t, r.w::text[], null from public.companies c
cross join (values ('due_soon', '{assignee}'), ('overdue', '{assignee,managers}'), ('status_changed', '{reporter}')) r(t, w);

-- Notifying ---------------------------------------------------------------------------------------------------------

-- In-app notification and push (unless paused), and an email if asked. Only people who can still open the project, and
-- never the person whose own change caused it.
create or replace function public.task_notify(p_users uuid[], p_kind text, p_task uuid, p_title text, p_body text, p_email boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare t tasks; p projects; u uuid;
begin
  select * into t from tasks where id = p_task;
  select * into p from projects where id = t.project_id;
  for u in
    select distinct x from unnest(p_users) x
    join company_members m on m.company_id = p.company_id and m.user_id = x and m.status = 'active' and (m.leaves_at is null or m.leaves_at > now())
    where x is distinct from auth.uid()
      and (m.role in ('owner', 'admin') or exists (select 1 from project_members pm where pm.project_id = p.id and pm.user_id = x))
  loop
    insert into notifications (user_id, company_id, kind, actor_id, task_id, title, body)
    values (u, p.company_id, p_kind, auth.uid(), t.id, p_title, p_body);
    if not exists (select 1 from profiles where id = u and dnd_until > now()) then
      perform push_to(array[u], jsonb_build_object(
        'kind', 'message', 'title', p_title, 'body', p_body, 'tag', 'task:' || t.id,
        'icon', (select avatar_url from profiles where id = auth.uid()), 'url', '/?task=' || t.id));
    end if;
    if p_email then
      perform email_to(u, 'task_notice', jsonb_build_object(
        'heading', p_title, 'name', coalesce(push_name(u), ''), 'key', p.key || '-' || t.number, 'title', t.title,
        'project', p.name, 'company', (select name from companies where id = p.company_id),
        'status', t.status, 'priority', t.priority, 'due_date', t.due_date, 'path', '/?task=' || t.id));
    end if;
  end loop;
end $$;
revoke execute on function public.task_notify(uuid[], text, uuid, text, text, boolean) from public, anon, authenticated;

-- Managers are the project's lead and its admins
create or replace function public.task_recipients(t public.tasks, p_who text[]) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct u), '{}') from (
    select t.assignee_id as u where 'assignee' = any (p_who)
    union all select t.reporter_id where 'reporter' = any (p_who)
    union all select lead_id from projects where id = t.project_id and 'managers' = any (p_who)
    union all select user_id from project_members where project_id = t.project_id and role = 'admin' and 'managers' = any (p_who)) x
  where u is not null;
$$;
revoke execute on function public.task_recipients(public.tasks, text[]) from public, anon, authenticated;

-- Creating from templates -------------------------------------------------------------------------------------------

create or replace function public.make_template_tasks(p_template uuid) returns int
language plpgsql security definer set search_path = public as $$
declare t task_templates; i jsonb; n int := 0; who uuid; today date;
begin
  select * into t from task_templates where id = p_template;
  today := company_today((select company_id from projects where id = t.project_id));
  for i in select * from jsonb_array_elements(t.items) loop
    -- Someone who has left the project since: the task is created unassigned
    select user_id into who from project_members where project_id = t.project_id and user_id = (i ->> 'assignee_id')::uuid;
    insert into tasks (project_id, title, description, type, priority, assignee_id, reporter_id, due_date, labels, position)
    values (t.project_id, trim(i ->> 'title'), coalesce(i ->> 'description', ''), coalesce(i ->> 'type', 'task'), coalesce(i ->> 'priority', 'medium'),
      who, t.created_by, today + (i ->> 'due_in_days')::int,
      array(select jsonb_array_elements_text(coalesce(i -> 'labels', '[]'))), extract(epoch from now()) + n);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.make_template_tasks(uuid) from public, anon, authenticated;

-- "Use template": anyone who can add tasks to the project
create or replace function public.use_task_template(p_template uuid) returns int
language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  select project_id into pid from task_templates where id = p_template;
  if pid is null or can_access_project(pid) is not true then raise exception 'this template isn''t available'; end if;
  if project_archived(pid) then raise exception 'this project is archived; restore it to make changes'; end if;
  return make_template_tasks(p_template);
end $$;
revoke execute on function public.use_task_template(uuid) from public, anon;
grant execute on function public.use_task_template(uuid) to authenticated;

-- Task changes ------------------------------------------------------------------------------------------------------

create or replace function public.status_label(s text) returns text
language sql immutable as $$ select case s when 'todo' then 'To do' when 'in_progress' then 'In progress' when 'in_review' then 'In review' when 'done' then 'Done' else s end $$;

-- tasks_after from 20261104030000_task_notifications.sql, plus blocked in the history and the rules
create or replace function public.tasks_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare p projects; actor text; tkey text; r task_automations;
begin
  select * into p from projects where id = new.project_id;
  -- No signed-in person: a repeating template or another scheduled job
  actor := coalesce(push_name(auth.uid()), 'Workchime');
  tkey := p.key || '-' || new.number;
  if tg_op = 'INSERT' then
    insert into task_activity (task_id, user_id, field, new_value) values (new.id, auth.uid(), 'created', case when auth.uid() is null then 'automation' end);
  else
    insert into task_activity (task_id, user_id, field, old_value, new_value)
    select new.id, auth.uid(), f, o, n from (values
      ('status', old.status, new.status),
      ('priority', old.priority, new.priority),
      ('type', old.type, new.type),
      ('assignee', old.assignee_id::text, new.assignee_id::text),
      ('title', old.title, new.title),
      ('due_date', old.due_date::text, new.due_date::text),
      ('blocked', case when old.blocked then 'yes' else 'no' end, case when new.blocked then 'yes' else 'no' end)
    ) v(f, o, n) where o is distinct from n;
  end if;

  -- Newly assigned to someone other than the person making the change
  if new.assignee_id is not null and new.assignee_id is distinct from auth.uid()
     and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id) then
    insert into notifications (user_id, company_id, kind, actor_id, task_id, title, body)
    values (new.assignee_id, p.company_id, 'task_assigned', auth.uid(), new.id, actor || ' assigned you ' || tkey, new.title);

    if not exists (select 1 from profiles where id = new.assignee_id and dnd_until > now()) then
      perform push_to(array[new.assignee_id], jsonb_build_object(
        'kind', 'message',
        'title', actor || ' assigned you ' || tkey,
        'body', new.title,
        'tag', 'task:' || new.id,
        'icon', (select avatar_url from profiles where id = auth.uid()),
        'url', '/?task=' || new.id
      ));
    end if;

    perform email_to(new.assignee_id, 'task_assigned', jsonb_build_object(
      'actor', actor,
      'assignee', coalesce(push_name(new.assignee_id), ''),
      'key', tkey,
      'title', new.title,
      'description', left(new.description, 2000),
      'project', p.name,
      'company', (select name from companies where id = p.company_id),
      'type', new.type,
      'priority', new.priority,
      'status', new.status,
      'due_date', new.due_date,
      'path', '/?task=' || new.id
    ));
  end if;

  if tg_op = 'UPDATE' and (new.status <> old.status or (new.blocked and not old.blocked)) then
    for r in select * from task_automations a where a.company_id = p.company_id and a.enabled and (a.project_id is null or a.project_id = p.id)
      and ((a.trigger = 'status_changed' and new.status <> old.status and (a.to_status is null or a.to_status = new.status))
           or (a.trigger = 'blocked' and new.blocked and not old.blocked))
    loop
      if r.action = 'create_tasks' then
        -- Once per task: moving it back and forth doesn't create the follow-ups again
        insert into automation_log (rule_id, task_id) values (r.id, new.id) on conflict do nothing;
        if found then perform make_template_tasks(r.template_id); end if;
      elsif r.trigger = 'blocked' then
        perform task_notify(task_recipients(new, r.recipients), 'task_blocked', new.id, actor || ' marked ' || tkey || ' as blocked', coalesce(nullif(new.blocked_reason, ''), new.title), r.email);
      else
        perform task_notify(task_recipients(new, r.recipients), 'task_status', new.id, actor || ' moved ' || tkey || ' to ' || status_label(new.status), new.title, r.email);
      end if;
    end loop;
  end if;
  return null;
end $$;

-- Daily run ---------------------------------------------------------------------------------------------------------

create or replace function public.run_company_automation(p_company uuid, p_today date) returns void
language plpgsql security definer set search_path = public as $$
declare r record; tpl task_templates;
begin
  for r in
    select a.id as rule, a.trigger, a.recipients, a.email, t as task, p.key || '-' || t.number as tkey
    from task_automations a
    join projects p on p.company_id = a.company_id and not p.archived and (a.project_id is null or a.project_id = p.id)
    join tasks t on t.project_id = p.id and t.status <> 'done' and t.due_date is not null
    where a.company_id = p_company and a.enabled and a.action = 'notify'
      and ((a.trigger = 'due_soon' and t.due_date between p_today and p_today + a.days)
           -- Told once, within three days: turning this on doesn't send every old overdue task
           or (a.trigger = 'overdue' and t.due_date between p_today - 3 and p_today - 1))
    order by t.due_date
  loop
    insert into automation_log (rule_id, task_id, on_date) values (r.rule, (r.task).id, (r.task).due_date) on conflict do nothing;
    if not found then continue; end if;
    perform task_notify(task_recipients(r.task, r.recipients), case r.trigger when 'overdue' then 'task_overdue' else 'task_due' end, (r.task).id,
      r.tkey || case when r.trigger = 'overdue' then ' is overdue' when (r.task).due_date = p_today then ' is due today'
        when (r.task).due_date = p_today + 1 then ' is due tomorrow' else ' is due ' || to_char((r.task).due_date, 'FMMon FMDD') end,
      (r.task).title, r.email);
  end loop;

  for tpl in
    select t.* from task_templates t join projects p on p.id = t.project_id
    where p.company_id = p_company and not p.archived and t.enabled and t.repeat is not null and t.next_run_on <= p_today
  loop
    perform make_template_tasks(tpl.id);
    -- Runs missed while the scheduler was off are not made up one by one
    update task_templates set last_run_on = p_today, next_run_on = next_repeat(starts_on, repeat, every, p_today) where id = tpl.id;
  end loop;
end $$;
revoke execute on function public.run_company_automation(uuid, date) from public, anon, authenticated;

create or replace function public.run_task_automation() returns int
language plpgsql security definer set search_path = public as $$
declare s automation_settings; local timestamp; n int := 0;
begin
  for s in select * from automation_settings for update skip locked loop
    local := now() at time zone s.timezone;
    if s.last_run_on >= local::date or extract(hour from local) < s.send_hour then continue; end if;
    -- A problem in one workspace doesn't stop the others; it is tried again on the next run
    begin
      perform run_company_automation(s.company_id, local::date);
      update automation_settings set last_run_on = local::date where company_id = s.company_id;
      n := n + 1;
    exception when others then raise warning 'task automation failed for %: %', s.company_id, sqlerrm;
    end;
  end loop;
  return n;
end $$;
revoke execute on function public.run_task_automation() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('tm-task-automation', '*/15 * * * *', 'select public.run_task_automation()');
  end if;
end $$;

-- RLS ---------------------------------------------------------------------------------------------------------------

alter table public.automation_settings enable row level security;
create policy "automation settings readable" on public.automation_settings for select to authenticated using (coalesce(company_role(company_id), 'guest') <> 'guest');
create policy "admins edit automation settings" on public.automation_settings for update to authenticated using (is_company_admin(company_id));

alter table public.task_templates enable row level security;
create policy "templates readable" on public.task_templates for select to authenticated using (can_access_project(project_id));
create policy "admins add templates" on public.task_templates for insert to authenticated with check (can_manage_project(project_id));
create policy "admins edit templates" on public.task_templates for update to authenticated using (can_manage_project(project_id));
create policy "admins delete templates" on public.task_templates for delete to authenticated using (can_manage_project(project_id));

alter table public.task_automations enable row level security;
create policy "rules readable" on public.task_automations for select to authenticated
  using (is_company_admin(company_id) or case when project_id is null then coalesce(company_role(company_id), 'guest') <> 'guest' else can_access_project(project_id) end);
create policy "admins add rules" on public.task_automations for insert to authenticated
  with check (case when project_id is null then is_company_admin(company_id) else can_manage_project(project_id) end);
create policy "admins edit rules" on public.task_automations for update to authenticated
  using (case when project_id is null then is_company_admin(company_id) else can_manage_project(project_id) end);
create policy "admins delete rules" on public.task_automations for delete to authenticated
  using (case when project_id is null then is_company_admin(company_id) else can_manage_project(project_id) end);

alter table public.automation_log enable row level security;
revoke all on public.automation_log from anon, authenticated;
