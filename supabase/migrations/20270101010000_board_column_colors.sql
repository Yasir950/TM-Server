-- A background color for each column of a project's board, as {"<status>": "<color>"}; a column not in it has the default.
-- The colors are COLUMN_COLORS in the apps. Project managers set them ("admins edit projects").

create or replace function public.valid_column_colors(c jsonb) returns boolean
language sql immutable set search_path = public as $$
  select case when jsonb_typeof(c) = 'object' then coalesce((
    select bool_and(key in ('todo', 'in_progress', 'in_review', 'done')
      and coalesce(value in ('blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple'), false))
    from jsonb_each_text(c)), true) else false end;
$$;

alter table public.projects add column if not exists column_colors jsonb not null default '{}';
alter table public.projects drop constraint if exists projects_column_colors_check;
alter table public.projects add constraint projects_column_colors_check check (valid_column_colors(column_colors));
