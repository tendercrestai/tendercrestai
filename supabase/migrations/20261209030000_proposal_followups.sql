-- Automated proposal follow-ups (Feature 6, Dec 9, 2026): one row per
-- share link, auto-created by a trigger when the share is created, so
-- every proposal sent or shared through TenderCrest gets a follow-up
-- schedule without extra work. Frequency is Every day, Once a week
-- (default), or Never; the subject and body are editable per share.
-- Caps: at most 1 follow-up per proposal per day, at most 3 per
-- proposal unless the user re-enables it (re-enabling resets sent_count
-- to 0). The hourly maintenance run sends only while the share is
-- active, the recipient has not opened it (first_viewed_at is null)
-- and has not signed (no 'sign' event), and only for proposals sent or
-- shared through TenderCrest: file-only exports create no share, so
-- they never get a follow-up. Unsubscribe handling mirrors grant
-- reminders: the org-level toggle proposal_followups_enabled (default
-- true, changed only by an org owner or editor through
-- pw_proposal_followups) stops follow-ups for the whole organization,
-- and each share has its own frequency and enable switch in the
-- tracking hub. Apply in the Supabase dashboard SQL Editor; follow-ups
-- do not send until it is applied.
create table public.proposal_followups (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null references public.pw_projects(id) on delete cascade,
 org_id uuid not null references public.kb_organizations(id) on delete cascade,
 share_id uuid not null unique references public.proposal_shares(id) on delete cascade,
 recipient_name text not null check(length(btrim(recipient_name)) between 1 and 200),
 recipient_email text not null check(length(btrim(recipient_email)) between 3 and 254),
 frequency text not null default 'weekly' check(frequency in ('daily','weekly','never')),
 subject text not null check(length(btrim(subject)) between 1 and 200),
 body text not null check(length(btrim(body)) between 1 and 10000),
 enabled boolean not null default true,
 sent_count integer not null default 0 check(sent_count >= 0),
 last_sent_at timestamptz,
 next_run_at timestamptz not null default now() + interval '7 days',
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index proposal_followups_due on public.proposal_followups(next_run_at) where enabled and frequency <> 'never';
create index proposal_followups_project on public.proposal_followups(project_id, share_id);
-- Service-only table, like the pw_* tables: RLS is enabled with no
-- permissive policy, so only the service key (through the functions
-- below) reads or writes it. No authenticated select policy is added.
alter table public.proposal_followups enable row level security;
revoke all on public.proposal_followups from public, anon, authenticated;
grant all on public.proposal_followups to service_role;

-- Auto-create the follow-up schedule when a share link is created,
-- whether from the hub or the send wizard. Default is Once a week,
-- first run 7 days after the share; the sender edits frequency,
-- subject and body in the tracking hub.
create function public.pw_proposal_followup_create() returns trigger language plpgsql security invoker set search_path = '' as $$
begin
 insert into public.proposal_followups(project_id, org_id, share_id, recipient_name, recipient_email, subject, body, next_run_at)
 values(new.project_id, new.org_id, new.id, new.recipient_name, new.recipient_email, 'Following up on our proposal',
 'Hi ' || new.recipient_name || ',' || chr(10) || chr(10) || 'Just following up on the proposal we shared with you. Please let us know if you have any questions.' || chr(10) || chr(10) || 'Best regards',
 now() + interval '7 days')
 on conflict (share_id) do nothing;
 return new;
end $$;
create trigger proposal_followups_auto after insert on public.proposal_shares for each row execute function public.pw_proposal_followup_create();

-- Rows due for a follow-up now: enabled, frequency set, next run
-- reached, under the 3-send cap, share still active, recipient has
-- not opened the proposal and has not signed it. The maintenance run
-- calls this once an hour; the 1-per-day cap is enforced by
-- next_run_at (daily at the earliest) and by sent_count.
create function public.pw_proposal_followups_due()
returns setof public.proposal_followups language plpgsql security invoker set search_path = '' as $$
begin
 return query select f.* from public.proposal_followups f
 join public.proposal_shares s on s.id = f.share_id
 join public.kb_organizations o on o.id = f.org_id
 where f.enabled and f.frequency <> 'never' and f.next_run_at <= now() and f.sent_count < 3
 and s.revoked_at is null and (s.expires_at is null or s.expires_at > now())
 and s.first_viewed_at is null
 and o.proposal_followups_enabled
 and not exists(select 1 from public.proposal_share_events e where e.share_id = f.share_id and e.event_type = 'sign')
 order by f.next_run_at asc, f.id limit 50;
end $$;
revoke all on function public.pw_proposal_followups_due() from public, anon, authenticated;
grant execute on function public.pw_proposal_followups_due() to service_role;

-- The auto-create trigger is invoked by the database, not by clients.
revoke all on function public.pw_proposal_followup_create() from public, anon, authenticated;
grant execute on function public.pw_proposal_followup_create() to service_role;

-- Org-level toggle, mirroring pw_grant_reminders: only an org owner or
-- editor may change it. The default is on; turning it off stops new
-- proposal follow-ups for every project in the organization.
alter table public.kb_organizations add column proposal_followups_enabled boolean not null default true;
create function public.pw_proposal_followups(p_org uuid, p_user uuid, p_enabled boolean) returns void language plpgsql security invoker set search_path = '' as $$
begin
 perform public.kb_require(p_org, p_user, array['owner', 'editor']);
 if p_enabled is null then raise exception 'Invalid proposal follow-up setting' using errcode = '22023'; end if;
 update public.kb_organizations set proposal_followups_enabled = p_enabled where id = p_org;
end $$;
revoke all on function public.pw_proposal_followups(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.pw_proposal_followups(uuid, uuid, boolean) to service_role;
