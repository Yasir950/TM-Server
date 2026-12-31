-- Team and project analytics. Run after 20261231110000_task_automation.sql.
--
-- project_analytics() returns everything the Reports view shows, for the projects the caller manages: all of them for the
-- workspace's owner and admins, their own for project admins. Nobody else gets numbers about other people.
-- Weekly and monthly reports go to the same people, for the same projects, when the workspace turned them on.

alter table public.projects add column if not exists target_date date;
create index if not exists task_activity_created_idx on public.task_activity (created_at);
create index if not exists tasks_completed_idx on public.tasks (project_id, completed_at) where completed_at is not null;

-- One row per project; days are calendar days in p_tz, both ends included
create or replace function public.project_stats(p_ids uuid[], p_from date, p_to date, p_tz text)
returns table (id uuid, key text, name text, lead_id uuid, target_date date, total int, done int, in_progress int, overdue int, blocked int,
               unassigned int, created int, completed int, last_activity timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.key, p.name, p.lead_id, p.target_date,
    count(t.id)::int,
    (count(*) filter (where t.status = 'done'))::int,
    (count(*) filter (where t.status in ('in_progress', 'in_review')))::int,
    (count(*) filter (where t.status <> 'done' and t.due_date < (now() at time zone p_tz)::date))::int,
    (count(*) filter (where t.status <> 'done' and t.blocked))::int,
    (count(*) filter (where t.status <> 'done' and t.assignee_id is null))::int,
    (count(*) filter (where (t.created_at at time zone p_tz)::date between p_from and p_to))::int,
    (count(*) filter (where (t.completed_at at time zone p_tz)::date between p_from and p_to))::int,
    max(t.updated_at)
  from projects p left join tasks t on t.project_id = p.id
  where p.id = any (p_ids)
  group by p.id;
$$;
revoke execute on function public.project_stats(uuid[], date, date, text) from public, anon, authenticated;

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
            or (t2.assignee_id = w.user_id and (t2.created_at at time zone p_tz)::date between p_from and p_to))) as assigned
        from (select distinct user_id from project_members where project_id = any (ids)) w
        left join tasks t on t.assignee_id = w.user_id and t.project_id = any (ids)
        group by w.user_id) x),
    'attention', (
      select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
        select t.id, p.key || '-' || t.number as key, t.title, p.name as project, t.assignee_id, t.due_date, t.blocked, t.blocked_reason,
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
revoke execute on function public.project_analytics(date, date, text, uuid) from public, anon;
grant execute on function public.project_analytics(date, date, text, uuid) to authenticated;

-- Scheduled reports -------------------------------------------------------------------------------------------------

create or replace function public.send_project_reports(p_company uuid, p_period text, p_from date, p_to date, p_tz text) returns void
language plpgsql security definer set search_path = public as $$
declare m record; ids uuid[]; s record; label text; heading text; body text; rows jsonb;
begin
  label := to_char(p_from, 'FMMon FMDD') || ' – ' || to_char(p_to, 'FMMon FMDD');
  heading := case p_period when 'week' then 'Weekly' else 'Monthly' end || ' report: ' || label;
  for m in select user_id, role = 'owner' or (role = 'admin' and is_pro(p_company)) as all_projects from company_members
    where company_id = p_company and status = 'active' and (leaves_at is null or leaves_at > now())
  loop
    select array_agg(p.id) into ids from projects p where p.company_id = p_company and not p.archived
      and (m.all_projects or exists (select 1 from project_members pm where pm.project_id = p.id and pm.user_id = m.user_id and pm.role = 'admin'));
    if ids is null then continue; end if;
    select sum(x.completed)::int as completed, sum(x.created)::int as created, sum(x.overdue)::int as overdue, sum(x.blocked)::int as blocked, count(*)::int as projects, sum(x.total)::int as total,
      jsonb_agg(jsonb_build_object('name', x.name, 'total', x.total, 'done', x.done, 'created', x.created, 'completed', x.completed, 'overdue', x.overdue, 'blocked', x.blocked) order by x.name) as list
      into s from project_stats(ids, p_from, p_to, p_tz) x;
    if s.total = 0 then continue; end if;
    body := s.completed || ' completed, ' || s.created || ' created, ' || s.overdue || ' overdue, ' || s.blocked || ' blocked across ' || s.projects || case when s.projects = 1 then ' project' else ' projects' end;
    insert into notifications (user_id, company_id, kind, title, body, data)
    values (m.user_id, p_company, 'project_report', heading, body, jsonb_build_object('from', p_from, 'to', p_to));
    if not exists (select 1 from profiles where id = m.user_id and dnd_until > now()) then
      perform push_to(array[m.user_id], jsonb_build_object('kind', 'message', 'title', heading, 'body', body, 'tag', 'report:' || p_company || ':' || p_from, 'url', '/?reports=' || p_from || '_' || p_to));
    end if;
    perform email_to(m.user_id, 'project_report', jsonb_build_object(
      'heading', heading, 'summary', body, 'company', (select name from companies where id = p_company), 'projects', s.list, 'path', '/?reports=' || p_from || '_' || p_to));
  end loop;
end $$;
revoke execute on function public.send_project_reports(uuid, text, date, date, text) from public, anon, authenticated;

-- run_task_automation from 20261231110000_task_automation.sql, plus the reports
create or replace function public.run_task_automation() returns int
language plpgsql security definer set search_path = public as $$
declare s automation_settings; local timestamp; n int := 0; wk date; mo date;
begin
  for s in select * from automation_settings for update skip locked loop
    local := now() at time zone s.timezone;
    if s.last_run_on >= local::date or extract(hour from local) < s.send_hour then continue; end if;
    -- A problem in one workspace doesn't stop the others; it is tried again on the next run
    begin
      perform run_company_automation(s.company_id, local::date);
      wk := date_trunc('week', local)::date;
      mo := date_trunc('month', local)::date;
      if s.weekly_report and s.last_week < wk then perform send_project_reports(s.company_id, 'week', wk - 7, wk - 1, s.timezone); end if;
      if s.monthly_report and s.last_month < mo then perform send_project_reports(s.company_id, 'month', (mo - interval '1 month')::date, mo - 1, s.timezone); end if;
      update automation_settings set last_run_on = local::date, last_week = wk, last_month = mo where company_id = s.company_id;
      n := n + 1;
    exception when others then raise warning 'task automation failed for %: %', s.company_id, sqlerrm;
    end;
  end loop;
  return n;
end $$;
