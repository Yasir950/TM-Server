-- Bot messages count as unread even when posted under your own id, so Reminders reach you. The Meetings bot also
-- posts under the organizer's id, so cancelling your own meeting left your channel with an unread "1" for your own
-- action (audit 08b F15). Meetings posts made for you no longer count; the call ring covers "starting now".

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
  where m.user_id = auth.uid()
  group by m.channel_id;
$$;
