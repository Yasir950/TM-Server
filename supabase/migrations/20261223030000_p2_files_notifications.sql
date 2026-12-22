-- P2 audit fixes: files and notifications. Safe to run more than once.
--
-- 1. The plan's per-file limit (plans.max_file_bytes, 10 MB on Free) was only checked in the browser; the bucket
--    allows 250 MB for everyone. A trigger on storage.objects now refuses bigger files for the company that owns
--    the conversation (files live at <channel id>/<uuid>/<name>).
-- 2. Deleting a message left its files in Storage, still downloadable through any signed URL and counted in the
--    company's quota. The uploader may now delete their own attachment objects (the app removes them before it
--    soft-deletes the message), and a trigger removes whatever is left when a message is deleted or soft-deleted.
-- 3. Thread read cursors are published to Realtime, so reading a thread clears its badge in the user's other tabs
--    and devices.

-- 1. Per-plan file size ----------------------------------------------------------------------------------------

-- Storage writes the row twice per upload: a permission test without metadata, then the finished object with its
-- size. The check runs on the second one, whatever role Storage uses for it (policies alone can't see the size).
create or replace function public.enforce_attachment_size() returns trigger
language plpgsql security definer set search_path = public as $$
declare folder text := split_part(new.name, '/', 1); sz bigint; lim bigint;
begin
  if new.bucket_id <> 'attachments' or new.metadata is null then return new; end if;
  sz := coalesce(nullif(new.metadata ->> 'size', ''), nullif(new.metadata ->> 'contentLength', ''))::bigint;
  if sz is null or folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return new; end if;
  select (company_plan(c.company_id)).max_file_bytes into lim from channels c where c.id = folder::uuid;
  if lim is not null and sz > lim then
    raise exception 'file_too_large: this file is % bytes; files on this plan can be up to % bytes', sz, lim
      using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.enforce_attachment_size() from public, anon, authenticated;

do $$
begin
  drop trigger if exists attachments_size_limit on storage.objects;
  create trigger attachments_size_limit before insert or update of metadata on storage.objects
    for each row execute function public.enforce_attachment_size();
exception when insufficient_privilege then
  raise warning 'Could not create attachments_size_limit on storage.objects (%). The per-plan file size is then only checked by the app.', sqlerrm;
end $$;

-- 2. Files of deleted messages ---------------------------------------------------------------------------------

-- The uploader can remove their own files (MessageItem removes a message's files before deleting it)
drop policy if exists "uploaders delete own attachments" on storage.objects;
create policy "uploaders delete own attachments" on storage.objects for delete to authenticated
  using (bucket_id = 'attachments' and owner_id = (select auth.uid())::text);

-- Fallback for every other way a message goes (another client, mobile, retention, a deleted conversation):
-- removes the objects the message listed. Only files uploaded by the message's author into that conversation's
-- folder, so a message that names someone else's path can't take their file with it. This drops the object rows,
-- which ends access and frees the quota; Storage itself never sees the delete, so the bytes stay in the bucket's
-- backing store (the app's own path above goes through the Storage API and removes them).
create or replace function public.delete_message_files() returns trigger
language plpgsql security definer set search_path = public as $$
declare paths text[];
begin
  if tg_op = 'UPDATE' and (old.deleted_at is not null or new.deleted_at is null) then return null; end if;
  if jsonb_typeof(old.attachments) is distinct from 'array' or jsonb_array_length(old.attachments) = 0 then return null; end if;
  select array_agg(a ->> 'path') into paths
  from jsonb_array_elements(old.attachments) a
  where jsonb_typeof(a) = 'object' and split_part(a ->> 'path', '/', 1) = old.channel_id::text;
  if paths is null then return null; end if;
  begin
    -- Newer Storage versions refuse direct deletes unless this is set for the transaction
    perform set_config('storage.allow_delete_query', 'true', true);
    delete from storage.objects
    where bucket_id = 'attachments' and name = any (paths) and owner_id = old.user_id::text;
  exception when others then
    -- Never block deleting the message itself
    raise warning 'delete_message_files: could not remove files of message %: %', old.id, sqlerrm;
  end;
  return null;
end $$;
revoke execute on function public.delete_message_files() from public, anon, authenticated;

drop trigger if exists messages_delete_files on public.messages;
create trigger messages_delete_files after update of deleted_at or delete on public.messages
  for each row execute function public.delete_message_files();

-- 3. Thread reads in Realtime ----------------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'thread_reads') then
    alter publication supabase_realtime add table public.thread_reads;
  end if;
end $$;
