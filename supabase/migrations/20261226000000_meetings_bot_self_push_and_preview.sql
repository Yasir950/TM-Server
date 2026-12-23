-- The Meetings bot posts under the organizer's id. Bot posts notify their poster on purpose (so /remind reaches
-- you), but scheduling or cancelling your own meeting pushed you about your own action. Skip the poster for
-- Meetings posts, matching unread_counts (20261225020000) and the open apps; the call ring covers "starting now".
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

-- Sidebar/DM previews showed "You: Cancelled ..." for Meetings bot posts made under your id: return bot_name so
-- clients can label the preview with the bot instead.
drop function if exists public.channel_previews();
create function public.channel_previews()
returns table (channel_id uuid, body text, user_id uuid, created_at timestamptz, bot_name text)
language sql stable security definer set search_path = public as $$
  select m.channel_id, l.body, l.user_id, l.created_at, l.bot_name
  from channel_members m
  cross join lateral (
    select body, user_id, created_at, bot_name from messages
    where channel_id = m.channel_id and (parent_id is null or also_in_channel) and deleted_at is null
    order by created_at desc limit 1
  ) l
  where m.user_id = auth.uid();
$$;
grant execute on function public.channel_previews() to authenticated;
