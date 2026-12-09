-- Approval as a workflow step (Proposal top 10, Feature 9, Dec 9, 2026).
-- One row per approver per submission: "Submit for approval" creates a
-- row for each chosen approver, and each approver decides independently.
-- Approval is a status and a record, NOT a lock: the author can still
-- edit while in review, and an edit after submission marks a pending
-- row "outdated" (see the commit hook in proposal-service.js, which
-- marks pending rows outdated when the saved revision passes
-- submitted_revision). Requested changes return the project to Draft
-- with the comment attached; the project-level status is derived from
-- the latest submission's rows (see proposal-approval.js).
-- No approval groups exist in the product, so v1 supports individual
-- approvers only; the scope's "approval groups where the org has them"
-- has nothing to pick from.
-- Service-role only, like the other proposal tables: RLS is enabled
-- with no permissive policy, so only the service key (through the
-- proposals function, which checks project membership first) reads or
-- writes it. Apply in the Supabase dashboard SQL Editor; approval
-- submit/decide fail until it is applied. Migrations live in the PR
-- only and are never applied to production by this change.
create table public.proposal_approvals (
 id uuid primary key default gen_random_uuid(),
 project_id uuid not null references public.pw_projects(id) on delete cascade,
 org_id uuid not null references public.kb_organizations(id) on delete cascade,
 approver_id uuid not null,
 submitted_by uuid not null,
 note text not null default '' check(length(note) <= 2000),
 status text not null check(status in ('pending','approved','changes-requested','outdated')),
 comment text not null default '' check(length(comment) <= 3000),
 submitted_revision integer not null check(submitted_revision >= 0),
 created_at timestamptz not null default now(),
 decided_at timestamptz,
 updated_at timestamptz not null default now()
);
create index proposal_approvals_project on public.proposal_approvals(project_id, created_at desc);
create index proposal_approvals_inbox on public.proposal_approvals(approver_id, created_at desc) where status = 'pending';
alter table public.proposal_approvals enable row level security;
revoke all on public.proposal_approvals from public, anon, authenticated;
grant all on public.proposal_approvals to service_role;
