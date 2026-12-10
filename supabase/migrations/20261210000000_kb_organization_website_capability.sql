-- Inline company setup (UX first slice, change 8, Dec 9, 2026): the
-- "Start a proposal" form collects the organization website and a
-- one-paragraph capability statement inline, so a new customer never
-- leaves the proposal flow for the Knowledge Library. Both columns are
-- nullable; the bootstrap function keeps its old two-argument call
-- working through defaults, so callers that only send a name are
-- unaffected. Apply in the Supabase dashboard SQL Editor; migrations
-- live in the PR only and are never applied to production by this change.
alter table public.kb_organizations
 add column if not exists website text check (website is null or length(btrim(website)) between 1 and 300),
 add column if not exists capability_statement text check (capability_statement is null or length(btrim(capability_statement)) between 1 and 5000);
drop function if exists public.kb_bootstrap(uuid, text);
create function public.kb_bootstrap(p_user uuid, p_name text, p_website text default null, p_capability_statement text default null) returns uuid language plpgsql security invoker set search_path='' as $$
declare org uuid;
begin
 if length(btrim(p_name)) not between 1 and 200 then raise exception 'Invalid name' using errcode='22023'; end if;
 if p_website is not null and length(btrim(p_website)) not between 1 and 300 then raise exception 'Invalid website' using errcode='22023'; end if;
 if p_capability_statement is not null and length(btrim(p_capability_statement)) not between 1 and 5000 then raise exception 'Invalid capability statement' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('kb-owner:'||p_user::text,0));
 select id into org from public.kb_organizations where created_by=p_user;
 if org is not null then return org; end if;
 insert into public.kb_organizations(name,created_by,website,capability_statement) values(p_name,p_user,nullif(btrim(p_website),''),nullif(btrim(p_capability_statement),'')) returning id into org;
 insert into public.kb_memberships values(org,p_user,'owner',true);
 insert into public.kb_audit_events(org_id,actor_id,action,target_id) values(org,p_user,'organization.created',org);
 return org;
end $$;
