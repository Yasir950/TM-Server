-- P3 fixes from the December 2026 audit: channels and DMs. Safe to run more than once.
--
-- 1. Channel names are normalised and limited in the database, however they are set. create_channel() trimmed,
--    lowercased and hyphenated the name, but a rename (a direct UPDATE from the details pane or the mobile app) stored
--    whatever it was given, of any length. A trigger now does create_channel's normalising on every insert and rename,
--    and refuses a new name over 80 characters (the limit the web create dialog always had). Names that are already
--    longer stay as they are until someone renames the channel.
-- 2. A DM can be closed (hidden from the sidebar) by each of its members on their own: channel_members.hidden_at is
--    when this person closed it. The apps show it again once a message newer than that arrives, or when the person
--    opens the conversation, which clears it. Nothing else changes: closing doesn't leave the DM or mark it read.
--    "own membership update" (user_id = auth.uid()) already lets people set it on their own row.

-- 1. Channel names ------------------------------------------------------------------------------------------------

create or replace function public.normalize_channel_name() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.kind = 'dm' or new.name is null then return new; end if;
  if tg_op = 'UPDATE' and new.name is not distinct from old.name and new.kind = old.kind then return new; end if;
  -- The same as create_channel() and convert_dm_to_channel()
  new.name := lower(regexp_replace(trim(new.name), '\s+', '-', 'g'));
  if char_length(new.name) > 80 then raise exception 'channel name is too long (80 characters at most)'; end if;
  return new;
end $$;

drop trigger if exists channels_normalize_name on public.channels;
create trigger channels_normalize_name before insert or update of name, kind on public.channels
  for each row execute function public.normalize_channel_name();

-- 2. Closing DMs --------------------------------------------------------------------------------------------------

alter table public.channel_members add column if not exists hidden_at timestamptz;
