-- Reviews go live on the home page as soon as they are submitted; super admins can still hide (approved_at = null)
-- or delete them in Super admin > Reviews.

-- Publish everything that was waiting for approval
update public.reviews set approved_at = created_at where approved_at is null;

-- The form can't choose the timestamp: the trigger below stamps it, so the insert check no longer pins it to null
drop policy if exists "anyone submits" on public.reviews;
create policy "anyone submits" on public.reviews for insert to anon, authenticated with check (user_id is not distinct from auth.uid());

-- Light spam brake (at most 30 reviews an hour across the site), and publish on insert
create or replace function public.throttle_reviews() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from reviews where created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many reviews right now. Please try again later.';
  end if;
  new.approved_at := now();
  return new;
end $$;
