# E2E remaining scope — Dec 29, 2026 (PR #163)

## Included in PR #163
- Workspace: 429 gaps search/group/paginate (25/page, client-side over loaded gaps), approvals/usage loading/timeout 20s/partial success/retry, preview scroll + empty cover/pricing guidance (display-only), grant >25 sections status summary/filter/paginated browser, compliance saved-analyses states + single numbering, pricing-before-editor regression test.
- Billing/quota: duplicate Companies divergence guard (agreeing tolerated, divergent live writes 503 billing_review, reads allowed, credit paths fail closed, hub no trial on billing_review), team emailed-draft quota via org owner when member has no own row, complimentary Trialing recorded-tier cap, cache 60s entitled / 10s past-due-none-divergent bounded frozen, direct Stripe portal billingUrl, past_due state distinct.
- Public: nav grouped mobile panel (no links removed), hero 5 CTAs to 2 + secondary links, captions split/lifted + loading state, privacy panel dvh/safe-area/no stacked bars, Start trial aria clarity, minimal PWA (manifest, offline page, service worker caches only offline.html, public pages only, never auth/workspace/API), mobile tap/overflow guards.

## Scoped, decision needed (not faked)
- Offline beyond fallback: caching workspace/pricing risks stale pricing/auth. Effort: design + cache invalidation, 1-2 days. Decision: is installable public PWA enough?
- Duplicate row merge/canonical credit row: ops decision, support merge/bind. Credit paths fail closed until then.
- Own inactive row + active org owner: owner quota does not bypass own row. Decision needed.
- Perpetual complimentary requires Status Active; Trialing expires. Member sees owner allowance (viaOrgOwner).
- Desktop nav link removal / dashboard redesign / design tokens: grouping only done. Full redesign is a product decision, multi-day.
- Server-side gaps pagination: client-side now, labelled truncation.
- Real signup/checkout/portal, mobile rendered layout, EN/ES quality at scale: need live browser/device + test-mode Stripe verification after merge/deploy. No real charge in this PR.
- Grants sparse pagination, DC date-only deadlines, long titles: separate SEO/feed decision.
