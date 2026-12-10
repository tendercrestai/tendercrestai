-- Dead-citation repair (Dec 9, 2026, E2E #9): an answer whose cited
-- source is unavailable (archived document, deleted chunk) cannot be
-- approved, and the draft editor silently re-saves the dead citation id
-- because its checkbox never renders for a non-Ready source, so the
-- re-cite path itself was blocked. Repair drops only the dead citations;
-- live ones stay, and approval unblocks when any remain. When none
-- remain, the answer must be re-cited from scratch. A repair that drops
-- citations clears the approval, because the approval was for the old
-- citation set. Only Archived/Failed documents count as dead: a
-- document still Uploaded, Pending or Processing is live, and repairing
-- while it processes must not delete its citations (closer fix, Dec 9,
-- 2026).
create function public.kb_answer_repair(p_org uuid, p_user uuid, p_id uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare a public.kb_answers; removed integer; remaining integer;
begin
 perform public.kb_require(p_org, p_user, array['owner', 'editor', 'reviewer']);
 perform pg_advisory_xact_lock(hashtextextended('kb-org:'||p_org::text, 0));
 select * into a from public.kb_answers where id = p_id and org_id = p_org for update;
 if not found then raise exception 'Answer not found' using errcode = 'P0002'; end if;
 delete from public.kb_answer_citations ac
 where ac.answer_id = a.id
 and (not exists (select 1 from public.kb_chunks c where c.id = ac.chunk_id)
      or exists (select 1 from public.kb_chunks c join public.kb_documents d on d.id = c.document_id where c.id = ac.chunk_id and d.status in ('Archived','Failed')));
 get diagnostics removed = row_count;
 select count(*) into remaining from public.kb_answer_citations where answer_id = a.id;
 if removed > 0 then update public.kb_answers set approved_revision = null, approved_by = null, approved_at = null where id = a.id; end if;
 insert into public.kb_audit_events(org_id, actor_id, action, target_id, revision) values(p_org, p_user, 'answer.citations-repaired', a.id, a.revision);
 return jsonb_build_object('removed', removed, 'remaining', remaining);
end $$;
revoke all on function public.kb_answer_repair(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.kb_answer_repair(uuid, uuid, uuid) to service_role;
