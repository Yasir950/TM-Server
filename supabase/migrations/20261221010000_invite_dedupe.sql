-- Re-inviting an address that already has a pending invite reuses that invite instead of adding a second one.
-- Before this, every "Send invites" inserted a new row, so Members > Pending invitations listed the same address
-- twice. The reused invite takes the new role and the latest inviter (so claim_invite_emails, which only emails the
-- caller's own invites, can email it again), keeps its link, and is still emailed at most once every 10 minutes.
--
-- Also: existing duplicates are revoked (the newest pending invite per address is kept), and
-- release_invite_emails() clears emailed_at when the email route failed to send, so the list never says
-- "emailed" for an invite that wasn't.

drop function if exists public.invite_members(text[], text);

create function public.invite_members(p_emails text[], p_role text default 'member')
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

-- One-off cleanup: keep only the newest pending invite per company and address
update company_invites i set revoked_at = now()
where i.email is not null and i.revoked_at is null and i.expires_at > now() and i.uses = 0
  and exists (
    select 1 from company_invites n
    where n.company_id = i.company_id and n.email = i.email and n.revoked_at is null
      and n.expires_at > now() and n.uses = 0 and n.created_at > i.created_at
  );

-- Undo claim_invite_emails' stamp for invites the route could not send
create or replace function public.release_invite_emails(p_tokens text[])
returns void language sql security definer set search_path = public as $$
  update company_invites set emailed_at = null
  where token = any(p_tokens) and invited_by = auth.uid();
$$;

revoke execute on function public.release_invite_emails(text[]) from public, anon;
grant execute on function public.release_invite_emails(text[]) to authenticated;
