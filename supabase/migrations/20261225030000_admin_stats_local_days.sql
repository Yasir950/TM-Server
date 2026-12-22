-- The Admin "messages per day" chart grouped messages by UTC day, so for anyone away from UTC a message sent in the
-- evening landed on the next day's bar (audit 09 F10). admin_stats() now takes the viewer's time zone (an IANA name,
-- as the browser reports it) and groups by that zone's days. An unknown or missing zone falls back to UTC.

drop function if exists public.admin_stats();

create or replace function public.admin_stats(p_tz text default null) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  co uuid := current_company();
  tz text := case when p_tz is not null and exists (select 1 from pg_timezone_names where name = p_tz) then p_tz else 'UTC' end;
begin
  if not is_admin() then raise exception 'admins only'; end if;
  return json_build_object(
    'members', (select count(*) from company_members where company_id = co and status = 'active'),
    'channels', (select count(*) from channels where company_id = co and kind <> 'dm' and not archived),
    'messages_7d', (select count(*) from messages m join channels c on c.id = m.channel_id where c.company_id = co and m.created_at > now() - interval '7 days'),
    'active_7d', (select count(distinct m.user_id) from messages m join channels c on c.id = m.channel_id
                  where c.company_id = co and m.created_at > now() - interval '7 days' and m.bot_name is null),
    'daily', (
      select coalesce(json_agg(json_build_object('day', d, 'count', n) order by d), '[]')
      from (select (m.created_at at time zone tz)::date d, count(*) n from messages m join channels c on c.id = m.channel_id
            where c.company_id = co and m.created_at > now() - interval '15 days' group by 1) t
    ),
    'top_channels', (
      select coalesce(json_agg(json_build_object('name', name, 'count', n)), '[]')
      from (
        select c.name, count(*) n from messages m join channels c on c.id = m.channel_id
        where c.company_id = co and c.kind <> 'dm' and m.created_at > now() - interval '30 days'
        group by c.name order by n desc limit 5
      ) t
    )
  );
end $$;
revoke execute on function public.admin_stats(text) from public, anon;
grant execute on function public.admin_stats(text) to authenticated;
