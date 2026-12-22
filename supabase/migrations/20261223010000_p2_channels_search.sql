-- Channel fixes from the December 2026 audit (P2). Safe to run more than once.
--
-- 1. Channels need a name: create_channel refused nothing, so "   " became a channel called "" (the server trims it),
--    and a direct UPDATE could rename a channel to "". Existing blank names are repaired, then a check constraint
--    keeps every non-DM channel's trimmed name non-empty.
-- 2. #general (the company's public channel named "general", which add_company_member() puts every new member in)
--    can't be left, renamed, made private or archived. Renaming it made add_company_member() create a second
--    #general; leaving or archiving it cut people off from the company-wide channel.
--
-- Security definer functions run as their owner, so remove_member() and company deletion still take people out of
-- #general (the leave policy is RLS, the guard trigger only checks requests from the apps).

-- 1. Channel names -------------------------------------------------------------------------------------------

update public.channels set name = 'channel-' || left(id::text, 8)
where kind <> 'dm' and length(trim(coalesce(name, ''))) = 0;

alter table public.channels drop constraint if exists channels_name_not_blank;
alter table public.channels add constraint channels_name_not_blank
  check (kind = 'dm' or length(trim(coalesce(name, ''))) > 0);

-- From 20261102050000_phase4_companies.sql, plus the empty-name check
create or replace function public.create_channel(p_name text, p_kind text, p_topic text default '')
returns uuid language plpgsql security definer set search_path = public as $$
declare cid uuid; co uuid := current_company();
begin
  if p_kind not in ('public', 'private') then raise exception 'invalid kind'; end if;
  if coalesce(company_role(co), 'guest') = 'guest' then raise exception 'guests cannot create channels'; end if;
  if length(trim(coalesce(p_name, ''))) = 0 then raise exception 'channel name is required'; end if;
  insert into channels (name, kind, topic, created_by, company_id)
  values (lower(regexp_replace(trim(p_name), '\s+', '-', 'g')), p_kind, coalesce(p_topic, ''), auth.uid(), co)
  returning id into cid;
  insert into channel_members (channel_id, user_id) values (cid, auth.uid());
  return cid;
end $$;

-- 2. #general ------------------------------------------------------------------------------------------------

create or replace function public.guard_general_channel() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if old.kind = 'public' and lower(old.name) = 'general' then
    if lower(coalesce(new.name, '')) <> 'general' then raise exception '#general can''t be renamed'; end if;
    if new.kind <> old.kind then raise exception '#general can''t be made private'; end if;
    if new.archived and not old.archived then raise exception '#general can''t be archived'; end if;
  end if;
  return new;
end $$;

drop trigger if exists channels_guard_general on public.channels;
create trigger channels_guard_general before update on public.channels
  for each row execute function public.guard_general_channel();

-- From 20261102000000_phase1_core_messaging.sql, minus #general
drop policy if exists "leave" on public.channel_members;
create policy "leave" on public.channel_members for delete to authenticated
  using (user_id = auth.uid() and exists (
    select 1 from channels where id = channel_id and kind <> 'dm' and not (kind = 'public' and lower(name) = 'general')));
