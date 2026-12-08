-- Reusable answers library (Feature 6, Dec 8, 2026): the library reuses
-- the knowledge base's approved-answer storage. public.kb_answers is
-- already org-level (org_id, question, answer, revision,
-- approved_revision, citations via kb_answer_citations), so no new table
-- is created: the spec's fallback condition for a grant_answer_library
-- table ("if that storage cannot hold org-level entries") does not
-- trigger. What the storage lacks for a library is a category, an
-- optional expiry/review date, and a flag marking a curated library
-- entry, so this migration adds those three columns plus the three
-- functions below.
--
-- kb_library_save creates a directly-written entry (citation-free,
-- approved by the author at write time) or edits a library entry: the
-- edit bumps the revision and re-approves it as the author's own text,
-- drops the old citations (they supported the old text, not the new
-- one, the way kb_save_answer does), and fires the existing
-- pw_answer_stale trigger, so projects using the old revision keep it
-- and are notified a newer revision exists. kb_library_promote saves
-- an already-approved answer to the library without bumping its
-- revision. kb_library_remove takes an entry out of the library
-- without deleting the knowledge-base answer. At most 200 library
-- entries per organization; the 201st save or promote is rejected,
-- never silently dropped.
--
-- No pw_commit change: library saves go through these kb_* functions,
-- not project state, and inserting a library entry into a project
-- commits as operation 'evidence.suggested', already allowlisted, so
-- the allowlist is unchanged. No allowance or quota change: library
-- saves, edits and inserts do not consume allowance. Apply in the
-- Supabase dashboard SQL Editor; until it is applied, library saves
-- fail and the library list is empty.
alter table public.kb_answers add column category text not null default 'Other' check(category in ('Mission', 'Programs', 'Budget', 'Team', 'Outcomes', 'Compliance', 'Other'));
alter table public.kb_answers add column review_at timestamptz;
alter table public.kb_answers add column in_library boolean not null default false;
create index kb_answers_library on public.kb_answers(org_id, updated_at desc, id) where in_library;

-- Create a directly-written library entry, or edit one. A new entry is
-- approved at write time by its author; an edit bumps the revision and
-- re-approves the new text the same way.
create function public.kb_library_save(p_org uuid, p_user uuid, p_id uuid, p_revision integer, p_question text, p_answer text, p_category text, p_review_at timestamptz)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare a public.kb_answers; n integer;
begin
 perform public.kb_require(p_org, p_user, array['owner', 'editor', 'reviewer']);
 perform pg_advisory_xact_lock(hashtextextended('kb-org:' || p_org::text, 0));
 perform public.kb_charge(p_org, p_user, 'answer');
 if p_question is null or length(btrim(p_question)) < 1 or length(p_question) > 1000 then raise exception 'Library question is 1 to 1000 characters' using errcode = '22023'; end if;
 if p_answer is null or length(btrim(p_answer)) < 1 or length(p_answer) > 12000 then raise exception 'Library answer is 1 to 12000 characters' using errcode = '22023'; end if;
 if p_category is null or p_category not in ('Mission', 'Programs', 'Budget', 'Team', 'Outcomes', 'Compliance', 'Other') then raise exception 'Choose a library category' using errcode = '22023'; end if;
 if p_id is null then
  select count(*) into n from public.kb_answers where org_id = p_org and in_library;
  if n >= 200 then raise exception 'At most 200 answers in My answers per organization' using errcode = '22023'; end if;
  insert into public.kb_answers(org_id, question, answer, approved_revision, approved_by, approved_at, updated_by, category, review_at, in_library)
  values(p_org, btrim(p_question), btrim(p_answer), 0, p_user, now(), p_user, p_category, p_review_at, true) returning * into a;
 else
  if p_revision is null or p_revision < 0 then raise exception 'Answer changed' using errcode = '40001'; end if;
  select * into a from public.kb_answers where id = p_id and org_id = p_org and in_library for update;
  if not found then raise exception 'Answer not found in My answers' using errcode = 'P0002'; end if;
  if a.revision <> p_revision then raise exception 'Answer changed' using errcode = '40001'; end if;
  update public.kb_answers set question = btrim(p_question), answer = btrim(p_answer), category = p_category, review_at = p_review_at,
   revision = revision + 1, approved_revision = revision + 1, approved_by = p_user, approved_at = now(), updated_by = p_user, updated_at = now()
   where id = a.id returning * into a;
  delete from public.kb_answer_citations where answer_id = a.id;
 end if;
 insert into public.kb_audit_events(org_id, actor_id, action, target_id, revision) values(p_org, p_user, 'answer.library_saved', a.id, a.revision);
 return to_jsonb(a);
end $$;
revoke all on function public.kb_library_save(uuid, uuid, uuid, integer, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.kb_library_save(uuid, uuid, uuid, integer, text, text, text, timestamptz) to service_role;

-- Save an already-approved answer to the library, with a category and
-- an optional review date. The revision is not bumped and the approval
-- is untouched, so projects already using the answer keep working.
-- Calling it again on an entry already in the library only updates its
-- category and review date. A null category or review date keeps the
-- current value, so a bare "Save to my answers" click never resets a
-- category set elsewhere; the library edit form is what clears a
-- review date.
create function public.kb_library_promote(p_org uuid, p_user uuid, p_answer_id uuid, p_category text, p_review_at timestamptz)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare a public.kb_answers; n integer;
begin
 perform public.kb_require(p_org, p_user, array['owner', 'editor', 'reviewer']);
 perform pg_advisory_xact_lock(hashtextextended('kb-org:' || p_org::text, 0));
 select * into a from public.kb_answers where id = p_answer_id and org_id = p_org for update;
 if not found then raise exception 'Answer not found' using errcode = 'P0002'; end if;
 if a.approved_revision is distinct from a.revision then raise exception 'Only an approved answer can be saved to My answers' using errcode = '22023'; end if;
 if p_category is null then p_category := a.category; end if;
 if p_category not in ('Mission', 'Programs', 'Budget', 'Team', 'Outcomes', 'Compliance', 'Other') then raise exception 'Choose a library category' using errcode = '22023'; end if;
 if p_review_at is null then p_review_at := a.review_at; end if;
 if not a.in_library then
  select count(*) into n from public.kb_answers where org_id = p_org and in_library;
  if n >= 200 then raise exception 'At most 200 answers in My answers per organization' using errcode = '22023'; end if;
 end if;
 update public.kb_answers set in_library = true, category = p_category, review_at = p_review_at, updated_at = now() where id = a.id returning * into a;
 insert into public.kb_audit_events(org_id, actor_id, action, target_id, revision) values(p_org, p_user, 'answer.library_added', a.id, a.revision);
 return to_jsonb(a);
end $$;
revoke all on function public.kb_library_promote(uuid, uuid, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.kb_library_promote(uuid, uuid, uuid, text, timestamptz) to service_role;

-- Take an entry out of the library. The knowledge-base answer itself
-- is kept, with its citations and approval, so removing it from My
-- answers never deletes evidence other projects may use.
create function public.kb_library_remove(p_org uuid, p_user uuid, p_answer_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
 perform public.kb_require(p_org, p_user, array['owner', 'editor', 'reviewer']);
 update public.kb_answers set in_library = false, updated_at = now() where id = p_answer_id and org_id = p_org and in_library;
 if not found then raise exception 'Answer not found in My answers' using errcode = 'P0002'; end if;
 insert into public.kb_audit_events(org_id, actor_id, action, target_id) values(p_org, p_user, 'answer.library_removed', p_answer_id);
end $$;
revoke all on function public.kb_library_remove(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.kb_library_remove(uuid, uuid, uuid) to service_role;
