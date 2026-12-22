-- Meetings and calls fixes from the December 2026 audit (P2).
--
-- 1. schedule_meeting no longer posts client text in the "Meetings" bot message: the start time is formatted here
--    from p_starts_at, in the organizer's time zone (p_time_zone, an IANA name; UTC when missing or unknown).
--    p_when_label is still accepted so older clients keep working, and ignored.
-- 2. respond_meeting refuses responses once a meeting has ended or was cancelled, and from its organizer.
-- 3. Calls get a small server-side record (call_participants, call_sessions) so that:
--    - the plan's max_call_participants is enforced by join_call() and by the Realtime authorization of the
--      call's signalling room (huddle:<channel>), not only by the client;
--    - a call whose last person closed the tab still gets its "Call ended" / "Missed call" card: the tab sends
--      leave_call(p_alone => true) on pagehide, and close_stale_calls() (run from fire_meetings(), which every
--      client polls and pg_cron runs every minute) posts the card once nobody has been back for 90 seconds.
--    The web app registers with join_call() and heartbeats it every 20 seconds. Clients that don't register
--    (the mobile app today) are not counted, and keep logging their own calls as before.
-- Idempotent: safe to run more than once.

-- 1. Meetings: the announcement's time is computed here --------------------------------------------------------

drop function if exists public.schedule_meeting(uuid, text, timestamptz, int, uuid[], text, text);
create or replace function public.schedule_meeting(
  p_channel uuid, p_title text, p_starts_at timestamptz, p_duration int, p_invitees uuid[],
  p_description text default '', p_when_label text default '', p_time_zone text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  ch channels;
  mid uuid;
  ids uuid[] := array(select distinct u from unnest(coalesce(p_invitees, '{}') || auth.uid()) u);
  tz text := 'UTC';
  old_tz text := current_setting('timezone');
  label text;
begin
  select * into ch from channels where id = p_channel;
  if ch.id is null or not is_member(p_channel) then raise exception 'you can only schedule meetings in conversations you are in'; end if;
  if ch.archived then raise exception 'this channel is archived'; end if;
  if p_starts_at < now() - interval '5 minutes' then raise exception 'pick a start time in the future'; end if;
  -- Invitees must be able to see the conversation: its members, or any non-guest for a public channel
  if exists (select 1 from unnest(ids) u where not exists (
    select 1 from company_members m
    where m.company_id = ch.company_id and m.user_id = u and m.status = 'active'
      and (exists (select 1 from channel_members where channel_id = p_channel and user_id = u)
           or (ch.kind = 'public' and m.role <> 'guest')))) then
    raise exception 'everyone invited must be able to see this conversation';
  end if;

  insert into meetings (channel_id, title, description, starts_at, duration_minutes, created_by)
  values (p_channel, trim(p_title), trim(coalesce(p_description, '')), p_starts_at, coalesce(p_duration, 30), auth.uid())
  returning id into mid;
  insert into meeting_invitees (meeting_id, user_id, response)
  select mid, u, case when u = auth.uid() then 'accepted' else 'pending' end from unnest(ids) u;

  -- "Mon, Dec 22, 3:30 PM PST (30 min)": the zone's abbreviation as of the meeting date (daylight saving included)
  if p_time_zone is not null and exists (select 1 from pg_timezone_names where name = p_time_zone) then tz := p_time_zone; end if;
  perform set_config('timezone', tz, true);
  label := to_char(p_starts_at, 'Dy, Mon FMDD, FMHH12:MI AM TZ') || ' (' || coalesce(p_duration, 30) || ' min)';
  perform set_config('timezone', old_tz, true);

  insert into messages (channel_id, user_id, body, bot_name, mentions)
  values (p_channel, auth.uid(),
    '📅 Scheduled *' || trim(p_title) || '* for ' || label || '. Everyone invited will be called when it starts.',
    'Meetings', array_remove(ids, auth.uid()));
  return mid;
end $$;
revoke execute on function public.schedule_meeting(uuid, text, timestamptz, int, uuid[], text, text, text) from public, anon;
grant execute on function public.schedule_meeting(uuid, text, timestamptz, int, uuid[], text, text, text) to authenticated;

-- 2. Meetings: no responses after the end, to a cancelled meeting, or from the organizer -------------------------

create or replace function public.respond_meeting(p_id uuid, p_response text) returns void
language plpgsql security definer set search_path = public as $$
declare m meetings;
begin
  if p_response not in ('accepted', 'declined') then raise exception 'invalid response'; end if;
  select * into m from meetings where id = p_id;
  if m.id is null or not is_invited(p_id) then raise exception 'you are not invited to this meeting'; end if;
  if m.cancelled_at is not null then raise exception 'this meeting was cancelled'; end if;
  if m.starts_at + make_interval(mins => m.duration_minutes) <= now() then raise exception 'this meeting has already ended'; end if;
  if m.created_by = auth.uid() then raise exception 'you organized this meeting; cancel it instead'; end if;
  update meeting_invitees set response = p_response where meeting_id = p_id and user_id = auth.uid();
end $$;

-- 3. Calls -----------------------------------------------------------------------------------------------------

-- One row per joined tab/device (key = the Realtime presence key "<user id>:<tab>"), kept fresh by heartbeats
create table if not exists public.call_participants (
  channel_id uuid not null references public.channels on delete cascade,
  key text not null check (length(key) between 1 and 100),
  user_id uuid not null references public.profiles on delete cascade,
  joined_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  primary key (channel_id, key)
);
create index if not exists call_participants_user_idx on public.call_participants (user_id);

-- The running call in a conversation: when it started and who has been in it.
-- closed_at: the last person closed their tab while alone in the call; close_stale_calls() logs it.
create table if not exists public.call_sessions (
  channel_id uuid primary key references public.channels on delete cascade,
  started_at timestamptz not null default now(),
  people uuid[] not null default '{}',
  last_user uuid references public.profiles on delete set null,
  closed_at timestamptz
);

-- Only the functions below read or write these
alter table public.call_participants enable row level security;
alter table public.call_sessions enable row level security;
revoke all on public.call_participants, public.call_sessions from anon, authenticated;

-- Whether the caller fits in the conversation's call: already in it, or fewer other people than the plan allows
create or replace function public.call_has_room(p_channel uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((company_plan(channel_company(p_channel))).max_call_participants, 0) <= 0
    or exists (select 1 from call_participants
               where channel_id = p_channel and user_id = auth.uid() and seen_at > now() - interval '45 seconds')
    or (select count(distinct user_id) from call_participants
        where channel_id = p_channel and user_id <> auth.uid() and seen_at > now() - interval '45 seconds')
       < (company_plan(channel_company(p_channel))).max_call_participants;
$$;
revoke execute on function public.call_has_room(uuid) from public, anon;
grant execute on function public.call_has_room(uuid) to authenticated;

-- Joining a call, and the heartbeat while in it (every 20 s). Refuses a full call.
create or replace function public.join_call(p_channel uuid, p_key text) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); pl plans;
begin
  if uid is null or not can_read(p_channel) then raise exception 'you can''t join this call'; end if;
  if p_key is null or p_key not like uid::text || ':%' then raise exception 'invalid call key'; end if;
  -- One join at a time per call, so two people can't both take the last place
  perform pg_advisory_xact_lock(hashtext('call:' || p_channel::text));
  -- Log calls that ended unlogged, and forget an earlier call here that was already logged, so this starts a new one
  perform close_stale_calls();
  delete from call_sessions cs where cs.channel_id = p_channel and cs.closed_at is null
    and not exists (select 1 from call_participants p where p.channel_id = p_channel and p.seen_at > now() - interval '45 seconds')
    and exists (select 1 from messages m where m.channel_id = p_channel and m.parent_id is null
                and m.created_at >= cs.started_at and m.blocks @> '[{"type": "call"}]'::jsonb);
  if not call_has_room(p_channel) then
    pl := company_plan(channel_company(p_channel));
    raise exception 'This call is full. The % plan allows up to % people in a call%.', pl.name, pl.max_call_participants,
      case when pl.id = 'free' then '; upgrade to Pro for group calls' else '' end;
  end if;
  insert into call_participants (channel_id, key, user_id) values (p_channel, p_key, uid)
  on conflict (channel_id, key) do update set seen_at = now();
  insert into call_sessions (channel_id, people, last_user) values (p_channel, array[uid], uid)
  on conflict (channel_id) do update
    set people = case when uid = any(call_sessions.people) then call_sessions.people else call_sessions.people || uid end,
        last_user = uid, closed_at = null;
end $$;
revoke execute on function public.join_call(uuid, text) from public, anon;
grant execute on function public.join_call(uuid, text) to authenticated;

-- Leaving. p_alone: this was the last person in the call and their client could not log it (the tab closed),
-- so close_stale_calls() logs it unless they come back (a reload rejoins within 60 seconds).
create or replace function public.leave_call(p_channel uuid, p_key text, p_alone boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  delete from call_participants where channel_id = p_channel and key = p_key and user_id = auth.uid();
  if p_alone then
    update call_sessions set closed_at = now(), last_user = auth.uid() where channel_id = p_channel;
  elsif not exists (select 1 from call_participants where channel_id = p_channel and seen_at > now() - interval '45 seconds') then
    -- Left from the app: the client has posted the call card itself
    delete from call_sessions where channel_id = p_channel and closed_at is null;
  end if;
end $$;
revoke execute on function public.leave_call(uuid, text, boolean) from public, anon;
grant execute on function public.leave_call(uuid, text, boolean) to authenticated;

-- Posts the card for calls nobody has been in for 90 seconds (last tab closed, or every client crashed),
-- unless a call card was already posted in that conversation since the call started
create or replace function public.close_stale_calls() returns int
language plpgsql security definer set search_path = public as $$
declare s call_sessions; ended timestamptz; secs int; n int := 0;
begin
  for s in
    select * from call_sessions cs
    where not exists (select 1 from call_participants p where p.channel_id = cs.channel_id and p.seen_at > now() - interval '45 seconds')
      and coalesce(cs.closed_at, (select max(p.seen_at) from call_participants p where p.channel_id = cs.channel_id), cs.started_at)
          < now() - interval '90 seconds'
    for update skip locked
  loop
    ended := coalesce(s.closed_at, (select max(seen_at) from call_participants where channel_id = s.channel_id), s.started_at);
    secs := greatest(0, round(extract(epoch from ended - s.started_at)))::int;
    if s.last_user is not null and not exists (
      select 1 from messages m
      where m.channel_id = s.channel_id and m.parent_id is null and m.created_at >= s.started_at
        and m.blocks @> '[{"type": "call"}]'::jsonb
    ) then
      insert into messages (channel_id, user_id, body, blocks, attachments, mentions)
      values (s.channel_id, s.last_user,
        case when cardinality(s.people) > 1 then 'Call ended · ' ||
          case when secs >= 3600 then (secs / 3600) || 'h ' || ((secs % 3600) / 60) || 'm'
               when secs >= 60 then (secs / 60) || 'm ' || (secs % 60) || 's'
               else secs || 's' end
        else 'Missed call' end,
        jsonb_build_array(jsonb_build_object('type', 'call', 'duration', secs, 'people', to_jsonb(s.people))),
        '[]'::jsonb, '{}');
    end if;
    delete from call_participants where channel_id = s.channel_id;
    delete from call_sessions where channel_id = s.channel_id;
    n := n + 1;
  end loop;
  delete from call_participants where seen_at < now() - interval '1 day';
  return n;
end $$;
revoke execute on function public.close_stale_calls() from public, anon, authenticated;

-- Every client polls fire_meetings() every 30 s and pg_cron runs it every minute: stale calls are closed there too
create or replace function public.fire_meetings() returns int
language plpgsql security definer set search_path = public as $$
declare m meetings; n int := 0;
begin
  perform close_stale_calls();
  for m in
    select * from meetings
    where started_at is null and cancelled_at is null and starts_at <= now()
      and (auth.uid() is null or is_invited(id))
    for update skip locked
  loop
    -- A meeting that already ended unannounced (no client or cron ran) is closed silently
    if m.starts_at + make_interval(mins => m.duration_minutes) > now() then
      insert into messages (channel_id, user_id, body, bot_name, mentions)
      values (m.channel_id, m.created_by, '📞 *' || m.title || '* is starting now. Join the call from the top of this conversation.', 'Meetings',
        array(select user_id from meeting_invitees where meeting_id = m.id and response <> 'declined'));
    end if;
    update meetings set started_at = now() where id = m.id;
    n := n + 1;
  end loop;
  return n;
end $$;

-- A call's signalling room also needs a place in the call (plan cap), checked when the room is joined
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
    -- A call's signalling room: whoever can read the conversation, while the call has room for them
    when 'huddle' then can_read(id) and call_has_room(id)
    -- A conversation's typing indicator: whoever can read the conversation
    when 'typing' then can_read(id)
    -- Who is online and who is in which call, and rings: members of that company
    when 'online' then company_role(id) is not null
    when 'huddles' then company_role(id) is not null
    else false
  end;
end $$;
revoke execute on function public.can_use_topic(text) from public, anon;
grant execute on function public.can_use_topic(text) to authenticated;
