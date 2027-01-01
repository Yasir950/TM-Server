-- Whoever created a channel can delete it too, not only the workspace's owner and admins.

-- From 20261231050000_delete_channel.sql, plus the creator
create or replace function public.delete_channel(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c channels;
begin
  select * into c from channels where id = p_id for update;
  -- The same answer for a missing channel and one this person can't see
  if c.id is null or can_read(c.id) is not true then raise exception 'This channel isn''t available.'; end if;
  if c.kind = 'dm' then raise exception 'Direct messages can''t be deleted.'; end if;
  -- The creator only while in the channel, and not as a guest (as in remove_channel_member())
  if is_company_admin(c.company_id) is not true
     and (c.created_by = auth.uid() and is_member(c.id) and company_role(c.company_id) = 'member') is not true then
    raise exception 'Only the channel''s creator and the workspace''s owner and admins can delete it.';
  end if;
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
