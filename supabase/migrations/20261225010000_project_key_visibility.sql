-- project_key_taken() said yes for any project in the workspace, private ones included, so a member could find the
-- keys of projects they aren't in by typing guesses into the create dialog (audit 06 F17). It now answers only for
-- projects the caller can open. Keys stay unique per workspace (task keys like WEB-12 depend on it), so creating a
-- project with a hidden project's key is still refused; the app words that refusal as "not available", without
-- saying another project has it.

create or replace function public.project_key_taken(p_key text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare co uuid := current_company();
begin
  if coalesce(company_role(co), 'guest') = 'guest' then return false; end if;
  return exists (select 1 from projects where company_id = co and key = upper(trim(p_key)) and can_access_project(id));
end $$;
revoke execute on function public.project_key_taken(text) from public, anon;
grant execute on function public.project_key_taken(text) to authenticated;
