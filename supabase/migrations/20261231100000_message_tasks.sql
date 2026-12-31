-- Tasks made from chat messages. A task keeps a link to the message it came from (source_message_id) and that message's
-- conversation, so the discussion is one click away. The link gives no access: opening it goes through the normal
-- message rules, so someone in the project but not in a private channel sees only that the task came from a conversation.

alter table public.tasks
  add column if not exists source_message_id uuid references public.messages on delete set null,
  add column if not exists source_channel_id uuid references public.channels on delete set null;
-- Deleting a message (or a channel) looks its tasks up by these
create index if not exists tasks_source_message_idx on public.tasks (source_message_id) where source_message_id is not null;
create index if not exists tasks_source_channel_idx on public.tasks (source_channel_id) where source_channel_id is not null;

-- tasks_before from 20261223040000_p2_projects_canvas.sql, plus the source fields
create or replace function public.tasks_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare src uuid;
begin
  if tg_op = 'INSERT' then
    if new.source_message_id is not null then
      select c.id into src from messages m join channels c on c.id = m.channel_id join projects p on p.id = new.project_id
      where m.id = new.source_message_id and m.deleted_at is null and c.company_id = p.company_id
        and (auth.uid() is null or can_read(c.id));
      if src is null then raise exception 'this message isn''t available to make a task from'; end if;
    end if;
    new.source_channel_id := src;
    update projects set next_number = next_number + 1 where id = new.project_id returning next_number - 1 into new.number;
    new.reporter_id := coalesce(auth.uid(), new.reporter_id);
  else
    new.number := old.number;
    new.project_id := old.project_id;
    new.created_at := old.created_at;
    -- The source never changes; it only becomes empty when the message or channel is deleted
    if new.source_message_id is not null then new.source_message_id := old.source_message_id; end if;
    if new.source_channel_id is not null then new.source_channel_id := old.source_channel_id; end if;
    new.updated_at := now();
  end if;
  if new.assignee_id is not null and (tg_op = 'INSERT' or new.assignee_id is distinct from old.assignee_id)
     and not exists (select 1 from project_members where project_id = new.project_id and user_id = new.assignee_id) then
    raise exception 'tasks can only be assigned to people in the project';
  end if;
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then new.completed_at := now();
  elsif new.status <> 'done' then new.completed_at := null;
  else new.completed_at := old.completed_at;
  end if;
  new.labels := array(select distinct lower(trim(l)) from unnest(new.labels) l where trim(l) <> '');
  return new;
end $$;
