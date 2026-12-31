-- Removing someone else from a channel, for the workspace's owner and admins (the owner alone on Free, as company_role()
-- has it). Leaving stays the "leave" policy on channel_members, which only covers your own row. channel_members_audit
-- records member.removed.

create or replace function public.remove_channel_member(p_channel uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c channels;
begin
  select * into c from channels where id = p_channel;
  -- The same answer for a missing channel and one this person can't see
  if c.id is null or can_read(c.id) is not true then raise exception 'This channel isn''t available.'; end if;
  if c.kind = 'dm' then raise exception 'People can''t be removed from direct messages.'; end if;
  if is_company_admin(c.company_id) is not true then raise exception 'Only the workspace''s owner and admins can remove people from channels.'; end if;
  if c.kind = 'public' and lower(c.name) = 'general' then raise exception 'Everyone is in #general, so nobody can be removed from it.'; end if;
  if p_user = auth.uid() then raise exception 'Use Leave channel to remove yourself.'; end if;
  -- As in remove_member(): an admin could otherwise shut the owner out of a private channel
  if exists (select 1 from company_members where company_id = c.company_id and user_id = p_user and role = 'owner') then
    raise exception 'The workspace''s owner can''t be removed from channels.';
  end if;

  -- Already gone (they left, or another admin was first) is what was asked for
  delete from channel_members where channel_id = p_channel and user_id = p_user;
end $$;
revoke execute on function public.remove_channel_member(uuid, uuid) from public, anon;
grant execute on function public.remove_channel_member(uuid, uuid) to authenticated;
