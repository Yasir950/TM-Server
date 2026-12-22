-- P2 audit fixes for projects and canvases. Safe to run more than once.
--
-- 1. Tasks: completed_at is owned by the server. It is set when a task enters done, cleared when it leaves, and
--    otherwise keeps its stored value, so a client can't forge a done task's "Done" time through the API.
-- 2. Project members: the last project admin can't be demoted to member (the same rule remove_project_member
--    applies to leaving or being removed; company admins can still do it, since they manage every project anyway).
-- 3. Canvases: updated_by / updated_at ("Last edited by") are stamped by the server, not taken from the client.

-- 1. Tasks: redefines tasks_before from 20261104020000_projects_tasks.sql; only the completed_at branch changed ----

create or replace function public.tasks_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update projects set next_number = next_number + 1 where id = new.project_id returning next_number - 1 into new.number;
    new.reporter_id := coalesce(auth.uid(), new.reporter_id);
  else
    new.number := old.number;
    new.project_id := old.project_id;
    new.created_at := old.created_at;
    new.updated_at := now();
  end if;
  if new.assignee_id is not null and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
     and not exists (select 1 from project_members where project_id = new.project_id and user_id = new.assignee_id) then
    raise exception 'tasks can only be assigned to people in the project';
  end if;
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then new.completed_at := now();
  elsif new.status <> 'done' then new.completed_at := null;
  else new.completed_at := old.completed_at;
  end if;
  new.labels := array(select distinct lower(trim(l)) from unnest(new.labels) l where trim(l) <> '');
  return new;
end $$;

-- 2. Project members: keep at least one admin ------------------------------------------------------------------

create or replace function public.project_members_keep_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.role = 'admin' and new.role is distinct from 'admin' then
    -- Serialises concurrent demotions in the same project, so two admins can't demote each other at once
    perform 1 from projects where id = old.project_id for update;
    if not exists (select 1 from project_members where project_id = old.project_id and role = 'admin' and user_id <> old.user_id)
       and not is_company_admin((select company_id from projects where id = old.project_id)) then
      raise exception 'a project needs at least one admin; make someone else admin first';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists project_members_keep_admin on public.project_members;
create trigger project_members_keep_admin before update on public.project_members
  for each row execute function public.project_members_keep_admin();

-- 3. Canvases: server-stamped last editor ------------------------------------------------------------------------

-- clock_timestamp() rather than now(): updated_at is the version clients make their saves conditional on, so two
-- writes must never share one
create or replace function public.canvases_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := clock_timestamp();
  if current_user in ('authenticated', 'anon') then
    new.updated_by := auth.uid();
  elsif tg_op = 'INSERT' then
    new.updated_by := coalesce(new.updated_by, auth.uid());
  end if;
  if tg_op = 'UPDATE' then new.channel_id := old.channel_id; end if;
  return new;
end $$;
drop trigger if exists canvases_stamp on public.canvases;
create trigger canvases_stamp before insert or update on public.canvases
  for each row execute function public.canvases_stamp();
