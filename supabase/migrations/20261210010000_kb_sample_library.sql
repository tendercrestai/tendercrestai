-- Sample library (seed-the-library, Slice 3, Dec 10, 2026).
--
-- *** APPLY BEFORE MERGING THE CODE THAT USES IT. *** The Knowledge Base
-- list/library selects and the workspace candidate functions read
-- is_sample / "isSample" below; until this migration is applied those
-- calls fail with a missing-column error (the handler reports it as
-- "a referenced column does not exist"). Apply in the Supabase dashboard
-- SQL Editor, as with every other migration in this directory. Do NOT
-- apply to production unasked outside that review step.
--
-- What it adds:
--  * kb_documents.is_sample / kb_answers.is_sample (boolean, default
--    false). The marker is a column, not a filename convention, so a
--    real source can never be mistaken for sample content (and a sample
--    row can never lose its label by being renamed).
--  * kb_sample_load: inserts the five fictional sample documents (status
--    Ready, with caller-supplied 1536-dim chunk embeddings) and the
--    approved sample answers citing them, in one transaction. It is the
--    ONLY approval bypass in the product and only for this fictional
--    demo data: answers are created approved (approved_revision = 0,
--    in_library = true) with citations to sample chunks, and every
--    title/question/answer is required to contain 'SAMPLE'. A second
--    call returns the already-loaded set instead of duplicating it.
--  * kb_sample_remove: deletes every sample source, chunk, job, answer
--    and citation for the org, and sweeps in-flight proposal projects:
--    accepted sample mappings become rejected+stale (never silently
--    real), sample-drafted sections go back to 'changes requested',
--    final sign-off is cleared, and the project revision is bumped so
--    in-flight editors reload instead of overwriting the sweep with
--    stale state. The sweep is recorded in pw_revisions/pw_events.
--    Storage objects are deleted by the API handler after this call
--    returns their paths; SQL cannot reach Storage.
--  * "isSample" passthrough in pw_candidates, pw_source_candidates,
--    kb_search, kb_search_filtered and kb_browse (documents, answers and
--    excerpts branches), so the matcher, the KB page and the library all
--    see the flag. Signatures are unchanged, so CREATE OR REPLACE keeps
--    existing grants; the grant loops below re-assert them anyway.
--  * Partial indexes on is_sample for the load/status checks.
--
-- No change to the hard evidence gate: sample answers are approved
-- evidence like any other approved answer for drafting, and the
-- submission block lives in the application (proposal-core
-- sampleBlockers, enforced at sign-off, final export, send and
-- emailed-draft submission), not in this migration.
begin;

alter table public.kb_documents add column is_sample boolean not null default false;
alter table public.kb_answers add column is_sample boolean not null default false;
create index kb_documents_sample on public.kb_documents(org_id) where is_sample;
create index kb_answers_sample on public.kb_answers(org_id) where is_sample;

create function public.kb_sample_load(p_org uuid, p_user uuid, p_documents jsonb, p_answers jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  d jsonb; a jsonb; c jsonb; doc_id uuid; ans_id uuid; cite_chunk_id uuid;
  i integer; j integer; chunk_count integer; ord integer;
  docs_out jsonb := '[]'; ans_out jsonb := '[]';
  uuid_re text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  perform public.kb_require(p_org, p_user, array['owner', 'editor']);
  perform pg_advisory_xact_lock(hashtextextended('kb-org:' || p_org::text, 0));
  perform public.kb_charge(p_org, p_user, 'answer');
  if jsonb_typeof(p_documents) <> 'array' or jsonb_array_length(p_documents) <> 5 then
    raise exception 'Sample library is five documents' using errcode = '22023';
  end if;
  if jsonb_typeof(p_answers) <> 'array' or jsonb_array_length(p_answers) < 1 or jsonb_array_length(p_answers) > 10 then
    raise exception 'Sample library is one to ten answers' using errcode = '22023';
  end if;
  -- Idempotent: a second click returns what is already loaded, never a duplicate set.
  if exists(select 1 from public.kb_documents where org_id = p_org and is_sample) then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'file_name', file_name) order by file_name), '[]')
      into docs_out from public.kb_documents where org_id = p_org and is_sample;
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'question', question) order by question), '[]')
      into ans_out from public.kb_answers where org_id = p_org and is_sample;
    return jsonb_build_object('loaded', false, 'existing', true, 'documents', docs_out, 'answers', ans_out);
  end if;
  i := 0;
  for d in select value from jsonb_array_elements(p_documents) loop
    if jsonb_typeof(d) <> 'object'
      or (d->>'id') is null or (d->>'id') !~ uuid_re
      or (d->>'file_name') is null or strpos(d->>'file_name', 'SAMPLE') = 0
      or (d->>'sha256') is null or (d->>'sha256') !~ '^[a-f0-9]{64}$'
      or (d->>'storage_path') is null or (d->>'storage_path') <> p_org::text || '/' || (d->>'id') || '/source.txt'
      or (d->>'size') is null or (d->>'size')::integer < 1 or (d->>'size')::integer > 10485760
      or jsonb_typeof(d->'chunks') <> 'array' or jsonb_array_length(d->'chunks') < 1 or jsonb_array_length(d->'chunks') > 80
    then raise exception 'Invalid sample document' using errcode = '22023'; end if;
    doc_id := (d->>'id')::uuid;
    insert into public.kb_documents(id, org_id, uploaded_by, file_name, extension, mime_type, size_bytes, sha256, storage_path, status, is_sample)
      values(doc_id, p_org, p_user, d->>'file_name', 'txt', 'text/plain', (d->>'size')::integer, d->>'sha256', d->>'storage_path', 'Ready', true);
    j := 0;
    for c in select value from jsonb_array_elements(d->'chunks') loop
      if jsonb_typeof(c) <> 'object'
        or (c->>'content') is null or length(btrim(c->>'content')) < 1 or length(c->>'content') > 1500
        or jsonb_typeof(c->'embedding') <> 'array' or jsonb_array_length(c->'embedding') <> 1536
        or (c->>'segment_id') is null or length(c->>'segment_id') > 100
        or (c->>'start_offset') is null or (c->>'start_offset')::integer < 0
        or ((c->>'page') is not null and (c->>'page')::integer < 1)
      then raise exception 'Invalid sample chunk' using errcode = '22023'; end if;
      insert into public.kb_chunks(org_id, document_id, ordinal, content, page, section, segment_id, start_offset, embedding)
        values(p_org, doc_id, j, c->>'content', (c->>'page')::integer, nullif(c->>'section', ''), c->>'segment_id', (c->>'start_offset')::integer, (c->'embedding')::text::extensions.vector);
      j := j + 1;
    end loop;
    docs_out := docs_out || jsonb_build_object('id', doc_id, 'file_name', d->>'file_name');
    i := i + 1;
  end loop;
  for a in select value from jsonb_array_elements(p_answers) loop
    if jsonb_typeof(a) <> 'object'
      or (a->>'question') is null or strpos(a->>'question', 'SAMPLE') = 0
      or (a->>'answer') is null or strpos(a->>'answer', 'SAMPLE') = 0
      or (a->>'category') is null or (a->>'category') not in ('Mission', 'Programs', 'Budget', 'Team', 'Outcomes', 'Compliance', 'Other')
      or (a->>'document_id') is null or (a->>'document_id') !~ uuid_re
      or jsonb_typeof(a->'chunk_ordinals') <> 'array' or jsonb_array_length(a->'chunk_ordinals') < 1 or jsonb_array_length(a->'chunk_ordinals') > 10
    then raise exception 'Invalid sample answer' using errcode = '22023'; end if;
    doc_id := (a->>'document_id')::uuid;
    if not exists(select 1 from public.kb_documents where id = doc_id and org_id = p_org and is_sample) then
      raise exception 'Sample answer cites an unknown sample document' using errcode = '22023';
    end if;
    select count(*) into chunk_count from public.kb_chunks where document_id = doc_id;
    for ord in select (value)::text::integer from jsonb_array_elements(a->'chunk_ordinals') loop
      if ord < 0 or ord >= chunk_count then raise exception 'Sample answer cites an unknown chunk' using errcode = '22023'; end if;
    end loop;
    -- The only approval bypass in the product, and only for this
    -- fictional demo data: the answer is approved at write time by its
    -- loader, with citations to sample chunks, and is_sample travels
    -- with it into every mapping and draft built from it.
    insert into public.kb_answers(org_id, question, answer, revision, approved_revision, approved_by, approved_at, updated_by, category, in_library, is_sample)
      values(p_org, btrim(a->>'question'), btrim(a->>'answer'), 0, 0, p_user, now(), p_user, a->>'category', true, true)
      returning id into ans_id;
    for ord in select (value)::text::integer from jsonb_array_elements(a->'chunk_ordinals') loop
      select id into cite_chunk_id from public.kb_chunks where document_id = doc_id and ordinal = ord;
      insert into public.kb_answer_citations(answer_id, chunk_id, org_id) values(ans_id, cite_chunk_id, p_org);
    end loop;
    ans_out := ans_out || jsonb_build_object('id', ans_id, 'question', a->>'question');
  end loop;
  insert into public.kb_audit_events(org_id, actor_id, action, target_id)
    values(p_org, p_user, 'sample.loaded', (docs_out->0->>'id')::uuid);
  return jsonb_build_object('loaded', true, 'existing', false, 'documents', docs_out, 'answers', ans_out);
end $$;

create function public.kb_sample_remove(p_org uuid, p_user uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  removed_docs jsonb := '[]'; removed_answers integer := 0; projects_updated integer := 0;
begin
  perform public.kb_require(p_org, p_user, array['owner', 'editor']);
  perform pg_advisory_xact_lock(hashtextextended('kb-org:' || p_org::text, 0));
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'file_name', file_name, 'storage_path', storage_path) order by file_name), '[]')
    into removed_docs from public.kb_documents where org_id = p_org and is_sample;
  -- In-flight drafts: sample mappings are rejected (never silently
  -- real) and sample-drafted sections go back for regeneration, with
  -- final sign-off cleared. The revision bump makes in-flight editors
  -- reload instead of overwriting the sweep with stale state. Archived
  -- projects are untouched: they are already out of the live pipeline.
  with swept as (
    update public.pw_projects p set
      state = jsonb_set(
        jsonb_set(
          jsonb_set(p.state, '{finalApproval}', 'null'::jsonb),
          '{evidence}',
          (select coalesce(jsonb_agg(case when coalesce((e->>'sample')::boolean, false)
            then e || '{"decision":"rejected","stale":true,"reason":"Sample library removed: this mapping used sample (fictional demo) evidence. Re-match with real company evidence."}'::jsonb
            else e end order by ord), '[]'::jsonb)
           from jsonb_array_elements(coalesce(p.state->'evidence', '[]')) with ordinality as t(e, ord))),
        '{sections}',
        (select coalesce(jsonb_agg(case when coalesce((s->>'sampleDerived')::boolean, false)
          then s || '{"status":"changes requested","reviewReason":"Sample library removed: this section was drafted from sample (fictional demo) evidence. Regenerate from real company evidence."}'::jsonb
          else s end order by ord), '[]'::jsonb)
         from jsonb_array_elements(coalesce(p.state->'sections', '[]')) with ordinality as t(s, ord))),
      revision = revision + 1, updated_at = now()
    where p.org_id = p_org and p.archived_at is null
      and (exists (select 1 from jsonb_array_elements(coalesce(p.state->'evidence', '[]')) e where coalesce((e->>'sample')::boolean, false))
        or exists (select 1 from jsonb_array_elements(coalesce(p.state->'sections', '[]')) s where coalesce((s->>'sampleDerived')::boolean, false)))
    returning p.id, p.revision, p.state, p.evidence_epoch
  ), rev as (
    insert into public.pw_revisions(project_id, revision, actor_id, operation, state, evidence_epoch)
    select id, revision, p_user, 'evidence.reviewed', state, evidence_epoch from swept
    returning project_id
  )
  insert into public.pw_events(project_id, actor_id, action, revision, details)
  select id, p_user, 'evidence.reviewed', revision,
    jsonb_build_object('reason', 'Sample library removed; sample evidence mappings rejected and sample-drafted sections flagged for regeneration.')
  from swept;
  GET DIAGNOSTICS projects_updated = ROW_COUNT;
  delete from public.kb_answer_citations where answer_id in (select id from public.kb_answers where org_id = p_org and is_sample);
  delete from public.kb_answers where org_id = p_org and is_sample;
  GET DIAGNOSTICS removed_answers = ROW_COUNT;
  delete from public.kb_chunks where document_id in (select id from public.kb_documents where org_id = p_org and is_sample);
  delete from public.kb_jobs where document_id in (select id from public.kb_documents where org_id = p_org and is_sample);
  delete from public.kb_documents where org_id = p_org and is_sample;
  insert into public.kb_audit_events(org_id, actor_id, action) values(p_org, p_user, 'sample.removed');
  return jsonb_build_object('removedDocuments', removed_docs, 'removedAnswers', removed_answers, 'projectsUpdated', projects_updated);
end $$;

revoke all on function public.kb_sample_load(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.kb_sample_load(uuid, uuid, jsonb, jsonb) to service_role;
revoke all on function public.kb_sample_remove(uuid, uuid) from public, anon, authenticated;
grant execute on function public.kb_sample_remove(uuid, uuid) to service_role;

-- "isSample" passthrough. Signatures are unchanged (CREATE OR REPLACE
-- keeps grants); the loops below re-assert service-only execution.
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
  select "answerId",question,text,revision,"isSample",citations,relevance,"matchedTerms","queryTerms" from (
   select a.id as "answerId",a.question,a.answer as text,a.revision,a.is_sample as "isSample",
    (select jsonb_agg(jsonb_build_object('id',c.id,'documentId',d.id,'fileName',d.file_name,'page',c.page,'section',c.section,'quote',c.content,'sha256',d.sha256,'metadata',d.metadata,'isSample',d.is_sample) order by c.id)
     from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id and c.org_id=ac.org_id join public.kb_documents d on d.id=c.document_id and d.org_id=c.org_id where ac.answer_id=a.id and ac.org_id=p.org_id) as citations,
    ts_rank(to_tsvector('english',a.question||' '||a.answer),websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g'))) as relevance,
    (select count(*)::int from terms tt where tt.lex=any(tsvector_to_array(strip(to_tsvector('english',a.question||' '||a.answer||' '||coalesce(a.cite_text,'')))))) as "matchedTerms",
    (select n from term_count) as "queryTerms",
    a.updated_at as "updatedAt"
   from (
  select a.*,(select string_agg(c.content,' ') from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id where ac.answer_id=a.id) as cite_text
  from public.kb_answers a where a.org_id=p.org_id and a.approved_revision=a.revision
  ) a
  where exists(select 1 from public.kb_answer_citations ac where ac.answer_id=a.id)
  and not exists(select 1 from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=a.id and (d.status<>'Ready' or d.org_id<>p.org_id or (d.metadata<>'{}'::jsonb and ((d.metadata->>'status') in ('archived','expired') or nullif(d.metadata->>'expiresAt','')::date<current_date))))
  and (to_tsvector('english',a.question||' '||a.answer)@@websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g')) or to_tsvector('english',coalesce(a.cite_text,''))@@websearch_to_tsquery('english',regexp_replace(p_query,'\s+',' OR ','g')))
  ) ranked
  where "queryTerms">0 and ("matchedTerms"="queryTerms" or ("matchedTerms">=2 and "matchedTerms"::float/"queryTerms" >= p_min_fraction))
  order by relevance desc,ranked."updatedAt" desc,"answerId" limit 10
 ) t;return result;
end $$;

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
  select "chunkId","documentId","fileName",page,section,content,sha256,"isSample",relevance,"matchedTerms","queryTerms" from (
   select c.id as "chunkId",c.document_id as "documentId",d.file_name as "fileName",c.page,c.section,c.content,d.sha256,d.is_sample as "isSample",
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

create or replace function public.kb_search(p_org uuid,p_user uuid,p_embedding extensions.vector(1536)) returns jsonb language plpgsql security invoker set search_path='' as $$
declare hits jsonb; answers jsonb;
begin
 perform public.kb_require(p_org,p_user,array['owner','reviewer','editor','viewer']);
 select coalesce(jsonb_agg(to_jsonb(t)),'[]') into hits from (
  select c.id,c.document_id,c.content,c.page,c.section,c.segment_id,c.start_offset,d.file_name,d.is_sample as "isSample",1-(c.embedding OPERATOR(extensions.<=>) p_embedding) as score
  from public.kb_chunks c join public.kb_documents d on d.id=c.document_id and d.org_id=c.org_id
  where c.org_id=p_org and d.status='Ready' and (c.embedding OPERATOR(extensions.<=>) p_embedding)<0.8
  order by c.embedding OPERATOR(extensions.<=>) p_embedding,c.id limit 10
 ) t;
 select coalesce(jsonb_agg(to_jsonb(a)),'[]') into answers from (
  select ans.id,ans.question,ans.answer,ans.revision,ans.approved_by,ans.approved_at,ans.is_sample as "isSample",
   (select jsonb_agg(jsonb_build_object('chunk_id',c.id,'document_id',c.document_id,'quote',c.content,'page',c.page,'section',c.section,'segment_id',c.segment_id,'start_offset',c.start_offset,'file_name',d.file_name) order by c.id)
    from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=ans.id) as citations
  from public.kb_answers ans where ans.org_id=p_org and ans.approved_revision=ans.revision
   and exists(select 1 from public.kb_answer_citations ac where ac.answer_id=ans.id and ac.chunk_id in (select (x->>'id')::uuid from jsonb_array_elements(hits) x))
   and not exists(select 1 from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=ans.id and d.status<>'Ready')
  order by ans.updated_at desc,ans.id limit 10
 ) a;
 insert into public.kb_audit_events(org_id,actor_id,action) values(p_org,p_user,'knowledge.searched');
 return jsonb_build_object('chunks',hits,'answers',answers);
end $$;

create or replace function public.kb_search_filtered(p_org uuid,p_user uuid,p_embedding extensions.vector(1536),p_type text default '',p_from date default null,p_to date default null,p_page integer default 0,p_size integer default 10) returns jsonb language plpgsql security invoker set search_path='' as $$
declare hits jsonb; answers jsonb; n bigint;
begin
 perform public.kb_require(p_org,p_user,array['owner','reviewer','editor','viewer']);
 if p_type not in ('','pdf','docx','txt') or p_page is null or p_page not between 0 and 40000 or p_size is null or p_size not between 1 and 25 or (p_from is not null and p_to is not null and p_from>p_to) then raise exception 'Invalid semantic options' using errcode='22023'; end if;
 with matched as (
  select c.id,c.document_id,c.content,c.page,c.section,c.segment_id,c.start_offset,d.file_name,d.is_sample as "isSample",1-(c.embedding OPERATOR(extensions.<=>) p_embedding) as score
  from public.kb_chunks c join public.kb_documents d on d.id=c.document_id and d.org_id=c.org_id
  where c.org_id=p_org and d.status='Ready' and (p_type='' or d.extension=p_type)
   and (p_from is null or d.created_at>=p_from::timestamp at time zone 'UTC') and (p_to is null or d.created_at<(p_to+1)::timestamp at time zone 'UTC')
   and (c.embedding OPERATOR(extensions.<=>) p_embedding)<0.8
 ) select (select count(*) from matched),coalesce((select jsonb_agg(to_jsonb(t) order by t.score desc,t.id) from (select * from matched order by score desc,id limit p_size offset p_page*p_size) t),'[]') into n,hits;
 select coalesce(jsonb_agg(to_jsonb(a)),'[]') into answers from (
  select ans.id,ans.question,ans.answer,ans.revision,ans.approved_by,ans.approved_at,ans.is_sample as "isSample",
   (select jsonb_agg(jsonb_build_object('chunk_id',c.id,'document_id',c.document_id,'quote',c.content,'page',c.page,'section',c.section,'segment_id',c.segment_id,'start_offset',c.start_offset,'file_name',d.file_name) order by c.id)
    from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=ans.id) as citations
  from public.kb_answers ans where ans.org_id=p_org and ans.approved_revision=ans.revision
   and exists(select 1 from public.kb_answer_citations ac where ac.answer_id=ans.id and ac.chunk_id in (select (x->>'id')::uuid from jsonb_array_elements(hits) x))
   and not exists(select 1 from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=ans.id and d.status<>'Ready')
  order by ans.updated_at desc,ans.id limit 25
 ) a;
 insert into public.kb_audit_events(org_id,actor_id,action) values(p_org,p_user,'knowledge.searched');
 return jsonb_build_object('chunks',hits,'answers',answers,'page',p_page,'pageSize',p_size,'total',n,'hasMore',(p_page*p_size+p_size)<n);
end $$;

create or replace function public.kb_browse(p_org uuid,p_user uuid,p_kind text,p_query text default '',p_status text default '',p_type text default '',p_from date default null,p_to date default null,p_page integer default 0,p_size integer default 25) returns jsonb language plpgsql security invoker set search_path='' as $$
declare r text; result jsonb; n bigint; q text:=lower(btrim(coalesce(p_query,''))); off integer;
begin
 r:=public.kb_require(p_org,p_user,array['owner','reviewer','editor','viewer']);
 if p_kind not in ('documents','answers','activity','excerpts') or p_page is null or p_page not between 0 and 40000 or p_size is null or p_size not between 1 and 50 or length(q)>2000 or (p_from is not null and p_to is not null and p_from>p_to) then raise exception 'Invalid browse options' using errcode='22023'; end if;
 if p_type not in ('','pdf','docx','txt') then raise exception 'Invalid file type' using errcode='22023'; end if;
 off:=p_page*p_size;
 if p_kind='documents' then
  if p_status not in ('','Uploaded','Processing','Ready','Failed','Archived') then raise exception 'Invalid document status' using errcode='22023'; end if;
  with matched as (
   select d.id,d.file_name,d.extension,d.status,d.warnings,d.error_code,d.size_bytes,d.created_at,d.is_sample from public.kb_documents d
   where d.org_id=p_org and (q='' or strpos(lower(d.file_name),q)>0) and (p_status='' or d.status=p_status) and (p_type='' or d.extension=p_type)
    and (p_from is null or d.created_at>=p_from::timestamp at time zone 'UTC') and (p_to is null or d.created_at<(p_to+1)::timestamp at time zone 'UTC')
  ) select (select count(*) from matched),coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at desc,t.id) from (select * from matched order by created_at desc,id limit p_size offset off) t),'[]') into n,result;
 elsif p_kind='answers' then
  if p_status not in ('','draft','approved') then raise exception 'Invalid answer status' using errcode='22023'; end if;
  with matched as (
   select a.id,a.question,a.answer,a.revision,a.approved_revision,a.approved_by,a.approved_at,a.updated_at,a.is_sample,
    (select coalesce(jsonb_agg(jsonb_build_object('chunk_id',c.chunk_id) order by c.chunk_id),'[]') from public.kb_answer_citations c where c.answer_id=a.id and c.org_id=p_org) as kb_answer_citations,
    not exists(select 1 from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=a.id and d.status<>'Ready') as sources_ready
   from public.kb_answers a where a.org_id=p_org and (q='' or strpos(lower(a.question||' '||a.answer),q)>0)
    and (p_status='' or (p_status='approved' and a.approved_revision=a.revision) or (p_status='draft' and a.approved_revision is distinct from a.revision))
    and (p_from is null or a.updated_at>=p_from::timestamp at time zone 'UTC') and (p_to is null or a.updated_at<(p_to+1)::timestamp at time zone 'UTC')
  ) select (select count(*) from matched),coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at desc,t.id) from (select * from matched order by updated_at desc,id limit p_size offset off) t),'[]') into n,result;
 elsif p_kind='excerpts' then
  if p_status not in ('','Uploaded','Processing','Ready','Failed','Archived') then raise exception 'Invalid document status' using errcode='22023'; end if;
  with matched as (
   select c.id,c.document_id,c.content,c.page,c.section,c.segment_id,c.start_offset,d.file_name,d.created_at,c.ordinal,d.is_sample
   from public.kb_chunks c join public.kb_documents d on d.id=c.document_id and d.org_id=c.org_id
   where c.org_id=p_org and d.status='Ready' and p_status in ('','Ready') and (q='' or strpos(lower(c.content),q)>0)
    and (p_type='' or d.extension=p_type) and (p_from is null or d.created_at>=p_from::timestamp at time zone 'UTC') and (p_to is null or d.created_at<(p_to+1)::timestamp at time zone 'UTC')
  ) select (select count(*) from matched),coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at desc,t.document_id,t.ordinal) from (select * from matched order by created_at desc,document_id,ordinal limit p_size offset off) t),'[]') into n,result;
 else
  perform public.kb_require(p_org,p_user,array['owner','reviewer']);
  if length(p_status)>100 then raise exception 'Invalid activity action' using errcode='22023'; end if;
  with matched as (
   select e.id::text as id,e.action,e.target_id,e.revision,e.created_at,e.actor_id from public.kb_audit_events e where e.org_id=p_org
    and (q='' or strpos(lower(replace(e.action,'.',' ')||' '||e.action||' '||coalesce(e.target_id::text,'')||' '||coalesce(e.actor_id::text,'')),q)>0)
    and (p_status='' or e.action=p_status) and (p_from is null or e.created_at>=p_from::timestamp at time zone 'UTC') and (p_to is null or e.created_at<(p_to+1)::timestamp at time zone 'UTC')
  ) select (select count(*) from matched),coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at desc,t.id::bigint desc) from (select * from matched order by created_at desc,id::bigint desc limit p_size offset off) t),'[]') into n,result;
 end if;
 return jsonb_build_object('items',result,'total',n,'page',p_page,'pageSize',p_size,'hasMore',(off+p_size)<n);
end $$;

do $$ declare f record; begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('kb_sample_load','kb_sample_remove','pw_candidates','pw_source_candidates','kb_search','kb_search_filtered','kb_browse') loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);
  execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
commit;
