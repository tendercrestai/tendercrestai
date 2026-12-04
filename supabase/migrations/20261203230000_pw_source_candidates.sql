-- Source-passage candidates for the proposal workspace (Dec 3, 2026).
--
-- The workspace Evidence tab could only suggest approved organization
-- answers (pw_candidates). A user whose Knowledge Library held the
-- supporting documents but no approved answer yet got nothing back, and
-- the failure message told them to add documents that were already there.
--
-- pw_source_candidates mirrors pw_candidates over kb_chunks instead of
-- kb_answers: full-text rank over the extracted text of Ready documents
-- in the same organization, top 5 passages. The caller (proposals
-- matchEvidence) labels each row an unapproved source passage; a human
-- must still accept each mapping before it is used, and nothing here
-- marks anything compliant.
--
-- Admission is NOT charged a second time here: matchEvidence already
-- calls pw_candidates in the same request, which performs
-- kb_discovery_admit once. A second admit would double-charge the
-- discovery quota and could trip the 60/minute user limit when matching
-- many requirements in one session. Project membership is still
-- enforced by pw_require below.
create function public.pw_source_candidates(p_project uuid,p_user uuid,p_query text) returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.pw_projects;result jsonb;
begin
 p:=public.pw_require(p_project,p_user);if length(p_query) not between 1 and 2000 then raise exception 'Invalid query' using errcode='22023';end if;
 select coalesce(jsonb_agg(to_jsonb(t)),'[]') into result from (
  select c.id as "chunkId",c.document_id as "documentId",d.file_name as "fileName",c.page,c.section,c.content,d.sha256,
   ts_rank(to_tsvector('english',c.content),websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g'))) as relevance
  from public.kb_chunks c join public.kb_documents d on d.id=c.document_id and d.org_id=c.org_id
  where c.org_id=p.org_id and d.status='Ready'
   and to_tsvector('english',c.content)@@websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g'))
  order by relevance desc,c.id limit 5
 ) t;return result;
end $$;

do $$ declare f record;begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='pw_source_candidates' loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);
  execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
commit;
