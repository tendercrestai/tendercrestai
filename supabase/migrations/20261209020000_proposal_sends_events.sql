-- Proposal sends + share sent/sign events (Feature 4, Dec 9, 2026):
-- the guided send wizard records every send in proposal_sends (one row
-- per recipient: delivery, subject, signature request, order, email
-- state) and in the tracking hub as a 'sent' share event, so a sent
-- proposal shows in the hub with its recipient list and timestamp. A
-- recipient signature is a 'sign' share event. Both types are added to
-- the proposal_share_events check constraint, and pw_proposal_share_event
-- inserts them only for a share that is still active (not revoked or
-- expired). Apply in the Supabase dashboard SQL Editor; sends fail until
-- it is applied.
create table public.proposal_sends (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null references public.pw_projects(id) on delete cascade,
 org_id uuid not null references public.kb_organizations(id) on delete cascade,
 share_id uuid references public.proposal_shares(id) on delete set null,
 recipient_name text not null check(length(btrim(recipient_name)) between 1 and 200),
 recipient_email text not null check(length(btrim(recipient_email)) between 3 and 254),
 delivery text not null check(delivery in ('link','attachment')),
 subject text not null check(length(btrim(subject)) between 1 and 200),
 sign_required boolean not null default false,
 sign_order integer not null default 0 check(sign_order >= 0),
 email_state text not null default 'Pending' check(email_state in ('Pending','Sent','Failed')),
 delivery_id text,
 sent_at timestamptz not null default now(),
 created_by uuid not null references auth.users(id)
);
create index proposal_sends_project on public.proposal_sends(project_id, sent_at desc, id);
create index proposal_sends_share on public.proposal_sends(share_id);
-- Service-only table, like the pw_* tables: RLS is enabled with no
-- permissive policy, so only the service key (through the functions
-- below) reads or writes it. No authenticated select policy is added.
alter table public.proposal_sends enable row level security;
revoke all on public.proposal_sends from public, anon, authenticated;
grant all on public.proposal_sends to service_role;

-- The event_type check was created inline with the table, so its name
-- is the generated <table>_<column>_check; drop it by lookup so this
-- migration does not depend on the generated name, then re-add it with
-- the two new types.
do $$
declare c text;
begin
 select conname into c from pg_constraint where conrelid='public.proposal_share_events'::regclass and contype='c' and pg_get_constraintdef(oid) like '%event_type%';
 if c is not null then execute 'alter table public.proposal_share_events drop constraint ' || quote_ident(c); end if;
end $$;
alter table public.proposal_share_events add constraint proposal_share_events_event_type_check check(event_type in ('view','dwell','select','sent','sign'));

-- Record a 'sent' or 'sign' event for a share link. The share must be
-- active: a revoked or expired link records nothing, even if the caller
-- skipped the check. A 'sign' event needs a signer name of 1 to 200
-- characters. Signature-order enforcement lives in the function code,
-- which checks earlier signers before calling this RPC.
create function public.pw_proposal_share_event(p_id uuid, p_type text, p_detail jsonb)
returns public.proposal_share_events language plpgsql security invoker set search_path = '' as $$
declare e public.proposal_share_events;
begin
 if p_type not in ('sent','sign') then raise exception 'Share event type must be sent or sign' using errcode = '22023'; end if;
 if p_detail is null or jsonb_typeof(p_detail) <> 'object' then raise exception 'Share event detail must be an object' using errcode = '22023'; end if;
 if p_type = 'sign' and (p_detail->>'name' is null or length(btrim(p_detail->>'name')) < 1 or length(p_detail->>'name') > 200) then raise exception 'Signer name is 1 to 200 characters' using errcode = '22023'; end if;
 if not exists(select 1 from public.proposal_shares where id = p_id and revoked_at is null and (expires_at is null or expires_at > now())) then raise exception 'Share link is expired or revoked' using errcode = 'P0001'; end if;
 insert into public.proposal_share_events(share_id, event_type, detail) values(p_id, p_type, p_detail) returning * into e;
 return e;
end $$;
revoke all on function public.pw_proposal_share_event(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.pw_proposal_share_event(uuid, text, jsonb) to service_role;
