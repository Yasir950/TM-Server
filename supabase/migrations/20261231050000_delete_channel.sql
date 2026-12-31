-- Deleting a channel, for the workspace's owner and admins (the owner alone on Free, as company_role() has it).
-- Any member can still archive one, which keeps the history. There is no delete policy on public.channels, so this
-- function is the only way in. Everything in the channel (messages, reactions, canvas, meetings, webhooks, workflows,
-- scheduled messages) goes with it by foreign key, and channels_audit records channel.deleted.

-- Deleting a message looks these up by message; their primary keys start with the user, or there was no index at all
create index if not exists saved_items_message_idx on public.saved_items (message_id);
create index if not exists thread_reads_message_idx on public.thread_reads (message_id);

create or replace function public.delete_channel(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c channels;
begin
  select * into c from channels where id = p_id for update;
  -- The same answer for a missing channel and one this person can't see
  if c.id is null or can_read(c.id) is not true then raise exception 'This channel isn''t available.'; end if;
  if c.kind = 'dm' then raise exception 'Direct messages can''t be deleted.'; end if;
  if is_company_admin(c.company_id) is not true then raise exception 'Only the workspace''s owner and admins can delete channels.'; end if;
  if c.kind = 'public' and lower(c.name) = 'general' then raise exception '#general can''t be deleted'; end if;

  begin
    -- Everything stored in the channel's folder, also what no message lists. As in delete_message_files(), this ends
    -- access and frees the quota.
    perform set_config('storage.allow_delete_query', 'true', true);
    delete from storage.objects where bucket_id = 'attachments' and name like p_id::text || '/%';
  exception when others then
    raise warning 'delete_channel: could not remove files of channel %: %', p_id, sqlerrm;
  end;

  delete from channels where id = p_id;
end $$;
revoke execute on function public.delete_channel(uuid) from public, anon;
grant execute on function public.delete_channel(uuid) to authenticated;
