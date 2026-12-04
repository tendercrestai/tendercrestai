-- Carry the notice provider through the free-shred job row (Dec 4, 2026):
-- the NOFO-tuned prompt is chosen from the provider that supplied the
-- notice, not from the editable free-text source field. The source regex
-- stays as the fallback for jobs created before this column exists.
alter table public.ft_jobs add column if not exists provider text;
