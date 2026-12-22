-- P3 fixes from the December 2026 audit: AI, admin and UI. Safe to run more than once.
--
-- 1. post_webhook() refuses a blank message. It only checked for blank text when blocks were missing altogether, so
--    {"text": " ", "blocks": []} posted an empty message and answered 200. Text that is empty or whitespace only
--    (spaces, tabs, newlines) now counts as missing, and so does an empty blocks array: either one alone is still
--    enough. The API route makes the same check first (src/app/api/webhooks/[token]/route.ts).
--    Starts from the definition in 20261102040000_phase3_platform.sql; nothing else changes.

-- 1. post_webhook() refuses a blank message ---------------------------------------------------------------------

create or replace function public.post_webhook(p_token text, p_text text, p_username text default null, p_blocks jsonb default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare w channel_webhooks; mid uuid;
begin
  select * into w from channel_webhooks where token = p_token;
  if not found then raise exception 'invalid_token'; end if;
  if coalesce(p_text, '') !~ '\S' and (p_blocks is null or p_blocks = '[]'::jsonb) then raise exception 'text_required'; end if;
  if length(p_text) > 40000 then raise exception 'text_too_long'; end if;
  if p_blocks is not null and (jsonb_typeof(p_blocks) <> 'array' or jsonb_array_length(p_blocks) > 50) then raise exception 'invalid_blocks'; end if;
  if exists (select 1 from channels where id = w.channel_id and archived) then raise exception 'channel_archived'; end if;
  insert into messages (channel_id, user_id, body, blocks, bot_name)
  values (w.channel_id, w.created_by, coalesce(p_text, ''), p_blocks, coalesce(nullif(trim(p_username), ''), w.name))
  returning id into mid;
  return mid;
end $$;
grant execute on function public.post_webhook(text, text, text, jsonb) to anon, authenticated;
