// Dec 27, 2026 E2E audit billing hardening: webhook Airtable targeting,
// permanent vs transient bind conflicts, duplicate subscriptions from
// double-completed checkouts, checkout identity/session expiry, and
// plan-resolution currency/interval/multi-item guards. Hermetic mocks
// only: no live Stripe/Airtable/Supabase, no charges.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { handler } = require('../netlify/functions/stripe-webhook');
const kb = require('../netlify/functions/lib/knowledge-base');
const C = require('../netlify/functions/lib/customer-care');
const UID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const originalFetch = global.fetch;
const originalError = console.error;
let env, sub, writes, records, airtablePages, liveSubs, previousSub, logs, bindError, rpc, configuration;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
function event(type = 'invoice.paid') {
  const object = type.startsWith('customer.subscription.') ? { id: 'sub_current' } : { parent: { subscription_details: { subscription: 'sub_current' } } };
  const body = JSON.stringify({ type, livemode: true, data: { object } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(timestamp + '.' + body).digest('hex');
  return { httpMethod: 'POST', body, headers: { 'stripe-signature': 't=' + timestamp + ',v1=' + signature } };
}
beforeEach(() => {
  env = { ...process.env }; rpc = kb.rpc; configuration = kb.configuration;
  Object.assign(process.env, { STRIPE_WEBHOOK_SECRET: 'test-signing-secret', STRIPE_READ_KEY: 'rk_live_test', AIRTABLE_PAT: 'pat_test' });
  delete process.env.CUSTOMER_CARE_ENABLED;
  delete process.env.CUSTOMER_CARE_TEST_MODE;
  delete process.env.ANALYTICS_ENABLED;
  writes = []; logs = []; airtablePages = null; previousSub = null; bindError = null;
  records = [{ id: 'recCompany', fields: { 'Stripe Customer ID': 'cus_current', 'Stripe Subscription ID': 'sub_current', 'Billing Email': 'owner@example.com' } }];
  sub = { id: 'sub_current', customer: 'cus_current', livemode: true, status: 'active', created: 2000, metadata: {},
    items: { data: [{ quantity: 1, price: { id: 'price_1UfZQtFinOspVJZ4GAFUfR9E', lookup_key: 'grant-starter', unit_amount: 1900, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } }, current_period_start: 1790812800, current_period_end: 1793491200 }] },
    latest_invoice: { status: 'paid', paid: true, status_transitions: { paid_at: 1790812800 } } };
  liveSubs = [sub];
  console.error = (...args) => logs.push(args.join(' '));
  kb.configuration = () => ({ url: 'https://fixture.invalid', key: 'public', serviceKey: 'private' });
  kb.rpc = async () => { if (bindError) throw bindError; return null; };
  global.fetch = async (url, options = {}) => {
    const route = new URL(url);
    if (route.pathname === '/v1/subscriptions/sub_current') return json(sub);
    if (route.pathname === '/v1/subscriptions/sub_old') return json(previousSub || { id: 'sub_old', status: 'canceled' });
    if (route.pathname === '/v1/customers/cus_current') return json({ id: 'cus_current', email: 'owner@example.com', name: 'Example' });
    if (route.pathname === '/v1/subscriptions') return json({ has_more: false, data: liveSubs });
    if (route.hostname === 'api.airtable.com') {
      if (options.method === 'PATCH') {
        const body = JSON.parse(options.body); writes.push(body);
        return json({ records: body.records.map(r => ({ id: r.id || 'recCreated' })) });
      }
      if (airtablePages) return json(route.searchParams.get('offset') ? airtablePages[1] : airtablePages[0]);
      return json({ records });
    }
    throw new Error('Unexpected request: ' + url);
  };
});
afterEach(() => { global.fetch = originalFetch; console.error = originalError; process.env = env; kb.rpc = rpc; kb.configuration = configuration; });
const writtenIds = () => writes.flatMap(w => w.records.map(r => r.id || null));

test('email match never overwrites a row bound to another customer/subscription', async () => {
  records = [{ id: 'recVictim', fields: { 'Stripe Customer ID': 'cus_other', 'Stripe Subscription ID': 'sub_other', 'Billing Email': 'owner@example.com', Status: 'Active' } }];
  const res = await handler(event());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(writtenIds(), [null]); // new ID-bound row created
  assert.equal(writes[0].records[0].fields['Stripe Customer ID'], 'cus_current');
  assert.ok(logs.some(l => l.includes('airtable_row_bound_elsewhere')));
});

test('single email-only row binds by email (Payment-Link buyer path)', async () => {
  records = [{ id: 'recBlank', fields: { 'Billing Email': 'owner@example.com' } }];
  assert.equal((await handler(event())).statusCode, 200);
  assert.deepEqual(writtenIds(), ['recBlank']);
  assert.equal(writes[0].records[0].fields['Stripe Subscription ID'], 'sub_current');
});

test('multiple ambiguous email-only rows are left untouched, new row created', async () => {
  records = [
    { id: 'recBlankA', fields: { 'Billing Email': 'owner@example.com' } },
    { id: 'recBlankB', fields: { 'Billing Email': 'owner@example.com' } }
  ];
  assert.equal((await handler(event())).statusCode, 200);
  assert.deepEqual(writtenIds(), [null]);
  assert.ok(logs.some(l => l.includes('airtable_email_match_ambiguous')));
});

test('ID match is preferred; email-only duplicate is not overwritten', async () => {
  records = [
    { id: 'recCompany', fields: { 'Stripe Customer ID': 'cus_current', 'Stripe Subscription ID': 'sub_current' } },
    { id: 'recBlank', fields: { 'Billing Email': 'owner@example.com', Status: 'Active' } }
  ];
  assert.equal((await handler(event())).statusCode, 200);
  assert.deepEqual(writtenIds(), ['recCompany']);
  assert.ok(logs.some(l => l.includes('airtable_email_duplicate_not_synced')));
});

test('more than 10 duplicate rows paginate and PATCH in chunks of 10', async () => {
  const dup = n => ({ id: 'recDup' + n, fields: { 'Stripe Customer ID': 'cus_current', 'Stripe Subscription ID': 'sub_current' } });
  airtablePages = [
    { records: Array.from({ length: 10 }, (_, i) => dup(i)), offset: 'off1' },
    { records: [dup(10), dup(11)] }
  ];
  sub.status = 'past_due'; sub.latest_invoice = { status: 'open' };
  assert.equal((await handler(event('invoice.payment_failed'))).statusCode, 200);
  assert.deepEqual(writes.map(w => w.records.length), [10, 2]);
  assert.equal(writtenIds().length, 12);
  assert.ok(writes.flatMap(w => w.records).every(r => r.fields.Status === 'Past Due'));
});

test('permanent cc_bind_billing conflict logs review and returns 200 after Airtable sync', async () => {
  process.env.CUSTOMER_CARE_ENABLED = 'true';
  sub.metadata = { tendercrest_user_id: UID };
  bindError = Object.assign(new Error('conflict'), { status: 409 });
  const res = await handler(event());
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /billing_identity_conflict/);
  assert.deepEqual(writtenIds(), ['recCompany']);
  assert.ok(logs.some(l => l.includes('billing_identity_conflict')));
});

test('transient cc_bind_billing failure still returns 503 for Stripe retry', async () => {
  process.env.CUSTOMER_CARE_ENABLED = 'true';
  sub.metadata = { tendercrest_user_id: UID };
  bindError = Object.assign(new Error('db down'), { status: 503 });
  assert.equal((await handler(event())).statusCode, 503);
});

test('invalid billing identity metadata is permanent: logged, 200, Airtable synced', async () => {
  process.env.CUSTOMER_CARE_ENABLED = 'true';
  sub.metadata = { tendercrest_user_id: 'not-a-uuid' };
  const res = await handler(event());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(writtenIds(), ['recCompany']);
  assert.ok(logs.some(l => l.includes('billing_identity_metadata_invalid')));
});

test('duplicate active subscriptions: older event is flagged and does not overwrite', async () => {
  liveSubs = [sub, { id: 'sub_newer', status: 'active', created: 3000 }];
  const res = await handler(event());
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /Duplicate subscription flagged/);
  assert.equal(writes.length, 0);
  assert.ok(logs.some(l => l.includes('duplicate_active_subscriptions')));
});

test('duplicate active subscriptions: newest paid subscription syncs', async () => {
  liveSubs = [{ id: 'sub_older', status: 'active', created: 1000 }, sub];
  assert.equal((await handler(event())).statusCode, 200);
  assert.deepEqual(writtenIds(), ['recCompany']);
  assert.ok(logs.some(l => l.includes('duplicate_active_subscriptions')));
});

test('previous live subscription on same customer retargets instead of freezing', async () => {
  records = [{ id: 'recCompany', fields: { 'Stripe Customer ID': 'cus_current', 'Stripe Subscription ID': 'sub_old' } }];
  previousSub = { id: 'sub_old', status: 'past_due' };
  assert.equal((await handler(event())).statusCode, 200);
  assert.deepEqual(writtenIds(), ['recCompany']);
  assert.equal(writes[0].records[0].fields['Stripe Subscription ID'], 'sub_current');
  assert.ok(logs.some(l => l.includes('airtable_previous_subscription_still_live')));
});

test('multi-item subscription picks the known-plan item instead of 503', async () => {
  sub.items.data = [
    { quantity: 1, price: { id: 'price_addon', unit_amount: 500, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } }, current_period_start: 1790812800, current_period_end: 1793491200 },
    sub.items.data[0]
  ];
  assert.equal((await handler(event())).statusCode, 200);
  assert.equal(writes[0].records[0].fields['Subscription Tier'], 'Grant Starter ($19/mo)');
});

test('plan fallback rejects wrong currency and wrong interval', async () => {
  sub.items.data[0].price = { id: 'price_recreated', lookup_key: 'grant-starter', unit_amount: 1900, currency: 'eur', recurring: { interval: 'month', interval_count: 1 } };
  assert.equal((await handler(event())).statusCode, 503);
  sub.items.data[0].price = { id: 'price_recreated', lookup_key: 'grant-starter', unit_amount: 1900, currency: 'usd', recurring: { interval: 'year', interval_count: 1 } };
  assert.equal((await handler(event())).statusCode, 503);
  sub.items.data[0].price = { id: 'price_recreated', lookup_key: 'grant-starter-annual', unit_amount: 19200, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } };
  assert.equal((await handler(event())).statusCode, 503);
  assert.equal(writes.length, 0);
});

test('invoice.payment_action_required and pause_collection sync as Past Due', async () => {
  sub.status = 'past_due'; sub.latest_invoice = { status: 'open' };
  assert.equal((await handler(event('invoice.payment_action_required'))).statusCode, 200);
  assert.equal(writes[0].records[0].fields.Status, 'Past Due');
  sub.status = 'active'; sub.pause_collection = { behavior: 'void' };
  assert.equal((await handler(event('customer.subscription.paused'))).statusCode, 200);
  assert.equal(writes[1].records[0].fields.Status, 'Past Due');
});

// ---- Checkout (lib/customer-care) ----
function checkoutEnv() {
  Object.assign(process.env, { AUTHENTICATED_CHECKOUT_ENABLED: 'true', STRIPE_CHECKOUT_KEY: 'sk_live_fixture' });
  delete process.env.CUSTOMER_CARE_TEST_MODE;
  kb.rpc = async (c, n, p) => n === 'cc_begin_checkout' ? { request_key: p.p_key, state: 'Pending' } : null;
}
const sessionOk = capture => async (url, options) => { capture.url = url; capture.input = options; return Response.json({ id: 'cs_live_fictional', url: 'https://checkout.stripe.com/c/live_fixture' }); };

test('duplicate legacy customers: resubscribe reuses history customer, no 409, no second trial', async () => {
  checkoutEnv();
  const capture = {};
  const fetcher = async (url, options) => {
    if (url.includes('/v1/customers?')) return Response.json({ has_more: false, data: [
      { id: 'cus_blank', email: 'verified@example.invalid', created: 3000 },
      { id: 'cus_history', email: 'verified@example.invalid', created: 1000 }
    ] });
    if (url.includes('customer=cus_history')) return Response.json({ has_more: false, data: [{ status: 'canceled' }] });
    if (url.includes('/v1/subscriptions?')) return Response.json({ has_more: false, data: [] });
    if (url.includes('/v1/checkout/sessions?')) return Response.json({ has_more: false, data: [] });
    return sessionOk(capture)(url, options);
  };
  const r = await C.checkout({ id: UID, email: 'verified@example.invalid' }, { plan: 'pro', requestKey: OTHER }, fetcher);
  assert.equal(r.returning, true); assert.equal(r.trialDays, 0);
  assert.equal(capture.input.body.get('customer'), 'cus_history');
  assert.equal(capture.input.body.get('customer_email'), null);
  assert.equal(capture.input.body.get('subscription_data[metadata][tendercrest_account_email]'), 'verified@example.invalid');
});

test('duplicate legacy customers: live subscription on any duplicate blocks checkout', async () => {
  checkoutEnv();
  const fetcher = async url => {
    if (url.includes('/v1/customers?')) return Response.json({ has_more: false, data: [
      { id: 'cus_a', email: 'verified@example.invalid', created: 1000 },
      { id: 'cus_b', email: 'verified@example.invalid', created: 2000 }
    ] });
    if (url.includes('customer=cus_b')) return Response.json({ has_more: false, data: [{ status: 'active' }] });
    if (url.includes('/v1/subscriptions?')) return Response.json({ has_more: false, data: [{ status: 'canceled' }] });
    throw new Error('unexpected ' + url);
  };
  await assert.rejects(() => C.checkout({ id: UID, email: 'verified@example.invalid' }, { plan: 'pro', requestKey: OTHER }, fetcher),
    e => e.status === 409 && /billing portal/.test(e.message));
});

test('new checkout creates Stripe customer with account email and binds session to it', async () => {
  checkoutEnv();
  const capture = {}; let customerBody = null;
  const fetcher = async (url, options) => {
    if (url.includes('/v1/customers?')) return Response.json({ has_more: false, data: [] });
    if (url.endsWith('/v1/customers')) { customerBody = options.body; return Response.json({ id: 'cus_new', email: 'verified@example.invalid' }); }
    if (url.includes('/v1/checkout/sessions?')) return Response.json({ has_more: false, data: [] });
    return sessionOk(capture)(url, options);
  };
  const r = await C.checkout({ id: UID, email: 'Verified@Example.Invalid' }, { plan: 'grant-starter', requestKey: OTHER }, fetcher);
  assert.equal(r.trialDays, 14);
  assert.equal(customerBody.get('email'), 'verified@example.invalid');
  assert.equal(capture.input.body.get('customer'), 'cus_new');
  assert.equal(capture.input.body.get('customer_email'), null);
});

test('customer creation failure falls back to prefilled account email, logged', async () => {
  checkoutEnv();
  const capture = {};
  const fetcher = async (url, options) => {
    if (url.includes('/v1/customers?')) return Response.json({ has_more: false, data: [] });
    if (url.endsWith('/v1/customers')) return Response.json({ error: {} }, { status: 403 });
    return sessionOk(capture)(url, options);
  };
  await C.checkout({ id: UID, email: 'verified@example.invalid' }, { plan: 'pro', requestKey: OTHER }, fetcher);
  assert.equal(capture.input.body.get('customer'), null);
  assert.equal(capture.input.body.get('customer_email'), 'verified@example.invalid');
  assert.ok(logs.some(l => l.includes('checkout_customer_create_failed')));
});

test('creating a checkout expires prior open sessions for the same user/customer only', async () => {
  checkoutEnv();
  const capture = {}; const expired = [];
  const fetcher = async (url, options) => {
    if (url.includes('/v1/customers?')) return Response.json({ has_more: false, data: [{ id: 'cus_fixture', email: 'verified@example.invalid', created: 1000 }] });
    if (url.includes('/v1/subscriptions?')) return Response.json({ has_more: false, data: [] });
    if (url.includes('/expire')) { expired.push(url); return Response.json({ id: 'cs_x', status: 'expired' }); }
    if (url.includes('/v1/checkout/sessions?')) return Response.json({ has_more: false, data: [
      { id: 'cs_live_mine', status: 'open', client_reference_id: UID },
      { id: 'cs_live_other', status: 'open', client_reference_id: OTHER },
      { id: 'cs_live_done', status: 'complete', client_reference_id: UID }
    ] });
    return sessionOk(capture)(url, options);
  };
  await C.checkout({ id: UID, email: 'verified@example.invalid' }, { plan: 'pro', requestKey: OTHER }, fetcher);
  assert.deepEqual(expired, ['https://api.stripe.com/v1/checkout/sessions/cs_live_mine/expire']);
  assert.equal(capture.input.body.get('customer'), 'cus_fixture');
});

test('checkout requires account email and offers no payment-link fallback when disabled', async () => {
  checkoutEnv();
  await assert.rejects(() => C.checkout({ id: UID, email: '' }, { plan: 'pro', requestKey: OTHER }, async () => { throw new Error('no call'); }),
    e => e.status === 400);
  delete process.env.AUTHENTICATED_CHECKOUT_ENABLED;
  await assert.rejects(() => C.checkout({ id: UID, email: 'verified@example.invalid' }, { plan: 'pro', requestKey: OTHER }, async () => { throw new Error('no call'); }),
    e => e.status === 503 && !/plan link/i.test(e.message));
});
