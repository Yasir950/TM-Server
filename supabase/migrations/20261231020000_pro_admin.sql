-- Approved pricing, phase 3: administration and the remaining Pro features. Run after 20261231010000_billing_lifecycle.sql.
--
-- * Roles: Owner and Member on Free; Owner, Admin, Member, Guest on Pro. The stored role is kept on Free, so admins are
--   admins again on return to Pro. What admins and members may do is companies.permissions, set by the owner.
-- * Two-step sign-in and Google/Microsoft sign-in can be required by a workspace. company_role() applies it, and every
--   policy and function goes through company_role(), so a session that doesn't meet the rule has no access at all.
-- * Message and file retention, branding, data export, audit events.
-- * Scheduled messages, custom emoji, file versions.

-- Roles and permissions ----------------------------------------------------------------------------------------------

alter table public.companies
  add column if not exists permissions jsonb not null default '{}',
  add column if not exists require_2fa boolean not null default false,
  add column if not exists require_sso text check (require_sso in ('google', 'azure')),
  add column if not exists file_retention_days int check (file_retention_days >= 1),
  add column if not exists brand_color text check (brand_color ~ '^#[0-9a-fA-F]{6}$');

-- Sessions of the desktop and mobile apps are made from a browser session (app/api/desktop-auth). A Google or Microsoft
-- sign-in there counts for the app too: the server notes it against the one-time token, the app claims it.
create table if not exists public.sso_handoffs (
  token_hash text primary key, user_id uuid not null references auth.users on delete cascade,
  providers text[] not null, created_at timestamptz not null default now());
create table if not exists public.sso_sessions (
  session_id uuid primary key, user_id uuid not null references auth.users on delete cascade,
  providers text[] not null, created_at timestamptz not null default now());
alter table public.sso_handoffs enable row level security;
alter table public.sso_sessions enable row level security;
revoke all on public.sso_handoffs, public.sso_sessions from public, anon, authenticated;

create or replace function public.jwt_claims() returns jsonb
language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;

-- Google/Microsoft accounts this session was signed in with
create or replace function public.my_sso_providers() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct p), '{}') from (
    select i.provider p from auth.identities i, jsonb_array_elements(
      case when jsonb_typeof(jwt_claims() -> 'amr') = 'array' then jwt_claims() -> 'amr' else '[]' end) a
    where i.user_id = auth.uid() and i.provider in ('google', 'azure')
      and jsonb_typeof(a) = 'object' and a ->> 'method' in ('oauth', 'oauth_provider/authorization_code')
      -- amr doesn't name the provider: this one has to have been used since this session began
      and greatest(i.last_sign_in_at, i.updated_at) >= to_timestamp((a ->> 'timestamp')::bigint) - interval '1 minute'
    union all
    select unnest(s.providers) from sso_sessions s
    where s.user_id = auth.uid() and s.session_id::text = jwt_claims() ->> 'session_id') x;
$$;

create or replace function public.has_2fa_session() returns boolean
language sql stable as $$ select coalesce(public.jwt_claims() ->> 'aal' = 'aal2', false) $$;

create or replace function public.sso_handoff(p_token text, p_user uuid, p_providers text[]) returns void
language sql security definer set search_path = public as $$
  delete from sso_handoffs where created_at < now() - interval '1 hour';
  insert into sso_handoffs (token_hash, user_id, providers) values (encode(sha256(p_token::bytea), 'hex'), p_user, p_providers)
  on conflict (token_hash) do nothing;
$$;

create or replace function public.claim_sign_in(p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare h sso_handoffs; sid uuid := (jwt_claims() ->> 'session_id')::uuid;
begin
  delete from sso_handoffs where token_hash = encode(sha256(p_token::bytea), 'hex') and user_id = auth.uid()
    and created_at > now() - interval '15 minutes' returning * into h;
  if h.token_hash is null or sid is null then return; end if;
  insert into sso_sessions (session_id, user_id, providers) values (sid, h.user_id, h.providers) on conflict (session_id) do nothing;
end $$;

-- The one place that says what someone is in a workspace: null without access
create or replace function public.company_role(cid uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select 'owner' from companies where id = cid and is_super_admin()),
    (select case when m.role = 'admin' and not s.pro then 'member' else m.role end
     from company_members m join companies c on c.id = m.company_id
     cross join lateral (select effective_state(c) in ('trial', 'active', 'grace') as pro) s
     where m.company_id = cid and m.user_id = auth.uid() and m.status = 'active' and (m.leaves_at is null or m.leaves_at > now())
       and (not s.pro or ((not c.require_2fa or has_2fa_session())
                          and (c.require_sso is null or c.require_sso = any (my_sso_providers())))))
  );
$$;

-- Workspaces this session can't open yet, and what is missing
create or replace function public.workspace_gates()
returns table (company_id uuid, name text, need text, provider text)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, case when c.require_sso is not null and not c.require_sso = any (my_sso_providers()) then 'sso' else '2fa' end, c.require_sso
  from companies c join company_members m on m.company_id = c.id
  where m.user_id = auth.uid() and m.status = 'active' and (m.leaves_at is null or m.leaves_at > now())
    and effective_state(c) in ('trial', 'active', 'grace') and not is_super_admin()
    and ((c.require_2fa and not has_2fa_session()) or (c.require_sso is not null and not c.require_sso = any (my_sso_providers())))
  order by c.name;
$$;

-- What each role may do. The owner can do everything and guests nothing here; permissions hold the lowest role allowed.
create or replace function public.role_can(cid uuid, p_what text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case r.role when 'owner' then true
      when 'admin' then need.role in ('admin', 'member')
      when 'member' then need.role = 'member' else false end
    from companies c, (select company_role(cid) as role) r,
      lateral (select case when effective_state(c) in ('trial', 'active', 'grace') then
        coalesce(c.permissions ->> p_what, case p_what when 'create_channels' then 'member' else 'admin' end)
        else case p_what when 'create_channels' then 'member' else 'owner' end end as role) need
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
      if not ((k = 'create_channels' and v in ('member', 'admin', 'owner')) or (k in ('remove_members', 'change_settings') and v in ('admin', 'owner'))) then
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

drop policy if exists "admins edit company" on public.companies;
create policy "admins edit company" on public.companies for update to authenticated using (public.role_can(id, 'change_settings'));

create or replace function public.create_channel(p_name text, p_kind text, p_topic text default ''::text) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid; co uuid := current_company();
begin
  if p_kind not in ('public', 'private') then raise exception 'invalid kind'; end if;
  if coalesce(company_role(co), 'guest') = 'guest' then raise exception 'guests cannot create channels'; end if;
  if not role_can(co, 'create_channels') then raise exception 'Only admins can create channels in this workspace.'; end if;
  if length(trim(coalesce(p_name, ''))) = 0 then raise exception 'channel name is required'; end if;
  insert into channels (name, kind, topic, created_by, company_id)
  values (lower(regexp_replace(trim(p_name), '\s+', '-', 'g')), p_kind, coalesce(p_topic, ''), auth.uid(), co)
  returning id into cid;
  insert into channel_members (channel_id, user_id) values (cid, auth.uid());
  return cid;
end $$;

create or replace function public.set_member_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare co uuid := current_company();
begin
  if not is_admin() then raise exception 'admins only'; end if;
  if p_role not in ('admin', 'member', 'guest') then raise exception 'invalid role'; end if;
  if (select role from company_members where company_id = co and user_id = p_user) = 'owner' then raise exception 'the owner role cannot be changed'; end if;
  if p_role <> 'member' and not has_feature(co, 'roles') then perform plan_limit('roles', 'Roles beyond Owner and Member are part of Pro.'); end if;
  perform set_config('app.company_rpc', 'on', true);
  update company_members set role = p_role where company_id = co and user_id = p_user;
end $$;

create or replace function public.delete_company() returns void
language plpgsql security definer set search_path = public as $$
declare co uuid := current_company();
begin
  if company_role(co) is distinct from 'owner' then raise exception 'only the owner can delete the company'; end if;
  delete from companies where id = co;
  update profiles p set current_company_id = (select company_id from company_members m where m.user_id = p.id and m.status = 'active' limit 1)
  where current_company_id is null;
end $$;

create or replace function public.remove_member(p_user uuid, p_company uuid default null, p_now boolean default false) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare co uuid := coalesce(p_company, current_company()); m company_members; ends timestamptz;
begin
  if coalesce(company_role(co), '') not in ('owner', 'admin') then raise exception 'admins only'; end if;
  if not role_can(co, 'remove_members') then raise exception 'Only the owner can remove members in this workspace.'; end if;
  if p_user = auth.uid() then raise exception 'use Leave company to remove yourself'; end if;
  select * into m from company_members where company_id = co and user_id = p_user for update;
  if not found then raise exception 'that person is not in this company'; end if;
  if m.role = 'owner' then raise exception 'the owner cannot be removed; transfer ownership first'; end if;
  ends := case when not p_now and m.status = 'active' then paid_until(co) end;
  if ends is null then perform take_out(co, p_user); return null; end if;
  perform set_config('app.company_rpc', 'on', true);
  update company_members set leaves_at = ends, leaves_how = 'removed' where company_id = co and user_id = p_user;
  return ends;
end $$;

create or replace function public.set_member_status(p_user uuid, p_active boolean, p_now boolean default false) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare co uuid := current_company(); m company_members; ends timestamptz;
begin
  if not is_admin() then raise exception 'admins only'; end if;
  if not role_can(co, 'remove_members') then raise exception 'Only the owner can deactivate members in this workspace.'; end if;
  if not p_active and not has_feature(co, 'provisioning') then
    perform plan_limit('provisioning', 'Deactivating members is part of Pro. On Free you can remove them.');
  end if;
  select * into m from company_members where company_id = co and user_id = p_user for update;
  if not found then raise exception 'that person is not in this company'; end if;
  if m.role = 'owner' then raise exception 'the owner cannot be deactivated'; end if;
  ends := case when not p_active and not p_now and m.status = 'active' then paid_until(co) end;
  perform set_config('app.company_rpc', 'on', true);
  update company_members set
    status = case when p_active or ends is not null then 'active' else 'deactivated' end,
    leaves_at = ends, leaves_how = case when ends is not null then 'deactivated' end
  where company_id = co and user_id = p_user;
  return ends;
end $$;

-- Roles as they count now (an admin on Free is a member)
create or replace function public.company_directory()
returns table (user_id uuid, role text, status text, designation text, department text, email text, phone text, phone_visible boolean,
               joined_at timestamptz, invited_by uuid, last_sign_in_at timestamptz, leaves_at timestamptz, leaves_how text)
language sql stable security definer set search_path = public as $$
  select m.user_id, case when m.role = 'admin' and not is_pro(m.company_id) then 'member' else m.role end, m.status, m.designation, m.department,
         case when is_admin() or m.user_id = auth.uid() or company_role(m.company_id) <> 'guest' then u.email::text end,
         case when is_admin() or m.user_id = auth.uid() or (m.phone_visible and company_role(m.company_id) <> 'guest') then m.phone else '' end,
         m.phone_visible, m.joined_at,
         case when is_admin() then m.invited_by end,
         case when is_admin() then u.last_sign_in_at end,
         case when is_admin() or m.user_id = auth.uid() then m.leaves_at end,
         case when is_admin() or m.user_id = auth.uid() then m.leaves_how end
  from company_members m join auth.users u on u.id = m.user_id
  where m.company_id = current_company() and company_role(m.company_id) is not null
    and (is_admin() or (m.status = 'active' and (m.leaves_at is null or m.leaves_at > now())));
$$;

-- Rows that are the person's own but belong to a workspace: only while they have access to it
drop policy if exists "workspace access" on public.notifications;
create policy "workspace access" on public.notifications as restrictive for select to authenticated
  using (company_id is null or public.company_role(company_id) is not null);
drop policy if exists "workspace access" on public.meetings;
create policy "workspace access" on public.meetings as restrictive for select to authenticated
  using (public.channel_company(channel_id) is null or public.company_role(public.channel_company(channel_id)) is not null);

-- Audit --------------------------------------------------------------------------------------------------------------

create or replace function public.audit_members() returns trigger
language plpgsql security definer set search_path = public as $$
declare r company_members := coalesce(new, old); act text; d jsonb := '{}';
begin
  if not exists (select 1 from companies where id = r.company_id) then return null; end if;
  if tg_op = 'INSERT' then act := 'member.joined'; d := jsonb_build_object('role', new.role);
  elsif tg_op = 'DELETE' then act := case when auth.uid() = old.user_id then 'member.left' else 'member.removed' end;
  elsif new.status is distinct from old.status then act := case new.status when 'active' then 'member.reactivated' else 'member.deactivated' end;
  elsif new.leaves_at is distinct from old.leaves_at then
    act := case when new.leaves_at is null then 'member.kept' else 'member.leaving' end; d := jsonb_build_object('until', new.leaves_at);
  elsif new.role is distinct from old.role then act := 'role.changed'; d := jsonb_build_object('from', old.role, 'to', new.role);
  else return null; end if;
  insert into audit_log (actor, action, target, details, company_id)
  values (auth.uid(), act, (select username from profiles where id = r.user_id), d || jsonb_build_object('user', r.user_id), r.company_id);
  return null;
end $$;
drop trigger if exists company_members_audit on public.company_members;
create trigger company_members_audit after insert or update or delete on public.company_members
for each row execute function public.audit_members();

create or replace function public.audit_company() returns trigger
language plpgsql security definer set search_path = public as $$
declare d jsonb;
begin
  select jsonb_object_agg(n.key, n.value) into d from jsonb_each(to_jsonb(new)) n
  where n.key in ('name', 'handle', 'plan_state', 'retention_days', 'file_retention_days', 'permissions', 'require_2fa', 'require_sso',
                  'brand_color', 'logo_url', 'members_can_invite', 'allow_join_requests', 'owner_id')
    and n.value is distinct from to_jsonb(old) -> n.key;
  if d is not null then insert into audit_log (actor, action, target, details, company_id) values (auth.uid(), 'settings.changed', new.name, d, new.id); end if;
  return null;
end $$;
drop trigger if exists companies_audit on public.companies;
create trigger companies_audit after update on public.companies for each row execute function public.audit_company();

-- Files: versions and retention ----------------------------------------------------------------------------------------

-- Every stored path of a message's attachments, older versions included
create or replace function public.attachment_paths(p_attachments jsonb, p_channel uuid) returns text[]
language sql immutable as $$
  select array_agg(x.path) from (
    select a ->> 'path' as path from jsonb_array_elements(case when jsonb_typeof(p_attachments) = 'array' then p_attachments else '[]' end) a where jsonb_typeof(a) = 'object'
    union all
    select v ->> 'path' from jsonb_array_elements(case when jsonb_typeof(p_attachments) = 'array' then p_attachments else '[]' end) a,
      jsonb_array_elements(case when jsonb_typeof(a -> 'versions') = 'array' then a -> 'versions' else '[]' end) v where jsonb_typeof(a) = 'object'
  ) x where split_part(x.path, '/', 1) = p_channel::text;
$$;

create or replace function public.delete_message_files() returns trigger
language plpgsql security definer set search_path = public as $$
declare paths text[];
begin
  if tg_op = 'UPDATE' and (old.deleted_at is not null or new.deleted_at is null) then return null; end if;
  paths := attachment_paths(old.attachments, old.channel_id);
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

-- A new version of a file in one's own message: the client uploads it to the same channel, then calls this
create or replace function public.add_file_version(p_message uuid, p_path text, p_file jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare m messages; o storage.objects; i int; cur jsonb;
begin
  select * into m from messages where id = p_message and deleted_at is null for update;
  if m.id is null or m.user_id is distinct from auth.uid() or not is_member(m.channel_id) then raise exception 'Only the person who shared a file can add a version.'; end if;
  if not has_feature(channel_company(m.channel_id), 'file_versions') then perform plan_limit('file_versions', 'File versions are part of Pro.'); end if;
  select * into o from storage.objects where bucket_id = 'attachments' and name = p_file ->> 'path';
  if o.id is null or o.owner_id is distinct from auth.uid()::text or split_part(o.name, '/', 1) <> m.channel_id::text
     or exists (select 1 from messages x where x.channel_id = m.channel_id and o.name = any (attachment_paths(x.attachments, x.channel_id))) then
    raise exception 'That file isn''t available.';
  end if;
  select n - 1, a into i, cur from jsonb_array_elements(m.attachments) with ordinality t(a, n) where a ->> 'path' = p_path;
  if i is null then raise exception 'That file isn''t available.'; end if;
  update messages set attachments = jsonb_set(attachments, array[i::text], jsonb_build_object(
      'path', o.name, 'name', left(coalesce(p_file ->> 'name', cur ->> 'name'), 255), 'type', left(coalesce(p_file ->> 'type', ''), 200),
      'size', coalesce((o.metadata ->> 'size')::bigint, 0), 'at', now(),
      'versions', jsonb_build_array(cur - 'versions' || jsonb_build_object('at', coalesce(cur ->> 'at', m.created_at::text))) || coalesce(cur -> 'versions', '[]')))
  where id = m.id;
end $$;

create or replace function public.apply_retention() returns bigint
language plpgsql security definer set search_path = public as $$
declare n bigint := 0; k bigint; co record; f record;
begin
  if auth.uid() is not null and not role_can(current_company(), 'change_settings') then raise exception 'admins only'; end if;
  for co in
    select c.id, c.retention_days as days, c.file_retention_days as file_days from companies c
    where (c.retention_days is not null or c.file_retention_days is not null) and has_feature(c.id, 'custom_retention')
      and (auth.uid() is null or c.id = current_company())
  loop
    if co.days is not null then
      delete from messages m using channels ch
      where ch.id = m.channel_id and ch.company_id = co.id
        and m.created_at < now() - make_interval(days => co.days) and m.pinned_at is null;
      get diagnostics k = row_count;
      n := n + k;
    end if;
    -- The message stays and says which files it had
    if co.file_days is not null then
      for f in
        select x.id, x.channel_id, x.attachments from messages x join channels ch on ch.id = x.channel_id
        where ch.company_id = co.id and x.created_at < now() - make_interval(days => co.file_days) and x.pinned_at is null
          and x.attachments <> '[]' and attachment_paths(x.attachments, x.channel_id) is not null
      loop
        perform set_config('storage.allow_delete_query', 'true', true);
        delete from storage.objects where bucket_id = 'attachments' and name = any (attachment_paths(f.attachments, f.channel_id));
        update messages set attachments = (select jsonb_agg(jsonb_build_object('name', a -> 'name', 'type', a -> 'type', 'size', a -> 'size', 'expired', true)) from jsonb_array_elements(f.attachments) a)
        where id = f.id;
        n := n + 1;
      end loop;
    end if;
  end loop;
  return n;
end $$;

-- For search by kind of file: a computed column of messages, "|type name|type name|" in lowercase
create or replace function public.file_names(m public.messages) returns text
language sql immutable as $$
  select '|' || coalesce(string_agg(lower(coalesce(a ->> 'type', '') || ' ' || coalesce(a ->> 'name', '')) || '|', '|'), '')
  from jsonb_array_elements(case when jsonb_typeof(m.attachments) = 'array' then m.attachments else '[]' end) a where jsonb_typeof(a) = 'object';
$$;

-- Data export ----------------------------------------------------------------------------------------------------------

-- Pro: owner and admins. After a downgrade: the owner. Channels, plus the direct messages the person is in.
create or replace function public.can_export(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(case when has_feature(cid, 'data_export') then company_role(cid) in ('owner', 'admin')
    else company_role(cid) = 'owner' and workspace_state(cid) = 'downgraded' end, false);
$$;
create or replace function public.can_export_channel(p_channel uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select can_export(company_id) and (kind <> 'dm' or is_member(id)) from channels where id = p_channel), false);
$$;

create or replace function public.export_start() returns jsonb
language plpgsql security definer set search_path = public as $$
declare co companies;
begin
  select * into co from companies where id = current_company();
  if not can_export(co.id) then
    if company_role(co.id) = 'owner' then perform plan_limit('data_export', 'Data export is part of Pro.'); end if;
    raise exception 'admins only';
  end if;
  insert into audit_log (actor, action, target, company_id) values (auth.uid(), 'data.exported', co.name, co.id);
  return jsonb_build_object('company', to_jsonb(co) - 'permissions', 'exported_at', now(),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('id', m.user_id, 'username', p.username, 'name', p.full_name, 'email', u.email,
        'role', m.role, 'status', m.status, 'designation', m.designation, 'department', m.department, 'joined_at', m.joined_at)), '[]')
      from company_members m join profiles p on p.id = m.user_id join auth.users u on u.id = m.user_id where m.company_id = co.id),
    'channels', (select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('members', (select coalesce(jsonb_agg(user_id), '[]') from channel_members where channel_id = c.id))), '[]')
      from channels c where c.company_id = co.id and (c.kind <> 'dm' or is_member(c.id))));
end $$;

-- Messages in pages, oldest first: pass the last row's created_at and id to go on. Only after export_start(), so it is logged.
create or replace function public.export_messages(p_after timestamptz default null, p_after_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare co uuid := current_company();
begin
  if not can_export(co) or not exists (select 1 from audit_log where company_id = co and actor = auth.uid() and action = 'data.exported' and created_at > now() - interval '6 hours') then
    raise exception 'start the export first';
  end if;
  return coalesce((select jsonb_agg(x.j) from (
    select to_jsonb(m) - 'fts' || jsonb_build_object('reactions',
      (select coalesce(jsonb_agg(jsonb_build_object('user_id', r.user_id, 'emoji', r.emoji)), '[]') from reactions r where r.message_id = m.id)) as j
    from messages m join channels c on c.id = m.channel_id
    where c.company_id = co and (c.kind <> 'dm' or is_member(c.id)) and m.deleted_at is null
      and (p_after is null or (m.created_at, m.id) > (p_after, p_after_id))
    order by m.created_at, m.id limit 1000) x), '[]');
end $$;

drop policy if exists "exporters download" on storage.objects;
create policy "exporters download" on storage.objects for select to authenticated using (
  bucket_id = 'attachments' and public.can_export_channel(((storage.foldername(name))[1])::uuid));

-- Reports and support --------------------------------------------------------------------------------------------------

drop function public.list_reports(uuid);
create function public.list_reports(p_company uuid default null)
returns table (id uuid, company_name text, reported_id uuid, reported_name text, reporter_name text, message_id uuid, message_body text,
               message_files int, message_deleted boolean, reason text, details text, created_at timestamptz, resolved_at timestamptz, priority boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (case when p_company is null then is_super_admin() else is_company_admin(p_company) end) then raise exception 'admins only'; end if;
  return query
    select r.id, c.name, r.reported_id, coalesce(nullif(t.full_name, ''), t.username), coalesce(nullif(f.full_name, ''), f.username),
           r.message_id, r.message_body, r.message_files, m.id is null or m.deleted_at is not null, r.reason, r.details, r.created_at, r.resolved_at,
           is_pro(c.id)
    from content_reports r
    join companies c on c.id = r.company_id
    join profiles t on t.id = r.reported_id
    left join profiles f on f.id = r.reporter_id
    left join messages m on m.id = r.message_id
    where (p_company is null or r.company_id = p_company) and (r.reported_id <> auth.uid() or is_super_admin())
    order by r.resolved_at is not null, is_pro(c.id) desc, r.created_at desc
    limit 200;
end $$;
revoke execute on function public.list_reports(uuid) from public, anon;
grant execute on function public.list_reports(uuid) to authenticated;

alter table public.contact_requests add column if not exists priority boolean not null default false;
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.contact_requests'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%kind%' loop
    execute format('alter table public.contact_requests drop constraint %I', c);
  end loop;
end $$;
alter table public.contact_requests add constraint contact_requests_kind_check check (kind in ('sales', 'upgrade', 'general', 'support'));

-- From inside the app; Pro workspaces go first
create or replace function public.request_support(p_message text) returns json
language plpgsql security definer set search_path = public as $$
declare co companies; em text; nm text; pro boolean;
begin
  select * into co from companies where id = current_company();
  if company_role(co.id) is null then raise exception 'open a workspace first'; end if;
  if length(trim(coalesce(p_message, ''))) = 0 then raise exception 'Please write a message.'; end if;
  select u.email, coalesce(nullif(p.full_name, ''), p.username) into em, nm from auth.users u join profiles p on p.id = u.id where u.id = auth.uid();
  pro := is_pro(co.id);
  insert into contact_requests (kind, name, email, company, message, company_id, priority)
  values ('support', nm, em, co.name, left(trim(p_message), 5000), co.id, pro);
  return json_build_object('name', nm, 'email', em, 'company', co.name, 'handle', co.handle, 'priority', pro);
end $$;

-- A form sent directly can't claim priority
drop policy if exists "anyone submits" on public.contact_requests;
create policy "anyone submits" on public.contact_requests for insert to anon, authenticated with check (
  user_id is not distinct from auth.uid() and handled_at is null and not priority and (company_id is null or public.is_company_admin(company_id)));

-- Custom emoji ---------------------------------------------------------------------------------------------------------

create table if not exists public.custom_emoji (
  company_id uuid not null references public.companies on delete cascade default public.current_company(),
  name text not null check (name ~ '^[a-z0-9_+-]{2,32}$'),
  url text not null check (length(url) < 1000 and url ~ '^https?://'),
  created_by uuid references public.profiles on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (company_id, name));
alter table public.custom_emoji enable row level security;
grant select, insert, delete on public.custom_emoji to authenticated;
create policy "members see emoji" on public.custom_emoji for select to authenticated using (public.company_role(company_id) is not null);
create policy "members add emoji" on public.custom_emoji for insert to authenticated
  with check (created_by = auth.uid() and public.company_role(company_id) in ('owner', 'admin', 'member'));
create policy "author or admins remove emoji" on public.custom_emoji for delete to authenticated
  using (public.is_company_admin(company_id) or (created_by = auth.uid() and public.company_role(company_id) is not null));

create or replace function public.enforce_emoji_plan() returns trigger
language plpgsql security definer set search_path = public as $$
declare co uuid;
begin
  if tg_table_name = 'custom_emoji' then
    if not has_feature(new.company_id, 'custom_emoji') then perform plan_limit('custom_emoji', 'Custom emoji are part of Pro.'); end if;
    return new;
  end if;
  if new.emoji !~ '^:.+:$' then return new; end if;
  co := channel_company(new.channel_id);
  if not has_feature(co, 'custom_emoji') then perform plan_limit('custom_emoji', 'Custom reactions are part of Pro.'); end if;
  if not exists (select 1 from custom_emoji where company_id = co and name = trim(both ':' from new.emoji)) then raise exception 'That emoji was removed.'; end if;
  return new;
end $$;
create trigger custom_emoji_plan before insert on public.custom_emoji for each row execute function public.enforce_emoji_plan();
create trigger reactions_plan before insert on public.reactions for each row execute function public.enforce_emoji_plan();

-- Scheduled messages -----------------------------------------------------------------------------------------------------

create table if not exists public.scheduled_messages (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.channels on delete cascade,
  user_id uuid not null references public.profiles on delete cascade default auth.uid(),
  body text not null check (length(trim(body)) > 0 and length(body) <= 40000),
  mentions uuid[] not null default '{}',
  send_at timestamptz not null,
  error text,                             -- why it wasn't sent; saving a new time tries again
  created_at timestamptz not null default now());
create index if not exists scheduled_messages_due on public.scheduled_messages (send_at) where error is null;
alter table public.scheduled_messages enable row level security;
grant select, insert, update, delete on public.scheduled_messages to authenticated;
create policy "own scheduled" on public.scheduled_messages for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_member(channel_id));

create or replace function public.enforce_scheduled_plan() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if not has_feature(coalesce(channel_company(new.channel_id), current_company()), 'scheduled_messages') then
    perform plan_limit('scheduled_messages', 'Scheduled messages are part of Pro.');
  end if;
  if new.send_at < now() + interval '30 seconds' then raise exception 'Pick a time in the future.'; end if;
  if new.send_at > now() + interval '1 year' then raise exception 'Pick a time within a year.'; end if;
  new.error := null;
  return new;
end $$;
create trigger scheduled_messages_plan before insert or update on public.scheduled_messages
for each row execute function public.enforce_scheduled_plan();

-- Every minute. Checks again what sending by hand would: still a member, channel open, plan still has it.
create or replace function public.send_scheduled() returns int
language plpgsql security definer set search_path = public as $$
declare s record; why text; n int := 0;
begin
  for s in
    select x.*, c.company_id, c.archived, c.kind from scheduled_messages x join channels c on c.id = x.channel_id
    where x.send_at <= now() and x.error is null order by x.send_at limit 500 for update of x skip locked
  loop
    why := case
      when s.archived then 'The channel is archived.'
      when s.company_id is not null and not is_pro(s.company_id) then 'Scheduled messages are part of Pro.'
      when not exists (select 1 from channel_members where channel_id = s.channel_id and user_id = s.user_id)
        or (s.company_id is not null and not exists (select 1 from company_members m where m.company_id = s.company_id and m.user_id = s.user_id
              and m.status = 'active' and (m.leaves_at is null or m.leaves_at > now()))) then 'You are no longer in this conversation.' end;
    begin
      if why is null then
        insert into messages (channel_id, user_id, body, mentions) values (s.channel_id, s.user_id, s.body, s.mentions);
        delete from scheduled_messages where id = s.id;
        n := n + 1;
      end if;
    exception when others then why := sqlerrm;
    end;
    if why is not null then update scheduled_messages set error = left(why, 300) where id = s.id; end if;
  end loop;
  return n;
end $$;

-- Grants -----------------------------------------------------------------------------------------------------------------

revoke execute on function public.sso_handoff(text, uuid, text[]), public.send_scheduled(), public.can_export(uuid), public.audit_members(),
  public.audit_company(), public.enforce_emoji_plan(), public.attachment_paths(jsonb, uuid) from public, anon, authenticated;
grant execute on function public.sso_handoff(text, uuid, text[]) to service_role;
revoke execute on function public.my_sso_providers(), public.claim_sign_in(text), public.workspace_gates(), public.role_can(uuid, text),
  public.add_file_version(uuid, text, jsonb), public.export_start(), public.export_messages(timestamptz, uuid), public.request_support(text),
  public.can_export_channel(uuid) from public, anon;
grant execute on function public.my_sso_providers(), public.claim_sign_in(text), public.workspace_gates(), public.role_can(uuid, text),
  public.add_file_version(uuid, text, jsonb), public.export_start(), public.export_messages(timestamptz, uuid), public.request_support(text),
  public.can_export_channel(uuid) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.custom_emoji; exception when duplicate_object then null; end;
  end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('tm-scheduled', '* * * * *', 'select public.send_scheduled()');
  end if;
end $$;
