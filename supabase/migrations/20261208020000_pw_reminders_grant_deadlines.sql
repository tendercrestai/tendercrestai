-- Grant deadline reminders (Feature 4, Dec 8, 2026): typed-task
-- reminders are not a new table and not a new schedule. The hourly
-- workspace-reminders run already calls pw_reminders(), and the
-- maintenance worker already sends pending pw_notifications via Resend,
-- so this migration extends pw_reminders() with grant close-date
-- reminders and adds the org-level toggle the reminders check.
-- One reminder per grant per threshold (7, 3, 1 days before the close
-- date, plus a close date passed notice), never re-sent: the event key
-- is 'grant-due:<project id>:<threshold>' and the insert dedupes on the
-- (project_id, user_id, event_key) unique key, so an edited close date
-- re-computes unsent reminders while already-sent ones stay sent.
-- No pw_commit change: reminders are created by the scheduled function,
-- not by a workspace save, so no new save operation is allowlisted.
-- NOT APPLIED by this PR: apply manually via the Supabase dashboard SQL
-- Editor. Until it is applied, grant reminders are not created (the
-- hourly run calls the old pw_reminders, which knows no grant rows) and
-- the toggle endpoint fails; task types keep working because they live
-- in project state JSON.
alter table public.kb_organizations add column grant_reminders_enabled boolean not null default true;

-- Org-level toggle: only an organization owner or editor may change it.
-- The default is on; turning it off stops new grant reminders for every
-- project in the organization, in-app and by email.
create function public.pw_grant_reminders(p_org uuid,p_user uuid,p_enabled boolean) returns void language plpgsql security invoker set search_path='' as $$
begin
 perform public.kb_require(p_org,p_user,array['owner','editor']);
 if p_enabled is null then raise exception 'Invalid grant reminder setting' using errcode='22023';end if;
 update public.kb_organizations set grant_reminders_enabled=p_enabled where id=p_org;
end $$;
revoke all on function public.pw_grant_reminders(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.pw_grant_reminders(uuid,uuid,boolean) to service_role;

create or replace function public.pw_reminders() returns integer language plpgsql security invoker set search_path='' as $$
declare affected integer:=0;inserted integer;day text:=to_char(now() at time zone 'UTC','YYYY-MM-DD');
begin
 insert into public.pw_notifications(project_id,user_id,event_key,kind)
 select p.id,m.user_id,'due:'||(x.item->>'id')||':'||day,'reminder'
 from public.pw_projects p cross join lateral jsonb_array_elements(coalesce(p.state->'sections','[]')||coalesce(p.state->'requirements','[]')) x(item)
 join public.pw_members m on m.project_id=p.id and m.user_id::text in (x.item->>'authorId',x.item->>'reviewerId')
 join public.kb_memberships k on k.org_id=p.org_id and k.user_id=m.user_id and k.active
 where p.archived_at is null and x.item->>'dueAt'<=day and x.item->>'status' not in ('approved','Compliant')
 and not exists(select 1 from public.pw_notifications n where n.project_id=p.id and n.user_id=m.user_id and n.event_key='due:'||(x.item->>'id')||':'||day)
 order by p.id,x.item->>'id',m.user_id limit 500 on conflict(project_id,user_id,event_key) do nothing;
 get diagnostics inserted=row_count;affected:=affected+inserted;
 -- Grant close-date reminders: every active member of a grant project
 -- whose pipeline close date is 7, 3 or 1 days out, gated on the
 -- organization toggle. The close date is a YYYY-MM-DD string validated
 -- on save; the pattern guard keeps a damaged stored value from failing
 -- the whole reminder run (and the due-date insert above with it).
 insert into public.pw_notifications(project_id,user_id,event_key,kind)
 select p.id,m.user_id,'grant-due:'||p.id||':'||t.days,'grant-due'
 from public.pw_projects p
 join public.kb_organizations o on o.id=p.org_id and coalesce(o.grant_reminders_enabled,true)
 join public.pw_members m on m.project_id=p.id
 join public.kb_memberships k on k.org_id=p.org_id and k.user_id=m.user_id and k.active
 cross join (values (7),(3),(1)) t(days)
 where p.archived_at is null and (p.state->>'grant')::boolean is true
 and (p.state->'pipeline'->>'deadline') ~ '^\d{4}-\d{2}-\d{2}$'
 and ((p.state->'pipeline'->>'deadline')::date - day::date)=t.days
 and not exists(select 1 from public.pw_notifications n where n.project_id=p.id and n.user_id=m.user_id and n.event_key='grant-due:'||p.id||':'||t.days)
 order by p.id,m.user_id,t.days limit 500 on conflict(project_id,user_id,event_key) do nothing;
 get diagnostics inserted=row_count;affected:=affected+inserted;
 -- Close date passed notice: once per grant, the first run after the
 -- close date. A later edit of the close date does not repeat it.
 insert into public.pw_notifications(project_id,user_id,event_key,kind)
 select p.id,m.user_id,'grant-due:'||p.id||':passed','grant-due'
 from public.pw_projects p
 join public.kb_organizations o on o.id=p.org_id and coalesce(o.grant_reminders_enabled,true)
 join public.pw_members m on m.project_id=p.id
 join public.kb_memberships k on k.org_id=p.org_id and k.user_id=m.user_id and k.active
 where p.archived_at is null and (p.state->>'grant')::boolean is true
 and (p.state->'pipeline'->>'deadline') ~ '^\d{4}-\d{2}-\d{2}$'
 and ((p.state->'pipeline'->>'deadline')::date - day::date)<0
 and not exists(select 1 from public.pw_notifications n where n.project_id=p.id and n.user_id=m.user_id and n.event_key='grant-due:'||p.id||':passed')
 order by p.id,m.user_id limit 500 on conflict(project_id,user_id,event_key) do nothing;
 get diagnostics inserted=row_count;affected:=affected+inserted;
 return affected;
end $$;
