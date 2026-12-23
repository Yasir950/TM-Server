-- Several workspaces per account.
--
-- 1. The one-company-per-user rule (20261112010000_one_company_per_user) is lifted: invites, join requests,
--    verified-domain sign-up and create_company can all add a company to an account that already has one.
-- 2. Each client says which workspace it is working in with the x-workchime-company request header, so two
--    devices (or two browser tabs) can sit in different workspaces at once. current_company() honours the header
--    only when the caller is an active member of that company (or a super admin, through company_role), and falls
--    back to profiles.current_company_id, which is now just the account's last-used workspace: the default for a new
--    device, and the answer for requests that carry no header (Realtime, Storage, older app builds).
-- 3. Being added to a company by someone else (an approved join request, SCIM, a verified domain) no longer moves
--    the account's default workspace, unless it has none yet.
-- 4. company_unreads() feeds the unread badges on the other workspaces in the switcher.

-- 1 ---------------------------------------------------------------------------------------------------------------

drop trigger if exists company_members_single_company on public.company_members;
drop function if exists public.enforce_single_company();

create or replace function public.accept_invite(p_token text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inv company_invites;
begin
  select * into inv from company_invites where token = p_token for update;
  if inv.id is null or inv.revoked_at is not null or inv.expires_at < now() or (inv.max_uses is not null and inv.uses >= inv.max_uses) then
    raise exception 'This invitation is invalid or has expired';
  end if;
  if inv.email is not null and inv.email <> lower((select email from auth.users where id = auth.uid())) then
    raise exception 'This invitation was sent to a different email address';
  end if;
  if exists (select 1 from company_members where company_id = inv.company_id and user_id = auth.uid() and status = 'active') then
    raise exception 'You are already a member of %', (select name from companies where id = inv.company_id);
  end if;
  -- Deactivation is an admin's decision; only an admin can undo it (Members > Reactivate)
  if exists (select 1 from company_members where company_id = inv.company_id and user_id = auth.uid() and status = 'deactivated') then
    raise exception 'Your account in % was deactivated. Ask an admin of % to reactivate it.',
      (select name from companies where id = inv.company_id), (select name from companies where id = inv.company_id);
  end if;
  update company_invites set uses = uses + 1 where id = inv.id;
  perform set_config('app.company_rpc', 'on', true);
  perform add_company_member(inv.company_id, auth.uid(), inv.role, inv.invited_by);
  return inv.company_id;
end $$;

create or replace function public.request_join(p_company uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (select allow_join_requests from companies where id = p_company) then raise exception 'this company does not accept join requests'; end if;
  if exists (select 1 from company_members where company_id = p_company and user_id = auth.uid() and status = 'active') then
    raise exception 'You are already a member of %', (select name from companies where id = p_company);
  end if;
  insert into join_requests (company_id, user_id) values (p_company, auth.uid())
  on conflict (company_id, user_id) do update set status = 'pending', created_at = now();
end $$;

-- 2 ---------------------------------------------------------------------------------------------------------------

-- PostgREST puts the request's headers in request.headers (JSON, lower-case names). Anything that isn't a UUID of a
-- company the caller may act in is ignored, so a forged header can't reach another company.
create or replace function public.current_company() returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select h.id
     from (select nullif(current_setting('request.headers', true), '')::json->>'x-workchime-company' as v) x
     cross join lateral (
       select case when x.v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then x.v::uuid end as id
     ) h
     where h.id is not null and company_role(h.id) is not null),
    (select current_company_id from profiles where id = auth.uid())
  );
$$;

-- 3 ---------------------------------------------------------------------------------------------------------------

create or replace function public.add_company_member(cid uuid, uid uuid, p_role text, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare general uuid;
begin
  perform set_config('app.company_rpc', 'on', true);
  insert into company_members (company_id, user_id, role, invited_by) values (cid, uid, p_role, p_by)
  on conflict (company_id, user_id) do update
    set status = 'active',
        role = case when company_members.role = 'owner' then 'owner' else excluded.role end,
        invited_by = coalesce(excluded.invited_by, company_members.invited_by);
  if p_role <> 'guest' then
    select id into general from channels where company_id = cid and kind = 'public' and lower(name) = 'general';
    if general is null then
      insert into channels (name, kind, topic, created_by, company_id)
      values ('general', 'public', 'Company-wide announcements and chat', uid, cid) returning id into general;
    end if;
    insert into channel_members (channel_id, user_id) values (general, uid) on conflict do nothing;
  end if;
  -- The person's own action (create, accept an invite) opens the new workspace; someone else adding them only fills
  -- an empty default
  update profiles set current_company_id = cid
  where id = uid and (uid = auth.uid() or current_company_id is null);
  update join_requests set status = 'approved' where company_id = cid and user_id = uid;
end $$;
revoke execute on function public.add_company_member(uuid, uuid, text, uuid) from public, anon, authenticated;

-- Leaving the workspace on screen (the header) moves the default only if it pointed there
create or replace function public.leave_company() returns void
language plpgsql security definer set search_path = public as $$
declare co uuid := current_company();
begin
  if (select role from company_members where company_id = co and user_id = auth.uid()) = 'owner' then
    raise exception 'transfer ownership before leaving';
  end if;
  delete from channel_members where user_id = auth.uid() and channel_id in (select id from channels where company_id = co and kind <> 'dm');
  delete from company_members where company_id = co and user_id = auth.uid();
  update profiles set current_company_id = (select company_id from company_members where user_id = auth.uid() and status = 'active' order by joined_at limit 1)
  where id = auth.uid() and (current_company_id = co or current_company_id is null);
end $$;

-- 4 ---------------------------------------------------------------------------------------------------------------

-- Per workspace: conversations with unread messages (muted ones left out) and mentions, for every company the caller
-- is active in. Built on unread_counts(), so it counts exactly what each sidebar does.
create or replace function public.company_unreads()
returns table (company_id uuid, unread_channels bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select c.company_id,
         count(*) filter (where u.unread > 0 and not m.muted),
         coalesce(sum(u.mentions), 0)::bigint
  from unread_counts() u
  join channels c on c.id = u.channel_id
  join channel_members m on m.channel_id = u.channel_id and m.user_id = auth.uid()
  where exists (select 1 from company_members cm where cm.company_id = c.company_id and cm.user_id = auth.uid() and cm.status = 'active')
  group by c.company_id;
$$;
revoke execute on function public.company_unreads() from public, anon;
grant execute on function public.company_unreads() to authenticated;
