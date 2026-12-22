-- Security fixes from the December 2026 audit.
--
-- 1. Invites can't reactivate a deactivated member (they came back with their old role, admin included).
-- 2. Incoming webhooks are super-admin only. 20261112020000 says so, but the hosted database still had the
--    member policies, so every policy on the table is dropped and the intended ones are created again.
-- 3. Workflows: only their creator or a company admin can change or delete one, and nobody can move one to another
--    channel or make it post as someone else (created_by and channel_id are fixed once created).
-- 4. Messages: an author's UPDATE can change the text (and clear it on delete), nothing else. Setting bot_name
--    made a member's message show as an app with any name. Clients can only attach "call" blocks of their own.
-- 5. Realtime: call signalling, typing, presence and rings move to private topics scoped to a conversation or a
--    company (huddle:<channel>, typing:<channel>, online:<company>, huddles:<company>), authorized here.
--
-- current_user is 'authenticated' (or 'anon') for requests from the apps. Security definer functions such as
-- toggle_pin(), bump_reply_count() and post_webhook() run as their owner, so the guards below leave them alone.

-- 1. Invites ------------------------------------------------------------------------------------------------

create or replace function public.accept_invite(p_token text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inv company_invites; mine text;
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
  select c.name into mine from company_members m join companies c on c.id = m.company_id
  where m.user_id = auth.uid() and m.status = 'active' limit 1;
  if mine is not null then
    raise exception 'You already belong to %. Leave it (owners: transfer ownership first) before joining another company.', mine;
  end if;
  update company_invites set uses = uses + 1 where id = inv.id;
  perform set_config('app.company_rpc', 'on', true);
  perform add_company_member(inv.company_id, auth.uid(), inv.role, inv.invited_by);
  return inv.company_id;
end $$;

-- Rejoining by any other way (an approved join request) gets the role it was granted now, not the one held before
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
  update profiles set current_company_id = cid where id = uid;
  update join_requests set status = 'approved' where company_id = cid and user_id = uid;
end $$;
revoke execute on function public.add_company_member(uuid, uuid, text, uuid) from public, anon, authenticated;

-- 2. Incoming webhooks ---------------------------------------------------------------------------------------

do $$
declare p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'channel_webhooks' loop
    execute format('drop policy %I on public.channel_webhooks', p.policyname);
  end loop;
end $$;

alter table public.channel_webhooks enable row level security;
create policy "super admins see webhooks" on public.channel_webhooks for select to authenticated
  using (is_super_admin() and is_member(channel_id));
create policy "super admins add webhooks" on public.channel_webhooks for insert to authenticated
  with check (created_by = auth.uid() and is_super_admin() and is_member(channel_id));
create policy "super admins remove webhooks" on public.channel_webhooks for delete to authenticated
  using (is_super_admin() and is_member(channel_id));
-- No update policy: a webhook's token, channel and name are fixed once created
revoke update on public.channel_webhooks from anon, authenticated;
revoke all on public.channel_webhooks from anon;

-- 3. Workflows -----------------------------------------------------------------------------------------------

create or replace function public.channel_company(p_channel uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select company_id from channels where id = p_channel;
$$;

drop policy if exists "members edit workflows" on public.workflows;
drop policy if exists "members remove workflows" on public.workflows;
drop policy if exists "creator or admin edits workflows" on public.workflows;
drop policy if exists "creator or admin removes workflows" on public.workflows;
create policy "creator or admin edits workflows" on public.workflows for update to authenticated
  using ((created_by = auth.uid() and is_member(channel_id)) or is_company_admin(channel_company(channel_id)))
  with check ((created_by = auth.uid() and is_member(channel_id)) or is_company_admin(channel_company(channel_id)));
create policy "creator or admin removes workflows" on public.workflows for delete to authenticated
  using ((created_by = auth.uid() and is_member(channel_id)) or is_company_admin(channel_company(channel_id)));

create or replace function public.guard_workflow() returns trigger
language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon')
     and (new.created_by is distinct from old.created_by or new.channel_id is distinct from old.channel_id) then
    raise exception 'A workflow''s channel and author can''t be changed. Create a new workflow instead.';
  end if;
  return new;
end $$;
drop trigger if exists workflows_guard on public.workflows;
create trigger workflows_guard before update on public.workflows for each row execute function public.guard_workflow();

-- 4. Messages ------------------------------------------------------------------------------------------------

create or replace function public.guard_message_update() returns trigger
language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.channel_id is distinct from old.channel_id or new.user_id is distinct from old.user_id
     or new.parent_id is distinct from old.parent_id or new.bot_name is distinct from old.bot_name
     or new.blocks is distinct from old.blocks or new.created_at is distinct from old.created_at
     or new.reply_count is distinct from old.reply_count or new.last_reply_at is distinct from old.last_reply_at
     or new.pinned_at is distinct from old.pinned_at or new.pinned_by is distinct from old.pinned_by
     or new.also_in_channel is distinct from old.also_in_channel then
    raise exception 'Only a message''s text can be edited';
  end if;
  -- Attachments only go away, when the message is deleted
  if new.attachments is distinct from old.attachments and not (new.deleted_at is not null and new.attachments = '[]'::jsonb) then
    raise exception 'Attachments can''t be changed after sending';
  end if;
  -- An app's message (webhook, workflow, reminder) can be deleted by its owner, not rewritten
  if old.bot_name is not null and new.deleted_at is null and new.body is distinct from old.body then
    raise exception 'Messages posted by apps can''t be edited';
  end if;
  return new;
end $$;
drop trigger if exists messages_guard_update on public.messages;
create trigger messages_guard_update before update on public.messages for each row execute function public.guard_message_update();

-- Clients post only the call summary block (components/chat/Huddle.tsx); Block Kit comes from webhooks
create or replace function public.guard_message_insert() returns trigger
language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.blocks is not null and (
       jsonb_typeof(new.blocks) <> 'array' or jsonb_array_length(new.blocks) > 1
       or exists (select 1 from jsonb_array_elements(new.blocks) b
                  where jsonb_typeof(b) <> 'object' or b->>'type' is distinct from 'call'
                     or jsonb_typeof(b->'duration') is distinct from 'number'
                     or (b ? 'people' and jsonb_typeof(b->'people') <> 'array'))) then
    raise exception 'invalid_blocks';
  end if;
  if new.reply_count <> 0 or new.last_reply_at is not null or new.pinned_at is not null or new.pinned_by is not null then
    raise exception 'invalid message';
  end if;
  return new;
end $$;
drop trigger if exists messages_guard_insert on public.messages;
create trigger messages_guard_insert before insert on public.messages for each row execute function public.guard_message_insert();

-- Messages that already pretend to come from an app (a member set bot_name on their own message): bot_name only
-- ever comes from post_webhook, run_workflows, reminders and meetings, none of which records an edit
-- (edited_at is only set by the app's edit action), so an edited message with bot_name was changed by hand.
-- Left untouched here on purpose; review with:
--   select id, channel_id, user_id, bot_name, created_at from messages where bot_name is not null and edited_at is not null;

-- 5. Realtime authorization ----------------------------------------------------------------------------------

-- Which private Realtime topics the caller may join, receive on and send to
create or replace function public.can_use_topic(p_topic text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare kind text := split_part(p_topic, ':', 1); id uuid;
begin
  begin
    id := nullif(split_part(p_topic, ':', 2), '')::uuid;
  exception when invalid_text_representation then
    return false;
  end;
  if id is null or p_topic <> kind || ':' || id::text then return false; end if;
  return case kind
    -- A call's signalling room and a conversation's typing indicator: whoever can read the conversation
    when 'huddle' then can_read(id)
    when 'typing' then can_read(id)
    -- Who is online and who is in which call, and rings: members of that company
    when 'online' then company_role(id) is not null
    when 'huddles' then company_role(id) is not null
    else false
  end;
end $$;
revoke execute on function public.can_use_topic(text) from public, anon;
grant execute on function public.can_use_topic(text) to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is null then
    raise notice 'realtime.messages not found; Realtime authorization policies skipped';
    return;
  end if;
  execute 'drop policy if exists "workchime topics receive" on realtime.messages';
  execute 'drop policy if exists "workchime topics send" on realtime.messages';
  execute $p$create policy "workchime topics receive" on realtime.messages for select to authenticated
    using (extension in ('broadcast', 'presence') and public.can_use_topic(realtime.topic()))$p$;
  execute $p$create policy "workchime topics send" on realtime.messages for insert to authenticated
    with check (extension in ('broadcast', 'presence') and public.can_use_topic(realtime.topic()))$p$;
end $$;
