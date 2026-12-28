const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { handler } = require('../netlify/functions/stripe-webhook');
const originalFetch = global.fetch;
let env, sub, writes, records;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
function event(type = 'invoice.paid') {
  const body = JSON.stringify({ type, livemode: true, data: { object: { parent: { subscription_details: { subscription: 'sub_current' } } } } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(timestamp + '.' + body).digest('hex');
  return { httpMethod: 'POST', body, headers: { 'stripe-signature': 't=' + timestamp + ',v1=' + signature } };
}
beforeEach(() => {
  env = { ...process.env };
  Object.assign(process.env, { STRIPE_WEBHOOK_SECRET: 'test-signing-secret', STRIPE_READ_KEY: 'rk_live_test', AIRTABLE_PAT: 'pat_test' });
  delete process.env.CUSTOMER_CARE_ENABLED;
  writes = [];
  records = [{ id: 'recCompany', fields: { 'Stripe Customer ID': 'cus_current', 'Stripe Subscription ID': 'sub_current' } }];
  sub = { id: 'sub_current', customer: 'cus_current', livemode: true, status: 'past_due', items: { data: [{ quantity: 1, price: { id: 'price_1UlGDMFinOspVJZ4qM4a4I1a', lookup_key: 'grant-starter', unit_amount: 1900, currency: 'usd', recurring: { interval: 'month' } }, current_period_start: 1790812800, current_period_end: 1793491200 }] }, latest_invoice: { status: 'open' } };
  global.fetch = async (url, options = {}) => {
    const route = new URL(url);
    if (route.pathname === '/v1/subscriptions/sub_current') return json(sub);
    if (route.pathname === '/v1/customers/cus_current') return json({ email: 'owner@example.com', name: 'Example' });
    if (route.pathname === '/v1/subscriptions') return json({ has_more: false, data: [sub] });
    if (route.hostname === 'api.airtable.com') {
      if (options.method === 'PATCH') { writes.push(JSON.parse(options.body)); return json({ records: [{ id: 'recCompany' }] }); }
      return json({ records });
    }
    throw new Error('Unexpected request: ' + url);
  };
});
afterEach(() => { global.fetch = originalFetch; process.env = env; });

test('Dec 2026 Grant Starter price syncs past_due instead of 503', async () => {
  const res = await handler(event('invoice.payment_failed'));
  assert.equal(res.statusCode, 200);
  assert.equal(writes[0].records[0].fields['Subscription Tier'], 'Grant Starter ($19/mo)');
  assert.equal(writes[0].records[0].fields.Status, 'Past Due');
});
test('recreated price resolves by lookup_key, then amount+interval', async () => {
  sub.items.data[0].price.id = 'price_recreated_unknown';
  assert.equal((await handler(event())).statusCode, 200);
  sub.items.data[0].price.lookup_key = null;
  assert.equal((await handler(event())).statusCode, 200);
  assert.equal(writes[1].records[0].fields['Subscription Tier'], 'Grant Starter ($19/mo)');
});
test('unknown amount still requires review (503, no write)', async () => {
  sub.items.data[0].price = { id: 'price_x', unit_amount: 12345, currency: 'usd', recurring: { interval: 'month' } };
  assert.equal((await handler(event())).statusCode, 503);
  assert.equal(writes.length, 0);
});
test('duplicate Companies rows all sync to same state', async () => {
  records = [
    { id: 'recA', fields: { 'Stripe Customer ID': 'cus_current', 'Stripe Subscription ID': 'sub_current', Status: 'Active' } },
    { id: 'recB', fields: { 'Stripe Customer ID': 'cus_current', 'Stripe Subscription ID': 'sub_current' } }
  ];
  assert.equal((await handler(event('invoice.payment_failed'))).statusCode, 200);
  assert.deepEqual(writes[0].records.map(r => r.id), ['recA', 'recB']);
  assert.ok(writes[0].records.every(r => r.fields.Status === 'Past Due'));
});
test('invoice.payment_action_required syncs subscription state', async () => {
  assert.equal((await handler(event('invoice.payment_action_required'))).statusCode, 200);
  assert.equal(writes[0].records[0].fields.Status, 'Past Due');
});
test('grant quotas 1 and 15 accepted by reserve migration', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261227160000_grant_quota_reservation.sql'), 'utf8');
  assert.match(sql, /p_quota not in \(1,5,15,20,60\)/);
});
test('proposal-send maps RequestError status, masks 500 message', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'netlify', 'functions', 'proposal-send.js'), 'utf8');
  assert.match(src, /e\.status\|\|e\.statusCode\|\|500/);
});
test('share errors do not leak migration instructions', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'netlify', 'functions', 'proposal-share.js'), 'utf8');
  assert.doesNotMatch(src, /Supabase dashboard SQL Editor/);
});
