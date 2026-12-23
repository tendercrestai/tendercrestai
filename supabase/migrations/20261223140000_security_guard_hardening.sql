-- Security guard hardening (Dec 23, 2026), audit M4 + M5.
-- PR #155 closed public tables (relkind='r') missing RLS. Blind spots:
-- views/materialized views (owner-privilege reads bypass RLS unless
-- security_invoker), partitioned tables (relkind='p'), function/sequence
-- default privileges (EXECUTE/USAGE granted to PUBLIC by default), and
-- rfp-documents lacking the restrictive storage boundary kb-documents
-- and proposal-artifacts already have (permissive policies OR together,
-- so one broad policy could expose customer RFP uploads).
--
-- Permissive-policy audit (run manually, expect only intended rows):
--   select schemaname, tablename, policyname, roles, cmd, qual, with_check
--   from pg_policies where schemaname in ('public','storage')
--     and permissive = 'PERMISSIVE'
--     and (qual = 'true' or with_check = 'true');
-- Any 'true' row for anon/authenticated/public is a finding to review.
begin;

-- Partitioned tables: same treatment as the PR #155 table guard.
do $$
declare r record;
begin
  for r in
    select c.relname as table_name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'p' and not c.relrowsecurity
    order by c.relname
  loop
    execute format('alter table public.%I enable row level security', r.table_name);
    execute format('revoke all on public.%I from public, anon, authenticated', r.table_name);
    execute format('grant all on public.%I to service_role', r.table_name);
    raise notice 'RLS guard: partitioned table public.% closed', r.table_name;
  end loop;
end $$;

-- Views: security_invoker so underlying RLS applies to the caller, and
-- no direct anon/authenticated access (server functions use service_role).
-- Materialized views cannot use security_invoker; revoke direct access.
do $$
declare r record;
begin
  for r in
    select c.relname as view_name, c.relkind
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('v', 'm')
    order by c.relname
  loop
    if r.relkind = 'v' then
      execute format('alter view public.%I set (security_invoker = true)', r.view_name);
    end if;
    execute format('revoke all on public.%I from public, anon, authenticated', r.view_name);
    execute format('grant select on public.%I to service_role', r.view_name);
    raise notice 'RLS guard: view public.% locked to service_role', r.view_name;
  end loop;
end $$;

-- Future objects created by the migration role must not inherit public
-- access. Migrations intending authenticated RPC/table access already
-- grant it explicitly (existing objects are untouched by defaults).
alter default privileges in schema public revoke all on functions from public, anon, authenticated;
alter default privileges in schema public grant execute on functions to service_role;
alter default privileges in schema public revoke all on sequences from public, anon, authenticated;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public revoke all on types from public, anon, authenticated;

-- M5: rfp-documents restrictive boundary, matching kb-documents pattern.
-- Owner-folder read/insert permissive policies already exist
-- (202610090001); restrictive policies AND with every permissive policy,
-- so a broad policy elsewhere cannot expose this bucket. No update or
-- delete for customers, matching the original no-overwrite design.
-- service_role bypasses RLS, so server functions are unaffected.
drop policy if exists rfp_storage_read_boundary on storage.objects;
create policy rfp_storage_read_boundary on storage.objects as restrictive
  for select to public
  using (bucket_id <> 'rfp-documents'
    or (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists rfp_storage_insert_boundary on storage.objects;
create policy rfp_storage_insert_boundary on storage.objects as restrictive
  for insert to public
  with check (bucket_id <> 'rfp-documents'
    or (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists rfp_storage_no_update on storage.objects;
create policy rfp_storage_no_update on storage.objects as restrictive
  for update to public
  using (bucket_id <> 'rfp-documents')
  with check (bucket_id <> 'rfp-documents');
drop policy if exists rfp_storage_no_delete on storage.objects;
create policy rfp_storage_no_delete on storage.objects as restrictive
  for delete to public
  using (bucket_id <> 'rfp-documents');

commit;

-- Verify after applying (expect zero rows):
-- select c.relname, c.relkind from pg_class c
-- join pg_namespace n on n.oid = c.relnamespace
-- where n.nspname = 'public' and c.relkind in ('r','p')
--   and not c.relrowsecurity;
-- select policyname from pg_policies where schemaname = 'storage'
--   and policyname like 'rfp_storage_%';  -- expect 4 rows
