-- Template gallery + reusable content library (Proposal top 10, Feature 8,
-- Dec 9, 2026). New tables, service-role only like the other proposal
-- tables: RLS is enabled with no permissive policy, so only the service
-- key (through the proposals function, which checks organization
-- membership first) reads or writes them.
--
-- proposal_templates: one row per template. org_id null is a built-in
-- template shipped below; an org_id is a template an organization saved
-- from one of its own projects. structure is {sections: [{title, text}]},
-- a starting draft, never a sent proposal.
-- proposal_content_blocks: one row per reusable block. content is
-- {sections: [{title, text}], pricing?: {...}}; a block with a pricing
-- payload inserts the pricing table as well as its sections. At most 200
-- entries per organization, matching the grant answers library cap; the
-- cap is enforced in the proposals function, not here, so a future
-- migration can move it without touching the table.
-- Apply in the Supabase dashboard SQL Editor; the gallery and library
-- fail until it is applied. Migrations live in the PR only and are never
-- applied to production by this change.
create table public.proposal_templates (
 id uuid primary key default gen_random_uuid(),
 org_id uuid references public.kb_organizations(id) on delete cascade,
 name text not null check(length(btrim(name)) between 1 and 200),
 type text not null check(type in ('rfp-response','cover','executive-summary','pricing','terms')),
 structure jsonb not null default '{"sections":[]}'::jsonb,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index proposal_templates_org on public.proposal_templates(org_id, type);
alter table public.proposal_templates enable row level security;
revoke all on public.proposal_templates from public, anon, authenticated;
grant all on public.proposal_templates to service_role;

create table public.proposal_content_blocks (
 id uuid primary key default gen_random_uuid(),
 org_id uuid not null references public.kb_organizations(id) on delete cascade,
 name text not null check(length(btrim(name)) between 1 and 200),
 type text not null check(type in ('pricing-table','signature-block','multi-column','product-table','full-width-image','standard-section')),
 content jsonb not null default '{"sections":[]}'::jsonb,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index proposal_content_blocks_org on public.proposal_content_blocks(org_id, updated_at desc);
alter table public.proposal_content_blocks enable row level security;
revoke all on public.proposal_content_blocks from public, anon, authenticated;
grant all on public.proposal_content_blocks to service_role;

-- Built-in templates (org_id null): starting drafts with sections, each
-- carrying [NEEDS INPUT] markers where the writer must supply firm
-- content. Choosing one creates a new draft project; nothing is sent
-- until the user edits and sends it.
insert into public.proposal_templates(org_id, name, type, structure) values
(null, 'RFP response', 'rfp-response', '{"sections":[{"title":"Cover letter","text":"[NEEDS INPUT: address the buyer by name, name the solicitation, and state in one paragraph why this proposal answers it.]"},{"title":"Executive summary","text":"[NEEDS INPUT: summarize the offer, the outcome for the buyer, and the price in three short paragraphs.]"},{"title":"Technical approach","text":"[NEEDS INPUT: describe how the work will be done, step by step, with evidence for each claim.]"},{"title":"Management approach","text":"[NEEDS INPUT: name the team, the schedule, and how progress is reported.]"},{"title":"Past performance","text":"[NEEDS INPUT: three relevant past projects with outcomes, each tied to evidence.]"},{"title":"Pricing","text":"[NEEDS INPUT: build the pricing table from the draft, or replace this section with the structured pricing table.]"},{"title":"Terms and conditions","text":"[NEEDS INPUT: state validity, assumptions, and payment terms.]"}]}'::jsonb),
(null, 'Cover letter', 'cover', '{"sections":[{"title":"Cover letter","text":"[NEEDS INPUT: address the buyer by name, name the solicitation, and state in one paragraph why this proposal answers it.]"},{"title":"About us","text":"[NEEDS INPUT: two paragraphs on the company, with evidence for every claim.]"},{"title":"Contact","text":"[NEEDS INPUT: name, role, email and phone for the point of contact.]"}]}'::jsonb),
(null, 'Executive summary', 'executive-summary', '{"sections":[{"title":"Executive summary","text":"[NEEDS INPUT: summarize the offer, the outcome for the buyer, and the price in three short paragraphs.]"},{"title":"Why us","text":"[NEEDS INPUT: three differentiators, each tied to evidence.]"},{"title":"Key outcomes","text":"[NEEDS INPUT: the measurable outcomes the buyer gets, with the evidence behind each.]"}]}'::jsonb),
(null, 'Pricing', 'pricing', '{"sections":[{"title":"Pricing summary","text":"[NEEDS INPUT: one paragraph stating the total and what it covers.]"},{"title":"Pricing table","text":"[NEEDS INPUT: build the pricing table from the draft, or replace this section with the structured pricing table.]"},{"title":"Payment terms","text":"[NEEDS INPUT: invoicing schedule and payment terms.]"}]}'::jsonb),
(null, 'Terms and conditions', 'terms', '{"sections":[{"title":"Terms and conditions","text":"[NEEDS INPUT: state validity, assumptions, and payment terms.]"},{"title":"Assumptions","text":"[NEEDS INPUT: list every assumption the price depends on.]"},{"title":"Validity","text":"[NEEDS INPUT: how long the offer stands.]"}]}'::jsonb);
