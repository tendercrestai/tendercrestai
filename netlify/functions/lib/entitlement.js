// Workspace entitlement gate (Dec 27, 2026 E2E audit, Archit decision:
// gate workspace on entitlement). Free public tools (demo, free shredder,
// opportunities, bid-check) never call this. Workspace AI drafting, KB,
// compliance shred, share/send require an active, trialing, or
// complimentary plan. Past due keeps read/export of existing work only.
// No plan / cancelled gets an upgrade error. Enforced server-side at
// every entry point; the UI banner is only a reflection of this state.
//
// Source of truth mirrors submit-proposal/account-usage: the Supabase
// billing binding (cc_bind_billing) first, then a single Airtable
// Companies row matching the verified sign-in email. Multiple email
// matches fail closed for writes (support review), matching the
// existing duplicate-account behavior.
const { RequestError } = require('./rfp-security');
const credits = require('./credits');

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

function bestState(companies, now = Date.now()) {
  let best = 'none';
  for (const company of companies || []) {
    const state = stateForCompany(company, now);
    if (RANK[state] > RANK[best]) best = state;
  }
  return best;
}

const CACHE_TTL_MS = 60000;
const cache = new Map();
function clearEntitlementCache() { cache.clear(); }

// Resolve the caller's entitlement. `deps` is injectable for tests:
// { boundCompany(config,user,root,headers), fetchImpl }.
async function entitlementForUser(config, user, deps = {}) {
  const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (!email) return { state: 'none', company: null };
  const cached = cache.get(email);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  const source = require('./billing-source').billingSource();
  if (!source.pat) throw new RequestError(503, 'Billing verification is temporarily unavailable.');
  const root = source.root, headers = { Authorization: 'Bearer ' + source.pat };
  const bound = await (deps.boundCompany || require('./customer-care').boundCompany)(config, user, root, headers);
  let value;
  if (bound) {
    value = { state: stateForCompany(bound), company: bound };
  } else {
    const escaped = email.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const q = new URLSearchParams({ filterByFormula: "LOWER(TRIM({Billing Email})) = '" + escaped + "'", maxRecords: '11' });
    const fetchImpl = deps.fetchImpl || fetch;
    const r = await fetchImpl(root + '/' + source.company + '?' + q, { headers, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new RequestError(503, 'Billing verification is temporarily unavailable.');
    const data = await r.json();
    if (!Array.isArray(data.records)) throw new RequestError(503, 'Billing verification needs review.');
    if (data.records.length > 10) throw new RequestError(503, 'Multiple billing accounts match this email. Please contact support.');
    if (!data.records.length) value = { state: 'none', company: null };
    else {
      const state = bestState(data.records);
      const company = data.records.find(c => stateForCompany(c) === state) || data.records[0];
      value = { state, company, duplicates: data.records.length > 1 };
    }
  }
  // Team members: an invited member with no own plan works under the
  // org owner's entitlement. If the caller's own state is below
  // trialing, resolve owners of orgs they actively belong to and take
  // the best owner state. Best-effort: any lookup failure keeps the
  // caller's own state (fail closed, never grants on error).
  if (RANK[value.state] < RANK.trialing && config && config.url && config.serviceKey && user.id) {
    try {
      const ownerState = await orgOwnerState(config, user, source, headers, deps);
      if (ownerState && RANK[ownerState.state] > RANK[value.state]) {
        value = { ...ownerState, viaOrgOwner: true };
      }
    } catch (e) {
      console.error(JSON.stringify({ event: 'entitlement_org_owner_lookup_failed', error: String(e && e.message || e) }));
    }
  }
  cache.set(email, { at: Date.now(), value });
  return value;
}

async function orgOwnerState(config, user, source, headers, deps) {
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
    const state = bestState(data.records);
    if (!best || RANK[state] > RANK[best.state]) {
      best = { state, company: data.records.find(c => stateForCompany(c) === state) || data.records[0] };
    }
    if (best.state === 'active') break;
  }
  return best;
}

const UPGRADE_MESSAGE = 'Choose a plan to use the workspace. Your existing work stays saved.';
const PAST_DUE_MESSAGE = 'Your payment is past due. Update your card in the billing portal to resume drafting and sending. You can still read and export existing work.';

// mode 'write': AI drafting, KB writes/search, compliance shred,
// share/send, project create. mode 'read': list/read/export existing
// work (past_due allowed, none/inactive blocked with upgrade error).
async function requireEntitlement(config, user, mode = 'write', deps = {}) {
  // Exempt (Dec 29, 2026 E2E): authenticated-only actions that must work
  // with no plan and grant no general workspace access: accepting a team
  // invitation (the RPC still checks the verified email + token) and
  // listing/revoking your own share links (project membership is still
  // checked by the handler). No billing lookup, so a billing outage
  // cannot trap an invitee or a live link.
  if (mode === 'exempt') return { state: 'exempt', company: null };
  const { state, company } = await entitlementForUser(config, user, deps);
  if (RANK[state] >= RANK.trialing) return { state, company };
  if (state === 'past_due' && mode === 'read') return { state, company };
  const error = new RequestError(403, state === 'past_due' ? PAST_DUE_MESSAGE : UPGRADE_MESSAGE);
  error.code = state === 'past_due' ? 'subscription_past_due' : 'subscription_required';
  error.entitlementState = state;
  throw error;
}

module.exports = { stateForCompany, bestState, entitlementForUser, requireEntitlement, clearEntitlementCache, RANK };
