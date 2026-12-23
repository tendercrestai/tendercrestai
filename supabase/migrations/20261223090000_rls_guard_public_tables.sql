-- Security guard (Dec 23, 2026): Supabase advisor reported
-- rls_disabled_in_public on production (Dec 20, 2026): a public table was
-- readable/editable/deletable because Row-Level Security was not enabled.
-- Audit of this repo: every public table created by a migration in
-- supabase/migrations (53 tables) already enables RLS, explicitly or via
-- the pw_* dynamic loops. The exposed table therefore predates the
-- migration history (base schema created outside this repo) or was created
-- directly in the dashboard. Naming it here would miss the class.
--
-- Root-cause fix: close every public table that still lacks RLS, whatever
-- it is, with least privilege: RLS on, no anon/authenticated/public access,
-- service_role only (service_role bypasses RLS, so server functions keep
-- working). Tables that already have RLS and policies are untouched, so
-- intended authenticated SELECT policies (kb_*, pw_*, rfp_*) keep working.
-- If a closed table was intentionally anon-readable, re-open it explicitly
-- with a read-only policy in a follow-up migration; never by disabling RLS.
begin;

do $$
declare
  r record;
begin
  for r in
    select c.relname as table_name
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and not c.relrowsecurity
    order by c.relname
  loop
    execute format('alter table public.%I enable row level security', r.table_name);
    execute format('revoke all on public.%I from public, anon, authenticated', r.table_name);
    execute format('grant all on public.%I to service_role', r.table_name);
    raise notice 'RLS guard: enabled RLS and revoked anon/authenticated on public.%', r.table_name;
  end loop;
end $$;

-- Prevent recurrence: future tables created in public by the migration
-- role must not inherit anon/authenticated access. Migrations that intend
-- authenticated access already grant it explicitly after enabling RLS.
alter default privileges in schema public revoke all on tables from public, anon, authenticated;
alter default privileges in schema public grant all on tables to service_role;

commit;

-- Verify after applying (expect zero rows):
-- select c.relname from pg_class c
-- join pg_namespace n on n.oid = c.relnamespace
-- where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
