-- Disposable local database only; rolls back all fixtures.
-- pw_candidates citation matching + metadata gate (Dec 4, 2026 live check,
-- Gap 1). Run after 20261204060000_pw_candidates_citation_match.sql in the
-- continuity script; NOT runnable without Docker/Postgres (see
-- scripts/test-customer-continuity-sql.sh). Verified against a local
-- PostgreSQL with the same function and fixture texts before merging.
begin;
create function pg_temp.ok(value boolean,label text) returns void language plpgsql as $$begin if value is distinct from true then raise exception 'FAIL: %',label;end if;raise notice 'PASS: %',label;end$$;
insert into auth.users(id,email) values
 ('11111111-1111-4111-8111-111111111111','owner@fictional.invalid'),
 ('22222222-2222-4222-8222-222222222222','author@fictional.invalid');
insert into public.kb_organizations(id,name,created_by) values('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Fictional Cedar','11111111-1111-4111-8111-111111111111');
insert into public.kb_memberships(org_id,user_id,role) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','owner'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','22222222-2222-4222-8222-222222222222','editor');
create temp table fixture(project uuid);
insert into fixture select public.pw_create('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','Fictional project','{"schema":1,"title":"Fictional project","requirements":[],"sections":[],"evidence":[]}');
-- One Ready team-bios document, one chunk, two approved answers citing it:
-- a terse names-and-titles answer (no shared vocabulary with the resume
-- requirement) and a names-only answer. The chunk carries the resume
-- vocabulary (experience, years, federal, work).
insert into public.kb_documents(id,org_id,uploaded_by,file_name,extension,mime_type,size_bytes,sha256,storage_path,status) values
 ('b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','kb-test-team-bios.pdf','pdf','application/pdf',100,repeat('b',64),'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1/source.pdf','Ready');
insert into public.kb_chunks(id,org_id,document_id,ordinal,content,section,segment_id,start_offset,embedding) values
 ('c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1',0,'Maria Chen is President and Chief Executive Officer of Cascade Ridge Consulting LLC, which she founded. She has 18 years of experience in federal information technology programs, including modernization and cloud migration. Her work emphasizes evidence-based delivery, clear governance, and measurable outcomes for civilian agencies.','Biographies','seg-maria',0,array_fill(0.1::real,array[1536])::extensions.vector);
insert into public.kb_answers(id,org_id,question,answer,revision,approved_revision,approved_by,approved_at,updated_by) values
 ('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Who are the key personnel?','Maria Chen, President and CEO; David Okafor, Director of Cybersecurity; Priya Raman, Director of Data Analytics.',1,1,'11111111-1111-4111-8111-111111111111',now(),'11111111-1111-4111-8111-111111111111'),
 ('a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Who are the key personnel proposed for this work?','Maria Chen (President and CEO, PMP, 18 years of experience), David Okafor (Director of Cybersecurity, CISSP, 12 years of experience), and Priya Raman (Director of Data Analytics, 10 years of experience).',1,1,'11111111-1111-4111-8111-111111111111',now(),'11111111-1111-4111-8111-111111111111');
insert into public.kb_answer_citations(answer_id,chunk_id,org_id) values
 ('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1','c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
 ('a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2','c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
-- Citation matching: the terse answer shares no word with the resume
-- requirement, so the old question+answer-only match dropped it. Both
-- answers now match 4 of 7 terms through the cited chunk.
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work'))=2,'terse and names-only answers both match the resume requirement') from fixture;
select pg_temp.ok((select count(*)=2 from jsonb_array_elements(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work')) where value->>'matchedTerms'='4'),'both answers report 4 of 7 matched terms via citations') from fixture;
-- Explicit linking (p_min_fraction 0) still returns both.
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work',0))=2,'linkEvidence lookup returns both answers') from fixture;
-- Metadata gate: draft metadata is unreviewed governance, not unusable
-- content, so it no longer blocks. Archived, expired, and past-expiresAt
-- still block; approved with a future expiresAt does not.
update public.kb_documents set metadata='{"type":"biography","status":"draft","reviewedAt":null,"expiresAt":null,"tags":[],"owner":null}' where id='b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work'))=2,'draft metadata does not block cited answers') from fixture;
update public.kb_documents set metadata='{"type":"biography","status":"archived","reviewedAt":null,"expiresAt":null,"tags":[],"owner":null}' where id='b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work'))=0,'archived metadata blocks cited answers') from fixture;
update public.kb_documents set metadata='{"type":"biography","status":"expired","reviewedAt":null,"expiresAt":null,"tags":[],"owner":null}' where id='b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work'))=0,'expired metadata blocks cited answers') from fixture;
update public.kb_documents set metadata='{"type":"biography","status":"approved","reviewedAt":"2026-01-01","expiresAt":"2026-01-02","tags":[],"owner":null}' where id='b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work'))=0,'past expiresAt blocks cited answers') from fixture;
update public.kb_documents set metadata='{"type":"biography","status":"approved","reviewedAt":"2026-01-01","expiresAt":"2027-01-01","tags":[],"owner":null}' where id='b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work'))=2,'approved metadata with a future expiry does not block') from fixture;
update public.kb_documents set metadata='{}' where id='b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1';
-- Approved-revision gate is unchanged and intentional: an answer edited
-- after approval must be re-approved before it can be suggested again.
update public.kb_answers set revision=2,approved_revision=null,approved_by=null,approved_at=null where id='a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work'))=1,'edited terse answer excluded until re-approved') from fixture;
update public.kb_answers set revision=1,approved_revision=1,approved_by='11111111-1111-4111-8111-111111111111',approved_at=now() where id='a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show experience, years, and federal work'))=2,'re-approved answer returns') from fixture;
-- Dec 4 live check, Gap 1: the stored requirement text is a line-wrap
-- fragment, "Each resume must show". It shares no vocabulary with the
-- key-personnel answer or its cited chunk, so pw_candidates returns
-- nothing for it — a procedural-only fix is not enough. The complete
-- source sentence restored from the RFP analysis returns both answers,
-- 4 of 12 matched terms (experi, year, feder, work).
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show'))=0,'fragment requirement text alone matches no answer') from fixture;
select pg_temp.ok(jsonb_array_length(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show relevant experience, years in role or discipline, and prior federal work where applicable.'))=2,'restored source sentence matches both answers') from fixture;
select pg_temp.ok((select count(*)=2 from jsonb_array_elements(public.pw_candidates(project,'11111111-1111-4111-8111-111111111111','Each resume must show relevant experience, years in role or discipline, and prior federal work where applicable.')) where value->>'matchedTerms'='4'),'both answers report 4 of 12 matched terms on the restored sentence') from fixture;
rollback;
