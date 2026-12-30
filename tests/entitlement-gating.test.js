// Entitlement gating (Dec 27, 2026 E2E audit #1/#2/#3/#11): workspace
// entry points require an active/trialing/complimentary plan, past_due
// keeps read/export, none/inactive is blocked with an upgrade code.
// Hermetic: billing resolution is injected, no network.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const entitlement = require('../netlify/functions/lib/entitlement');
const S = require('../netlify/functions/lib/proposal-service');
const kb = S.kb;
const DAY = 86400000;
const iso = ms => new Date(ms).toISOString();
const company = fields => ({ id: 'recFixture', createdTime: iso(Date.now() - 10 * DAY), fields });
const active = () => company({ Status: 'Active', 'Stripe Subscription ID': 'sub_fixture', 'Subscription Tier': 'Pro ($299/mo)', 'Billing Period Start': iso(Date.now() - DAY), 'Billing Period End': iso(Date.now() + 29 * DAY) });
const pastDue = () => company({ Status: 'Past Due', 'Stripe Subscription ID': 'sub_fixture', 'Subscription Tier': 'Pro ($299/mo)' });

let env, originals;
beforeEach(() => {
  env = { ...process.env };
  process.env.AIRTABLE_PAT = 'fixture'; // presence only; resolution is injected
  entitlement.clearEntitlementCache();
  originals = { configuration: kb.configuration, authenticate: kb.authenticate, database: kb.database, rpc: S.rpc, db: S.db, project: S.project };
  kb.configuration = () => ({});
});
afterEach(() => {
  kb.configuration = originals.configuration; kb.authenticate = originals.authenticate; kb.database = originals.database;
  S.rpc = originals.rpc; S.db = originals.db; S.project = originals.project;
  process.env = env;
  entitlement.clearEntitlementCache();
  require('../netlify/functions/proposal-send').resetSendRateLimit();
});

// Real requireEntitlement with injected billing resolution.
const gateFor = bound => (config, user, mode) => entitlement.requireEntitlement(config, user, mode, {
  boundCompany: async () => bound,
  fetchImpl: async () => ({ ok: true, json: async () => ({ records: [] }) })
});
const user = email => ({ id: '11111111-1111-4111-8111-111111111111', email });

test('stateForCompany classifies active/trialing/complimentary/past_due/cancelled/expired', () => {
  assert.equal(entitlement.stateForCompany(active()), 'active');
  assert.equal(entitlement.stateForCompany(company({ Status: 'Trialing' })), 'trialing');
  assert.equal(entitlement.stateForCompany(company({ Status: 'Active', 'Complimentary Access': true, 'Calculated Tier': 'Pro ($299/mo)' })), 'complimentary');
  assert.equal(entitlement.stateForCompany(pastDue()), 'past_due');
  assert.equal(entitlement.stateForCompany(company({ Status: 'Cancelled', 'Stripe Subscription ID': 'sub_fixture' })), 'inactive');
  // Paid period ended with a subscription on file: read-only like past due.
  const expiredPaid = active(); expiredPaid.fields['Billing Period Start'] = iso(Date.now() - 60 * DAY); expiredPaid.fields['Billing Period End'] = iso(Date.now() - DAY);
  assert.equal(entitlement.stateForCompany(expiredPaid), 'past_due');
  // Expired with no subscription: inactive.
  const expiredFree = company({ Status: 'Active', 'Subscription Tier': 'Pro ($299/mo)', 'Billing Period Start': iso(Date.now() - 60 * DAY), 'Billing Period End': iso(Date.now() - DAY) });
  assert.equal(entitlement.stateForCompany(expiredFree), 'inactive');
});

test('requireEntitlement: past_due reads but cannot write; none is blocked both ways', async () => {
  assert.equal((await gateFor(pastDue())({}, user('pastdue@example.com'), 'read')).state, 'past_due');
  await assert.rejects(gateFor(pastDue())({}, user('pastdue2@example.com'), 'write'),
    e => e.status === 403 && e.code === 'subscription_past_due');
  await assert.rejects(gateFor(null)({}, user('none@example.com'), 'read'),
    e => e.status === 403 && e.code === 'subscription_required');
  await assert.rejects(gateFor(null)({}, user('none2@example.com'), 'write'),
    e => e.status === 403 && e.code === 'subscription_required');
  assert.equal((await gateFor(active())({}, user('active@example.com'), 'write')).state, 'active');
});

test('action classification defaults unknown/mutating to write', () => {
  const proposals = require('../netlify/functions/proposals');
  assert.equal(proposals.entitlementMode('generate'), 'write');
  assert.equal(proposals.entitlementMode('create'), 'write');
  assert.equal(proposals.entitlementMode('sampleCreate'), 'write');
  assert.equal(proposals.entitlementMode('export'), 'read');
  assert.equal(proposals.entitlementMode('list'), 'read');
  assert.equal(proposals.entitlementMode('someFutureMutation'), 'write');
  const knowledge = require('../netlify/functions/knowledge');
  assert.equal(knowledge.entitlementMode({ action: 'search' }), 'write');
  assert.equal(knowledge.entitlementMode({ action: 'process' }), 'write');
  assert.equal(knowledge.entitlementMode({ action: 'list' }), 'read');
  assert.equal(knowledge.entitlementMode({ action: 'library' }), 'read');
  assert.equal(knowledge.entitlementMode({ action: 'library', query: 'past performance' }), 'write');
  const compliance = require('../netlify/functions/compliance');
  assert.equal(compliance.entitlementMode('step'), 'write');
  assert.equal(compliance.entitlementMode('prepare'), 'write');
  assert.equal(compliance.entitlementMode('get'), 'read');
  const share = require('../netlify/functions/proposal-share');
  assert.equal(share.entitlementMode('create'), 'write');
  assert.equal(share.entitlementMode('list'), 'exempt'); // own links stay visible with no plan
  assert.equal(share.entitlementMode('revoke'), 'exempt'); // killing a link must stay possible cancelled/no-plan
  assert.equal(share.entitlementMode('followups'), 'read');
  assert.equal(knowledge.entitlementMode({ action: 'invitePreview' }), 'exempt');
  assert.equal(knowledge.entitlementMode({ action: 'inviteAccept' }), 'exempt');
});

test('proposals handler rejects none-state with code + billingUrl, past_due can list but not create', async () => {
  process.env.PROPOSAL_WORKSPACE_ENABLED = 'true';
  const { createHandler } = require('../netlify/functions/proposals');
  const event = body => ({ httpMethod: 'POST', headers: { authorization: 'Bearer fixture' }, body: JSON.stringify(body) });
  kb.authenticate = async () => ({ user: user('none3@example.com'), token: 'fixture' });
  let r = await createHandler({ requireEntitlement: gateFor(null) })(event({ action: 'create', orgId: '22222222-2222-4222-8222-222222222222', title: 'X', company: 'Y' }));
  assert.equal(r.statusCode, 403);
  assert.equal(JSON.parse(r.body).code, 'subscription_required');
  assert.equal(JSON.parse(r.body).billingUrl, '/pricing');

  kb.authenticate = async () => ({ user: user('pastdue3@example.com'), token: 'fixture' });
  S.rpc = async () => null;
  kb.database = async () => [];
  r = await createHandler({ requireEntitlement: gateFor(pastDue()) })(event({ action: 'list' }));
  assert.equal(r.statusCode, 200);
  r = await createHandler({ requireEntitlement: gateFor(pastDue()) })(event({ action: 'create', orgId: '22222222-2222-4222-8222-222222222222', title: 'X', company: 'Y' }));
  assert.equal(r.statusCode, 403);
  assert.equal(JSON.parse(r.body).code, 'subscription_past_due');
});

test('knowledge bootstrap never silently places a new client name in the existing org', async () => {
  process.env.KB_ENABLED = 'true';
  const { createHandler } = require('../netlify/functions/knowledge');
  kb.authenticate = async () => ({ user: user('consultant@example.com'), token: 'fixture' });
  kb.database = async () => [{ org_id: '22222222-2222-4222-8222-222222222222', role: 'owner', kb_organizations: { id: '22222222-2222-4222-8222-222222222222', name: 'Client A LLC' } }];
  const handler = createHandler({ requireEntitlement: async () => ({ state: 'active' }) });
  const event = name => ({ httpMethod: 'POST', headers: { authorization: 'Bearer fixture' }, body: JSON.stringify({ action: 'bootstrap', name }) });
  const blocked = await handler(event('Client B Inc'));
  assert.equal(blocked.statusCode, 409);
  assert.match(JSON.parse(blocked.body).error, /Client A LLC/);
  assert.match(JSON.parse(blocked.body).error, /not created/);
  const same = await handler(event('  client   a llc '));
  assert.equal(same.statusCode, 200);
  assert.equal(JSON.parse(same.body).existing, true);
});

test('share links default to 30-day expiry; explicit expiry is kept', () => {
  const share = require('../netlify/functions/lib/proposal-share');
  const now = Date.now();
  const fallback = Date.parse(share.resolveExpiresAt(null, now));
  assert.ok(Math.abs(fallback - (now + 30 * DAY)) < 1000);
  assert.equal(share.resolveExpiresAt('', now), share.resolveExpiresAt(undefined, now));
  const explicit = iso(now + 7 * DAY);
  assert.equal(share.resolveExpiresAt(explicit, now), explicit);
  assert.throws(() => share.resolveExpiresAt(iso(now - DAY), now), e => e.status === 400);
});

test('proposal-send requires final approval and rate-limits per user', async () => {
  process.env.PROPOSAL_WORKSPACE_ENABLED = 'true';
  process.env.RESEND_API_KEY = 'fixture';
  process.env.PROPOSAL_PUBLIC_ORIGIN = 'https://www.tendercrestai.com';
  process.env.ANALYTICS_SIGNING_SECRET = 'fixture-signing-secret-at-least-32-chars';
  const sendModule = require('../netlify/functions/proposal-send');
  const core = require('../netlify/functions/lib/proposal-core');
  const projectId = '33333333-3333-4333-8333-333333333333';
  const state = core.initial('Fixture proposal', 'Fixture Co', false);
  let proj = { id: projectId, org_id: '22222222-2222-4222-8222-222222222222', revision: 1, evidence_epoch: 0, state };
  kb.authenticate = async () => ({ user: user('sender@example.com'), token: 'fixture' });
  S.project = async () => structuredClone(proj);
  S.rpc = async () => ({ id: '44444444-4444-4444-8444-444444444444' });
  S.db = async (config, path, options) => options && options.method === 'POST' ? [{ id: 'send-row' }] : [];
  let providerCalls = 0;
  const handler = sendModule.createHandler({
    requireEntitlement: async () => ({ state: 'active' }),
    rateLimit: { userLimit: 1, orgLimit: 100, windowMs: 3600000 },
    send: async () => { providerCalls += 1; return { ok: true, json: async () => ({ id: 'email-' + providerCalls }) }; }
  });
  const event = () => ({ httpMethod: 'POST', headers: { authorization: 'Bearer fixture' }, body: JSON.stringify({ action: 'send', projectId, recipients: [{ name: 'Buyer', email: 'buyer@example.com' }], subject: 'Proposal', message: 'Attached.', delivery: 'link', expiresAt: '' }) });

  // No final sign-off: refused before the provider is touched.
  let r = await handler(event());
  assert.equal(r.statusCode, 409);
  assert.match(JSON.parse(r.body).error, /final sign-off/);
  assert.equal(providerCalls, 0);

  // Approved exact content: first send goes out, second hits the limit.
  proj = { ...proj, state: { ...state, finalApproval: { actor: 'x', reason: 'ok', contentHash: core.contentHash(state), evidenceEpoch: 0, createdAt: iso(Date.now()) } } };
  r = await handler(event());
  assert.equal(r.statusCode, 200);
  assert.equal(JSON.parse(r.body).sent.length, 1);
  r = await handler(event());
  assert.equal(r.statusCode, 429);
  assert.equal(providerCalls, 1);
});

test('proposal-send rejects none-state before any provider call', async () => {
  process.env.PROPOSAL_WORKSPACE_ENABLED = 'true';
  const sendModule = require('../netlify/functions/proposal-send');
  kb.authenticate = async () => ({ user: user('none4@example.com'), token: 'fixture' });
  const handler = sendModule.createHandler({ requireEntitlement: gateFor(null), send: async () => { throw new Error('provider must not be called'); } });
  const r = await handler({ httpMethod: 'POST', headers: { authorization: 'Bearer fixture' }, body: JSON.stringify({ action: 'send', projectId: '33333333-3333-4333-8333-333333333333', recipients: [{ name: 'Buyer', email: 'buyer@example.com' }], subject: 'Proposal', message: 'Hi.', delivery: 'link', expiresAt: '' }) });
  assert.equal(r.statusCode, 403);
  assert.equal(JSON.parse(r.body).code, 'subscription_required');
  assert.equal(JSON.parse(r.body).billingUrl, '/pricing');
});
