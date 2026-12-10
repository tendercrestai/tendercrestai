-- Saved-searches upgrade (Dec 9, 2026): production already holds an
-- older saved-searches schema, so 20261208030000 cannot apply there
-- verbatim (CREATE TABLE fails 42P07 "relation
-- grant_saved_searches already exists"). This migration upgrades the
-- old schema in place. It is a no-op on a fresh database, where
-- 20261208030000 already created the new schema: every step is
-- guarded with IF NOT EXISTS / IF EXISTS or a column check.
-- The old table has columns (id, org_id, user_id, name, query,
-- filters, created_at, updated_at) and no keyword, last_run_at or
-- last_seen_notice_ids; the old functions take no p_user and the old
-- create takes p_query. The current code calls only the new
-- signatures (with p_user and p_keyword), so the old-signature
-- functions are dropped below. The old query and updated_at columns
-- are left in place, never dropped.
alter table public.grant_saved_searches
 add column if not exists keyword text not null default '' check (length(keyword) <= 100),
 add column if not exists last_run_at timestamptz,
 add column if not exists last_seen_notice_ids jsonb not null default '[]' check (jsonb_typeof(last_seen_notice_ids) = 'array');
create index if not exists grant_saved_searches_org on public.grant_saved_searches(org_id, created_at desc, id);

-- Backfill the new keyword from the old query column, but only where
-- that column exists: on a fresh database there is no query column
-- and this is a no-op, not an error.
do $$
begin
 if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'grant_saved_searches' and column_name = 'query') then
  update public.grant_saved_searches set keyword = left(coalesce(query, ''), 100) where keyword = '';
 end if;
end $$;

-- The five new-signature functions, verbatim from 20261208030000.
-- CREATE OR REPLACE so this also applies on a fresh database, where
-- 20261208030000 already created them.
create or replace function public.pw_grant_saved_search_list(p_org uuid, p_user uuid)
returns setof public.grant_saved_searches language plpgsql security invoker set search_path = '' as $$
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 return query select * from public.grant_saved_searches where org_id = p_org order by created_at asc, id asc;
end $$;
revoke all on function public.pw_grant_saved_search_list(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pw_grant_saved_search_list(uuid, uuid) to service_role;

create or replace function public.pw_grant_saved_search_create(p_org uuid, p_user uuid, p_name text, p_keyword text, p_filters jsonb)
returns public.grant_saved_searches language plpgsql security invoker set search_path = '' as $$
declare s public.grant_saved_searches; n integer;
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 if p_name is null or length(btrim(p_name)) < 1 or length(p_name) > 200 then raise exception 'Saved search name is 1 to 200 characters' using errcode = '22023'; end if;
 if p_keyword is null or length(p_keyword) > 100 then raise exception 'Saved search keyword is up to 100 characters' using errcode = '22023'; end if;
 if p_filters is null or jsonb_typeof(p_filters) <> 'object' then raise exception 'Saved search filters must be an object' using errcode = '22023'; end if;
 select count(*) into n from public.grant_saved_searches where org_id = p_org;
 if n >= 20 then raise exception 'At most 20 saved searches per organization' using errcode = '22023'; end if;
 insert into public.grant_saved_searches(org_id, user_id, name, keyword, filters)
 values(p_org, p_user, btrim(p_name), p_keyword, p_filters) returning * into s;
 return s;
end $$;
revoke all on function public.pw_grant_saved_search_create(uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.pw_grant_saved_search_create(uuid, uuid, text, text, jsonb) to service_role;

create or replace function public.pw_grant_saved_search_rename(p_id uuid, p_org uuid, p_user uuid, p_name text)
returns public.grant_saved_searches language plpgsql security invoker set search_path = '' as $$
declare s public.grant_saved_searches;
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 if p_name is null or length(btrim(p_name)) < 1 or length(p_name) > 200 then raise exception 'Saved search name is 1 to 200 characters' using errcode = '22023'; end if;
 update public.grant_saved_searches set name = btrim(p_name) where id = p_id and org_id = p_org returning * into s;
 if not found then raise exception 'Saved search not found' using errcode = 'P0002'; end if;
 return s;
end $$;
revoke all on function public.pw_grant_saved_search_rename(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.pw_grant_saved_search_rename(uuid, uuid, uuid, text) to service_role;

create or replace function public.pw_grant_saved_search_delete(p_id uuid, p_org uuid, p_user uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 delete from public.grant_saved_searches where id = p_id and org_id = p_org;
 if not found then raise exception 'Saved search not found' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.pw_grant_saved_search_delete(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.pw_grant_saved_search_delete(uuid, uuid, uuid) to service_role;

create or replace function public.pw_grant_alert_target(p_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare email text;
begin
 select u.email into email from auth.users u where u.id = p_user and u.email_confirmed_at is not null;
 return email;
end $$;
revoke all on function public.pw_grant_alert_target(uuid) from public, anon, authenticated;
grant execute on function public.pw_grant_alert_target(uuid) to service_role;

-- Drop the old-signature functions. Nothing in the repo calls them:
-- proposals.js calls only the new signatures (with p_user and
-- p_keyword), and the alert runner calls grant_alert_target(p_user),
-- whose signature is unchanged. The old query and updated_at columns
-- stay; only the dead functions go.
drop function if exists public.pw_grant_saved_search_list(uuid);
drop function if exists public.pw_grant_saved_search_create(uuid, text, text, jsonb);
drop function if exists public.pw_grant_saved_search_rename(uuid, text);
drop function if exists public.pw_grant_saved_search_delete(uuid);
