-- Invites by email are emailed (POST /api/invites/email, sent through Resend). Before this, "Invite people" only
-- produced copyable links, so someone who was invited by email never heard about it.
--
-- claim_invite_emails() hands the API route only the caller's own email invites that are still usable, and stamps
-- emailed_at so one invite is emailed at most once every 10 minutes (resend after that). The route never sends to an
-- address the caller didn't invite through invite_members().

alter table public.company_invites add column if not exists emailed_at timestamptz;

create or replace function public.claim_invite_emails(p_tokens text[])
returns table (email text, token text, role text, company_name text, inviter text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  return query
    with claimed as (
      update company_invites i set emailed_at = now()
      where i.token = any(p_tokens)
        and i.invited_by = auth.uid()
        and i.email is not null
        and i.revoked_at is null
        and i.expires_at > now()
        and (i.max_uses is null or i.uses < i.max_uses)
        and (i.emailed_at is null or i.emailed_at < now() - interval '10 minutes')
      returning i.email, i.token, i.role, i.company_id
    )
    select c.email, c.token, c.role, co.name,
           coalesce(nullif(p.full_name, ''), p.username)
    from claimed c
    join companies co on co.id = c.company_id
    left join profiles p on p.id = auth.uid();
end $$;

revoke execute on function public.claim_invite_emails(text[]) from public, anon;
grant execute on function public.claim_invite_emails(text[]) to authenticated;

-- Pending email invites the caller may see, for the Members list. Admins already read company_invites directly;
-- members who are allowed to invite see the ones they sent themselves.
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
  order by i.created_at desc;
$$;

revoke execute on function public.pending_invites() from public, anon;
grant execute on function public.pending_invites() to authenticated;
