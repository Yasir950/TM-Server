-- Two more settings for the workspace's owner, in companies.permissions (Pro, like the others there; Free has the defaults):
--   remove_from_channels: 'member' (default): whoever created a channel can remove people from it; 'admin': only the
--     workspace's owner and admins can
--   remove_owner: 'member': whoever can remove people from a public channel can remove the owner too; 'owner' (default):
--     nobody else can. Never from a private channel, which the owner couldn't get back into.

-- From 20261231020000_pro_admin.sql, plus the two settings
create or replace function public.role_can(cid uuid, p_what text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case r.role when 'owner' then true
      when 'admin' then need.role in ('admin', 'member')
      when 'member' then need.role = 'member' else false end
    from companies c, (select company_role(cid) as role) r,
      lateral (select case when effective_state(c) in ('trial', 'active', 'grace') then
        coalesce(c.permissions ->> p_what, case when p_what in ('create_channels', 'remove_from_channels') then 'member' when p_what = 'remove_owner' then 'owner' else 'admin' end)
        else case when p_what in ('create_channels', 'remove_from_channels') then 'member' else 'owner' end end as role) need
    where c.id = cid), false);
$$;

create or replace function public.guard_company_plan() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text; v text;
begin
  if auth.uid() is not null and coalesce(current_setting('app.company_rpc', true), '') <> 'on' then
    if (new.plan, new.plan_changed_at, new.upgrade_requested_at, new.plan_state, new.complimentary, new.trial_started_at,
        new.trial_ends_at, new.grace_ends_at, new.owner_id)
       is distinct from
       (old.plan, old.plan_changed_at, old.upgrade_requested_at, old.plan_state, old.complimentary, old.trial_started_at,
        old.trial_ends_at, old.grace_ends_at, old.owner_id) then
      raise exception 'the plan and the owner can''t be changed here';
    end if;
    if (new.permissions, new.require_2fa, new.require_sso) is distinct from (old.permissions, old.require_2fa, old.require_sso)
       and company_role(new.id) is distinct from 'owner' then
      raise exception 'Only the owner can change permissions and sign-in rules.';
    end if;
  end if;
  if (new.retention_days is not null and new.retention_days is distinct from old.retention_days
      or new.file_retention_days is not null and new.file_retention_days is distinct from old.file_retention_days)
     and not has_feature(new.id, 'custom_retention') then
    perform plan_limit('retention', 'Message and file retention policies are part of Pro.');
  end if;
  if (new.brand_color is not null and new.brand_color is distinct from old.brand_color
      or new.logo_url is not null and new.logo_url is distinct from old.logo_url) and not has_feature(new.id, 'branding') then
    perform plan_limit('branding', 'Your own logo and color are part of Pro.');
  end if;
  if new.permissions is distinct from old.permissions then
    if not has_feature(new.id, 'roles') then perform plan_limit('roles', 'Roles and permissions are part of Pro.'); end if;
    if jsonb_typeof(new.permissions) <> 'object' then raise exception 'invalid permissions'; end if;
    for k, v in select * from jsonb_each_text(new.permissions) loop
      if not ((k = 'create_channels' and v in ('member', 'admin', 'owner')) or (k in ('remove_members', 'change_settings') and v in ('admin', 'owner'))
              or (k = 'remove_from_channels' and v in ('member', 'admin')) or (k = 'remove_owner' and v in ('member', 'owner'))) then
        raise exception 'invalid permissions';
      end if;
    end loop;
  end if;
  if new.require_2fa and not old.require_2fa then
    if not has_feature(new.id, 'two_factor') then perform plan_limit('two_factor', 'Requiring two-step sign-in is part of Pro.'); end if;
    if auth.uid() is not null and not has_2fa_session() then raise exception 'Set up two-step sign-in for yourself first.'; end if;
  end if;
  if new.require_sso is not null and new.require_sso is distinct from old.require_sso then
    if not has_feature(new.id, 'sso') then perform plan_limit('sso', 'Requiring Google or Microsoft sign-in is part of Pro.'); end if;
    if auth.uid() is not null and not new.require_sso = any (my_sso_providers()) then
      raise exception 'Sign in with % yourself first, so you don''t lock yourself out.', case new.require_sso when 'google' then 'Google' else 'Microsoft' end;
    end if;
  end if;
  return new;
end $$;

-- From 20261231070000_channel_creator_removes.sql, plus the two settings
create or replace function public.remove_channel_member(p_channel uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c channels;
begin
  select * into c from channels where id = p_channel;
  -- The same answer for a missing channel and one this person can't see
  if c.id is null or can_read(c.id) is not true then raise exception 'This channel isn''t available.'; end if;
  if c.kind = 'dm' then raise exception 'People can''t be removed from direct messages.'; end if;
  -- The creator only while in the channel, not as a guest, and unless the owner turned it off
  if is_company_admin(c.company_id) is not true
     and (c.created_by = auth.uid() and is_member(c.id) and company_role(c.company_id) = 'member'
          and role_can(c.company_id, 'remove_from_channels')) is not true then
    raise exception 'You don''t have permission to remove people from this channel.';
  end if;
  if c.kind = 'public' and lower(c.name) = 'general' then raise exception 'Everyone is in #general, so nobody can be removed from it.'; end if;
  if p_user = auth.uid() then raise exception 'Use Leave channel to remove yourself.'; end if;
  -- The owner only from public channels, which they can rejoin, and only if they allowed it
  if (c.kind = 'public' and role_can(c.company_id, 'remove_owner')) is not true and exists (select 1 from company_members where company_id = c.company_id and user_id = p_user and role = 'owner') then
    raise exception 'The workspace''s owner can''t be removed from this channel.';
  end if;

  -- Already gone (they left, or someone else was first) is what was asked for
  delete from channel_members where channel_id = p_channel and user_id = p_user;
end $$;
