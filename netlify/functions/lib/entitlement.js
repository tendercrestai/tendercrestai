// Workspace entitlement gate (Dec 27, 2026 E2E audit, Archit decision:
// gate workspace on entitlement). Free public tools (demo, free shredder,
// opportunities, bid-check) never call this. Workspace AI drafting, KB,
// compliance shred, share/send require an active, trialing, or
// complimentary plan. Past due keeps read/export of existing work only.
// No plan / cancelled gets an upgrade error. Enforced server-side at
// every entry point; the UI banner is only a reflection of this state.
//
// Source of truth mirrors submit-proposal/account-usage: the Supabase
// billing binding (cc_bind_billing) first, then Airtable Companies rows
// matching the verified sign-in email. Duplicate rows (Dec 29, 2026):
// agreeing duplicates and live+stale (cancelled/inactive) duplicates are
// tolerated with a deterministic company pick; divergent live duplicates
// (two live rows disagreeing on state, subscription, or tier) keep reads
// but block writes with 503 billing_review until support merges them,
// because credits are keyed by company row and either row could be the
// one being charged. Credit-consuming paths (account-usage,
// submit-proposal) still fail closed on ANY duplicates.
const { RequestError } = require('./rfp-security');
const credits = require('./credits');

// Re-exported so gate callers/tests share the single portal constant
// defined in credits.js (also hard-coded in auth.html/index.html).
const PORTAL_URL = credits.PORTAL_URL;

const RANK = { active: 4, trialing: 3, complimentary: 3, past_due: 2, inactive: 1, none: 0 };

// Classify one Airtable Companies record. Uses credits.entitlement()
// for period/quota validity so gating can never drift from credit
// enforcement: a row credits would reject for expiry is not "active".
function stateForCompany(company, now = Date.now()) {
  const fields = (company && company.fields) || {};
  const status = fields.Status;
  if (status === 'Past Due') return 'past_due';
  if (status !== 'Active' && status !== 'Trialing') return 'inactive';
  try {
    credits.entitlement(company, now);
  } catch (e) {
    // Expired allowance / renewal pending: read-only like past due when
    // a paid subscription exists, otherwise inactive.
    if (e && e.status === 403 && fields['Stripe Subscription ID']) return 'past_due';
    if (e && e.status === 403) return 'inactive';
    throw e; // 503 sync problems stay loud, never silently grant/deny
  }
  if (fields['Complimentary Access'] === true && !fields['Stripe Subscription ID']) return 'complimentary';
  return status === 'Trialing' ? 'trialing' : 'active';
}

function classify(companies, now) {
  return (companies || []).map(company => ({ company, state: stateForCompany(company, now) }));
}

function bestState(companies, now = Date.now()) {
  let best = 'none';
  for (const { state } of classify(companies, now)) {
    if (RANK[state] > RANK[best]) best = state;
  }
  return best;
}

// Deterministic pick among duplicate rows: best entitlement state first,
// then lowest record id, then earliest createdTime. Never Airtable
// return order, so every entry point resolves the same company row.
function compareClassified(a, b) {
  if (RANK[a.state] !== RANK[b.state]) return RANK[b.state] - RANK[a.state];
  const aId = String((a.company && a.company.id) || '');
  const bId = String((b.company && b.company.id) || '');
  if (aId !== bId) return aId < bId ? -1 : 1;
  const aCreated = String((a.company && a.company.createdTime) || '');
  const bCreated = String((b.company && b.company.createdTime) || '');
  if (aCreated !== bCreated) return aCreated < bCreated ? -1 : 1;
  return 0;
}

function selectCompany(companies, now = Date.now()) {
  const entries = classify(companies, now).sort(compareClassified);
  return entries.length ? entries[0].company : null;
}

// Entitlement-relevant identity of a live row. Two live rows agree only
// if state, Stripe subscription, effective tier, and complimentary flag
// all match; anything else means support must merge/review them.
function liveSignature({ company, state }) {
  const fields = (company && company.fields) || {};
  return [
    state,
    fields['Stripe Subscription ID'] || '',
    fields['Subscription Tier'] || fields['Calculated Tier'] || '',
    fields['Complimentary Access'] === true ? 'complimentary' : ''
  ].join('|');
}

// Duplicate analysis for a set of Companies rows matching one email.
// "Live" is past_due or better; cancelled/inactive rows are stale and
// never make a set divergent. Returns the best state and the
// deterministic company pick alongside the duplicate flags.
function duplicateInfo(companies, now = Date.now()) {
  const entries = classify(companies, now);
  const live = entries.filter(entry => RANK[entry.state] >= RANK.past_due);
  const signatures = new Set(live.map(liveSignature));
  const sorted = [...entries].sort(compareClassified);
  return {
    duplicates: entries.length > 1,
    divergent: live.length > 1 && signatures.size > 1,
    state: sorted.length ? sorted[0].state : 'none',
    company: sorted.length ? sorted[0].company : null
  };
}

// Entitled states cache for 60 s. Past-due/none/inactive (and divergent,
// which support may merge at any moment) cache only briefly so a card
// update, fresh checkout, or merge is reflected within ~10 s. The cache
// is bounded; values are frozen so callers cannot mutate shared state.
const CACHE_TTL_MS = 60000;
const SHORT_CACHE_TTL_MS = 10000;
const CACHE_MAX_ENTRIES = 500;
const cache = new Map();
function clearEntitlementCache() { cache.clear(); }

function cacheTtlFor(value) {
  return RANK[value.state] >= RANK.trialing && !value.divergent ? CACHE_TTL_MS : SHORT_CACHE_TTL_MS;
}

function cacheSet(email, value, now) {
  cache.delete(email); // refresh insertion order on replace
  if (cache.size >= CACHE_MAX_ENTRIES) {
    for (const [key, entry] of cache) {
      if (now - entry.at >= entry.ttl) cache.delete(key);
    }
    while (cache.size >= CACHE_MAX_ENTRIES) {
      cache.delete(cache.keys().next().value); // evict oldest
    }
  }
  cache.set(email, { at: now, ttl: cacheTtlFor(value), value });
}

function billingReviewError() {
  const error = new RequestError(503, 'Multiple billing accounts match this email. Please contact support so we can merge them.');
  error.code = 'billing_review';
  error.billingUrl = '/contact.html';
  error.entitlementState = 'billing_review';
  return error;
}

// Resolve the caller's entitlement. `deps` is injectable for tests:
// { boundCompany(config,user,root,headers), fetchImpl, now } where `now`
// is epoch ms (or a function returning it) used for cache and state
// classification.
async function entitlementForUser(config, user, deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now()
    : Number.isFinite(deps.now) ? deps.now : Date.now();
  const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (!email) return Object.freeze({ state: 'none', company: null, duplicates: false, divergent: false });
  const cached = cache.get(email);
  if (cached && now - cached.at < cached.ttl) return cached.value;
  const source = require('./billing-source').billingSource();
  if (!source.pat) throw new RequestError(503, 'Billing verification is temporarily unavailable.');
  const root = source.root, headers = { Authorization: 'Bearer ' + source.pat };
  const bound = await (deps.boundCompany || require('./customer-care').boundCompany)(config, user, root, headers);
  let value;
  if (bound) {
    value = { state: stateForCompany(bound, now), company: bound, duplicates: false, divergent: false };
  } else {
    const escaped = email.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const q = new URLSearchParams({ filterByFormula: "LOWER(TRIM({Billing Email})) = '" + escaped + "'", maxRecords: '11' });
    const fetchImpl = deps.fetchImpl || fetch;
    const r = await fetchImpl(root + '/' + source.company + '?' + q, { headers, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new RequestError(503, 'Billing verification is temporarily unavailable.');
    const data = await r.json();
    if (!Array.isArray(data.records)) throw new RequestError(503, 'Billing verification needs review.');
    if (data.records.length > 10) throw billingReviewError();
    if (!data.records.length) value = { state: 'none', company: null, duplicates: false, divergent: false };
    else value = duplicateInfo(data.records, now);
  }
  // Team members: an invited member with no own plan works under the
  // org owner's entitlement. If the caller's own state is below
  // trialing, resolve owners of orgs they actively belong to and take
  // the best owner state. Best-effort: any lookup failure keeps the
  // caller's own state (fail closed, never grants on error). The owner
  // fallback never returns a divergent value: an owner with divergent
  // live duplicates is skipped, not charged (see orgOwnerState).
  if (RANK[value.state] < RANK.trialing && config && config.url && config.serviceKey && user.id) {
    try {
      const ownerState = await orgOwnerState(config, user, source, headers, deps, now);
      if (ownerState && RANK[ownerState.state] > RANK[value.state]) {
        value = { ...ownerState, viaOrgOwner: true };
      }
    } catch (e) {
      console.error(JSON.stringify({ event: 'entitlement_org_owner_lookup_failed', error: String(e && e.message || e) }));
    }
  }
  value = Object.freeze(value);
  cacheSet(email, value, now);
  return value;
}

async function orgOwnerState(config, user, source, headers, deps, now = Date.now()) {
  const fetchImpl = deps.fetchImpl || fetch;
  const serviceHeaders = { apikey: config.serviceKey, Authorization: 'Bearer ' + config.serviceKey };
  const getJson = async (url, hdrs) => {
    const r = await fetchImpl(url, { headers: hdrs, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    return r.json();
  };
  const mine = await getJson(config.url + '/rest/v1/kb_memberships?user_id=eq.' + user.id + '&active=eq.true&select=org_id,role&limit=20', serviceHeaders);
  if (!Array.isArray(mine) || !mine.length) return null;
  const orgIds = [...new Set(mine.map(m => m.org_id).filter(id => /^[0-9a-f-]{36}$/i.test(id || '')))].slice(0, 5);
  if (!orgIds.length) return null;
  const owners = await getJson(config.url + '/rest/v1/kb_memberships?org_id=in.(' + orgIds.join(',') + ')&role=eq.owner&active=eq.true&select=user_id&limit=10', serviceHeaders);
  if (!Array.isArray(owners)) return null;
  let best = null;
  for (const owner of owners) {
    if (!owner.user_id || owner.user_id === user.id) continue;
    const record = await getJson(config.url + '/auth/v1/admin/users/' + owner.user_id, serviceHeaders);
    const ownerEmail = typeof record?.email === 'string' ? record.email.trim().toLowerCase() : '';
    if (!ownerEmail) continue;
    const escaped = ownerEmail.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const q = new URLSearchParams({ filterByFormula: "LOWER(TRIM({Billing Email})) = '" + escaped + "'", maxRecords: '11' });
    const data = await getJson(source.root + '/' + source.company + '?' + q, headers);
    if (!data || !Array.isArray(data.records) || !data.records.length || data.records.length > 10) continue;
    const info = duplicateInfo(data.records, now);
    // Never grant or charge through divergent owner duplicates: which
    // row holds the quota is exactly what support review must settle.
    if (info.divergent) continue;
    if (!best || RANK[info.state] > RANK[best.state]) best = info;
    if (best.state === 'active') break;
  }
  return best;
}

const UPGRADE_MESSAGE = 'Choose a plan to use the workspace. Your existing work stays saved.';
const PAST_DUE_MESSAGE = 'Your payment is past due. Update your card in the billing portal to resume drafting and sending. You can still read and export existing work.';

// mode 'write': AI drafting, KB writes/search, compliance shred,
// share/send, project create. mode 'read': list/read/export existing
// work (past_due and divergent duplicates allowed, none/inactive
// blocked with upgrade error). mode 'exempt': actions that must stay
// possible with no plan at all (invite preview/accept, listing or
// revoking own share links); never touches billing. Any other mode is
// treated as 'write' (fail closed). Errors carry code, billingUrl, and
// entitlementState for handlers/UI: past_due goes straight to the
// Stripe portal, none/inactive to pricing, divergent duplicates to
// support via billing_review.
async function requireEntitlement(config, user, mode = 'write', deps = {}) {
  if (mode === 'exempt') return Object.freeze({ state: 'exempt', company: null });
  const value = await entitlementForUser(config, user, deps);
  const { state } = value;
  if (mode !== 'read' && value.divergent) throw billingReviewError();
  if (RANK[state] >= RANK.trialing) return value;
  if (state === 'past_due' && mode === 'read') return value;
  const error = new RequestError(403, state === 'past_due' ? PAST_DUE_MESSAGE : UPGRADE_MESSAGE);
  error.code = state === 'past_due' ? 'subscription_past_due' : 'subscription_required';
  error.billingUrl = state === 'past_due' ? PORTAL_URL : '/pricing';
  error.entitlementState = state;
  throw error;
}

module.exports = {
  stateForCompany, bestState, duplicateInfo, selectCompany,
  entitlementForUser, requireEntitlement, clearEntitlementCache,
  RANK, PORTAL_URL, CACHE_TTL_MS, SHORT_CACHE_TTL_MS, CACHE_MAX_ENTRIES
};
