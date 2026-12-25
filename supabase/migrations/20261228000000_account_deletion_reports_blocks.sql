-- What app stores ask of an app where people post: delete your own account, report content, block people.
--   delete_my_account(): the signed-in person's account and what they posted. Called by /api/account/delete, which
--     first removes the files listed by my_account_files() through the Storage API.
--   report_content() / list_reports() / resolve_report(): reports go to the company's admins, and super admins see all.
--   user_blocks: hides the blocked person's messages, stops their notifications and calls, and closes the 1:1 DM.

-- 1. Blocks ----------------------------------------------------------------------------------------------------

create table public.user_blocks (
  blocker_id uuid not null default auth.uid() references public.profiles on delete cascade,
  blocked_id uuid not null references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index user_blocks_blocked_idx on public.user_blocks (blocked_id);
alter table public.user_blocks enable row level security;
-- Only the blocker ever sees a block
create policy "own blocks" on public.user_blocks for select to authenticated using (blocker_id = auth.uid());
create policy "block" on public.user_blocks for insert to authenticated with check (blocker_id = auth.uid() and shares_company(blocked_id));
create policy "unblock" on public.user_blocks for delete to authenticated using (blocker_id = auth.uid());

-- A 1:1 DM is closed both ways while either person blocks the other. Channels and group DMs stay open (it's a shared
-- workspace); there the blocked person's messages are hidden from the blocker.
create or replace function public.guard_blocked_dm() returns trigger
language plpgsql security definer set search_path = public as $$
declare other uuid;
begin
  if auth.uid() is null or new.user_id <> auth.uid() or new.bot_name is not null then return new; end if;
  if not exists (select 1 from channels where id = new.channel_id and kind = 'dm')
     or (select count(*) from channel_members where channel_id = new.channel_id) <> 2 then return new; end if;
  select user_id into other from channel_members where channel_id = new.channel_id and user_id <> new.user_id;
  if exists (select 1 from user_blocks where blocker_id = new.user_id and blocked_id = other) then
    raise exception 'You blocked this person. Unblock them to send a message.';
  end if;
  if exists (select 1 from user_blocks where blocker_id = other and blocked_id = new.user_id) then
    raise exception 'You can''t send messages to this person.';
  end if;
  return new;
end $$;
revoke execute on function public.guard_blocked_dm() from public, anon, authenticated;
create trigger messages_guard_blocked_dm before insert on public.messages
  for each row execute function public.guard_blocked_dm();

-- As in 20261225020000_own_meeting_posts_read.sql, without messages from people the reader blocked
create or replace function public.unread_counts()
returns table (channel_id uuid, unread bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select m.channel_id,
         count(msg.id),
         count(msg.id) filter (where auth.uid() = any (msg.mentions) or c.kind = 'dm' or msg.body ~ '(^|\s)@(channel|here)\M')
  from channel_members m
  join channels c on c.id = m.channel_id
  left join messages msg on msg.channel_id = m.channel_id
    and (msg.parent_id is null or msg.also_in_channel) and msg.deleted_at is null
    and msg.created_at > m.last_read_at
    and (msg.user_id <> auth.uid() or (msg.bot_name is not null and msg.bot_name <> 'Meetings'))
    and not (msg.bot_name is null and exists (select 1 from user_blocks b where b.blocker_id = auth.uid() and b.blocked_id = msg.user_id))
  where m.user_id = auth.uid()
  group by m.channel_id;
$$;

-- As in 20261102030000_thread_unreads.sql, without replies from people the reader blocked
create or replace function public.thread_unreads()
returns table (message_id uuid, channel_id uuid, unread bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select p.id, p.channel_id,
         count(r.id),
         count(r.id) filter (where auth.uid() = any (r.mentions))
  from messages p
  join channel_members cm on cm.channel_id = p.channel_id and cm.user_id = auth.uid()
  left join thread_reads tr on tr.message_id = p.id and tr.user_id = auth.uid()
  join messages r on r.parent_id = p.id and r.deleted_at is null
    and (r.user_id <> auth.uid() or r.bot_name is not null)
    and not (r.bot_name is null and exists (select 1 from user_blocks b where b.blocker_id = auth.uid() and b.blocked_id = r.user_id))
    and r.created_at > coalesce(
      tr.last_read_at,
      (select max(created_at) from messages o where (o.id = p.id or o.parent_id = p.id) and o.user_id = auth.uid()),
      '-infinity'
    )
  where p.reply_count > 0 and p.parent_id is null and follows_thread(p.id)
  group by p.id, p.channel_id;
$$;

-- As in 20261226000000_meetings_bot_self_push_and_preview.sql, without people who blocked the sender
create or replace function public.push_message() returns trigger
language plpgsql security definer set search_path = public as $$
declare ch channels; sender text; title text; recips uuid[]; url text; self_ok boolean;
begin
  if new.deleted_at is not null then return null; end if;
  select * into ch from channels where id = new.channel_id;
  sender := coalesce(new.bot_name, push_name(new.user_id), 'Someone');
  self_ok := new.bot_name is not null and new.bot_name <> 'Meetings';

  if new.parent_id is null or new.also_in_channel then
    select array_agg(cm.user_id) into recips
    from channel_members cm join profiles p on p.id = cm.user_id
    where cm.channel_id = new.channel_id
      and (cm.user_id <> new.user_id or self_ok)
      and not (new.bot_name is null and exists (select 1 from user_blocks b where b.blocker_id = cm.user_id and b.blocked_id = new.user_id))
      and not cm.muted
      and (p.dnd_until is null or p.dnd_until <= now())
      and case coalesce(nullif(cm.notify, 'default'), case when ch.kind = 'dm' then 'all' else 'mentions' end)
            when 'all' then true
            when 'mentions' then ch.kind = 'dm' or cm.user_id = any (new.mentions) or new.body ~ '(^|\s)@(channel|here)\M'
            else false
          end;
    title := case when ch.kind = 'dm' then sender else sender || ' in #' || ch.name end;
    url := '/?c=' || new.channel_id || '&m=' || new.id;
  else
    -- Followers: the thread's author, anyone who replied, and anyone mentioned in it
    select array_agg(cm.user_id) into recips
    from channel_members cm join profiles p on p.id = cm.user_id
    where cm.channel_id = new.channel_id
      and (cm.user_id <> new.user_id or self_ok)
      and not (new.bot_name is null and exists (select 1 from user_blocks b where b.blocker_id = cm.user_id and b.blocked_id = new.user_id))
      and not cm.muted and cm.notify <> 'nothing'
      and (p.dnd_until is null or p.dnd_until <= now())
      and exists (select 1 from messages o
                  where (o.id = new.parent_id or o.parent_id = new.parent_id)
                    and (o.user_id = cm.user_id or cm.user_id = any (o.mentions)));
    title := sender || ' replied in a thread' || case when ch.kind = 'dm' then '' else ' in #' || ch.name end;
    url := '/?c=' || new.channel_id || '&m=' || new.parent_id || '&t=' || new.parent_id;
  end if;

  perform push_to(recips, jsonb_build_object(
    'kind', 'message',
    'title', title,
    'body', left(new.body, 400),
    'attachments', jsonb_array_length(coalesce(new.attachments, '[]'::jsonb)),
    'tag', new.id,
    'icon', case when new.bot_name is null then (select avatar_url from profiles where id = new.user_id) end,
    'url', url
  ));
  return null;
end $$;

-- As in 20261103000000_push_notifications.sql, without people who blocked the caller
create or replace function public.push_ring(p_channel uuid, p_to uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare ch channels; caller text; title text; recips uuid[];
begin
  select * into ch from channels where id = p_channel;
  if ch.id is null or not is_member(p_channel) then raise exception 'not a member'; end if;
  caller := coalesce(push_name(auth.uid()), 'Someone');
  title := case when ch.kind = 'dm'
    then (select string_agg(push_name(user_id), ', ') from channel_members where channel_id = p_channel)
    else '#' || ch.name end;
  select array_agg(m.user_id) into recips
  from company_members m join profiles p on p.id = m.user_id
  where m.company_id = ch.company_id and m.status = 'active'
    and m.user_id = any (p_to) and m.user_id <> auth.uid()
    and not exists (select 1 from user_blocks b where b.blocker_id = m.user_id and b.blocked_id = auth.uid())
    and (p.dnd_until is null or p.dnd_until <= now());
  perform push_to(recips, jsonb_build_object(
    'kind', 'call',
    'title', caller || ' is calling you',
    'body', case when ch.kind = 'dm' then 'Click to answer' else 'in ' || title || ' · click to answer' end,
    'tag', 'huddle:' || p_channel,
    'icon', (select avatar_url from profiles where id = auth.uid()),
    'caller', caller,
    -- public/sw.js opens /?ring=<channel>&from=<caller>&where=<title> to show the incoming-call dialog
    'channel', p_channel,
    'from', auth.uid(),
    'where', title,
    -- Rings last 30 seconds; a push delivered later shows as a missed call
    'expires', (extract(epoch from now()) * 1000)::bigint + 30000
  ));
end $$;

-- 2. Reports ---------------------------------------------------------------------------------------------------

create table public.content_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies on delete cascade,
  -- The person who posted the message, or the person reported from their profile
  reported_id uuid not null references public.profiles on delete cascade,
  message_id uuid references public.messages on delete set null,
  -- What the message said when it was reported: it may be edited or deleted before anyone looks
  message_body text,
  message_files int not null default 0,
  reporter_id uuid references public.profiles on delete set null,
  reason text not null check (reason in ('spam', 'harassment', 'hate', 'sexual', 'violence', 'other')),
  details text not null default '' check (length(details) <= 2000),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles on delete set null
);
create index content_reports_company_idx on public.content_reports (company_id, created_at desc);
create index content_reports_reporter_idx on public.content_reports (reporter_id, created_at);
-- No policies: read and written only through the functions below
alter table public.content_reports enable row level security;

create or replace function public.report_content(p_reason text, p_message uuid default null, p_user uuid default null, p_details text default '')
returns void language plpgsql security definer set search_path = public as $$
declare m messages; co uuid; target uuid;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if (select count(*) from content_reports where reporter_id = auth.uid() and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'You''ve sent a lot of reports. Try again in an hour.';
  end if;
  if p_message is not null then
    select * into m from messages where id = p_message and deleted_at is null;
    if m.id is null or not can_read(m.channel_id) then raise exception 'That message is no longer available.'; end if;
    co := channel_company(m.channel_id);
    target := m.user_id;
  else
    co := current_company();
    target := p_user;
    if company_role(co) is null or not exists (select 1 from company_members where company_id = co and user_id = target) then
      raise exception 'That person is not in this company.';
    end if;
  end if;
  if target = auth.uid() then raise exception 'You can''t report yourself.'; end if;
  insert into content_reports (company_id, reported_id, message_id, message_body, message_files, reporter_id, reason, details)
  values (co, target, m.id, m.body, case when m.id is null then 0 else jsonb_array_length(coalesce(m.attachments, '[]'::jsonb)) end,
          auth.uid(), p_reason, left(trim(coalesce(p_details, '')), 2000));
end $$;

-- p_company null: every company, for super admins. An admin doesn't see reports about themselves.
create or replace function public.list_reports(p_company uuid default null)
returns table (id uuid, company_name text, reported_id uuid, reported_name text, reporter_name text, message_id uuid, message_body text,
               message_files int, message_deleted boolean, reason text, details text, created_at timestamptz, resolved_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (case when p_company is null then is_super_admin() else is_company_admin(p_company) end) then raise exception 'admins only'; end if;
  return query
    select r.id, c.name, r.reported_id, coalesce(nullif(t.full_name, ''), t.username), coalesce(nullif(f.full_name, ''), f.username),
           r.message_id, r.message_body, r.message_files, m.id is null or m.deleted_at is not null, r.reason, r.details, r.created_at, r.resolved_at
    from content_reports r
    join companies c on c.id = r.company_id
    join profiles t on t.id = r.reported_id
    left join profiles f on f.id = r.reporter_id
    left join messages m on m.id = r.message_id
    where (p_company is null or r.company_id = p_company) and (r.reported_id <> auth.uid() or is_super_admin())
    order by r.resolved_at is not null, r.created_at desc
    limit 200;
end $$;

-- p_remove also deletes the reported message (its files go with it: messages_delete_files)
create or replace function public.resolve_report(p_id uuid, p_remove boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare r content_reports;
begin
  select * into r from content_reports where id = p_id;
  if r.id is null or not is_company_admin(r.company_id) or (r.reported_id = auth.uid() and not is_super_admin()) then
    raise exception 'admins only';
  end if;
  if p_remove and r.message_id is not null then
    update messages set deleted_at = now(), body = '', attachments = '[]' where id = r.message_id and deleted_at is null;
  end if;
  update content_reports set resolved_at = now(), resolved_by = auth.uid() where id = p_id;
end $$;

-- 3. Deleting your own account ---------------------------------------------------------------------------------

-- Companies that go with the account: owned by this person, with nobody else active in them
create or replace function public.solo_companies(p_user uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select c.id from companies c
  where c.owner_id = p_user
    and not exists (select 1 from company_members m where m.company_id = c.id and m.user_id <> p_user and m.status = 'active');
$$;

create or replace function public.check_account_deletion() returns void
language plpgsql stable security definer set search_path = public as $$
declare owned text;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if is_super_admin() then raise exception 'Super admin accounts can''t be deleted here. Have another super admin remove your access first.'; end if;
  select string_agg(name, ', ' order by name) into owned from companies
  where owner_id = auth.uid() and id not in (select solo_companies(auth.uid()));
  if owned is not null then
    raise exception 'You own %. Transfer ownership to someone else, or delete the company, before deleting your account.', owned;
  end if;
end $$;

-- The files that go with the account. Also makes the checks, so nothing is removed for an account that has to stay.
create or replace function public.my_account_files() returns table (bucket text, name text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform check_account_deletion();
  return query
    select o.bucket_id::text, o.name::text from storage.objects o
    where (o.bucket_id = 'attachments' and o.owner_id = auth.uid()::text)
       or (o.bucket_id = 'avatars' and split_part(o.name, '/', 1) = auth.uid()::text)
       or (o.bucket_id = 'screenshots' and split_part(o.name, '/', 2) = auth.uid()::text)
       or (o.bucket_id = 'attachments' and split_part(o.name, '/', 1) in
             (select ch.id::text from channels ch where ch.company_id in (select solo_companies(auth.uid()))))
       or (o.bucket_id = 'avatars' and split_part(o.name, '/', 1) = 'company'
             and split_part(o.name, '/', 2) in (select s::text from solo_companies(auth.uid()) s))
       or (o.bucket_id = 'screenshots' and split_part(o.name, '/', 1) in (select s::text from solo_companies(auth.uid()) s));
end $$;

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
declare uid uuid := auth.uid();
begin
  perform check_account_deletion();
  -- From here on it's the system working, not the person: triggers would otherwise log this account as the actor while
  -- it is being deleted
  perform set_config('request.jwt.claims', '{}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  delete from companies where id in (select solo_companies(uid));
  -- Webhooks and workflows serve the whole channel, so they and what they posted pass to the company's owner. Reminders
  -- and Meetings posts are the person's own.
  update channel_webhooks w set created_by = c.owner_id from channels ch join companies c on c.id = ch.company_id
    where w.created_by = uid and ch.id = w.channel_id and c.owner_id is not null;
  update workflows w set created_by = c.owner_id from channels ch join companies c on c.id = ch.company_id
    where w.created_by = uid and ch.id = w.channel_id and c.owner_id is not null;
  update messages m set user_id = c.owner_id from channels ch join companies c on c.id = ch.company_id
    where m.user_id = uid and m.bot_name is not null and m.bot_name not in ('Reminders', 'Meetings')
      and ch.id = m.channel_id and c.owner_id is not null;
  -- profiles and everything referencing them cascade from auth.users
  delete from auth.users where id = uid;
end $$;

revoke execute on function public.report_content(text, uuid, uuid, text), public.list_reports(uuid), public.resolve_report(uuid, boolean),
  public.solo_companies(uuid), public.check_account_deletion(), public.my_account_files(), public.delete_my_account() from public, anon;
revoke execute on function public.solo_companies(uuid), public.check_account_deletion() from authenticated;
grant execute on function public.report_content(text, uuid, uuid, text), public.list_reports(uuid), public.resolve_report(uuid, boolean),
  public.my_account_files(), public.delete_my_account() to authenticated;
