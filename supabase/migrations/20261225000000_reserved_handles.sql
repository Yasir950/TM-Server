-- QA 01 F21: handles like "workchime" or "admin" could be taken by any company. They're now refused when a handle is
-- set or changed. Companies that already use one keep it (only new or changed handles are checked).
create or replace function public.guard_company_handle() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.handle is not distinct from old.handle then return new; end if;
  if lower(new.handle) = any (array[
    'workchime', 'admin', 'administrator', 'api', 'app', 'apps', 'www', 'web', 'mail', 'email', 'help', 'support',
    'about', 'blog', 'docs', 'status', 'login', 'signin', 'signup', 'logout', 'auth', 'account', 'settings',
    'download', 'downloads', 'pricing', 'billing', 'terms', 'privacy', 'security', 'legal', 'contact', 'root',
    'system', 'staff', 'team', 'official', 'superadmin', 'desktop', 'mobile'
  ]) then
    raise exception 'That handle is reserved. Pick another one.' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists companies_guard_handle on public.companies;
create trigger companies_guard_handle before insert or update of handle on public.companies
  for each row execute function public.guard_company_handle();
