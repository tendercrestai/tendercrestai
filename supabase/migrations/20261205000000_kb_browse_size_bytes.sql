-- kb_browse documents rows never carried size_bytes, so the Knowledge
-- Library could not show a file size on the browse path (the client reads
-- d.size_bytes). Redefines kb_browse with d.size_bytes added to the
-- documents select only; every other branch is unchanged from
-- supabase/migrations/20261023010000_knowledge_discovery_and_team.sql.
-- Apply manually via the Supabase dashboard SQL Editor; migrations are
-- not applied automatically by this repository.
begin;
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
   select d.id,d.file_name,d.extension,d.status,d.warnings,d.error_code,d.size_bytes,d.created_at from public.kb_documents d
   where d.org_id=p_org and (q='' or strpos(lower(d.file_name),q)>0) and (p_status='' or d.status=p_status) and (p_type='' or d.extension=p_type)
    and (p_from is null or d.created_at>=p_from::timestamp at time zone 'UTC') and (p_to is null or d.created_at<(p_to+1)::timestamp at time zone 'UTC')
  ) select (select count(*) from matched),coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at desc,t.id) from (select * from matched order by created_at desc,id limit p_size offset off) t),'[]') into n,result;
 elsif p_kind='answers' then
  if p_status not in ('','draft','approved') then raise exception 'Invalid answer status' using errcode='22023'; end if;
  with matched as (
   select a.id,a.question,a.answer,a.revision,a.approved_revision,a.approved_by,a.approved_at,a.updated_at,
    (select coalesce(jsonb_agg(jsonb_build_object('chunk_id',c.chunk_id) order by c.chunk_id),'[]') from public.kb_answer_citations c where c.answer_id=a.id and c.org_id=p_org) as kb_answer_citations,
    not exists(select 1 from public.kb_answer_citations ac join public.kb_chunks c on c.id=ac.chunk_id join public.kb_documents d on d.id=c.document_id where ac.answer_id=a.id and d.status<>'Ready') as sources_ready
   from public.kb_answers a where a.org_id=p_org and (q='' or strpos(lower(a.question||' '||a.answer),q)>0)
    and (p_status='' or (p_status='approved' and a.approved_revision=a.revision) or (p_status='draft' and a.approved_revision is distinct from a.revision))
    and (p_from is null or a.updated_at>=p_from::timestamp at time zone 'UTC') and (p_to is null or a.updated_at<(p_to+1)::timestamp at time zone 'UTC')
  ) select (select count(*) from matched),coalesce((select jsonb_agg(to_jsonb(t) order by t.updated_at desc,t.id) from (select * from matched order by updated_at desc,id limit p_size offset off) t),'[]') into n,result;
 elsif p_kind='excerpts' then
  if p_status not in ('','Uploaded','Processing','Ready','Failed','Archived') then raise exception 'Invalid document status' using errcode='22023'; end if;
  with matched as (
   select c.id,c.document_id,c.content,c.page,c.section,c.segment_id,c.start_offset,d.file_name,d.created_at,c.ordinal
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
commit;
