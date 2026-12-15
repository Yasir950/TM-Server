-- Employee activity tracking (Pro and Enterprise): the desktop app takes a screenshot of a tracked member's screen
-- every few minutes while they are active, and only the company's owners and admins can see them (members see their own).
--
-- Who is tracked is chosen by admins (tracked_members), never by the member: those tables have no member write access.
-- Screenshots are never emailed. Owners and admins get a daily text-only summary (hours per person) at 06:00 UTC,
-- and look at the screenshots in the app (Activity tracker view), through short-lived signed URLs.
--
-- Flow: desktop/main.js captures -> the web app (src/components/chat/Tracking.tsx) uploads the JPEGs to the private
-- "screenshots" bucket at <company>/<user>/<file>.jpg -> record_screenshot() saves the row.
-- Cleanup: tracking_daily() posts to /api/tracking/cleanup (X-Push-Secret, like push and email), which deletes expired
-- and orphaned files through the Storage API (SUPABASE_SERVICE_ROLE_KEY) and then their rows.

alter table public.plans add column if not exists employee_tracking boolean not null default false;
update public.plans set employee_tracking = true where id in ('pro', 'enterprise');

create table public.tracking_settings (
  company_id uuid primary key references public.companies on delete cascade,
  enabled boolean not null default false,
  interval_min int not null default 10 check (interval_min between 5 and 60),
  retention_days int not null default 30 check (retention_days between 1 and 365),
  daily_email boolean not null default true,
  updated_by uuid references public.profiles on delete set null,
  updated_at timestamptz not null default now()
);

create table public.tracked_members (
  company_id uuid references public.companies on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  added_by uuid references public.profiles on delete set null,
  added_at timestamptz not null default now(),
  primary key (company_id, user_id)
);

create table public.screenshots (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  taken_at timestamptz not null default now(),
  -- One JPEG per display, in storage bucket "screenshots"
  paths text[] not null check (cardinality(paths) between 1 and 6),
  -- Time since the previous capture, split by keyboard/mouse activity
  active_seconds int not null default 0 check (active_seconds between 0 and 7200),
  idle_seconds int not null default 0 check (idle_seconds between 0 and 7200)
);
create index screenshots_member_idx on public.screenshots (company_id, user_id, taken_at desc);
create index screenshots_taken_idx on public.screenshots (taken_at);

-- Helpers ---------------------------------------------------------------------

-- Is this member being tracked right now: the plan allows it, the company turned it on, an admin picked them, and they are active
create or replace function public.tracking_active(cid uuid, uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select has_feature(cid, 'employee_tracking')
    and exists (select 1 from tracking_settings s where s.company_id = cid and s.enabled)
    and exists (select 1 from tracked_members t where t.company_id = cid and t.user_id = uid)
    and exists (select 1 from company_members m where m.company_id = cid and m.user_id = uid and m.status = 'active');
$$;

-- "<company uuid>/<user uuid>/<file>" -> the company, or null when the path isn't shaped like that
create or replace function public.screenshot_company(p_name text) returns uuid
language sql immutable as $$
  select case when p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+$' then split_part(p_name, '/', 1)::uuid end;
$$;
create or replace function public.screenshot_owner(p_name text) returns uuid
language sql immutable as $$
  select case when p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+$' then split_part(p_name, '/', 2)::uuid end;
$$;

-- Access ----------------------------------------------------------------------

alter table public.tracking_settings enable row level security;
alter table public.tracked_members enable row level security;
alter table public.screenshots enable row level security;

-- Everyone in the company can see whether tracking is on and how often (transparency); only admins change it
create policy "members read tracking settings" on public.tracking_settings for select to authenticated
  using (company_role(company_id) is not null);
create policy "admins create tracking settings" on public.tracking_settings for insert to authenticated
  with check (is_company_admin(company_id) and has_feature(company_id, 'employee_tracking'));
create policy "admins change tracking settings" on public.tracking_settings for update to authenticated
  using (is_company_admin(company_id))
  with check (is_company_admin(company_id) and has_feature(company_id, 'employee_tracking'));

-- Admins see the whole list; a member sees only whether they are on it
create policy "admins or self read tracked" on public.tracked_members for select to authenticated
  using (is_company_admin(company_id) or (user_id = auth.uid() and company_role(company_id) is not null));
create policy "admins add tracked" on public.tracked_members for insert to authenticated
  with check (is_company_admin(company_id) and has_feature(company_id, 'employee_tracking'));
create policy "admins remove tracked" on public.tracked_members for delete to authenticated
  using (is_company_admin(company_id));

-- Rows are only added by record_screenshot(); nobody edits them; admins may delete
create policy "admins or self read screenshots" on public.screenshots for select to authenticated
  using (is_company_admin(company_id) or (user_id = auth.uid() and company_role(company_id) is not null));
create policy "admins delete screenshots" on public.screenshots for delete to authenticated
  using (is_company_admin(company_id));

-- Storage: private bucket, JPEG only, 3 MB a file
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('screenshots', 'screenshots', false, 3145728, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 3145728, allowed_mime_types = array['image/jpeg'];

create policy "tracked members upload screenshots" on storage.objects for insert to authenticated with check (
  bucket_id = 'screenshots'
  and public.screenshot_owner(name) = auth.uid()
  and public.tracking_active(public.screenshot_company(name), auth.uid())
);
create policy "admins or self read screenshots" on storage.objects for select to authenticated using (
  bucket_id = 'screenshots'
  and (public.is_company_admin(public.screenshot_company(name))
       or (public.screenshot_owner(name) = auth.uid() and public.company_role(public.screenshot_company(name)) is not null))
);
create policy "admins delete screenshots" on storage.objects for delete to authenticated using (
  bucket_id = 'screenshots' and public.is_company_admin(public.screenshot_company(name))
);

-- RPCs ------------------------------------------------------------------------

-- For the desktop tracker: am I tracked in my current company, and how often
create or replace function public.my_tracking() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'company_id', c.cid,
    'tracked', tracking_active(c.cid, auth.uid()),
    'interval_min', coalesce(s.interval_min, 10),
    'retention_days', coalesce(s.retention_days, 30)
  )
  from (select current_company() as cid) c
  left join tracking_settings s on s.company_id = c.cid;
$$;

-- Saves a capture the caller has just uploaded. At most one per half interval, so a tampered client can't flood it.
create or replace function public.record_screenshot(p_paths text[], p_active_seconds int, p_idle_seconds int) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid := current_company(); uid uuid := auth.uid(); s tracking_settings; p text; new_id uuid;
begin
  if uid is null or cid is null or not tracking_active(cid, uid) then raise exception 'tracking is off for you'; end if;
  select * into s from tracking_settings where company_id = cid;
  if coalesce(cardinality(p_paths), 0) not between 1 and 6 then raise exception 'invalid screenshot'; end if;
  foreach p in array p_paths loop
    if screenshot_company(p) is distinct from cid or screenshot_owner(p) is distinct from uid
       or not exists (select 1 from storage.objects o where o.bucket_id = 'screenshots' and o.name = p) then
      raise exception 'invalid screenshot path';
    end if;
  end loop;
  if exists (select 1 from screenshots where company_id = cid and user_id = uid and taken_at > now() - make_interval(secs => s.interval_min * 30)) then
    raise exception 'too soon';
  end if;
  insert into screenshots (company_id, user_id, paths, active_seconds, idle_seconds)
  values (cid, uid, p_paths, least(greatest(coalesce(p_active_seconds, 0), 0), 7200), least(greatest(coalesce(p_idle_seconds, 0), 0), 7200))
  returning id into new_id;
  return new_id;
end $$;

-- Admin dashboard: per tracked member, captures and active time in [p_from, p_to), and when they were last captured
create or replace function public.tracking_overview(p_from timestamptz, p_to timestamptz)
returns table (user_id uuid, shots bigint, active_seconds bigint, idle_seconds bigint, last_at timestamptz)
language sql stable security definer set search_path = public as $$
  select t.user_id,
         count(s.id) filter (where s.taken_at >= p_from and s.taken_at < p_to),
         coalesce(sum(s.active_seconds) filter (where s.taken_at >= p_from and s.taken_at < p_to), 0),
         coalesce(sum(s.idle_seconds) filter (where s.taken_at >= p_from and s.taken_at < p_to), 0),
         max(s.taken_at)
  from tracked_members t
  left join screenshots s on s.company_id = t.company_id and s.user_id = t.user_id
  where t.company_id = current_company() and is_admin()
  group by t.user_id;
$$;

-- Daily job -------------------------------------------------------------------

-- Expired captures (past the company's retention, or tracking turned off by plan change) and files with no row
-- (an upload whose record_screenshot failed, or a deleted company). Called by /api/tracking/cleanup with the push secret.
create or replace function public.tracking_expired(p_secret text, p_limit int default 1000)
returns table (screenshot_id uuid, name text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from push_config where secret = p_secret) then raise exception 'invalid_secret'; end if;
  return query
    (select s.id, unnest(s.paths)
     from screenshots s left join tracking_settings t on t.company_id = s.company_id
     where s.taken_at < now() - make_interval(days => coalesce(t.retention_days, 30))
     limit p_limit)
    union all
    (select null::uuid, o.name
     from storage.objects o
     where o.bucket_id = 'screenshots' and o.created_at < now() - interval '1 day'
       and not exists (select 1 from screenshots s where o.name = any (s.paths))
     limit p_limit);
end $$;
grant execute on function public.tracking_expired(text, int) to anon;

create or replace function public.tracking_forget(p_secret text, p_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from push_config where secret = p_secret) then raise exception 'invalid_secret'; end if;
  delete from screenshots where id = any (p_ids);
end $$;
grant execute on function public.tracking_forget(text, uuid[]) to anon;

-- Text-only summary of the last 24 hours to each owner and admin (no screenshots), then the storage cleanup
create or replace function public.tracking_daily() returns void
language plpgsql security definer set search_path = public as $$
declare c record; member_rows jsonb; a record; cfg push_config;
begin
  for c in
    select co.id, co.name from companies co join tracking_settings s on s.company_id = co.id
    where s.enabled and s.daily_email and has_feature(co.id, 'employee_tracking')
  loop
    select coalesce(jsonb_agg(jsonb_build_object(
             'name', coalesce(nullif(p.full_name, ''), p.username),
             'shots', x.shots, 'active_minutes', x.active / 60, 'idle_minutes', x.idle / 60)
           order by x.active desc), '[]'::jsonb)
      into member_rows
    from (
      select t.user_id,
             count(s.id) as shots,
             coalesce(sum(s.active_seconds), 0) as active,
             coalesce(sum(s.idle_seconds), 0) as idle
      from tracked_members t
      left join screenshots s on s.company_id = t.company_id and s.user_id = t.user_id and s.taken_at > now() - interval '24 hours'
      where t.company_id = c.id
      group by t.user_id
    ) x join profiles p on p.id = x.user_id;
    if jsonb_array_length(member_rows) = 0 then continue; end if;
    for a in select user_id from company_members where company_id = c.id and status = 'active' and role in ('owner', 'admin') loop
      perform email_to(a.user_id, 'tracking_digest', jsonb_build_object('company', c.name, 'members', member_rows, 'path', '/app'));
    end loop;
  end loop;

  if to_regproc('net.http_post') is null then return; end if;
  select * into cfg from push_config;
  if not found then return; end if;
  perform net.http_post(
    url := rtrim(cfg.url, '/') || '/api/tracking/cleanup',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Push-Secret', cfg.secret)
  );
end $$;
revoke execute on function public.tracking_daily() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('tm-tracking-daily', '0 6 * * *', 'select public.tracking_daily()');
  end if;
end $$;
