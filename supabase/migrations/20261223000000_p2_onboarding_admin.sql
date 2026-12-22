-- P2 fixes from the December 2026 audit: onboarding, company profile and AI routes. Safe to run more than once.
--
-- 1. Members can always read their own company_members row. "co-members readable" only lets active members read
--    rows, so when an admin deactivated someone the realtime UPDATE was filtered out for that person: they stayed in
--    the workspace and every request failed with raw row-level-security errors. Now the change reaches them and the
--    app moves them out (components/chat/Company.tsx shows a "deactivated" screen).
-- 2. Company row changes (name, logo, profile) are broadcast over Realtime, so other members see them without a reload.
-- 3. channel_feature_access(): one answer for the AI routes that tells apart a bad session, an unknown conversation,
--    one the caller can't read and a plan without the feature. channel_has_feature() answered "no" to all four, and
--    the routes reported every one of them as "available on the Pro plan".

-- 1. Own membership row -----------------------------------------------------------------------------------------

drop policy if exists "read own membership" on public.company_members;
create policy "read own membership" on public.company_members for select to authenticated using (user_id = auth.uid());

-- 2. Realtime for companies ---------------------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'companies') then
    alter publication supabase_realtime add table public.companies;
  end if;
end $$;

-- 3. AI route access ------------------------------------------------------------------------------------------------

-- Uses can_read() and has_feature() as defined in 20261104000000_super_admin.sql and 20261104010000_plans.sql
create or replace function public.channel_feature_access(p_channel uuid, p_feature text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() is null then 'not_authenticated'
    when not exists (select 1 from channels where id = p_channel) then 'not_found'
    when not can_read(p_channel) then 'forbidden'
    when not has_feature((select company_id from channels where id = p_channel), p_feature) then 'plan_required'
    else 'ok'
  end;
$$;
revoke execute on function public.channel_feature_access(uuid, text) from public, anon;
grant execute on function public.channel_feature_access(uuid, text) to authenticated;
