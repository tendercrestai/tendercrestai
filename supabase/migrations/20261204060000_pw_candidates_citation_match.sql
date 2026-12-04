-- pw_candidates: match approved answers through their citations, and stop
-- treating draft metadata as unusable (Dec 4, 2026 live check, Gap 1).
--
-- Gap 1: REQ-E554D57FC070 ("Each resume must show experience, years, and
-- federal work") returned no key-personnel approved answer, although one
-- exists and cites team bios p.1. Verified against real PostgreSQL with
-- the 20261204020000 function and the live test documents: the relevance
-- filter is NOT the cause for any plausible answer text (names-only 3/7,
-- bio summary 4/7, full bios 4/7 on the short requirement text, all kept).
-- Two real gates were reproduced instead:
--
-- 1. A terse answer shares no vocabulary with the requirement, so the
--    OR full-text match on question+answer fails. An approved answer's
--    evidence IS its citations: the candidate text is now question +
--    answer + the concatenated text of every cited chunk, and
--    matchedTerms is computed over the same combined text. A terse
--    names-and-titles answer citing the team-bios chunk now matches
--    4/7 on the resume requirement. The fraction bar still applies, so
--    the change is recall-only: an answer is suggested when its evidence
--    is on-topic even if its own wording is terse. Ranking (ts_rank) is
--    unchanged and still uses the answer's own text, so citation-only
--    matches rank below direct ones.
-- 2. The metadata gate blocked any answer citing a document whose
--    metadata status was not 'approved' — including 'draft'. Draft
--    metadata is an unreviewed governance record, not unusable content,
--    and a document with NO metadata at all was citable, so filling in
--    metadata made a document strictly harder to cite than leaving it
--    blank. Only 'archived'/'expired' metadata (or a past expiresAt)
--    now blocks. proposal-core expired() changes in the same way, so a
--    suggested answer is never refused as expired at acceptance.
--
-- The approved_revision gate is unchanged and intentional: an answer
-- edited after approval must be re-approved before it can be suggested
-- again. If the live answer still does not appear after this migration,
-- check that row (revision vs approved_revision) in the SQL Editor.
begin;
drop function if exists public.pw_candidates(uuid,uuid,text,numeric);
create or replace function public.pw_candidates(p_project uuid,p_user uuid,p_query text,p_min_fraction numeric default 0.25) returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.pw_projects;result jsonb;
begin
 p:=public.pw_require(p_project,p_user);if length(p_query) not between 1 and 2000 then raise exception 'Invalid query' using errcode='22023';end if;
 perform public.kb_discovery_admit(p.org_id,p_user);
 with terms as (
  select distinct lex
  from regexp_split_to_table(p_query,'[^A-Za-z0-9]+') as w,
   lateral unnest(tsvector_to_array(strip(to_tsvector('english',w)))) as lex
  where length(w)>1 and w !~ '^[0-9]+$'
 ),
 term_count as (select count(*)::int as n from terms)
 select coalesce(jsonb_agg(to_jsonb(t)),'[]') into result from (
  select "answerId",question,text,revision,citations,relevance,"matchedTerms","queryTerms" from (
   select a.id as "answerId",a.question,a.answer as text,a.revision,
    (select jsonb_agg(jsonb_build_object('id',c.id,'documentId',d.id,'fileName',d.file_name,'page',c.page,'section',c.section,'quote',c.content,'sha256',d.sha256,'metadata',d.metadata) order by c.id)
     from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id and c.org_id=ac.org_id join public.kb_documents d on d.id=c.document_id and d.org_id=c.org_id where ac.answer_id=a.id and ac.org_id=p.org_id) as citations,
    ts_rank(to_tsvector('english',a.question||' '||a.answer),websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g'))) as relevance,
    (select count(*)::int from terms tt where tt.lex=any(tsvector_to_array(strip(to_tsvector('english',a.question||' '||a.answer||' '||coalesce(a.cite_text,'')))))) as "matchedTerms",
    (select n from term_count) as "queryTerms",
    a.updated_at as "updatedAt"
   from (
    select a.*,(select string_agg(c.content,' ') from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id and c.org_id=ac.org_id where ac.answer_id=a.id and ac.org_id=p.org_id) as cite_text
    from public.kb_answers a where a.org_id=p.org_id and a.approved_revision=a.revision
   ) a
   where exists(select 1 from public.kb_answer_citations ac where ac.answer_id=a.id)
    and not exists(select 1 from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=a.id and (d.status<>'Ready' or d.org_id<>p.org_id or (d.metadata<>'{}'::jsonb and ((d.metadata->>'status') in ('archived','expired') or nullif(d.metadata->>'expiresAt','')::date<current_date))))
    and (to_tsvector('english',a.question||' '||a.answer)@@websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g'))
     or to_tsvector('english',coalesce(a.cite_text,''))@@websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g')))
  ) ranked
  where "queryTerms">0 and ("matchedTerms"="queryTerms" or ("matchedTerms">=2 and "matchedTerms"::float/"queryTerms" >= p_min_fraction))
  order by relevance desc,ranked."updatedAt" desc,"answerId" limit 10
 ) t;return result;
end $$;
do $$ declare f record;begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='pw_candidates' loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);
  execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
commit;
