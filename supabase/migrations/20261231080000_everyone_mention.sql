-- The whole-channel mention is now @everyone. @channel, its old name, still counts: messages already sent and mobile
-- apps not yet updated use it. Capitals count too ("@Everyone", as phone keyboards write it).
-- In a thread, a reply with @everyone reaches the whole channel: like someone mentioned by name, its members follow the
-- thread from then on. Only @everyone, so threads that already have an old @channel don't turn unread for everyone.
-- unread_counts() and push_message() are otherwise as in 20261228000000_account_deletion_reports_blocks.sql.

create or replace function public.unread_counts()
returns table (channel_id uuid, unread bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select m.channel_id,
         count(msg.id),
         count(msg.id) filter (where auth.uid() = any (msg.mentions) or c.kind = 'dm' or msg.body ~* '(^|\s)@(everyone|channel|here)\M')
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
            when 'mentions' then ch.kind = 'dm' or cm.user_id = any (new.mentions) or new.body ~* '(^|\s)@(everyone|channel|here)\M'
            else false
          end;
    title := case when ch.kind = 'dm' then sender else sender || ' in #' || ch.name end;
    url := '/?c=' || new.channel_id || '&m=' || new.id;
  else
    -- Followers, as in follows_thread(): the thread's author, anyone who replied, and anyone mentioned in it
    select array_agg(cm.user_id) into recips
    from channel_members cm join profiles p on p.id = cm.user_id
    where cm.channel_id = new.channel_id
      and (cm.user_id <> new.user_id or self_ok)
      and not (new.bot_name is null and exists (select 1 from user_blocks b where b.blocker_id = cm.user_id and b.blocked_id = new.user_id))
      and not cm.muted and cm.notify <> 'nothing'
      and (p.dnd_until is null or p.dnd_until <= now())
      and exists (select 1 from messages o
                  where (o.id = new.parent_id or o.parent_id = new.parent_id)
                    and (o.user_id = cm.user_id or cm.user_id = any (o.mentions)
                         or (ch.kind <> 'dm' and o.parent_id is not null and o.deleted_at is null and o.body ~* '(^|\s)@everyone\M')));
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

-- Members only: anyone can read a public channel, and @everyone is for the people in it
create or replace function public.follows_thread(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from messages m
    where (m.id = p_id or m.parent_id = p_id)
      and (m.user_id = auth.uid() or auth.uid() = any (m.mentions)
           or (m.parent_id is not null and m.deleted_at is null and m.body ~* '(^|\s)@everyone\M'
               and exists (select 1 from channels c join channel_members cm on cm.channel_id = c.id
                           where c.id = m.channel_id and c.kind <> 'dm' and cm.user_id = auth.uid())))
  );
$$;

-- As in 20261231040000_threads_per_workspace.sql, counting whole-channel mentions as mentions
create or replace function public.thread_unread_rows(p_company uuid)
returns table (message_id uuid, channel_id uuid, unread bigint, mentions bigint)
language sql stable security definer set search_path = public as $$
  select p.id, p.channel_id,
         count(r.id),
         count(r.id) filter (where auth.uid() = any (r.mentions) or (c.kind <> 'dm' and r.body ~* '(^|\s)@(everyone|channel|here)\M'))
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
