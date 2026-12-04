-- Matched-term relevance filter for proposal evidence matching (Dec 4, 2026).
--
-- The OR full-text query matches a candidate on ANY single shared word, so
-- a requirement was suggested answers with no topical overlap: "Name the
-- individual proposed in Requirement 7" matched the certifications answer
-- on the bare number 7 alone ("retained for 7 years"), and the deadline
-- fragment matched the data analytics answer on generic "time"/"days".
-- A suggestion now has to clear a relevance bar as well as the full-text
-- match: it must match every meaningful word of the requirement, or match
-- at least two of them covering at least p_min_fraction (default 0.25) of
-- the requirement's meaningful words. Meaningful words are the distinct
-- stemmed lexemes of the query after stop-word removal, with pure-number
-- tokens and single characters dropped (a bare "7" or "30" is not evidence
-- of topical overlap). The counts are returned as "matchedTerms" and
-- "queryTerms" so a caller can see why a candidate was kept or dropped.
--
-- Calibration against the live Test2 requirement/answer texts (hand-derived
-- from PostgreSQL's English stemming and stop list; verify in the SQL
-- Editor after applying): resume requirement vs key-personnel answer 3/7
-- (short text) or 3/12 (full RFP sentence) — kept; vs team-bios passages
-- 4/7 or 4/12 — kept; cloud migration 6/7 — kept; certifications 7/7 —
-- kept; deadline fragment vs data analytics 2/9 — dropped; "name the
-- individual" vs certifications 0/4 — dropped; page-limit requirements 0 —
-- dropped. The 0.25 default keeps every observed true positive in both
-- wordings of the resume requirement while dropping every observed false
-- positive; raise it only if live matching still surfaces junk, and lower
-- it only if a real match is dropped.
--
-- linkEvidence passes p_min_fraction 0: an explicit user choice to link a
-- specific answer is not second-guessed by the filter. matchEvidence relies
-- on the default. The extra parameter is added with a DROP of the old
-- 3-argument signature first: CREATE OR REPLACE cannot change a function's
-- argument list, so without the DROP the old unfiltered overload would
-- survive and 3-argument calls would keep hitting it. Grants are re-applied
-- after the DROP, which clears them.
begin;
drop function if exists public.pw_candidates(uuid,uuid,text);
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
    (select count(*)::int from terms tt where tt.lex=any(tsvector_to_array(strip(to_tsvector('english',a.question||' '||a.answer))))) as "matchedTerms",
    (select n from term_count) as "queryTerms",
    a.updated_at as "updatedAt"
   from public.kb_answers a where a.org_id=p.org_id and a.approved_revision=a.revision
    and exists(select 1 from public.kb_answer_citations ac where ac.answer_id=a.id)
    and not exists(select 1 from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=a.id and (d.status<>'Ready' or d.org_id<>p.org_id or (d.metadata<>'{}'::jsonb and (d.metadata->>'status'<>'approved' or nullif(d.metadata->>'expiresAt','')::date<current_date))))
    and to_tsvector('english',a.question||' '||a.answer)@@websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g'))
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

drop function if exists public.pw_source_candidates(uuid,uuid,text);
create or replace function public.pw_source_candidates(p_project uuid,p_user uuid,p_query text,p_min_fraction numeric default 0.25) returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.pw_projects;result jsonb;
begin
 p:=public.pw_require(p_project,p_user);if length(p_query) not between 1 and 2000 then raise exception 'Invalid query' using errcode='22023';end if;
 with terms as (
  select distinct lex
  from regexp_split_to_table(p_query,'[^A-Za-z0-9]+') as w,
   lateral unnest(tsvector_to_array(strip(to_tsvector('english',w)))) as lex
  where length(w)>1 and w !~ '^[0-9]+$'
 ),
 term_count as (select count(*)::int as n from terms)
 select coalesce(jsonb_agg(to_jsonb(t)),'[]') into result from (
  select "chunkId","documentId","fileName",page,section,content,sha256,relevance,"matchedTerms","queryTerms" from (
   select c.id as "chunkId",c.document_id as "documentId",d.file_name as "fileName",c.page,c.section,c.content,d.sha256,
    ts_rank(to_tsvector('english',c.content),websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g'))) as relevance,
    (select count(*)::int from terms tt where tt.lex=any(tsvector_to_array(strip(to_tsvector('english',c.content))))) as "matchedTerms",
    (select n from term_count) as "queryTerms"
   from public.kb_chunks c join public.kb_documents d on d.id=c.document_id and d.org_id=c.org_id
   where c.org_id=p.org_id and d.status='Ready'
    and to_tsvector('english',c.content)@@websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g'))
  ) ranked
  where "queryTerms">0 and ("matchedTerms"="queryTerms" or ("matchedTerms">=2 and "matchedTerms"::float/"queryTerms" >= p_min_fraction))
  order by relevance desc,"chunkId" limit 5
 ) t;return result;
end $$;
do $$ declare f record;begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='pw_source_candidates' loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);
  execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
commit;
