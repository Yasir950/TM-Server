-- P2 messaging fixes from the December 2026 audit.
--
-- Thread reply counters follow deletions. bump_reply_count() only ever added one per reply, so deleting a reply
-- (a soft delete: deleted_at is set and the text cleared) left "2 replies" on a thread with one. A parent's
-- reply_count and last_reply_at are now recounted from its live replies whenever a reply is soft-deleted,
-- restored or removed outright (retention, cascades). Existing counters are corrected once at the end.

create or replace function public.recount_replies(p_parent uuid) returns void
language sql security definer set search_path = public as $$
  update messages p
     set reply_count = r.n, last_reply_at = r.last
    from (select count(*)::int as n, max(created_at) as last
            from messages where parent_id = p_parent and deleted_at is null) r
   where p.id = p_parent
     and (p.reply_count is distinct from r.n or p.last_reply_at is distinct from r.last);
$$;
revoke execute on function public.recount_replies(uuid) from public, anon, authenticated;

create or replace function public.reply_deleted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if old.parent_id is not null then perform recount_replies(old.parent_id); end if;
    return old;
  end if;
  if new.parent_id is not null and (new.deleted_at is null) is distinct from (old.deleted_at is null) then
    perform recount_replies(new.parent_id);
  end if;
  return new;
end $$;

drop trigger if exists messages_reply_deleted on public.messages;
create trigger messages_reply_deleted after update of deleted_at on public.messages
for each row execute function public.reply_deleted();
drop trigger if exists messages_reply_removed on public.messages;
create trigger messages_reply_removed after delete on public.messages
for each row execute function public.reply_deleted();

-- One-time fix for threads whose replies were deleted before this migration
update messages p
   set reply_count = r.n, last_reply_at = r.last
  from (select t.id, count(c.id)::int as n, max(c.created_at) as last
          from messages t
          left join messages c on c.parent_id = t.id and c.deleted_at is null
         where t.reply_count > 0
         group by t.id) r
 where p.id = r.id
   and (p.reply_count is distinct from r.n or p.last_reply_at is distinct from r.last);
