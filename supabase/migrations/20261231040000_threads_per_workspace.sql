-- Threads belong to the workspace on screen. my_threads() and thread_unreads() predate several workspaces per account
-- (20261227000000_multi_workspace.sql) and answered for all of them, so one workspace's Threads view and badge showed
-- another's conversations. current_company() is the workspace the calling tab or device is in.
-- What is new in the other workspaces belongs on the switcher, so company_unreads() now counts all of it: messages,
-- replies in followed threads and task notifications.

create or replace function public.my_threads() returns setof public.messages
language sql stable security invoker set search_path = public as $$
  select p.* from messages p
  join channels c on c.id = p.channel_id
  where c.company_id = (select current_company())
    and p.reply_count > 0 and p.parent_id is null and follows_thread(p.id)
  order by p.last_reply_at desc
  limit 50;
$$;

-- Unread replies per followed thread, as in 20261231000000_plan_states.sql: in one workspace, or in all of them (null).
-- Internal: thread_unreads() and company_unreads() read it.
create or replace function public.thread_unread_rows(p_company uuid)
returns table (message_id uuid, channel_id uuid, unread bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select p.id, p.channel_id,
         count(r.id),
         count(r.id) filter (where auth.uid() = any (r.mentions))
  from messages p
  join channels c on c.id = p.channel_id and (p_company is null or c.company_id = p_company)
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
  where p.reply_count > 0 and p.parent_id is null and follows_thread(p.id) and in_history(p.channel_id, p.created_at)
  group by p.id, p.channel_id;
$$;
revoke execute on function public.thread_unread_rows(uuid) from public, anon, authenticated;

-- The current workspace's. With no workspace there is nothing to count (null would mean all of them).
create or replace function public.thread_unreads()
returns table (message_id uuid, channel_id uuid, unread bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select t.* from (select current_company() as id) c cross join lateral thread_unread_rows(c.id) t where c.id is not null;
$$;

-- Per workspace, for every company the caller is active in. unread_channels: conversations and threads with something
-- new (muted ones left out) plus unread notifications. mentions: the ones aimed at this person, which, as in the app's
-- own Activity badge, include task notifications.
create or replace function public.company_unreads()
returns table (company_id uuid, unread_channels bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select n.company_id, sum(n.unread)::bigint, sum(n.mentions)::bigint
  from (
    select c.company_id, (u.unread > 0 and not m.muted)::int as unread, u.mentions
    from unread_counts() u
    join channels c on c.id = u.channel_id
    join channel_members m on m.channel_id = u.channel_id and m.user_id = auth.uid()
    union all
    select c.company_id, 1, t.mentions
    from thread_unread_rows(null) t
    join channels c on c.id = t.channel_id
    join channel_members m on m.channel_id = t.channel_id and m.user_id = auth.uid()
    where not m.muted
    union all
    select x.company_id, 1, 1 from notifications x where x.user_id = auth.uid() and x.read_at is null
  ) n
  where exists (select 1 from company_members cm where cm.company_id = n.company_id and cm.user_id = auth.uid() and cm.status = 'active')
  group by n.company_id;
$$;
