-- @mentions in task comments. The people are read from the comment itself (@username, as in messages), so a client can't
-- notify anyone else, and only people who can open the project are told. They get a saved notification and a push.

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('task_assigned', 'task_status', 'task_blocked', 'task_due', 'task_overdue', 'project_report', 'task_mention'));

-- The company's members whose @username is in the text. A "." or "-" after the username is punctuation.
create or replace function public.comment_mentions(p_body text, p_company uuid) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct p.id), '{}')
  from regexp_matches(p_body, '(?:^|\s)@([\w.-]+)', 'g') m
  join profiles p on left(lower(m[1]), length(p.username)) = lower(p.username) and substr(m[1], length(p.username) + 1) ~ '^[.-]*$'
  join company_members c on c.user_id = p.id and c.company_id = p_company and c.status = 'active';
$$;
revoke execute on function public.comment_mentions(text, uuid) from public, anon, authenticated;

-- task_comments_after from 20261231140000_task_details.sql, plus mentions. Someone mentioned hears once, about the mention.
-- An edit only tells the people it adds.
create or replace function public.task_comments_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare t tasks; p projects; recips uuid[]; mentioned uuid[]; actor text; tkey text;
begin
  select * into t from tasks where id = new.task_id;
  select * into p from projects where id = t.project_id;
  actor := coalesce(push_name(new.user_id), 'Someone');
  tkey := p.key || '-' || t.number;
  mentioned := comment_mentions(new.body, p.company_id);
  if tg_op = 'UPDATE' then
    mentioned := array(select unnest(mentioned) except select unnest(comment_mentions(old.body, p.company_id)));
  end if;
  perform task_notify(array_remove(mentioned, new.user_id), 'task_mention', t.id, actor || ' mentioned you on ' || tkey, left(new.body, 400));
  if tg_op = 'UPDATE' then return null; end if;

  select array_agg(distinct u) into recips from unnest(t.assignee_ids || t.reporter_id) u
  where u is not null and u <> new.user_id and u <> all (mentioned)
    and not exists (select 1 from profiles where id = u and dnd_until > now());
  perform push_to(recips, jsonb_build_object(
    'kind', 'message',
    'title', actor || ' commented on ' || tkey,
    'body', left(new.body, 400),
    'tag', 'task-comment:' || new.id,
    'icon', (select avatar_url from profiles where id = new.user_id),
    'url', '/?task=' || t.id
  ));
  return null;
end $$;
drop trigger if exists task_comments_after_edit on public.task_comments;
create trigger task_comments_after_edit after update of body on public.task_comments
  for each row when (new.body is distinct from old.body) execute function public.task_comments_after();
