-- Knowledge documents over 80 chunks can finish, and a save failure is
-- recorded as one (Dec 4, 2026):
-- (1) Migration 20261117010000 raised the kb_finish_job chunk bound from
-- 80 to 500, but the kb_chunks table still carries the original inline
-- CHECK `ordinal between 0 and 79` (20261022060000 line 42), so the
-- function rejects any document over 80 chunks at the INSERT — the
-- migration's own comment ("raises the matching database bound from 80
-- to 500") was false for the table constraint. This raises the table
-- bound to 0-499 to match the function and the worker's 500-chunk cap.
-- The constraint name is PostgreSQL's auto-generated name for that
-- inline CHECK.
-- (2) kb_fail_job only accepted source_invalid / extraction_failed /
-- embedding_failed, so the worker recorded a finish-step failure (the
-- CHECK above, or an invalid extraction) as embedding_failed, and the
-- UI told the user the provider "may have denied access, or its quota
-- is exhausted" — a wild-goose chase. The allowlist gains save_failed,
-- which the worker sets before kb_finish_job. Apply in the Supabase
-- dashboard SQL Editor; documents over 80 chunks fail until it is
-- applied, and a finish failure recorded before it is applied keeps
-- the misleading embedding_failed code.
alter table public.kb_chunks drop constraint if exists kb_chunks_ordinal_check;
alter table public.kb_chunks add constraint kb_chunks_ordinal_check check(ordinal between 0 and 499);
create or replace function public.kb_fail_job(p_job uuid,p_lease uuid,p_error text) returns boolean language plpgsql security invoker set search_path='' as $$
declare j public.kb_jobs;
begin
 if p_error not in ('source_invalid','extraction_failed','embedding_failed','save_failed') then raise exception 'Invalid error' using errcode='22023'; end if;
 select * into j from public.kb_jobs where id=p_job;
 if not found then return false; end if;
 perform pg_advisory_xact_lock(hashtextextended('kb-org:'||j.org_id::text,0));
 select * into j from public.kb_jobs where id=p_job for update;
 if not found or j.status<>'Processing' or j.lease_token is distinct from p_lease or j.lease_until<=now() then return false; end if;
 update public.kb_jobs set status='Failed',error_code=p_error,lease_token=null,lease_until=null,updated_at=now() where id=p_job;
 update public.kb_documents set status='Failed',error_code=p_error,updated_at=now() where id=j.document_id and status='Processing';
 insert into public.kb_audit_events(org_id,actor_id,action,target_id) values(j.org_id,j.requested_by,'document.failed',j.document_id);
 return true;
end $$;
