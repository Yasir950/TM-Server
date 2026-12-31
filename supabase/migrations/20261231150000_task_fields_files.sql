-- Custom fields, attachments and covers for tasks.
-- Run after 20261231140000_task_details.sql, and before deploying the web app that uses it.
--
-- * project_fields: the fields a project adds to its tasks. The values are in tasks.fields, as {"<field id>": value}, so
--   boards get them with the task. clean_task_fields() checks every value, whoever writes it.
-- * task_attachments: files on a task, in the private bucket "task-files" at <project id>/<task id>/<uuid>/<name>. They
--   count in the workspace's storage and follow its plan's file size, as files in conversations do.
-- * tasks.cover_path (one of the task's own images) or tasks.cover_color is shown at the top of its card.

alter table public.tasks
  add column if not exists fields jsonb not null default '{}',
  add column if not exists attachment_count int not null default 0,
  add column if not exists cover_path text,
  add column if not exists cover_color text check (cover_color in ('green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'gray'));

-- Custom fields -----------------------------------------------------------------------------------------------------

create table public.project_fields (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  name text not null check (name = trim(name) and length(name) between 1 and 60),
  kind text not null check (kind in ('text', 'number', 'date', 'checkbox', 'select')),
  -- For "select": [{"id", "name", "color"}], in the order they are listed
  options jsonb not null default '[]',
  show_on_card boolean not null default true,
  position double precision not null default extract(epoch from now()),
  created_at timestamptz not null default now()
);
create unique index project_fields_name_idx on public.project_fields (project_id, lower(name));

create or replace function public.project_fields_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    new.project_id := old.project_id;
    new.kind := old.kind;
    new.created_at := old.created_at;
  else
    -- One at a time per project, so two people adding fields can't pass the limit together
    perform 1 from projects where id = new.project_id for update;
    if (select count(*) from project_fields where project_id = new.project_id) >= 30 then
      raise exception 'a project can have up to 30 custom fields';
    end if;
  end if;
  new.name := trim(new.name);
  if new.kind <> 'select' then
    new.options := '[]';
  else
    if jsonb_typeof(new.options) is distinct from 'array' or jsonb_array_length(new.options) not between 1 and 50 then
      raise exception 'a dropdown needs between 1 and 50 options';
    end if;
    if exists (select 1 from jsonb_array_elements(new.options) o where jsonb_typeof(o) <> 'object'
        or coalesce(o ->> 'id', '') !~ '^[A-Za-z0-9-]{1,40}$' or length(trim(coalesce(o ->> 'name', ''))) not between 1 and 60
        or coalesce(o ->> 'color', 'gray') not in ('green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'gray')) then
      raise exception 'every option needs a name of up to 60 characters';
    end if;
    if (select count(distinct o ->> 'id') from jsonb_array_elements(new.options) o) < jsonb_array_length(new.options) then
      raise exception 'two options have the same id';
    end if;
    new.options := (select jsonb_agg(jsonb_build_object('id', o ->> 'id', 'name', trim(o ->> 'name'), 'color', o ->> 'color') order by n)
      from jsonb_array_elements(new.options) with ordinality x(o, n));
  end if;
  return new;
end $$;
create trigger project_fields_before before insert or update on public.project_fields
  for each row execute function public.project_fields_before();

-- A deleted field, or a deleted option, goes from the tasks that had it
create or replace function public.project_fields_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    -- Not when the whole project is being deleted
    if exists (select 1 from projects where id = old.project_id) then
      update tasks set fields = fields - old.id::text where project_id = old.project_id and fields ? old.id::text;
    end if;
  elsif new.options is distinct from old.options then
    update tasks set fields = fields - new.id::text
    where project_id = new.project_id and fields ? new.id::text
      and not exists (select 1 from jsonb_array_elements(new.options) o where o ->> 'id' = tasks.fields ->> new.id::text);
  end if;
  return null;
end $$;
create trigger project_fields_after after update or delete on public.project_fields
  for each row execute function public.project_fields_after();

-- Only the project's own fields, each with a value of its kind. Empty values are left out, and so is an unticked box.
create or replace function public.clean_task_fields(p_project uuid, p_fields jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare k text; v jsonb; f project_fields; s text; result jsonb := '{}';
begin
  if jsonb_typeof(p_fields) is distinct from 'object' then return '{}'; end if;
  for k, v in select * from jsonb_each(p_fields) loop
    select * into f from project_fields where project_id = p_project and id::text = k;
    -- Deleted since
    continue when f.id is null or jsonb_typeof(v) = 'null';
    s := trim(v #>> '{}');
    continue when s = '';
    if f.kind = 'text' then
      if jsonb_typeof(v) <> 'string' or length(s) > 1000 then raise exception '% can be up to 1000 characters', f.name; end if;
      result := result || jsonb_build_object(k, s);
    elsif f.kind = 'number' then
      if jsonb_typeof(v) <> 'number' or length(s) > 40 then raise exception '% must be a number', f.name; end if;
      result := result || jsonb_build_object(k, v);
    elsif f.kind = 'date' then
      if jsonb_typeof(v) <> 'string' or s !~ '^\d{4}-\d{2}-\d{2}$' then raise exception '% must be a date', f.name; end if;
      begin
        perform s::date;
      exception when others then raise exception '% must be a date', f.name;
      end;
      result := result || jsonb_build_object(k, s);
    elsif f.kind = 'checkbox' then
      if jsonb_typeof(v) <> 'boolean' then raise exception '% must be ticked or not', f.name; end if;
      if v = 'true' then result := result || jsonb_build_object(k, true); end if;
    else
      if not exists (select 1 from jsonb_array_elements(f.options) o where o ->> 'id' = s) then raise exception '% doesn''t have that option', f.name; end if;
      result := result || jsonb_build_object(k, s);
    end if;
  end loop;
  return result;
end $$;
revoke execute on function public.clean_task_fields(uuid, jsonb) from public, anon, authenticated;

-- One field at a time, so two people filling in different fields don't undo each other. Runs as the caller: the policies
-- on tasks decide.
create or replace function public.set_task_field(p_task uuid, p_field uuid, p_value jsonb) returns void
language plpgsql set search_path = public as $$
begin
  update tasks set fields = case when p_value is null then fields - p_field::text else fields || jsonb_build_object(p_field::text, p_value) end where id = p_task;
  if not found then raise exception 'this task isn''t available'; end if;
end $$;
revoke execute on function public.set_task_field(uuid, uuid, jsonb) from public, anon;
grant execute on function public.set_task_field(uuid, uuid, jsonb) to authenticated;

-- A value as text, for the history
create or replace function public.task_field_text(f public.project_fields, v jsonb) returns text
language sql immutable set search_path = public as $$
  select case when v is null then null when f.kind = 'checkbox' then 'yes'
    when f.kind = 'select' then (select o ->> 'name' from jsonb_array_elements(f.options) o where o ->> 'id' = v #>> '{}')
    else v #>> '{}' end;
$$;

-- Attachments -------------------------------------------------------------------------------------------------------

create table public.task_attachments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks on delete cascade,
  -- With the account go the files it uploaded (my_account_files)
  uploaded_by uuid not null default auth.uid() references public.profiles on delete cascade,
  name text not null check (length(trim(name)) between 1 and 255),
  path text not null unique,
  size bigint not null default 0,
  type text not null default 'application/octet-stream',
  created_at timestamptz not null default now()
);
create index task_attachments_task_idx on public.task_attachments (task_id, created_at);
create index task_attachments_uploader_idx on public.task_attachments (uploaded_by);

-- The task of a path in "task-files", when the path is <its project>/<its id>/<uuid>/<name>
create or replace function public.task_file_task(p_name text) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare u constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'; tid uuid;
begin
  if p_name is null or p_name !~ ('^' || u || '/' || u || '/' || u || '/[^/]+$') then return null; end if;
  select id into tid from tasks where id = split_part(p_name, '/', 2)::uuid and project_id = split_part(p_name, '/', 1)::uuid;
  return tid;
end $$;

create or replace function public.can_read_task_file(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(can_access_project(task_project(task_file_task(p_name))), false);
$$;

create or replace function public.can_add_task_file(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select can_access_project(p.id) and not p.archived and can_post_in(p.company_id)
      and storage_used(p.company_id) < coalesce(storage_quota(p.company_id), 9223372036854775807)
    from projects p where p.id = task_project(task_file_task(p_name))), false);
$$;

-- The person who uploaded it, and the people who manage the project
create or replace function public.can_delete_task_file(p_name text, p_owner text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select can_access_project(p.id) and not p.archived and (p_owner = auth.uid()::text or can_manage_project(p.id))
    from projects p where p.id = task_project(task_file_task(p_name))), false);
$$;
revoke execute on function public.task_file_task(text), public.can_read_task_file(text), public.can_add_task_file(text), public.can_delete_task_file(text, text) from public, anon;
grant execute on function public.can_read_task_file(text), public.can_add_task_file(text), public.can_delete_task_file(text, text) to authenticated;
revoke execute on function public.task_file_task(text) from authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('task-files', 'task-files', false, 1073741824) on conflict (id) do nothing;
create policy "project members upload task files" on storage.objects for insert to authenticated
  with check (bucket_id = 'task-files' and public.can_add_task_file(name));
create policy "project members read task files" on storage.objects for select to authenticated
  using (bucket_id = 'task-files' and public.can_read_task_file(name));
create policy "uploaders and managers delete task files" on storage.objects for delete to authenticated
  using (bucket_id = 'task-files' and public.can_delete_task_file(name, owner_id));

-- The file must be there already, uploaded by this person for this task. Its size and type are the stored file's.
create or replace function public.task_attachments_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare o storage.objects;
begin
  if auth.uid() is not null then new.uploaded_by := auth.uid(); end if;
  new.created_at := now();
  select * into o from storage.objects where bucket_id = 'task-files' and name = new.path;
  if o.id is null or o.owner_id is distinct from new.uploaded_by::text or task_file_task(new.path) is distinct from new.task_id then
    raise exception 'the file wasn''t uploaded for this task';
  end if;
  if (select count(*) from task_attachments where task_id = new.task_id) >= 100 then raise exception 'a task can have up to 100 attachments'; end if;
  new.size := coalesce((o.metadata ->> 'size')::bigint, new.size);
  new.type := coalesce(nullif(o.metadata ->> 'mimetype', ''), new.type);
  return new;
end $$;
create trigger task_attachments_before before insert on public.task_attachments
  for each row execute function public.task_attachments_before();
create trigger task_attachments_archived_guard before insert or delete on public.task_attachments
  for each row execute function public.archived_project_guard();

-- Whatever way an attachment goes (its task or project deleted, or a client that didn't remove the file itself), its file
-- goes too. As in delete_message_files(), this ends access and frees the quota.
create or replace function public.task_attachments_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    begin
      perform set_config('storage.allow_delete_query', 'true', true);
      delete from storage.objects where bucket_id = 'task-files' and name = old.path;
    exception when others then raise warning 'task_attachments: could not remove %: %', old.path, sqlerrm;
    end;
  end if;
  -- Nobody signed in: an account being deleted. No task: it is being deleted.
  if auth.uid() is not null and exists (select 1 from tasks where id = coalesce(new.task_id, old.task_id)) then
    insert into task_activity (task_id, user_id, field, old_value, new_value)
    values (coalesce(new.task_id, old.task_id), auth.uid(), 'attachment', old.name, new.name);
  end if;
  return null;
end $$;
create trigger task_attachments_after after insert or delete on public.task_attachments
  for each row execute function public.task_attachments_after();

-- As for checklists: touching the task counts them again and tells open boards and dialogs to reload
create trigger task_attachments_added after insert on public.task_attachments referencing new table as changed for each statement execute function public.task_checklists_changed();
create trigger task_attachments_removed after delete on public.task_attachments referencing old table as changed for each statement execute function public.task_checklists_changed();

-- Tasks -------------------------------------------------------------------------------------------------------------

-- Next to tasks_before(), and after it (triggers run in name order), which keeps project_id from changing
create or replace function public.tasks_extras_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.attachment_count := 0;
    new.cover_path := null;
    if new.fields <> '{}' then new.fields := clean_task_fields(new.project_id, new.fields); end if;
    return new;
  end if;
  if new.fields is distinct from old.fields then new.fields := clean_task_fields(new.project_id, new.fields); end if;
  select count(*) into new.attachment_count from task_attachments where task_id = new.id;
  -- An image or a color: the newer choice replaces the other
  if new.cover_path is distinct from old.cover_path and new.cover_path is not null then
    if not exists (select 1 from task_attachments where task_id = new.id and path = new.cover_path and type in ('image/jpeg', 'image/png', 'image/gif', 'image/webp')) then
      raise exception 'only a JPEG, PNG, GIF or WebP image attached to the task can be its cover';
    end if;
    new.cover_color := null;
  elsif new.cover_color is distinct from old.cover_color and new.cover_color is not null then
    new.cover_path := null;
  end if;
  -- The image was deleted
  if new.cover_path is not null and not exists (select 1 from task_attachments where task_id = new.id and path = new.cover_path) then new.cover_path := null; end if;
  return new;
end $$;
create trigger tasks_extras_before before insert or update on public.tasks
  for each row execute function public.tasks_extras_before();

-- History: "field:<its name>". Not when the field, or the option, was itself deleted.
create or replace function public.tasks_fields_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into task_activity (task_id, user_id, field, old_value, new_value)
  select new.id, auth.uid(), 'field:' || x.name, x.o, x.n from (
    select f.name, f.position, task_field_text(f, old.fields -> f.id::text) as o, task_field_text(f, new.fields -> f.id::text) as n
    from project_fields f where f.project_id = new.project_id) x
  where x.o is distinct from x.n order by x.position;
  return null;
end $$;
create trigger tasks_fields_after after update on public.tasks
  for each row when (old.fields is distinct from new.fields) execute function public.tasks_fields_after();

-- Storage -----------------------------------------------------------------------------------------------------------

-- storage_used from 20261104010000_plans.sql, plus files on tasks
create or replace function public.storage_used(cid uuid) returns bigint
language sql stable security definer set search_path = public, storage as $$
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0)::bigint
  from storage.objects o
  where (o.bucket_id = 'attachments' and split_part(o.name, '/', 1) in (select id::text from public.channels where company_id = cid))
     or (o.bucket_id = 'task-files' and split_part(o.name, '/', 1) in (select id::text from public.projects where company_id = cid));
$$;

-- enforce_attachment_size from 20261231000000_plan_states.sql, for both buckets
create or replace function public.enforce_attachment_size() returns trigger
language plpgsql security definer set search_path = public as $$
declare folder text := split_part(new.name, '/', 1); sz bigint; lim bigint; cid uuid; quota bigint; used bigint;
begin
  if new.bucket_id not in ('attachments', 'task-files') or new.metadata is null then return new; end if;
  sz := coalesce(nullif(new.metadata ->> 'size', ''), nullif(new.metadata ->> 'contentLength', ''))::bigint;
  if sz is null or folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return new; end if;
  cid := case when new.bucket_id = 'attachments' then channel_company(folder::uuid) else (select company_id from projects where id = folder::uuid) end;
  if cid is null then return new; end if;
  lim := (company_plan(cid)).max_file_bytes;
  if lim is not null and sz > lim then
    raise exception 'file_too_large: this file is % bytes; files on this plan can be up to % bytes', sz, lim
      using errcode = '22023', hint = 'upgrade:file_size';
  end if;
  -- Not again for a file already stored (its metadata being rewritten), or it would block on its own size
  if tg_op = 'UPDATE' and (old.metadata ->> 'size') is not null then return new; end if;
  quota := storage_quota(cid);
  used := storage_used(cid);
  if quota is not null and used + sz > quota then
    raise exception 'storage_full: this workspace has used % of % bytes', used, quota using errcode = '22023', hint = 'upgrade:storage';
  end if;
  return new;
end $$;

-- my_account_files from 20261228000000_account_deletion_reports_blocks.sql, plus files on tasks
create or replace function public.my_account_files() returns table (bucket text, name text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform check_account_deletion();
  return query
    select o.bucket_id::text, o.name::text from storage.objects o
    where (o.bucket_id in ('attachments', 'task-files') and o.owner_id = auth.uid()::text)
       or (o.bucket_id = 'avatars' and split_part(o.name, '/', 1) = auth.uid()::text)
       or (o.bucket_id = 'screenshots' and split_part(o.name, '/', 2) = auth.uid()::text)
       or (o.bucket_id = 'attachments' and split_part(o.name, '/', 1) in
             (select ch.id::text from channels ch where ch.company_id in (select solo_companies(auth.uid()))))
       or (o.bucket_id = 'task-files' and split_part(o.name, '/', 1) in
             (select p.id::text from projects p where p.company_id in (select solo_companies(auth.uid()))))
       or (o.bucket_id = 'avatars' and split_part(o.name, '/', 1) = 'company'
             and split_part(o.name, '/', 2) in (select s::text from solo_companies(auth.uid()) s))
       or (o.bucket_id = 'screenshots' and split_part(o.name, '/', 1) in (select s::text from solo_companies(auth.uid()) s));
end $$;

-- RLS ---------------------------------------------------------------------------------------------------------------

alter table public.project_fields enable row level security;
create policy "fields readable" on public.project_fields for select to authenticated using (can_access_project(project_id));
create policy "managers add fields" on public.project_fields for insert to authenticated with check (can_manage_project(project_id) and not project_archived(project_id));
create policy "managers edit fields" on public.project_fields for update to authenticated using (can_manage_project(project_id) and not project_archived(project_id));
create policy "managers delete fields" on public.project_fields for delete to authenticated using (can_manage_project(project_id) and not project_archived(project_id));

alter table public.task_attachments enable row level security;
create policy "attachments readable" on public.task_attachments for select to authenticated using (can_access_project(task_project(task_id)));
create policy "members attach" on public.task_attachments for insert to authenticated with check (can_access_project(task_project(task_id)));
create policy "uploaders and managers detach" on public.task_attachments for delete to authenticated
  using (can_access_project(task_project(task_id)) and (uploaded_by = auth.uid() or can_manage_project(task_project(task_id))));

-- Attachments need no publication of their own: adding or deleting one also updates its task
alter publication supabase_realtime add table public.project_fields;
