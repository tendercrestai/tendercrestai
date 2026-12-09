-- Proposal share links + per-document tracking hub (Feature 1, Dec 9,
-- 2026): two new tables, proposal_shares and proposal_share_events,
-- plus one new ft_admit kind, 'proposal-share', for the public view
-- endpoint. A share is one row per recipient: the hosted proposal view
-- is reached through a signed token (share id + HMAC, computed in the
-- function code, never stored), so the tables hold no secret. Views are
-- counted per recipient: one open per recipient updates first/last
-- viewed, never inflates a count; the events table is the audit trail
-- (link created, opened, section dwell, pricing selections). No
-- tracking pixels are recorded anywhere: emailed DOCX/PDF exports
-- carry no beacon. Apply in the Supabase dashboard SQL Editor; until
-- it is applied, share creation fails with a setup message and the
-- public view endpoint returns 503. No allowance, quota, price or
-- plan change: sharing is included in every RFP plan.
create table public.proposal_shares (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null references public.pw_projects(id) on delete cascade,
 org_id uuid not null references public.kb_organizations(id) on delete cascade,
 created_by uuid not null references auth.users(id),
 recipient_name text not null check(length(btrim(recipient_name)) between 1 and 200),
 recipient_email text not null check(length(btrim(recipient_email)) between 3 and 254),
 expires_at timestamptz,
 revoked_at timestamptz,
 first_viewed_at timestamptz,
 last_viewed_at timestamptz,
 created_at timestamptz not null default now()
);
create index proposal_shares_project on public.proposal_shares(project_id, created_at desc, id);
create index proposal_shares_org on public.proposal_shares(org_id, created_at desc, id);
create table public.proposal_share_events (
 id uuid primary key default gen_random_uuid(),
 share_id uuid not null references public.proposal_shares(id) on delete cascade,
 event_type text not null check(event_type in ('view','dwell','select')),
 section_id text,
 seconds integer check(seconds is null or (seconds between 0 and 3600)),
 detail jsonb not null default '{}' check(jsonb_typeof(detail) = 'object'),
 created_at timestamptz not null default now()
);
create index proposal_share_events_share on public.proposal_share_events(share_id, created_at desc, id);
-- Service-only tables, like the pw_* tables: RLS is enabled with no
-- permissive policy, so only the service key (through the functions
-- below) reads or writes them. No authenticated select policy is added.
alter table public.proposal_shares enable row level security;
alter table public.proposal_share_events enable row level security;
revoke all on public.proposal_shares from public, anon, authenticated;
revoke all on public.proposal_share_events from public, anon, authenticated;
grant all on public.proposal_shares to service_role;
grant all on public.proposal_share_events to service_role;

-- Create a share link for one recipient. The caller must be an active
-- member of the organization; project membership and the manager/author
-- role are enforced in the function code before this RPC runs. At most
-- 50 live shares per project. Expiry is optional (null means no
-- expiry); when given it must be a future date no more than one year
-- out. The signed token is derived from the returned id, never stored.
create function public.pw_proposal_share_create(p_org uuid, p_user uuid, p_project uuid, p_recipient_name text, p_recipient_email text, p_expires_at timestamptz)
returns public.proposal_shares language plpgsql security invoker set search_path = '' as $$
declare s public.proposal_shares; n integer;
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 if p_recipient_name is null or length(btrim(p_recipient_name)) < 1 or length(p_recipient_name) > 200 then raise exception 'Recipient name is 1 to 200 characters' using errcode = '22023'; end if;
 if p_recipient_email is null or length(btrim(p_recipient_email)) < 3 or length(p_recipient_email) > 254 or p_recipient_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Recipient email is not a valid email address' using errcode = '22023'; end if;
 if p_expires_at is not null and (p_expires_at <= now() or p_expires_at > now() + interval '1 year') then raise exception 'Expiry must be a future date within one year' using errcode = '22023'; end if;
 select count(*) into n from public.proposal_shares where project_id = p_project and revoked_at is null;
 if n >= 50 then raise exception 'At most 50 active shares per proposal' using errcode = '22023'; end if;
 insert into public.proposal_shares(project_id, org_id, created_by, recipient_name, recipient_email, expires_at)
 values(p_project, p_org, p_user, btrim(p_recipient_name), btrim(p_recipient_email), p_expires_at) returning * into s;
 return s;
end $$;
revoke all on function public.pw_proposal_share_create(uuid, uuid, uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_create(uuid, uuid, uuid, text, text, timestamptz) to service_role;

-- List a project's shares, newest first. Any active member of the
-- organization may list them; project membership is enforced in the
-- function code before this RPC runs.
create function public.pw_proposal_share_list(p_org uuid, p_user uuid, p_project uuid)
returns setof public.proposal_shares language plpgsql security invoker set search_path = '' as $$
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 return query select * from public.proposal_shares where project_id = p_project order by created_at desc, id desc;
end $$;
revoke all on function public.pw_proposal_share_list(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_list(uuid, uuid, uuid) to service_role;

-- Revoke a share link. The row must belong to the project, and the
-- caller must be an active member of the organization. Revoked links
-- stop working immediately; past events are kept as the audit trail.
create function public.pw_proposal_share_revoke(p_org uuid, p_user uuid, p_id uuid, p_project uuid)
returns public.proposal_shares language plpgsql security invoker set search_path = '' as $$
declare s public.proposal_shares;
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 update public.proposal_shares set revoked_at = now() where id = p_id and project_id = p_project and revoked_at is null returning * into s;
 if not found then raise exception 'Share link not found or already revoked' using errcode = 'P0002'; end if;
 return s;
end $$;
revoke all on function public.pw_proposal_share_revoke(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_revoke(uuid, uuid, uuid, uuid) to service_role;

-- Resolve a share for the public view. No membership check: the signed
-- token is the capability. Returns the share row plus the project id
-- and org id it belongs to; expiry and revocation are enforced by the
-- caller and re-checked on every event write below.
create function public.pw_proposal_share_open(p_id uuid)
returns table(id uuid, project_id uuid, org_id uuid, recipient_name text, recipient_email text, expires_at timestamptz, revoked_at timestamptz, first_viewed_at timestamptz, last_viewed_at timestamptz, created_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
begin
 return query select s.id, s.project_id, s.org_id, s.recipient_name, s.recipient_email, s.expires_at, s.revoked_at, s.first_viewed_at, s.last_viewed_at, s.created_at
 from public.proposal_shares s where s.id = p_id;
end $$;
revoke all on function public.pw_proposal_share_open(uuid) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_open(uuid) to service_role;

-- Record one open of a share link. Re-checks revocation and expiry in
-- SQL so a revoked or expired link cannot log a view even if the
-- caller skipped the check. One open updates first/last viewed; it
-- never inflates a count.
create function public.pw_proposal_share_view(p_id uuid)
returns public.proposal_shares language plpgsql security invoker set search_path = '' as $$
declare s public.proposal_shares;
begin
 update public.proposal_shares set first_viewed_at = coalesce(first_viewed_at, now()), last_viewed_at = now()
 where id = p_id and revoked_at is null and (expires_at is null or expires_at > now()) returning * into s;
 if not found then raise exception 'Share link is expired or revoked' using errcode = 'P0001'; end if;
 insert into public.proposal_share_events(share_id, event_type) values(p_id, 'view');
 return s;
end $$;
revoke all on function public.pw_proposal_share_view(uuid) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_view(uuid) to service_role;

-- Record section dwell time for a share link, in seconds (0 to 3600
-- per report). Re-checks revocation and expiry in SQL. Dwell is only
-- ever shown as an aggregate per recipient per section; no per-second
-- timeline is kept.
create function public.pw_proposal_share_dwell(p_id uuid, p_section_id text, p_seconds integer)
returns void language plpgsql security invoker set search_path = '' as $$
declare ok boolean;
begin
 if p_seconds is null or p_seconds < 0 or p_seconds > 3600 then raise exception 'Dwell seconds must be 0 to 3600' using errcode = '22023'; end if;
 if p_section_id is null or length(p_section_id) > 200 then raise exception 'Section id is up to 200 characters' using errcode = '22023'; end if;
 select exists(select 1 from public.proposal_shares where id = p_id and revoked_at is null and (expires_at is null or expires_at > now())) into ok;
 if not ok then raise exception 'Share link is expired or revoked' using errcode = 'P0001'; end if;
 insert into public.proposal_share_events(share_id, event_type, section_id, seconds) values(p_id, 'dwell', p_section_id, p_seconds);
end $$;
revoke all on function public.pw_proposal_share_dwell(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_dwell(uuid, text, integer) to service_role;

-- Record a recipient pricing selection for a share link. Re-checks
-- revocation and expiry in SQL. The selections JSON is validated in
-- the function code before this RPC runs; the event row is the audit
-- trail and the latest selection per share is what the sender sees.
create function public.pw_proposal_share_select(p_id uuid, p_detail jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare ok boolean;
begin
 if p_detail is null or jsonb_typeof(p_detail) <> 'object' then raise exception 'Selections must be an object' using errcode = '22023'; end if;
 select exists(select 1 from public.proposal_shares where id = p_id and revoked_at is null and (expires_at is null or expires_at > now())) into ok;
 if not ok then raise exception 'Share link is expired or revoked' using errcode = 'P0001'; end if;
 insert into public.proposal_share_events(share_id, event_type, detail) values(p_id, 'select', p_detail);
end $$;
revoke all on function public.pw_proposal_share_select(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_select(uuid, jsonb) to service_role;

-- List a project's share events, newest first, capped at 200 rows.
-- Any active member of the organization may list them; project
-- membership is enforced in the function code before this RPC runs.
create function public.pw_proposal_share_events(p_org uuid, p_user uuid, p_project uuid)
returns table(id uuid, share_id uuid, event_type text, section_id text, seconds integer, detail jsonb, created_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
begin
 perform public.kb_require(p_org, p_user, array['owner', 'reviewer', 'editor', 'viewer']);
 return query select e.id, e.share_id, e.event_type, e.section_id, e.seconds, e.detail, e.created_at
 from public.proposal_share_events e join public.proposal_shares s on s.id = e.share_id
 where s.project_id = p_project order by e.created_at desc, e.id desc limit 200;
end $$;
revoke all on function public.pw_proposal_share_events(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_events(uuid, uuid, uuid) to service_role;

-- Give the public proposal-share view its own ft_admit kind so share
-- opens stop sharing the free-tools budget. Same shape as
-- 20261208050000_ft_admit_grants_dossier.sql: only the allowlist
-- changes. Public views admit under 'proposal-share' (100 per IP, 2000
-- shared per UTC day); share events and selections are token-gated and
-- need no admission. Until this migration is applied, the public view
-- admission throws and the share view degrades to a setup message,
-- never to an open link.
create or replace function public.ft_admit(p_ip text,p_kind text,p_limit integer,p_global integer) returns void language plpgsql security invoker set search_path='' as $$
declare d date:=(now() at time zone 'UTC')::date;a integer;b integer;
begin
 if p_kind not in ('shred','email','event','sam','ai','nyc','grants','bonfire','webs','socrata','dc-pass','grants-dossier','proposal-share') or p_limit<1 or p_global<1 then raise exception 'Invalid tool admission' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended('ft:'||d::text||':'||p_kind,0));
 select n into a from public.ft_rates where day=d and kind=p_kind and key=p_ip;
 select n into b from public.ft_rates where day=d and kind=p_kind and key='global';
 if coalesce(a,0)>=p_limit or coalesce(b,0)>=p_global then raise exception 'Free tool limit reached. Try again after the UTC daily reset or explore a trial.' using errcode='P0001';end if;
 insert into public.ft_rates values(d,p_kind,p_ip,1) on conflict(day,kind,key) do update set n=ft_rates.n+1;
 insert into public.ft_rates values(d,p_kind,'global',1) on conflict(day,kind,key) do update set n=ft_rates.n+1;
end $$;

revoke all on function public.ft_admit(text,text,integer,integer) from public,anon,authenticated;
grant execute on function public.ft_admit(text,text,integer,integer) to service_role;
