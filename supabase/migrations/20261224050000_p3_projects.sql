-- P3 fixes from the December 2026 audit: projects and tasks. Safe to run more than once.
--
-- 1. Archived projects are read-only. The apps hid the "Create" buttons, but a task on an archived board could still
--    be dragged, edited, commented on or deleted, and any client could write through the API. Tasks and task comments
--    of an archived project now refuse inserts, updates and deletes made directly by a signed-in client. Server-side
--    work still goes through: remove_project_member() / remove_member() unassigning tasks (security definer, so not
--    run as the client's role) and cascades from deleting the project (the project row is already gone by then).
--    Restoring the project (Project settings > Restore) makes it editable again.
-- 2. project_key_taken(key): whether a key is already used in the caller's current company, as a boolean for that
--    exact key only. The create dialog uses it to say "taken" before submitting. It tells a caller nothing
--    create_project() didn't already (a duplicate key has always been refused, which is what keeps keys unique per
--    company), only works for people who may create projects, and returns no name, id or member of the project:
--    the projects table itself stays readable only by the project's members and company admins.

-- 1. Archived projects are read-only ---------------------------------------------------------------------------

create or replace function public.project_archived(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select archived from projects where id = pid), false);
$$;

-- Security invoker on purpose: current_user is the client's role only for a write the client made itself, not for one
-- made inside a security definer function or a foreign-key cascade
create or replace function public.archived_project_guard() returns trigger
language plpgsql set search_path = public as $$
declare pid uuid;
begin
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_table_name = 'tasks' then
    pid := coalesce(new.project_id, old.project_id);
  else
    pid := task_project(coalesce(new.task_id, old.task_id));
  end if;
  if project_archived(pid) then
    raise exception 'this project is archived; restore it to make changes';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists tasks_archived_guard on public.tasks;
create trigger tasks_archived_guard before insert or update or delete on public.tasks
  for each row execute function public.archived_project_guard();
drop trigger if exists task_comments_archived_guard on public.task_comments;
create trigger task_comments_archived_guard before insert or update or delete on public.task_comments
  for each row execute function public.archived_project_guard();

-- 2. Key check -------------------------------------------------------------------------------------------------

create or replace function public.project_key_taken(p_key text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare co uuid := current_company();
begin
  -- The same people create_project() lets in; anyone else learns nothing
  if coalesce(company_role(co), 'guest') = 'guest' then return false; end if;
  return exists (select 1 from projects where company_id = co and key = upper(trim(p_key)));
end $$;
revoke execute on function public.project_key_taken(text) from public, anon;
grant execute on function public.project_key_taken(text) to authenticated;
