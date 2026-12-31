-- Task details: several assignees, a start date, a due time and a reminder, label colors, checklists.
-- Run after 20261231130000_integrations.sql, and before deploying the web app that uses it.
--
-- * tasks.assignee_ids is everyone the task is assigned to. assignee_id stays as the first of them, kept in step by
--   tasks_before(), so app versions that only know one assignee keep working.
-- * tasks.due_date stays the calendar day. due_at is the exact time, when one was given.
-- * tasks.remind_minutes: how long before it is due to remind the assignees. The time itself is kept in task_reminders
--   and sent by fire_task_reminders() every minute. It needs pg_cron.
-- * project_labels holds the color of each label in a project. tasks.labels stays a list of names.
-- * Checklists have items; tasks.checklist_total and checklist_done are counted by the database for the cards.

-- Columns -----------------------------------------------------------------------------------------------------------

alter table public.tasks
  add column if not exists assignee_ids uuid[] not null default '{}',
  add column if not exists start_date date,
  add column if not exists due_at timestamptz,
  add column if not exists remind_minutes int check (remind_minutes between 0 and 43200),
  add column if not exists checklist_total int not null default 0,
  add column if not exists checklist_done int not null default 0;

-- Without the triggers: this isn't a change anyone made, so "Updated" stays as it was
alter table public.tasks disable trigger user;
update public.tasks set assignee_ids = array[assignee_id] where assignee_id is not null and assignee_ids = '{}';
alter table public.tasks enable trigger user;
create index if not exists tasks_assignees_idx on public.tasks using gin (assignee_ids);

-- Tables ------------------------------------------------------------------------------------------------------------

-- Every label used in a project. Null color: the standard blue
create table public.project_labels (
  project_id uuid not null references public.projects on delete cascade,
  name text not null check (name <> '' and name = lower(trim(name))),
  color text check (color in ('green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'gray')),
  primary key (project_id, name)
);
insert into public.project_labels (project_id, name)
select distinct t.project_id, lower(trim(l)) from public.tasks t, unnest(t.labels) l where trim(l) <> '';

create table public.task_checklists (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks on delete cascade,
  title text not null default 'Checklist' check (length(trim(title)) between 1 and 200),
  position double precision not null default extract(epoch from now()),
  created_at timestamptz not null default now()
);
create index task_checklists_task_idx on public.task_checklists (task_id);

create table public.task_checklist_items (
  id uuid primary key default gen_random_uuid(),
  checklist_id uuid not null references public.task_checklists on delete cascade,
  -- Always the checklist's own task (task_checklist_items_before)
  task_id uuid not null references public.tasks on delete cascade,
  body text not null check (length(trim(body)) between 1 and 1000),
  done boolean not null default false,
  done_by uuid references public.profiles on delete set null,
  done_at timestamptz,
  position double precision not null default extract(epoch from now()),
  created_at timestamptz not null default now()
);
create index task_checklist_items_task_idx on public.task_checklist_items (task_id);
create index task_checklist_items_checklist_idx on public.task_checklist_items (checklist_id);

-- When each task's reminder goes out; the row is removed when it is sent
create table public.task_reminders (
  task_id uuid primary key references public.tasks on delete cascade,
  remind_at timestamptz not null
);
create index task_reminders_at_idx on public.task_reminders (remind_at);

-- Checklists --------------------------------------------------------------------------------------------------------

create or replace function public.task_checklists_before() returns trigger
language plpgsql set search_path = public as $$
begin
  new.task_id := old.task_id;
  new.created_at := old.created_at;
  return new;
end $$;
create trigger task_checklists_before before update on public.task_checklists
  for each row execute function public.task_checklists_before();

create or replace function public.task_checklist_items_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    select task_id into new.task_id from task_checklists where id = new.checklist_id;
    new.done_by := case when new.done then auth.uid() end;
    new.done_at := case when new.done then now() end;
  else
    new.checklist_id := old.checklist_id;
    new.task_id := old.task_id;
    new.created_at := old.created_at;
    if new.done is distinct from old.done then
      new.done_by := case when new.done then auth.uid() end;
      new.done_at := case when new.done then now() end;
    else
      -- Only becomes empty, when that person's account is deleted
      if new.done_by is not null then new.done_by := old.done_by; end if;
      new.done_at := old.done_at;
    end if;
  end if;
  return new;
end $$;
-- Runs before the archived guard below (triggers run in name order), which needs task_id
create trigger checklist_items_before before insert or update on public.task_checklist_items
  for each row execute function public.task_checklist_items_before();

create trigger task_checklists_archived_guard before insert or update or delete on public.task_checklists
  for each row execute function public.archived_project_guard();
create trigger task_checklist_items_archived_guard before insert or update or delete on public.task_checklist_items
  for each row execute function public.archived_project_guard();

-- Touching the task makes tasks_before() count its items again, and tells open boards and dialogs to reload. Once per
-- statement, so deleting a long checklist is one change.
create or replace function public.task_checklists_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update tasks set updated_at = now() where id in (select task_id from changed);
  return null;
end $$;
create trigger task_checklists_added after insert on public.task_checklists referencing new table as changed for each statement execute function public.task_checklists_changed();
create trigger task_checklists_edited after update on public.task_checklists referencing new table as changed for each statement execute function public.task_checklists_changed();
create trigger task_checklists_removed after delete on public.task_checklists referencing old table as changed for each statement execute function public.task_checklists_changed();
create trigger task_checklist_items_added after insert on public.task_checklist_items referencing new table as changed for each statement execute function public.task_checklists_changed();
create trigger task_checklist_items_edited after update on public.task_checklist_items referencing new table as changed for each statement execute function public.task_checklists_changed();
create trigger task_checklist_items_removed after delete on public.task_checklist_items referencing old table as changed for each statement execute function public.task_checklists_changed();

-- Tasks -------------------------------------------------------------------------------------------------------------

-- tasks_before from 20261231100000_message_tasks.sql, plus assignees, dates and checklist counts
create or replace function public.tasks_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare src uuid; had uuid[] := '{}';
begin
  if tg_op = 'INSERT' then
    if new.source_message_id is not null then
      select c.id into src from messages m join channels c on c.id = m.channel_id join projects p on p.id = new.project_id
      where m.id = new.source_message_id and m.deleted_at is null and c.company_id = p.company_id
        and (auth.uid() is null or can_read(c.id));
      if src is null then raise exception 'this message isn''t available to make a task from'; end if;
    end if;
    new.source_channel_id := src;
    update projects set next_number = next_number + 1 where id = new.project_id returning next_number - 1 into new.number;
    new.reporter_id := coalesce(auth.uid(), new.reporter_id);
    if cardinality(new.assignee_ids) = 0 and new.assignee_id is not null then new.assignee_ids := array[new.assignee_id]; end if;
    new.checklist_total := 0;
    new.checklist_done := 0;
  else
    new.number := old.number;
    new.project_id := old.project_id;
    new.created_at := old.created_at;
    -- The source never changes; it only becomes empty when the message or channel is deleted
    if new.source_message_id is not null then new.source_message_id := old.source_message_id; end if;
    if new.source_channel_id is not null then new.source_channel_id := old.source_channel_id; end if;
    new.updated_at := now();
    had := old.assignee_ids;
    -- Only assignee_id changed: an app version with a single assignee, or that person's account was deleted. It
    -- replaces the first assignee and leaves the others.
    if new.assignee_ids = old.assignee_ids and new.assignee_id is distinct from old.assignee_id then
      new.assignee_ids := array_remove(new.assignee_ids, old.assignee_id);
      if new.assignee_id is not null then new.assignee_ids := new.assignee_id || array_remove(new.assignee_ids, new.assignee_id); end if;
    end if;
    select count(*), count(*) filter (where done) into new.checklist_total, new.checklist_done from task_checklist_items where task_id = new.id;
  end if;

  -- Each person once, in the order they were added
  new.assignee_ids := array(select u from unnest(new.assignee_ids) with ordinality x(u, n) where u is not null group by u order by min(n));
  new.assignee_id := new.assignee_ids[1];
  if exists (select 1 from unnest(new.assignee_ids) u where u <> all (had)
             and not exists (select 1 from project_members where project_id = new.project_id and user_id = u)) then
    raise exception 'tasks can only be assigned to people in the project';
  end if;

  if new.due_date is null then
    new.due_at := null;
    new.remind_minutes := null;
  elsif new.due_at is not null then
    -- Only the day changed (an app version without due times): keep the time of day
    if tg_op = 'UPDATE' and new.due_at = old.due_at and new.due_date <> old.due_date then
      new.due_at := old.due_at + (new.due_date - old.due_date) * interval '1 day';
    end if;
    -- The same day somewhere in the world
    if abs((new.due_at at time zone 'UTC')::date - new.due_date) > 1 then raise exception 'the due time doesn''t match the due date'; end if;
  end if;
  if new.start_date > new.due_date then raise exception 'the start date must be on or before the due date'; end if;

  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then new.completed_at := now();
  elsif new.status <> 'done' then new.completed_at := null;
  else new.completed_at := old.completed_at;
  end if;
  new.labels := array(select distinct lower(trim(l)) from unnest(new.labels) l where trim(l) <> '');
  return new;
end $$;

-- When it is due, for emails: in the workspace's time zone when it has a time
create or replace function public.task_due(t public.tasks) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('due_date', coalesce((t.due_at at time zone tz)::date, t.due_date), 'due_time', to_char(t.due_at at time zone tz, 'FMHH12:MI AM') || ' (' || tz || ')')
  from (select coalesce((select s.timezone from automation_settings s join projects p on p.company_id = s.company_id where p.id = t.project_id), 'UTC') as tz) z;
$$;
revoke execute on function public.task_due(public.tasks) from public, anon, authenticated;

-- task_notify from 20261231110000_task_automation.sql, with the due time in the email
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
        'status', t.status, 'priority', t.priority, 'path', '/?task=' || t.id) || task_due(t));
    end if;
  end loop;
end $$;

-- tasks_after from 20261231110000_task_automation.sql, plus every assignee, the new dates, labels and reminders
create or replace function public.tasks_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare p projects; actor text; tkey text; r task_automations; u uuid; added uuid[]; removed uuid[];
begin
  select * into p from projects where id = new.project_id;
  -- No signed-in person: a repeating template or another scheduled job
  actor := coalesce(push_name(auth.uid()), 'Workchime');
  tkey := p.key || '-' || new.number;
  added := array(select x from unnest(new.assignee_ids) x where tg_op = 'INSERT' or x <> all (old.assignee_ids));
  removed := array(select x from unnest(old.assignee_ids) x where tg_op = 'UPDATE' and x <> all (new.assignee_ids));
  if tg_op = 'INSERT' then
    insert into task_activity (task_id, user_id, field, new_value) values (new.id, auth.uid(), 'created', case when auth.uid() is null then 'automation' end);
  else
    insert into task_activity (task_id, user_id, field, old_value, new_value)
    select new.id, auth.uid(), f, o, n from (values
      ('status', old.status, new.status),
      ('priority', old.priority, new.priority),
      ('type', old.type, new.type),
      ('title', old.title, new.title),
      ('start_date', old.start_date::text, new.start_date::text),
      ('due_date', old.due_date::text, new.due_date::text),
      -- Not when the time only moved along with the day
      ('due_time', case when new.due_at is distinct from old.due_at + (new.due_date - old.due_date) * interval '1 day' then coalesce(to_char(old.due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '') end,
        case when new.due_at is distinct from old.due_at + (new.due_date - old.due_date) * interval '1 day' then coalesce(to_char(new.due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '') end),
      ('blocked', case when old.blocked then 'yes' else 'no' end, case when new.blocked then 'yes' else 'no' end)
    ) v(f, o, n) where o is distinct from n;
    -- One person for another is one line; otherwise one line for each person added or removed
    if cardinality(added) = 1 and cardinality(removed) = 1 then
      insert into task_activity (task_id, user_id, field, old_value, new_value) values (new.id, auth.uid(), 'assignee', removed[1]::text, added[1]::text);
    else
      insert into task_activity (task_id, user_id, field, old_value, new_value)
      select new.id, auth.uid(), 'assignee', x::text, null from unnest(removed) x
      union all select new.id, auth.uid(), 'assignee', null, x::text from unnest(added) x;
    end if;
  end if;

  if cardinality(new.labels) > 0 and (tg_op = 'INSERT' or new.labels is distinct from old.labels) then
    insert into project_labels (project_id, name) select new.project_id, l from unnest(new.labels) l on conflict do nothing;
  end if;

  if tg_op = 'INSERT' or (new.due_date, new.due_at, new.remind_minutes) is distinct from (old.due_date, old.due_at, old.remind_minutes) then
    delete from task_reminders where task_id = new.id;
    -- Without a time, it counts from the hour of the workspace's daily run on the due date
    insert into task_reminders (task_id, remind_at)
    select new.id, x.at from (
      select coalesce(new.due_at, (new.due_date + make_interval(hours => coalesce(s.send_hour, 9))) at time zone coalesce(s.timezone, 'UTC')) - make_interval(mins => new.remind_minutes) as at
      from (select 1) one left join automation_settings s on s.company_id = p.company_id) x
    where x.at > now();
  end if;

  -- Newly assigned people, other than the person making the change
  foreach u in array added loop
    continue when u = auth.uid();
    insert into notifications (user_id, company_id, kind, actor_id, task_id, title, body)
    values (u, p.company_id, 'task_assigned', auth.uid(), new.id, actor || ' assigned you ' || tkey, new.title);

    if not exists (select 1 from profiles where id = u and dnd_until > now()) then
      perform push_to(array[u], jsonb_build_object(
        'kind', 'message',
        'title', actor || ' assigned you ' || tkey,
        'body', new.title,
        'tag', 'task:' || new.id,
        'icon', (select avatar_url from profiles where id = auth.uid()),
        'url', '/?task=' || new.id
      ));
    end if;

    perform email_to(u, 'task_assigned', jsonb_build_object(
      'actor', actor,
      'assignee', coalesce(push_name(u), ''),
      'key', tkey,
      'title', new.title,
      'description', left(new.description, 2000),
      'project', p.name,
      'company', (select name from companies where id = p.company_id),
      'type', new.type,
      'priority', new.priority,
      'status', new.status,
      'path', '/?task=' || new.id
    ) || task_due(new));
  end loop;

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

-- Someone who leaves a project, or the workspace, is no longer assigned its open tasks. Their finished ones keep their
-- name, unless the account is gone.
create or replace function public.project_members_unassign() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- The whole project is being deleted
  if not exists (select 1 from projects where id = old.project_id) then return null; end if;
  update tasks set assignee_ids = array_remove(assignee_ids, old.user_id)
  where project_id = old.project_id and old.user_id = any (assignee_ids)
    and (status <> 'done' or not exists (select 1 from profiles where id = old.user_id));
  return null;
end $$;
create trigger project_members_unassign after delete on public.project_members
  for each row execute function public.project_members_unassign();

-- task_recipients from 20261231110000_task_automation.sql, with every assignee
create or replace function public.task_recipients(t public.tasks, p_who text[]) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct u), '{}') from (
    select unnest(t.assignee_ids) as u where 'assignee' = any (p_who)
    union all select t.reporter_id where 'reporter' = any (p_who)
    union all select lead_id from projects where id = t.project_id and 'managers' = any (p_who)
    union all select user_id from project_members where project_id = t.project_id and role = 'admin' and 'managers' = any (p_who)) x
  where u is not null;
$$;

-- task_comments_after from 20261104020000_projects_tasks.sql, with every assignee
create or replace function public.task_comments_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare t tasks; pkey text; recips uuid[];
begin
  select * into t from tasks where id = new.task_id;
  select key into pkey from projects where id = t.project_id;
  select array_agg(distinct u) into recips from unnest(t.assignee_ids || t.reporter_id) u
  where u is not null and u <> new.user_id
    and not exists (select 1 from profiles where id = u and dnd_until > now());
  perform push_to(recips, jsonb_build_object(
    'kind', 'message',
    'title', coalesce(push_name(new.user_id), 'Someone') || ' commented on ' || pkey || '-' || t.number,
    'body', left(new.body, 400),
    'tag', 'task-comment:' || new.id,
    'icon', (select avatar_url from profiles where id = new.user_id),
    'url', '/?task=' || t.id
  ));
  return null;
end $$;

-- Reminders ---------------------------------------------------------------------------------------------------------

-- To everyone assigned, or the reporter when nobody is
create or replace function public.fire_task_reminders() returns int
language plpgsql security definer set search_path = public as $$
declare r record; t tasks; m int; d int; n int := 0; due text;
begin
  for r in delete from task_reminders where remind_at <= now() returning task_id loop
    begin
      select * into t from tasks where id = r.task_id;
      if t.status = 'done' or project_archived(t.project_id) then continue; end if;
      m := t.remind_minutes;
      if t.due_at is null then
        d := t.due_date - company_today((select company_id from projects where id = t.project_id));
        due := case when d <= 0 then 'today' when d = 1 then 'tomorrow' else 'in ' || d || ' days' end;
      else
        due := case when m = 0 then 'now' when m < 60 then 'in ' || m || ' minutes'
          when m < 1440 then 'in ' || m / 60 || case when m / 60 = 1 then ' hour' else ' hours' end
          else 'in ' || m / 1440 || case when m / 1440 = 1 then ' day' else ' days' end end;
      end if;
      perform task_notify(case when cardinality(t.assignee_ids) > 0 then t.assignee_ids else array[t.reporter_id] end, 'task_due', t.id,
        (select key from projects where id = t.project_id) || '-' || t.number || ' is due ' || due, t.title);
      n := n + 1;
    exception when others then raise warning 'reminder failed for task %: %', r.task_id, sqlerrm;
    end;
  end loop;
  return n;
end $$;
revoke execute on function public.fire_task_reminders() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('tm-task-reminders', '* * * * *', 'select public.fire_task_reminders()');
  end if;
end $$;

-- Labels ------------------------------------------------------------------------------------------------------------

-- Deletes a label from the project and from all its tasks
create or replace function public.delete_project_label(p_project uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if can_manage_project(p_project) is not true then raise exception 'only project admins can delete a label'; end if;
  if project_archived(p_project) then raise exception 'this project is archived; restore it to make changes'; end if;
  update tasks set labels = array_remove(labels, p_name) where project_id = p_project and p_name = any (labels);
  delete from project_labels where project_id = p_project and name = p_name;
end $$;
revoke execute on function public.delete_project_label(uuid, text) from public, anon;
grant execute on function public.delete_project_label(uuid, text) to authenticated;

-- Reports -----------------------------------------------------------------------------------------------------------

-- project_analytics from 20261231120000_project_analytics.sql: a task counts for each person it is assigned to
create or replace function public.project_analytics(p_from date, p_to date, p_tz text default 'UTC', p_project uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare ids uuid[]; today date := (now() at time zone p_tz)::date;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then raise exception 'pick a period of up to 400 days'; end if;
  select coalesce(array_agg(id), '{}') into ids from projects
  where company_id = current_company() and not archived and (p_project is null or id = p_project) and can_manage_project(id);
  if cardinality(ids) = 0 then raise exception 'reports are for people who manage a project'; end if;
  return jsonb_build_object(
    'projects', (select coalesce(jsonb_agg(to_jsonb(s) order by s.name), '[]') from project_stats(ids, p_from, p_to, p_tz) s),
    'days', (
      select jsonb_agg(jsonb_build_object('day', d::date, 'created', coalesce(c.n, 0), 'completed', coalesce(f.n, 0)) order by d)
      from generate_series(p_from, p_to, interval '1 day') d
      left join (select (created_at at time zone p_tz)::date as day, count(*) n from tasks where project_id = any (ids) group by 1) c on c.day = d::date
      left join (select (completed_at at time zone p_tz)::date as day, count(*) n from tasks where project_id = any (ids) and completed_at is not null group by 1) f on f.day = d::date),
    'statuses', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from tasks where project_id = any (ids) group by status) x),
    'people', (
      select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
        select w.user_id,
          (count(t.id) filter (where t.status <> 'done'))::int as open,
          (count(t.id) filter (where t.status in ('in_progress', 'in_review')))::int as in_progress,
          (count(t.id) filter (where t.status <> 'done' and t.due_date < today))::int as overdue,
          (count(t.id) filter (where t.status <> 'done' and t.blocked))::int as blocked,
          coalesce(sum(t.estimate) filter (where t.status <> 'done'), 0) as points,
          (count(t.id) filter (where (t.completed_at at time zone p_tz)::date between p_from and p_to))::int as completed,
          (count(t.id) filter (where (t.completed_at at time zone p_tz)::date between p_from and p_to and (t.completed_at at time zone p_tz)::date > t.due_date))::int as completed_late,
          -- Given to them in the period: assigned later on, or theirs since it was created
          (select count(distinct t2.id)::int from tasks t2 where t2.project_id = any (ids) and (
            exists (select 1 from task_activity a where a.task_id = t2.id and a.field = 'assignee' and a.new_value = w.user_id::text and (a.created_at at time zone p_tz)::date between p_from and p_to)
            or (w.user_id = any (t2.assignee_ids) and (t2.created_at at time zone p_tz)::date between p_from and p_to))) as assigned
        from (select distinct user_id from project_members where project_id = any (ids)) w
        left join tasks t on w.user_id = any (t.assignee_ids) and t.project_id = any (ids)
        group by w.user_id) x),
    'attention', (
      select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
        select t.id, p.key || '-' || t.number as key, t.title, p.name as project, t.assignee_id, t.assignee_ids, t.due_date, t.blocked, t.blocked_reason,
          coalesce(t.due_date < today, false) as overdue
        from tasks t join projects p on p.id = t.project_id
        where t.project_id = any (ids) and t.status <> 'done' and (t.blocked or t.due_date < today)
        order by t.blocked desc, t.due_date nulls last limit 200) x),
    'activity', (
      select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
        select a.id, a.user_id, a.field, a.old_value, a.new_value, a.created_at, t.id as task_id, p.key || '-' || t.number as key, t.title
        from task_activity a join tasks t on t.id = a.task_id join projects p on p.id = t.project_id
        where t.project_id = any (ids) and (a.created_at at time zone p_tz)::date between p_from and p_to
        order by a.created_at desc limit 50) x));
end $$;

-- RLS ---------------------------------------------------------------------------------------------------------------

alter table public.project_labels enable row level security;
create policy "labels readable" on public.project_labels for select to authenticated using (can_access_project(project_id));
create policy "members add labels" on public.project_labels for insert to authenticated with check (can_access_project(project_id) and not project_archived(project_id));
create policy "members color labels" on public.project_labels for update to authenticated using (can_access_project(project_id) and not project_archived(project_id));

alter table public.task_checklists enable row level security;
create policy "checklists readable" on public.task_checklists for select to authenticated using (can_access_project(task_project(task_id)));
create policy "members add checklists" on public.task_checklists for insert to authenticated with check (can_access_project(task_project(task_id)));
create policy "members edit checklists" on public.task_checklists for update to authenticated using (can_access_project(task_project(task_id)));
create policy "members delete checklists" on public.task_checklists for delete to authenticated using (can_access_project(task_project(task_id)));

alter table public.task_checklist_items enable row level security;
create policy "checklist items readable" on public.task_checklist_items for select to authenticated using (can_access_project(task_project(task_id)));
create policy "members add checklist items" on public.task_checklist_items for insert to authenticated with check (can_access_project(task_project(task_id)));
create policy "members edit checklist items" on public.task_checklist_items for update to authenticated using (can_access_project(task_project(task_id)));
create policy "members delete checklist items" on public.task_checklist_items for delete to authenticated using (can_access_project(task_project(task_id)));

alter table public.task_reminders enable row level security;
revoke all on public.task_reminders from anon, authenticated;

-- Checklists need no publication of their own: a change to one also updates its task
alter publication supabase_realtime add table public.project_labels;
