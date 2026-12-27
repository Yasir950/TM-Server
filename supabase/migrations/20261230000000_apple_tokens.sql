-- Apple requires an app with Sign in with Apple to revoke the person's Apple token when they delete their account.
-- Supabase hands the token over once, right after sign-in, and doesn't keep it, so it is kept here. Only the server
-- reads it (/api/account/delete, with the service role key); it goes with the account.
create table public.apple_tokens (
  user_id uuid primary key references auth.users on delete cascade,
  refresh_token text not null check (length(refresh_token) between 1 and 4096),
  updated_at timestamptz not null default now()
);
alter table public.apple_tokens enable row level security;
-- No policies: nobody reads or writes the table through the API except the service role
revoke all on public.apple_tokens from public, anon, authenticated;
grant select on public.apple_tokens to service_role;

-- Called by the web app after a sign-in with Apple (src/lib/supabase.ts); a person can only set their own
create or replace function public.save_apple_token(p_token text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  insert into apple_tokens (user_id, refresh_token) values (auth.uid(), p_token)
  on conflict (user_id) do update set refresh_token = excluded.refresh_token, updated_at = now();
end $$;
revoke execute on function public.save_apple_token(text) from public, anon;
grant execute on function public.save_apple_token(text) to authenticated;
