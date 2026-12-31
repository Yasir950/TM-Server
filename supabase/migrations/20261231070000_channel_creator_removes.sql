-- Whoever created a channel can remove people from it too, not only the workspace's owner and admins.

-- "members update channel" lets any member update the channel's row, so who created it (and whose workspace it is in,
-- which decides who its admins are) must not be theirs to change. Otherwise from 20261223010000_p2_channels_search.sql.
create or replace function public.guard_general_channel() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.created_by is distinct from old.created_by or new.company_id is distinct from old.company_id then
    raise exception 'A channel''s creator and workspace can''t be changed.';
  end if;
  if old.kind = 'public' and lower(old.name) = 'general' then
    if lower(coalesce(new.name, '')) <> 'general' then raise exception '#general can''t be renamed'; end if;
    if new.kind <> old.kind then raise exception '#general can''t be made private'; end if;
    if new.archived and not old.archived then raise exception '#general can''t be archived'; end if;
  end if;
  return new;
end $$;

-- From 20261231060000_remove_channel_member.sql, plus the creator
create or replace function public.remove_channel_member(p_channel uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c channels;
begin
  select * into c from channels where id = p_channel;
  -- The same answer for a missing channel and one this person can't see
  if c.id is null or can_read(c.id) is not true then raise exception 'This channel isn''t available.'; end if;
  if c.kind = 'dm' then raise exception 'People can''t be removed from direct messages.'; end if;
  -- The creator only while in the channel, and not as a guest
  if is_company_admin(c.company_id) is not true
     and (c.created_by = auth.uid() and is_member(c.id) and company_role(c.company_id) = 'member') is not true then
    raise exception 'Only the channel''s creator and the workspace''s owner and admins can remove people from it.';
  end if;
  if c.kind = 'public' and lower(c.name) = 'general' then raise exception 'Everyone is in #general, so nobody can be removed from it.'; end if;
  if p_user = auth.uid() then raise exception 'Use Leave channel to remove yourself.'; end if;
  -- As in remove_member(): the owner could otherwise be shut out of a private channel
  if exists (select 1 from company_members where company_id = c.company_id and user_id = p_user and role = 'owner') then
    raise exception 'The workspace''s owner can''t be removed from channels.';
  end if;

  -- Already gone (they left, or someone else was first) is what was asked for
  delete from channel_members where channel_id = p_channel and user_id = p_user;
end $$;
