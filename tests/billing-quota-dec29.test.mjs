// Billing/quota guards (Dec 29, 2026): duplicate Companies divergence,
// team emailed-draft quota from the org owner, complimentary Trialing
// 60-credit edge, 60 s entitlement cache, portal static link and
// past-due direct portal. Hermetic: billing resolution is injected or
// fetch is mocked; no network.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const entitlement = require('../netlify/functions/lib/entitlement');
const credits = require('../netlify/functions/lib/credits');
const { shouldShowTrialCheckout } = await import('../assets/ui-helpers.mjs');

const DAY = 86400000;
const iso = ms => new Date(ms).toISOString();
const company = (id, fields) => ({ id, createdTime: iso(Date.now() - 10 * DAY), fields });
const active = (id = 'recA', tier = 'Pro ($299/mo)', sub = 'sub_a') => company(id, {
  Status: 'Active', 'Stripe Subscription ID': sub, 'Subscription Tier': tier,
  'Billing Period Start': iso(Date.now() - DAY), 'Billing Period End': iso(Date.now() + 29 * DAY)
});
const user = email => ({ id: '11111111-1111-4111-8111-111111111111', email });
const gateFor = records => (config, u, mode, deps = {}) => entitlement.requireEntitlement(config, u, mode, {
  boundCompany: async () => null,
  fetchImpl: async () => ({ ok: true, json: async () => ({ records }) }),
  ...deps
});

let env, originalFetch;
beforeEach(() => { env = { ...process.env }; originalFetch = global.fetch; process.env.AIRTABLE_PAT = 'fixture'; entitlement.clearEntitlementCache(); credits.clearUsageCache(); });
afterEach(() => { process.env = env; global.fetch = originalFetch; entitlement.clearEntitlementCache(); credits.clearUsageCache(); });

// --- Duplicate Companies rows -------------------------------------------

test('agreeing duplicates and live+cancelled duplicates are tolerated for workspace writes', async () => {
  const agreeing = [active('recB'), active('recA')]; // same sub/tier, reversed order
  const r = await gateFor(agreeing)({}, user('dup1@example.com'), 'write');
  assert.equal(r.state, 'active');
  assert.equal(r.duplicates, true);
  assert.equal(r.divergent, false);
  assert.equal(r.company.id, 'recA'); // deterministic pick, not Airtable order

  const stale = [active('recA'), company('recB', { Status: 'Cancelled', 'Stripe Subscription ID': 'sub_old' })];
  const r2 = await gateFor(stale)({}, user('dup2@example.com'), 'write');
  assert.equal(r2.state, 'active');
  assert.equal(r2.divergent, false);
});

test('divergent live duplicates block writes with billing_review but keep reads', async () => {
  const divergent = [active('recA', 'Pro ($299/mo)', 'sub_a'), active('recB', 'Enterprise ($1,299/mo)', 'sub_b')];
  assert.equal(entitlement.duplicateInfo(divergent).divergent, true);
  const readResult = await gateFor(divergent)({}, user('dup3@example.com'), 'read');
  assert.equal(readResult.state, 'active');
  await assert.rejects(gateFor(divergent)({}, user('dup3@example.com'), 'write'),
    e => e.status === 503 && e.code === 'billing_review' && e.billingUrl === '/contact.html');
});

test('account-usage duplicates fail closed with billing_review code, hub offers no trial', async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
  global.fetch = async url => Response.json(url.includes('/auth/v1/user')
    ? { id: user('x').id, email: 'owner@example.com', email_confirmed_at: '2026-01-01' }
    : { records: [active('recA'), active('recB')] });
  const handler = require('../netlify/functions/account-usage').handler;
  const r = await handler({ httpMethod: 'GET', headers: { authorization: 'Bearer fixture' } });
  assert.equal(r.statusCode, 503);
  const body = JSON.parse(r.body);
  assert.equal(body.code, 'billing_review');
  assert.equal(body.remaining, undefined);
  assert.equal(shouldShowTrialCheckout({ available: false, state: 'billing_review' }), false);
  assert.ok(read('assets/customer-hub.mjs').includes("usageBody.code==='billing_review'"));
});

// --- Trial offer state awareness -----------------------------------------

test('trial checkout only for no_plan/inactive, never past_due or billing_review', () => {
  assert.equal(shouldShowTrialCheckout(null), true); // outage fails open
  assert.equal(shouldShowTrialCheckout({ available: false, state: 'no_plan' }), true);
  assert.equal(shouldShowTrialCheckout({ available: false, state: 'inactive' }), true); // resubscribe
  assert.equal(shouldShowTrialCheckout({ available: false, state: 'past_due' }), false);
  assert.equal(shouldShowTrialCheckout({ available: false, state: 'billing_review' }), false);
  assert.equal(shouldShowTrialCheckout({ available: true, state: 'active', viaOrgOwner: true }), false);
});

// --- Complimentary Trialing 60-credit edge -------------------------------

test('complimentary Trialing with a recorded tier is capped at that tier, not 60', () => {
  const now = Date.parse('2026-10-15T00:00:00Z');
  for (const [tier, quota] of [['Grant Starter ($19/mo)', 1], ['Pro ($299/mo)', 5], ['Growth ($699/mo)', 20]]) {
    const c = { createdTime: '2026-10-01T00:00:00Z', fields: { Status: 'Trialing', 'Complimentary Access': true, 'Subscription Tier': tier, 'Calculated Tier': 'Enterprise ($1,299/mo)' } };
    assert.equal(credits.entitlement(c, now).quota, quota, tier);
  }
  // No recorded tier: legacy 60-credit 30-day trial is preserved, and it
  // still expires (perpetual complimentary requires Status Active).
  const legacy = { createdTime: '2026-10-01T00:00:00Z', fields: { Status: 'Trialing', 'Complimentary Access': true } };
  assert.equal(credits.entitlement(legacy, now).quota, 60);
  assert.throws(() => credits.entitlement(legacy, Date.parse('2026-11-15T00:00:00Z')), e => e.status === 403);
  // Active complimentary keeps its monthly tier quota.
  const comp = { createdTime: '2026-09-26T07:08:47Z', fields: { Status: 'Active', 'Complimentary Access': true, 'Calculated Tier': 'Growth ($699/mo)' } };
  assert.equal(credits.entitlement(comp, now).quota, 20);
});

// --- 60 s entitlement cache ----------------------------------------------

test('cache: entitled 60s, past_due/none short TTL, frozen values', async () => {
  let calls = 0;
  const resolve = (records, email, now) => entitlement.entitlementForUser({}, user(email), {
    boundCompany: async () => null,
    fetchImpl: async () => { calls++; return { ok: true, json: async () => ({ records }) }; },
    now
  });
  const t0 = Date.now();
  calls = 0;
  await resolve([active()], 'cache1@example.com', t0);
  await resolve([active()], 'cache1@example.com', t0 + 59000);
  assert.equal(calls, 1); // served from cache inside 60 s
  const frozen = await resolve([active()], 'cache1@example.com', t0 + 59500);
  assert.ok(Object.isFrozen(frozen));
  await resolve([active()], 'cache1@example.com', t0 + 61000);
  assert.equal(calls, 2); // expired after 60 s

  const pastDue = company('recP', { Status: 'Past Due', 'Stripe Subscription ID': 'sub_p', 'Subscription Tier': 'Pro ($299/mo)' });
  calls = 0;
  await resolve([pastDue], 'cache2@example.com', t0);
  await resolve([pastDue], 'cache2@example.com', t0 + entitlement.SHORT_CACHE_TTL_MS - 1000);
  assert.equal(calls, 1);
  await resolve([pastDue], 'cache2@example.com', t0 + entitlement.SHORT_CACHE_TTL_MS + 1000);
  assert.equal(calls, 2); // card update reflected within ~10 s, not 60 s

  calls = 0;
  await resolve([], 'cache3@example.com', t0);
  await resolve([], 'cache3@example.com', t0 + entitlement.SHORT_CACHE_TTL_MS + 1000);
  assert.equal(calls, 2); // fresh checkout not hidden for a minute
});

// --- Portal static link / past-due direct portal --------------------------

test('portal URL is identical in server constant and static auth/index links', () => {
  for (const file of ['auth.html', 'index.html']) {
    const links = [...read(file).matchAll(/https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9]+/g)].map(m => m[0]);
    assert.ok(links.length >= 1, file);
    assert.ok(links.every(l => l === credits.PORTAL_URL), file + ' ' + links);
  }
  assert.equal(entitlement.PORTAL_URL, credits.PORTAL_URL);
});

test('past_due errors carry the direct portal URL, none carries pricing', async () => {
  const pastDue = company('recP', { Status: 'Past Due', 'Stripe Subscription ID': 'sub_p', 'Subscription Tier': 'Pro ($299/mo)' });
  await assert.rejects(gateFor([pastDue])({}, user('pd1@example.com'), 'write'),
    e => e.code === 'subscription_past_due' && e.billingUrl === credits.PORTAL_URL);
  await assert.rejects(gateFor([])({}, user('pd2@example.com'), 'write'),
    e => e.code === 'subscription_required' && e.billingUrl === '/pricing');
  // Credits path (emailed draft) agrees.
  assert.throws(() => credits.entitlement(pastDue),
    e => e.code === 'subscription_past_due' && e.billingUrl === credits.PORTAL_URL);
  // Handlers pass the error billingUrl through instead of hard-coding pricing.
  for (const f of ['proposals', 'knowledge', 'compliance', 'proposal-send', 'proposal-share']) {
    assert.ok(read('netlify/functions/' + f + '.js').includes('billingUrl'), f);
    assert.ok(!read('netlify/functions/' + f + '.js').includes("billingUrl:'/pricing'}"), f);
  }
});

test('usage summary distinguishes past_due from inactive with portal URL', async () => {
  const pastDue = { id: 'recPastDue', fields: { Status: 'Past Due', 'Stripe Subscription ID': 'sub_p', 'Subscription Tier': 'Pro ($299/mo)' } };
  const r = await credits.summary({}, pastDue, 'unused', {}, Date.now());
  assert.equal(r.available, false);
  assert.equal(r.state, 'past_due');
  assert.equal(r.billingUrl, credits.PORTAL_URL);
  const cancelled = { id: 'recCancelled', fields: { Status: 'Cancelled', 'Subscription Tier': 'Pro ($299/mo)' } };
  const r2 = await credits.summary({}, cancelled, 'unused', {}, Date.now());
  assert.equal(r2.state, 'inactive');
  assert.equal(r2.billingUrl, '/pricing');
});

// --- Team emailed-draft quota from owner ----------------------------------

const MEMBER = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';
const ORG = '33333333-3333-4333-8333-333333333333';
function teamFetch({ ownerCompany, captures }) {
  return async (url, options = {}) => {
    const u = String(url);
    (captures.urls ||= []).push((options.method || 'GET') + ' ' + u);
    const payload = options.body ? JSON.parse(options.body) : null;
    if (u.includes('/auth/v1/user')) return Response.json({ id: MEMBER, email: 'member@example.com', email_confirmed_at: '2026-01-01' });
    if (u.includes('/auth/v1/admin/users/' + OWNER)) return Response.json({ id: OWNER, email: 'owner@example.com' });
    if (u.includes('kb_memberships') && u.includes('role=eq.owner')) return Response.json([{ user_id: OWNER }]);
    if (u.includes('kb_memberships')) return Response.json([{ org_id: ORG, role: 'editor' }]);
    if (u.includes('api.airtable.com')) {
      const decoded = decodeURIComponent(u);
      if (options.method === 'POST') { captures.queued = payload; return Response.json({ id: 'recQueued' }); }
      if (decoded.includes('owner@example.com')) return Response.json({ records: ownerCompany ? [ownerCompany] : [] });
      if (decoded.includes('member@example.com')) return Response.json({ records: [] }); // no own row
      return Response.json({ records: [] }); // pipeline history
    }
    if (u.includes('/rest/v1/rpc/reserve_proposal_credit')) { captures.reserve = payload; return Response.json({ code: 'reserved' }); }
    if (u.includes('/rest/v1/rpc/')) return Response.json({ ok: true });
    if (u.includes('/rest/v1/proposal_credit_reservations')) return Response.json([]);
    if (u.includes('/rest/v1/rfp_submissions')) {
      if (options.method === 'POST') return Response.json([payload], { status: 201 });
      if (options.method === 'PATCH') return Response.json([payload]);
      return Response.json([]);
    }
    throw new Error('Unexpected fetch ' + u);
  };
}

test('team member with no own row submits an emailed draft against the owner quota', async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
  delete process.env.CUSTOMER_CARE_ENABLED;
  const ownerCompany = active('recOwner', 'Growth ($699/mo)', 'sub_owner');
  ownerCompany.fields['Proposals Pipeline'] = [];
  const captures = {};
  global.fetch = teamFetch({ ownerCompany, captures });
  const handler = require('../netlify/functions/submit-proposal').handler;
  const r = await handler({
    httpMethod: 'POST', headers: { authorization: 'Bearer fixture' },
    body: JSON.stringify({
      proposalName: 'Team RFP', submitterEmail: 'member@example.com', organizationName: 'Example',
      proposalSector: 'Commercial / Enterprise RFP', rfpText: 'Deliver a reviewed proposal.',
      qualifications: 'Verified credentials', submissionId: '44444444-4444-4444-8444-444444444444'
    })
  });
  assert.equal(r.statusCode, 200, r.body + ' urls=' + (captures.urls || []).join(' | '));
  assert.equal(captures.reserve.p_company_id, 'recOwner'); // owner quota charged
  assert.equal(captures.reserve.p_user_id, MEMBER);
  assert.equal(captures.reserve.p_quota, 20);
  assert.deepEqual(captures.queued.fields.Company, ['recOwner']);
  assert.equal(captures.queued.fields['Submitter Email'], 'member@example.com');
});

test('team member usage shows the owner allowance and suppresses the trial offer', async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
  delete process.env.CUSTOMER_CARE_ENABLED;
  const ownerCompany = active('recOwner', 'Growth ($699/mo)', 'sub_owner');
  ownerCompany.fields['Proposals Pipeline'] = [];
  global.fetch = teamFetch({ ownerCompany, captures: {} });
  const handler = require('../netlify/functions/account-usage').handler;
  const r = await handler({ httpMethod: 'GET', headers: { authorization: 'Bearer fixture' } });
  assert.equal(r.statusCode, 200, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.available, true);
  assert.equal(body.viaOrgOwner, true);
  assert.equal(body.allowance, 20);
  assert.equal(shouldShowTrialCheckout(body), false);
  assert.ok(!r.body.includes('recOwner')); // no company id leaked
});

test('team member under a past-due owner gets owner past-due, not a trial offer', async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture';
  delete process.env.CUSTOMER_CARE_ENABLED;
  const ownerCompany = company('recOwner', { Status: 'Past Due', 'Stripe Subscription ID': 'sub_owner', 'Subscription Tier': 'Growth ($699/mo)' });
  global.fetch = teamFetch({ ownerCompany, captures: {} });
  const handler = require('../netlify/functions/account-usage').handler;
  const r = await handler({ httpMethod: 'GET', headers: { authorization: 'Bearer fixture' } });
  assert.equal(r.statusCode, 200, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.state, 'past_due');
  assert.equal(body.viaOrgOwner, true);
  assert.match(body.message, /organization owner/);
  assert.equal(shouldShowTrialCheckout(body), false);
});
