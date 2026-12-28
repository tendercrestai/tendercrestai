const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { handler } = require('../netlify/functions/stripe-webhook');
const originalFetch = global.fetch;
let env, sub, writes, settings;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

function event(type = 'invoice.paid', object = { parent: { subscription_details: { subscription: 'sub_current' } } }) {
  const body = JSON.stringify({ type, livemode: true, data: { object } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(timestamp + '.' + body).digest('hex');
  return { httpMethod: 'POST', body, headers: { 'stripe-signature': 't=' + timestamp + ',v1=' + signature } };
}
beforeEach(() => {
  env = { ...process.env };
  Object.assign(process.env, { STRIPE_WEBHOOK_SECRET: 'test-signing', STRIPE_READ_KEY: 'test-read', AIRTABLE_PAT: 'test-airtable' });
  writes = []; settings = {};
  sub = { id: 'sub_current', customer: 'cus_current', livemode: true, status: 'active', items: { data: [{ quantity: 1, price: { id: 'price_1UJqs7FinOspVJZ4xHjda0xZ' }, current_period_start: 1790812800, current_period_end: 1793491200 }] }, latest_invoice: { status: 'paid', status_transitions: { paid_at: 1790812830 } } };
  global.fetch = async (url, options = {}) => {
    const route = new URL(url);
    if (route.pathname === '/v1/subscriptions/sub_old') return json({ status: settings.oldStatus || 'canceled' });
    if (route.pathname === '/v1/subscriptions/sub_current') return json(sub);
    if (route.pathname === '/v1/customers/cus_current') return json({ email: 'owner@example.com', name: 'Example' });
    if (route.pathname === '/v1/subscriptions') return json({ has_more: false, data: settings.multiple ? [sub, sub] : [sub] });
    if (route.hostname === 'api.airtable.com') {
      if (options.method === 'PATCH') { writes.push(JSON.parse(options.body)); return json({}, settings.writeFail ? 503 : 200); }
      return json({ records: settings.ambiguous ? [{ id: 'recA', fields: {} }, { id: 'recB', fields: {} }] : [{ id: 'recCompany', fields: { 'Stripe Customer ID': 'cus_current', 'Stripe Subscription ID': settings.old ? 'sub_old' : 'sub_current' } }] });
    }
    throw new Error('Unexpected request: ' + url);
  };
});
afterEach(() => { global.fetch = originalFetch; process.env = env; });

test('renewal persists exact Stripe period boundaries, including a 31-day month', async () => {
  assert.equal((await handler(event())).statusCode, 200);
  const fields = writes[0].records[0].fields;
  assert.equal(fields['Billing Period Start'], '2026-10-01T00:00:00.000Z');
  assert.equal(fields['Billing Period End'], '2026-11-01T00:00:00.000Z');
  assert.equal(fields.Status, 'Active');
  assert.equal(fields['Subscription Tier'], 'Pro ($299/mo)');
});
test('duplicate renewal deliveries do not clear usage or create another company', async () => {
  await handler(event()); await handler(event());
  assert.deepEqual(writes[0], writes[1]);
  assert.equal(writes[0].records[0].id, 'recCompany');
  assert.ok(!('Usage This Cycle' in writes[0].records[0].fields));
});
test('failed payments and cancellations revoke eligibility using current Stripe state', async () => {
  sub.status = 'past_due'; sub.latest_invoice.status = 'open';
  await handler(event('invoice.payment_failed'));
  assert.equal(writes[0].records[0].fields.Status, 'Past Due');
  sub.status = 'canceled';
  await handler(event('customer.subscription.deleted', { id: 'sub_current' }));
  assert.equal(writes[1].records[0].fields.Status, 'Canceled');
});
test('an old invoice event cannot reactivate a currently canceled subscription', async () => {
  sub.status = 'canceled';
  await handler(event());
  assert.equal(writes[0].records[0].fields.Status, 'Canceled');
});
test('missing periods fail closed; ambiguous email rows are not overwritten; duplicate subscriptions sync the winner', async () => {
  delete sub.items.data[0].current_period_end;
  assert.equal((await handler(event())).statusCode, 503);
  sub.items.data[0].current_period_end = 1793491200;
  // Dec 27, 2026 audit: two blank email-only rows are ambiguous, so the
  // webhook must not overwrite either; it creates an ID-bound row.
  settings.ambiguous = true;
  assert.equal((await handler(event())).statusCode, 200);
  assert.ok(!writes.some(w => (w.records || []).some(r => ['recA', 'recB'].includes(r.id) && r.fields)));
  settings.ambiguous = false; settings.multiple = true;
  const before = writes.length;
  assert.equal((await handler(event())).statusCode, 200);
  assert.ok(writes.length > before);
});
test('a canceled subscription can be replaced, and delayed old events cannot cancel it', async () => {
  settings.old = true;
  assert.equal((await handler(event())).statusCode, 200);
  assert.equal(writes[0].records[0].fields['Stripe Subscription ID'], 'sub_current');
  sub.status = 'canceled';
  assert.equal((await handler(event())).statusCode, 200);
  assert.equal(writes.length, 1);
});
test('invalid signatures and failed Airtable writes are not acknowledged', async () => {
  const unsigned = event(); unsigned.headers = {};
  assert.equal((await handler(unsigned)).statusCode, 400);
  settings.writeFail = true;
  assert.equal((await handler(event())).statusCode, 503);
});
test('a Stripe trial persists exact trial dates instead of a longer item billing period', async () => {
  sub.status='trialing'; sub.trial_start=1790812800; sub.trial_end=1792022400;
  sub.latest_invoice={status:'paid',amount_paid:0};
  assert.equal((await handler(event('customer.subscription.created',{id:'sub_current'}))).statusCode,200);
  const fields=writes[0].records[0].fields;
  assert.equal(fields.Status,'Trialing');
  assert.equal(fields['Billing Period Start'],'2026-10-01T00:00:00.000Z');
  assert.equal(fields['Billing Period End'],'2026-10-15T00:00:00.000Z');
  assert.ok(!('Last Billing Date' in fields));
});
test('a trial without valid provider trial boundaries cannot obtain an inferred monthly allowance', async () => {
  sub.status='trialing';
  for(const [start,end] of [[undefined,undefined],[1792022400,1790812800],[1790812800,null]]) {
    sub.trial_start=start;sub.trial_end=end;
    assert.equal((await handler(event('customer.subscription.updated',{id:'sub_current'}))).statusCode,503);
  }
  assert.equal(writes.length,0);
});
test('trial conversion uses the new paid interval and payment failures revoke access', async () => {
  sub.status='trialing';sub.trial_start=1790812800;sub.trial_end=1792022400;
  assert.equal((await handler(event('customer.subscription.created',{id:'sub_current'}))).statusCode,200);
  sub.status='active';sub.items.data[0].current_period_start=1792022400;sub.items.data[0].current_period_end=1794700800;
  assert.equal((await handler(event('invoice.paid'))).statusCode,200);
  const paid=writes[1].records[0].fields;assert.equal(paid.Status,'Active');assert.equal(paid['Billing Period Start'],'2026-10-15T00:00:00.000Z');assert.equal(paid['Billing Period End'],'2026-11-15T00:00:00.000Z');
  sub.status='past_due';sub.latest_invoice.status='open';assert.equal((await handler(event('invoice.payment_failed'))).statusCode,200);assert.equal(writes[2].records[0].fields.Status,'Past Due');
});
test('a zero-dollar trial invoice is not recorded as a paid billing date', async () => {
  sub.status='trialing';sub.trial_start=1790812800;sub.trial_end=1792022400;
  assert.equal((await handler(event('customer.subscription.created',{id:'sub_current'}))).statusCode,200);
  assert.ok(!('Last Billing Date' in writes[0].records[0].fields));
});
test('a live grant price maps to its grant tier and amount', async () => {
  sub.items.data[0].price = { id: 'price_1UfZQtFinOspVJZ4VRoOq73B' };
  assert.equal((await handler(event())).statusCode, 200);
  const fields = writes[0].records[0].fields;
  assert.equal(fields['Subscription Tier'], 'Grant Plus ($49/mo)');
  assert.equal(fields['Amount Paid'], 4900);
});
test('a live annual grant price maps to its grant tier and annual amount', async () => {
  sub.items.data[0].price = { id: 'price_1Ufb7KFinOspVJZ4ZIpRRDKf' };
  sub.items.data[0].current_period_start = 1790812800;
  sub.items.data[0].current_period_end = 1822348800;
  assert.equal((await handler(event())).statusCode, 200);
  const fields = writes[0].records[0].fields;
  assert.equal(fields['Subscription Tier'], 'Grant Starter ($19/mo)');
  assert.equal(fields['Amount Paid'], 19200);
  assert.equal(fields['Billing Period Start'], '2026-10-01T00:00:00.000Z');
  assert.equal(fields['Billing Period End'], '2027-10-01T00:00:00.000Z');
});
test('a test-mode grant subscription maps through the test plan and its test price', async () => {
  Object.assign(process.env, { CUSTOMER_CARE_TEST_MODE: 'true', SUPABASE_URL: 'https://wcrrywzleylmdsqqlise.supabase.co', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_test_fixture', STRIPE_TEST_KEY: 'sk_test_fixture', AIRTABLE_TEST_PAT: 'test-pat' });
  sub.livemode = false;
  sub.metadata = { tendercrest_test: 'true', tendercrest_plan: 'grant-plus' };
  sub.items.data[0].price = { id: 'price_1UfZWUFinOspVJZ4s2NTyjrK', unit_amount: 4900, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } };
  const body = JSON.stringify({ type: 'invoice.paid', livemode: false, data: { object: { parent: { subscription_details: { subscription: 'sub_current' } } } } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', process.env.STRIPE_TEST_WEBHOOK_SECRET).update(timestamp + '.' + body).digest('hex');
  assert.equal((await handler({ httpMethod: 'POST', body, headers: { 'stripe-signature': 't=' + timestamp + ',v1=' + signature } })).statusCode, 200);
  const fields = writes[0].records[0].fields;
  assert.equal(fields['Subscription Tier'], 'Grant Plus ($49/mo)');
  assert.equal(fields['Amount Paid'], 4900);
});
test('a test-mode annual grant subscription maps through the test plan and its yearly test price', async () => {
  Object.assign(process.env, { CUSTOMER_CARE_TEST_MODE: 'true', SUPABASE_URL: 'https://wcrrywzleylmdsqqlise.supabase.co', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_test_fixture', STRIPE_TEST_KEY: 'sk_test_fixture', AIRTABLE_TEST_PAT: 'test-pat' });
  sub.livemode = false;
  sub.metadata = { tendercrest_test: 'true', tendercrest_plan: 'grant-starter-annual' };
  sub.items.data[0].price = { id: 'price_1UfZWUFinOspVJZ4s2NTyjrK', unit_amount: 19200, currency: 'usd', recurring: { interval: 'year', interval_count: 1 } };
  const body = JSON.stringify({ type: 'invoice.paid', livemode: false, data: { object: { parent: { subscription_details: { subscription: 'sub_current' } } } } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', process.env.STRIPE_TEST_WEBHOOK_SECRET).update(timestamp + '.' + body).digest('hex');
  assert.equal((await handler({ httpMethod: 'POST', body, headers: { 'stripe-signature': 't=' + timestamp + ',v1=' + signature } })).statusCode, 200);
  const fields = writes[0].records[0].fields;
  assert.equal(fields['Subscription Tier'], 'Grant Starter ($19/mo)');
  assert.equal(fields['Amount Paid'], 19200);
});
