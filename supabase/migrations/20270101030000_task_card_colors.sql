-- A background color for a task, on its board card and list row (null: the default). The names are COLUMN_COLORS in the apps.
-- Only the project's lead and managers set it; everyone in the project sees it.

alter table public.tasks add column if not exists card_color text;
alter table public.tasks drop constraint if exists tasks_card_color_check;
alter table public.tasks add constraint tasks_card_color_check
  check (card_color in ('blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple'));

-- "members edit tasks" lets everyone in the project change its tasks, so this one column needs its own check
create or replace function public.tasks_card_color_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or can_manage_project(new.project_id)
     or exists (select 1 from projects where id = new.project_id and lead_id = auth.uid()) then
    return new;
  end if;
  raise exception 'Only the project''s lead and managers can change a task''s color.';
end $$;
revoke execute on function public.tasks_card_color_guard() from public, anon, authenticated;

drop trigger if exists tasks_card_color_insert on public.tasks;
create trigger tasks_card_color_insert before insert on public.tasks
  for each row when (new.card_color is not null) execute function public.tasks_card_color_guard();
drop trigger if exists tasks_card_color_update on public.tasks;
create trigger tasks_card_color_update before update on public.tasks
  for each row when (new.card_color is distinct from old.card_color) execute function public.tasks_card_color_guard();
