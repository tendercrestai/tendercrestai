# E2E remaining follow-up Dec 29, 2026

## Urgent open-feed bug
Six lanes (CA Grants, CanadaBuys, USAC E-Rate, UK Find a Tender, UK Contracts Finder, World Bank) admit as open-feed, missing from ft_admit allowlist. Uncached search/detail fails Invalid knowledge request. Keyword A valid. Fix migration in this PR; apply to production Supabase after merge.

## Included
Dry-run company merge planner, complimentary expiry warnings, admission tests.

## Still blocked or decision
- Caption play button top anchor, stale Searching projects status, Canada label copy-paste in UK/USAC/World Bank cards, timezone calendar-date display, grants cursor overfetch, DC deadlineDate, ES prompt hardening, desktop nav 1024 disclosure, dashboard 2-col, offline read-only shell: designed in audit, need code edits + CI + rendered mobile check.
- Complimentary expiry dates for existing accounts (config lists 8, note says 5 perpetual), canonical priority, own-inactive vs org owner, tombstone schema, duplicate live Stripe human decision.
- Live mobile/signup/checkout/portal/EN-ES quality: browser/device + test-mode Stripe, no real charge.
- Tests not run locally due execution-risk flag on clone; CI required.
