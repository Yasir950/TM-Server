-- Customer reviews -------------------------------------------------------------------
-- Written by /api/reviews (the review form on the public home page). New reviews wait for a super admin
-- to approve them (Super admin > Reviews); only approved reviews are public and shown on the home page.

create table public.reviews (
  id uuid primary key default gen_random_uuid(),
  rating smallint not null check (rating between 1 and 5),
  name text not null check (length(trim(name)) between 1 and 120),
  company text not null default '' check (length(company) <= 200),
  company_size text not null default '' check (length(company_size) <= 40),
  country text not null check (length(trim(country)) between 1 and 80),
  description text not null check (length(trim(description)) between 10 and 2000),
  user_id uuid default auth.uid() references public.profiles on delete set null,
  approved_at timestamptz,
  created_at timestamptz not null default now()
);
create index reviews_approved_idx on public.reviews (approved_at desc) where approved_at is not null;
create index reviews_created_idx on public.reviews (created_at desc);
alter table public.reviews enable row level security;

create policy "anyone submits" on public.reviews for insert to anon, authenticated with check (
  user_id is not distinct from auth.uid() and approved_at is null
);
create policy "approved are public" on public.reviews for select to anon, authenticated using (approved_at is not null);
create policy "super admins read" on public.reviews for select to authenticated using (is_super_admin());
create policy "super admins moderate" on public.reviews for update to authenticated using (is_super_admin());
create policy "super admins delete" on public.reviews for delete to authenticated using (is_super_admin());

-- Light spam brake: at most 30 reviews waiting for approval from the last hour
create or replace function public.throttle_reviews() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from reviews where approved_at is null and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many reviews right now. Please try again later.';
  end if;
  return new;
end $$;
create trigger reviews_throttle before insert on public.reviews
for each row execute function public.throttle_reviews();
