-- Saved searches and daily email alerts for new Grants.gov matches
-- (Feature 5, Dec 8, 2026): one new table, grant_saved_searches.
-- A saved search is org-level, not per-project state, so it is not
-- stuffed into pw_projects state JSON. Saving, renaming and deleting a
-- search are ordinary workspace saves through new pw_grant_saved_search_*
-- functions, not pw_commit operations: pw_commit only allowlists saves
-- of project state, so this migration does not redefine pw_commit and
-- its allowlist is unchanged. The daily alert runner (the new
-- grant-alerts-scheduled function) reads the table with the service key
-- and updates last_run_at / last_seen_notice_ids directly; the recipient
-- email comes from pw_grant_alert_target, which reads auth.users the way
-- pw_notification_targets does (confirmed email only, never a title or
-- any project text). Apply in the Supabase dashboard SQL Editor; until
-- it is applied, saving a search fails and the alert runner finds no
-- searches. No allowance or quota change: saved searches and alerts do
-- not consume allowance.
create table public.grant_saved_searches (
 id uuid primary key default gen_random_uuid(),
 org_id uuid not null references public.kb_organizations(id) on delete cascade,
 user_id uuid not null references auth.users(id),
 name text not null check(length(btrim(name)) between 1 and 200),
 keyword text not null default '' check(length(keyword) <= 100),
 filters jsonb not null default '{}' check(jsonb_typeof(filters) = 'object'),
 created_at timestamptz not null default now(),
 last_run_at timestamptz,
 last_seen_notice_ids jsonb not null default '[]' check(jsonb_typeof(last_seen_notice_ids) = 'array')
);
create index grant_saved_searches_org on public.grant_saved_searches(org_id, created_at desc, id);
-- Service-only table, like the pw_* tables: RLS is enabled with no
-- permissive policy, so only the service key (through the functions
-- below) reads or writes it. No authenticated select policy is added.
alter table public.grant_saved_searches enable row level security;
revoke all on public.grant_saved_searches from public, anon, authenticated;
grant all on public.grant_saved_searches to service_role;

-- List an organization's saved searches, oldest first. Any active
-- member of the organization may list them: searches are org-level.
create function public.pw_grant_saved_search_list(p_org uuid, p_user uuid)
returns setof public.grant_saved_searches language plpgsql security invoker set search_path = '' as $$
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 return query select * from public.grant_saved_searches where org_id = p_org order by created_at asc, id asc;
end $$;
revoke all on function public.pw_grant_saved_search_list(uuid, uuid) from public, anon, authenticated;
grant execute on function public.pw_grant_saved_search_list(uuid, uuid) to service_role;

-- Save a search: name defaults to the keyword on the client, so the
-- function only enforces the limits. At most 20 saved searches per
-- organization; the 21st save is rejected, never silently dropped.
create function public.pw_grant_saved_search_create(p_org uuid, p_user uuid, p_name text, p_keyword text, p_filters jsonb)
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

-- Rename a saved search. The row must belong to the organization, and
-- the caller must be an active member of it; the name is the only field
-- an edit changes, so the keyword, filters and alert history are never
-- reset by a rename.
create function public.pw_grant_saved_search_rename(p_id uuid, p_org uuid, p_user uuid, p_name text)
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

-- Delete a saved search. The row must belong to the organization, and
-- the caller must be an active member of it. Deleting stops future
-- alerts for that search; no alert history is kept elsewhere.
create function public.pw_grant_saved_search_delete(p_id uuid, p_org uuid, p_user uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 delete from public.grant_saved_searches where id = p_id and org_id = p_org;
 if not found then raise exception 'Saved search not found' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.pw_grant_saved_search_delete(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.pw_grant_saved_search_delete(uuid, uuid, uuid) to service_role;

-- Alert recipient: the confirmed email of the user who saved the
-- search. Security definer, like pw_notification_targets, because the
-- scheduled runner runs with the service key and auth.users is not
-- readable through PostgREST. Returns null for an unconfirmed or
-- missing email, and the runner then sends nothing for that search.
create function public.pw_grant_alert_target(p_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare email text;
begin
 select u.email into email from auth.users u where u.id = p_user and u.email_confirmed_at is not null;
 return email;
end $$;
revoke all on function public.pw_grant_alert_target(uuid) from public, anon, authenticated;
grant execute on function public.pw_grant_alert_target(uuid) to service_role;
