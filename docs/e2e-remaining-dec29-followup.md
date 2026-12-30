# E2E remaining follow-up Dec 29, 2026

## Urgent open-feed bug
Six lanes (CA Grants, CanadaBuys, USAC E-Rate, UK Find a Tender, UK Contracts Finder, World Bank) admit as open-feed, missing from ft_admit allowlist. Uncached search/detail fails Invalid knowledge request. Keyword A valid. Fix migration in this PR; apply to production Supabase after merge. Code deploy alone does not fix it.

## Included
Dry-run company merge planner, complimentary expiry warnings, admission tests.
Caption play button top-anchored and cues lifted to line:82%; stale Searching projects status clears with result count; Canada label copy-paste fixed in UK/USAC/World Bank cards; calendar-date display in UTC (WEBS Pacific, NYC floating dates, SAM posted); grants cursor overfetch filling 25 open grants with nextCursor; DC deadlineDate field/alias; ES prompt hardening (formal usted, untranslated names/numbers/dates/placeholders, prompt v2); nav disclosure at 1024px; dashboard two-column at desktop; offline read-only shell caching only exact public pages (no query strings) and public CSS, never auth/workspace/API/private.

## Still blocked or decision
- Complimentary expiry dates for existing accounts (config lists 8, note says 5 perpetual), canonical priority, own-inactive vs org owner, tombstone schema, duplicate live Stripe human decision.
- Live mobile/signup/checkout/portal/EN-ES quality: browser/device + test-mode Stripe, no real charge. Rendered caption/nav/dashboard check after deploy.
