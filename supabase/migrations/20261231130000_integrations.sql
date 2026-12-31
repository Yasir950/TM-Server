-- Google Calendar, Google Drive and GitHub. Run after 20261231120000_project_analytics.sql. See docs/integrations.md.
--
-- * Everything is off until a workspace admin turns it on (integration_settings).
-- * Calendar: a person connects their own Google account. Meetings they're invited to are copied to their calendar by
--   /api/integrations/calendar/sync, which this file calls through pg_net when a meeting changes (calendar_queue), and
--   again every 5 minutes for anything that failed. Their refresh token is encrypted by the app before it is stored
--   (integration_tokens), and no client can read that table.
-- * Drive: files are picked in the browser. Nothing is stored here but the on/off setting.
-- * GitHub: a workspace admin proves on GitHub that they administer a repository, then chooses the ones to follow. Signed
--   webhooks then link pull requests, issues and commits that mention a task's key (WEB-12) to the task (task_links),
--   and can post to a channel. No GitHub token is stored.

create table public.integration_settings (
  company_id uuid not null references public.companies on delete cascade,
  provider text not null check (provider in ('google_calendar', 'google_drive', 'github')),
  enabled boolean not null default false,
  -- Only admins ever connect GitHub
  who_can_connect text not null default 'members' check (who_can_connect in ('admins', 'members')),
  primary key (company_id, provider)
);

create table public.calendar_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  email text not null default '',
  -- error: Google no longer accepts the connection, so the person has to connect again
  status text not null default 'active' check (status in ('active', 'error')),
  last_sync_at timestamptz,
  created_at timestamptz not null default now(),
  unique (company_id, user_id)
);

create table public.integration_tokens (
  account_id uuid primary key references public.calendar_accounts on delete cascade,
  refresh_token text not null
);

-- A sign-in at Google or GitHub that hasn't come back yet. Only the state's hash is kept; it works once, for 10 minutes.
create table public.integration_states (
  hash text primary key,
  company_id uuid not null references public.companies on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  provider text not null,
  verifier text not null,
  expires_at timestamptz not null default now() + interval '10 minutes'
);

-- What was copied to whose calendar, and a hash of it, so unchanged events aren't sent again. No foreign key to
-- meetings: a deleted meeting's events still have to be removed.
create table public.calendar_events (
  account_id uuid not null references public.calendar_accounts on delete cascade,
  meeting_id uuid not null,
  hash text not null,
  primary key (account_id, meeting_id)
);
create index calendar_events_meeting_idx on public.calendar_events (meeting_id);

create table public.calendar_queue (
  meeting_id uuid primary key,
  -- Goes up when the meeting changes again while it is being copied, so that change isn't lost
  version int not null default 1,
  attempts int not null default 0,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.github_repos (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies on delete cascade,
  repo_id bigint not null,
  full_name text not null,
  enabled boolean not null default false,
  -- Followed at least once: from then on every admin of the workspace sees it, not just the one who connected it
  shared boolean not null default false,
  channel_id uuid references public.channels on delete set null,
  -- The admin who showed on GitHub that they administer it. Channel messages are posted on their behalf.
  connected_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  unique (company_id, repo_id)
);
create index github_repos_repo_idx on public.github_repos (repo_id) where enabled;

create table public.github_deliveries (
  id text primary key,
  created_at timestamptz not null default now()
);

create table public.task_links (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks on delete cascade,
  kind text not null check (kind in ('pull_request', 'issue', 'commit')),
  url text not null,
  -- "#42" or a short commit id
  ref text not null,
  repo text not null,
  title text not null,
  state text not null default '' check (state in ('', 'open', 'draft', 'merged', 'closed')),
  author text not null default '',
  updated_at timestamptz not null default now(),
  unique (task_id, url)
);

-- Who may do what ---------------------------------------------------------------------------------------------------

create or replace function public.integration_allowed(p_company uuid, p_user uuid, p_provider text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from integration_settings s
    join company_members m on m.company_id = s.company_id and m.user_id = p_user and m.status = 'active'
    where s.company_id = p_company and s.provider = p_provider and s.enabled
      and (m.role in ('owner', 'admin') or (m.role = 'member' and s.who_can_connect = 'members' and p_provider <> 'github')));
$$;

-- Called with the person's own session before they are sent to Google or GitHub
create or replace function public.start_integration(p_provider text, p_hash text, p_verifier text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not integration_allowed(current_company(), auth.uid(), p_provider) then raise exception 'this integration is turned off, or only admins can connect it'; end if;
  if length(p_hash) <> 64 or length(p_verifier) not between 43 and 128 then raise exception 'invalid request'; end if;
  delete from integration_states where expires_at < now() or (user_id = auth.uid() and provider = p_provider);
  insert into integration_states (hash, company_id, user_id, provider, verifier) values (p_hash, current_company(), auth.uid(), p_provider, p_verifier);
end $$;

-- Server only: uses up a state. Nothing if it is unknown, old, or the person has lost access meanwhile
create or replace function public.finish_integration(p_provider text, p_hash text) returns table (company_id uuid, user_id uuid, verifier text)
language sql security definer set search_path = public as $$
  with used as (delete from integration_states s where s.hash = p_hash and s.provider = p_provider returning s.*)
  select u.company_id, u.user_id, u.verifier from used u where u.expires_at > now() and integration_allowed(u.company_id, u.user_id, p_provider);
$$;

create or replace function public.integration_settings_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then new.company_id := old.company_id; new.provider := old.provider; end if;
  if new.provider = 'github' then new.who_can_connect := 'admins'; end if;
  return new;
end $$;
create trigger integration_settings_before before insert or update on public.integration_settings
  for each row execute function public.integration_settings_before();

-- Admins choose which repositories to follow and where to post. Security invoker: the checks are for clients' own writes.
create or replace function public.github_repos_before() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  new.shared := old.shared or new.enabled;
  if (new.id, new.company_id, new.repo_id, new.full_name, new.connected_by, new.created_at)
     is distinct from (old.id, old.company_id, old.repo_id, old.full_name, old.connected_by, old.created_at) then raise exception 'only the channel and whether it is followed can be changed'; end if;
  if new.channel_id is not null and new.channel_id is distinct from old.channel_id
     and not exists (select 1 from channels c where c.id = new.channel_id and c.company_id = new.company_id and c.kind <> 'dm' and not c.archived and is_member(c.id)) then
    raise exception 'pick a channel you belong to';
  end if;
  return new;
end $$;
create trigger github_repos_before before update on public.github_repos
  for each row execute function public.github_repos_before();

-- Someone who leaves or is deactivated keeps no connection to the workspace
create or replace function public.member_integrations_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.status = 'active' and new.role <> 'guest' then return null; end if;
  delete from calendar_accounts where company_id = old.company_id and user_id = old.user_id;
  update github_repos set channel_id = null, connected_by = null where company_id = old.company_id and connected_by = old.user_id;
  return null;
end $$;
create trigger member_integrations_after after update of status, role or delete on public.company_members
  for each row execute function public.member_integrations_after();

-- Calendar ----------------------------------------------------------------------------------------------------------

create or replace function public.poke_calendar_sync() returns void
language plpgsql security definer set search_path = public as $$
declare cfg push_config;
begin
  if to_regproc('net.http_post') is null then return; end if;
  select * into cfg from push_config;
  if not found then return; end if;
  perform net.http_post(
    url := rtrim(cfg.url, '/') || '/api/integrations/calendar/sync',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Push-Secret', cfg.secret)
  );
end $$;

create or replace function public.queue_calendar(p_meeting uuid) returns void
language plpgsql security definer set search_path = public as $$
declare fresh boolean;
begin
  -- Most workspaces have nobody connected: nothing to do then
  if not exists (select 1 from calendar_events where meeting_id = p_meeting)
     and not exists (select 1 from meetings m join channels c on c.id = m.channel_id join calendar_accounts a on a.company_id = c.company_id
                     where m.id = p_meeting) then return; end if;
  insert into calendar_queue (meeting_id) values (p_meeting)
    on conflict (meeting_id) do update set version = calendar_queue.version + 1, attempts = 0, claimed_at = null
    returning version = 1 into fresh;
  -- One call for a meeting and all its invitees; it runs after the transaction, so it sees them all
  if fresh then perform poke_calendar_sync(); end if;
end $$;

create or replace function public.meetings_calendar_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op <> 'UPDATE' or (new.title, new.description, new.starts_at, new.duration_minutes, new.cancelled_at)
     is distinct from (old.title, old.description, old.starts_at, old.duration_minutes, old.cancelled_at) then
    perform queue_calendar(coalesce(new.id, old.id));
  end if;
  return null;
end $$;
create trigger meetings_calendar_after after insert or update or delete on public.meetings
  for each row execute function public.meetings_calendar_after();

create or replace function public.meeting_invitees_calendar_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform queue_calendar(coalesce(new.meeting_id, old.meeting_id));
  return null;
end $$;
create trigger meeting_invitees_calendar_after after insert or update or delete on public.meeting_invitees
  for each row execute function public.meeting_invitees_calendar_after();

-- Server only: the next meetings to copy. One left claimed for 5 minutes was interrupted, and is handed out again.
create or replace function public.claim_calendar(p_limit int default 10) returns table (meeting_id uuid, version int)
language sql security definer set search_path = public as $$
  update calendar_queue q set claimed_at = now(), attempts = q.attempts + 1
  where q.meeting_id in (select c.meeting_id from calendar_queue c where c.claimed_at is null or c.claimed_at < now() - interval '5 minutes'
                         order by c.created_at limit p_limit for update skip locked)
  returning q.meeting_id, q.version;
$$;

-- Server only: done with it, unless it changed meanwhile. A failure stays claimed, so it is retried 5 minutes later, up to 10 times.
create or replace function public.finish_calendar(p_meeting uuid, p_version int, p_ok boolean) returns void
language sql security definer set search_path = public as $$
  delete from calendar_queue where meeting_id = p_meeting and version = p_version and (p_ok or attempts >= 10);
$$;

-- Server only: saves a connection and queues the person's coming meetings
create or replace function public.save_calendar_account(p_id uuid, p_company uuid, p_user uuid, p_email text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare m uuid;
begin
  delete from calendar_accounts where company_id = p_company and user_id = p_user;
  insert into calendar_accounts (id, company_id, user_id, email) values (p_id, p_company, p_user, p_email);
  insert into integration_tokens (account_id, refresh_token) values (p_id, p_token);
  for m in select mt.id from meetings mt join channels c on c.id = mt.channel_id join meeting_invitees i on i.meeting_id = mt.id and i.user_id = p_user
           where c.company_id = p_company and mt.cancelled_at is null and mt.starts_at > now() order by mt.starts_at limit 200 loop
    perform queue_calendar(m);
  end loop;
end $$;

create or replace function public.integrations_upkeep() returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from calendar_queue where claimed_at is null or claimed_at < now() - interval '5 minutes') then perform poke_calendar_sync(); end if;
  delete from github_deliveries where created_at < now() - interval '7 days';
  delete from integration_states where expires_at < now();
end $$;

-- GitHub ------------------------------------------------------------------------------------------------------------

-- Server only: the repositories an admin showed they administer. Those they no longer do are dropped.
create or replace function public.save_github_repos(p_company uuid, p_user uuid, p_repos jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from github_repos where company_id = p_company and connected_by = p_user
    and repo_id not in (select (r ->> 'id')::bigint from jsonb_array_elements(p_repos) r);
  insert into github_repos (company_id, repo_id, full_name, connected_by)
  select p_company, (r ->> 'id')::bigint, r ->> 'full_name', p_user from jsonb_array_elements(p_repos) r
  on conflict (company_id, repo_id) do update set full_name = excluded.full_name,
    connected_by = case when github_repos.shared then coalesce(github_repos.connected_by, excluded.connected_by) else excluded.connected_by end;
end $$;

-- Server only, for webhooks whose signature the app has checked.
-- p_items: [{kind, url, ref, title, state, author, text}], where text is what to look for task keys in. p_post: the message for the
-- repository's channel, or null. Returns how many task links were saved.
create or replace function public.github_event(p_delivery text, p_repo bigint, p_name text, p_items jsonb, p_post text) returns int
language plpgsql security definer set search_path = public as $$
declare r github_repos; n int := 0; k int;
begin
  insert into github_deliveries (id) values (p_delivery) on conflict do nothing;
  if not found then return 0; end if;
  update github_repos set full_name = p_name where repo_id = p_repo and full_name <> p_name;
  for r in select g.* from github_repos g join integration_settings s on s.company_id = g.company_id and s.provider = 'github' and s.enabled
           where g.repo_id = p_repo and g.enabled loop
    insert into task_links (task_id, kind, url, ref, repo, title, state, author)
    select distinct on (t.id, i ->> 'url') t.id, i ->> 'kind', i ->> 'url', i ->> 'ref', p_name, left(i ->> 'title', 300), i ->> 'state', left(i ->> 'author', 100)
    from jsonb_array_elements(p_items) i
    cross join lateral regexp_matches(upper(left(i ->> 'text', 20000)), '(?:^|[^A-Z0-9])([A-Z][A-Z0-9]{0,9})-([0-9]{1,7})(?![A-Z0-9])', 'g') m
    join projects p on p.company_id = r.company_id and p.key = m[1] and not p.archived
    join tasks t on t.project_id = p.id and t.number = m[2]::int
    on conflict (task_id, url) do update set title = excluded.title, state = excluded.state, updated_at = now();
    get diagnostics k = row_count;
    n := n + k;
    -- A pull request or issue already linked follows its state even when the key has been edited out
    update task_links l set state = i ->> 'state', title = left(i ->> 'title', 300), updated_at = now()
    from jsonb_array_elements(p_items) i, tasks t, projects p
    where l.url = i ->> 'url' and t.id = l.task_id and p.id = t.project_id and p.company_id = r.company_id
      and (l.state, l.title) is distinct from (i ->> 'state', left(i ->> 'title', 300));
    if p_post is not null and r.channel_id is not null and r.connected_by is not null
       and exists (select 1 from channels where id = r.channel_id and not archived)
       and exists (select 1 from channel_members where channel_id = r.channel_id and user_id = r.connected_by) then
      -- A refused message (a plan limit, say) must not lose the links above
      begin
        insert into messages (channel_id, user_id, body, bot_name) values (r.channel_id, r.connected_by, p_post, 'GitHub');
      exception when others then raise warning 'github message failed for %: %', r.id, sqlerrm;
      end;
    end if;
  end loop;
  return n;
end $$;

-- RLS ---------------------------------------------------------------------------------------------------------------

alter table public.integration_settings enable row level security;
create policy "integration settings readable" on public.integration_settings for select to authenticated using (coalesce(company_role(company_id), 'guest') <> 'guest');
create policy "admins add integration settings" on public.integration_settings for insert to authenticated with check (is_company_admin(company_id));
create policy "admins edit integration settings" on public.integration_settings for update to authenticated using (is_company_admin(company_id));

-- Disconnecting goes through the app, which also removes the copied events and Google's permission
alter table public.calendar_accounts enable row level security;
create policy "own calendar account, or as admin" on public.calendar_accounts for select to authenticated using (user_id = auth.uid() or is_company_admin(company_id));
revoke insert, update, delete on public.calendar_accounts from anon, authenticated;

-- An admin's repositories may be private ones other admins don't know of: those show only once they are followed
alter table public.github_repos enable row level security;
create policy "admins see github repos" on public.github_repos for select to authenticated using (is_company_admin(company_id) and (shared or connected_by = auth.uid()));
create policy "admins edit github repos" on public.github_repos for update to authenticated using (is_company_admin(company_id));
create policy "admins delete github repos" on public.github_repos for delete to authenticated using (is_company_admin(company_id));
revoke insert on public.github_repos from anon, authenticated;

alter table public.task_links enable row level security;
create policy "task links readable" on public.task_links for select to authenticated
  using (exists (select 1 from tasks t where t.id = task_id and can_access_project(t.project_id)));
revoke insert, update, delete on public.task_links from anon, authenticated;

do $$
declare t text; f text;
begin
  foreach t in array array['integration_tokens', 'integration_states', 'calendar_events', 'calendar_queue', 'github_deliveries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
  foreach f in array array['integration_allowed(uuid, uuid, text)', 'finish_integration(text, text)', 'poke_calendar_sync()', 'queue_calendar(uuid)',
    'claim_calendar(int)', 'finish_calendar(uuid, int, boolean)', 'save_calendar_account(uuid, uuid, uuid, text, text)', 'integrations_upkeep()',
    'save_github_repos(uuid, uuid, jsonb)', 'github_event(text, bigint, text, jsonb, text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.task_links;
  end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('tm-integrations', '*/5 * * * *', 'select public.integrations_upkeep()');
  end if;
end $$;
revoke execute on function public.start_integration(text, text, text) from public, anon;
grant execute on function public.start_integration(text, text, text) to authenticated;
