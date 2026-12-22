-- P3 fixes from the December 2026 audit: onboarding and invites. Safe to run more than once.
--
-- 1. invite_members() skips addresses that already belong to an active member of the company. Inviting a teammate's
--    email used to create a pending invite they could never use (accept_invite refuses existing members), and it sat
--    under Members > Pending invitations until it expired. Skipped addresses get no row back; the web invite dialog
--    lists them as "Already in the company". The return type is unchanged, so older clients (mobile) keep working.
-- 2. pending_invites() leaves out invites for addresses that have since joined the company some other way (an
--    invite link, a join request, an approved domain), which also stayed listed as pending until they expired.

-- Whether an address belongs to an active member of a company (by the member's sign-in email)
create or replace function public.is_member_email(p_company uuid, p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from company_members m join auth.users u on u.id = m.user_id
    where m.company_id = p_company and m.status = 'active' and lower(u.email) = lower(trim(p_email))
  );
$$;

revoke execute on function public.is_member_email(uuid, text) from public, anon, authenticated;

-- 1. invite_members (from 20261221010000_invite_dedupe.sql, plus the member check) ----------------------------------

create or replace function public.invite_members(p_emails text[], p_role text default 'member')
returns table (email text, token text, existing boolean)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  co uuid := current_company();
  e text;
  inv company_invites;
begin
  if not (is_admin() or (company_role(co) = 'member' and (select members_can_invite from companies where id = co))) then
    raise exception 'you cannot invite people to this company';
  end if;
  if p_role not in ('admin', 'member', 'guest') or (p_role = 'admin' and not is_admin()) then raise exception 'invalid role'; end if;

  for e in select distinct lower(trim(x)) from unnest(p_emails) x where trim(x) <> '' loop
    -- Already in the company: nothing to invite
    continue when is_member_email(co, e);

    select * into inv from company_invites i
    where i.company_id = co and i.email = e and i.revoked_at is null and i.expires_at > now()
      and (i.max_uses is null or i.uses < i.max_uses)
    order by i.created_at desc limit 1
    for update;

    if found then
      update company_invites set role = p_role, invited_by = auth.uid() where id = inv.id;
      email := inv.email; token := inv.token; existing := true;
    else
      insert into company_invites (company_id, email, role, invited_by, max_uses)
      values (co, e, p_role, auth.uid(), 1)
      returning company_invites.email, company_invites.token into email, token;
      existing := false;
    end if;
    return next;
  end loop;
end $$;

revoke execute on function public.invite_members(text[], text) from public, anon;
grant execute on function public.invite_members(text[], text) to authenticated;

-- 2. pending_invites (from 20261221000000_invite_emails.sql, plus the member check) ---------------------------------

create or replace function public.pending_invites()
returns table (id uuid, email text, role text, invited_by uuid, created_at timestamptz, expires_at timestamptz, emailed_at timestamptz, token text)
language sql stable security definer set search_path = public as $$
  select i.id, i.email, i.role, i.invited_by, i.created_at, i.expires_at, i.emailed_at, i.token
  from company_invites i
  where i.company_id = current_company()
    and i.email is not null
    and i.revoked_at is null
    and i.expires_at > now()
    and i.uses = 0
    and (is_company_admin(i.company_id) or i.invited_by = auth.uid())
    and not is_member_email(i.company_id, i.email)
  order by i.created_at desc;
$$;

revoke execute on function public.pending_invites() from public, anon;
grant execute on function public.pending_invites() to authenticated;
