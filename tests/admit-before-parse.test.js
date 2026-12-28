'use strict';
// Admit-before-parse (Dec 27, 2026 E2E audit): the free shredder extracted
// the uploaded document before checking the daily quota, so over-quota
// anonymous requests still burned parser CPU, and a database failure after
// admission burned quota with no result. Admission now comes first and is
// released when parsing or the job insert fails.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../netlify/functions/free-tools').handler;

let env, oldFetch, calls, settings;
beforeEach(() => {
  env = { ...process.env }; oldFetch = global.fetch; calls = []; settings = {};
  process.env.FREE_TOOLS_ENABLED = 'true';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fixture';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-fixture';
  process.env.ANALYTICS_SIGNING_SECRET = 'fixture-secret-at-least-32-chars-long';
  delete process.env.KB_WORKER_SECRET; delete process.env.KB_WORKER_ORIGIN;
  delete process.env.DEPLOY_PRIME_URL; delete process.env.URL;
  global.fetch = async (url, options = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/rpc/ft_admit')) {
      if (settings.overQuota) return Response.json({ code: 'P0001', message: 'Free tool limit reached.' }, { status: 400 });
      return Response.json(null);
    }
    if (u.includes('/rpc/ft_release')) return Response.json(null);
    if (u.includes('/rest/v1/ft_jobs')) {
      if (settings.insertFails) return Response.json({ code: 'XX000' }, { status: 500 });
      return Response.json([{ id: 'job' }]);
    }
    if (u.includes('/rest/v1/ft_rates')) return Response.json([{ n: settings.ratesUsed || 0 }]);
    throw Error('Unexpected fetch ' + u);
  };
});
afterEach(() => { process.env = env; global.fetch = oldFetch; });

const event = (body) => ({
  httpMethod: 'POST',
  headers: { 'x-nf-client-connection-ip': '203.0.113.7' },
  body: JSON.stringify(body),
});
const start = (text) => event({ action: 'start', text, title: 'Fictional', source: 'fixture', processingConsent: true });
const VALID = 'SECTION C REQUIREMENTS\nThe contractor shall provide weekly reports.\nThe contractor must retain records for three years.';

test('over-quota start is rejected before parsing the upload', async () => {
  settings.overQuota = true;
  // Invalid text would fail parsing with 413 if parsing ran first.
  const r = await handler(start('too short'));
  assert.equal(r.statusCode, 429);
  assert.deepEqual(calls.map((u) => u.split('/').pop()), ['ft_admit']);
});

test('parse failure after admission releases the quota', async () => {
  const r = await handler(start('too short'));
  assert.equal(r.statusCode, 413);
  assert.ok(calls.some((u) => u.includes('/rpc/ft_admit')));
  assert.ok(calls.some((u) => u.includes('/rpc/ft_release')), 'admission released');
  assert.ok(!calls.some((u) => u.includes('/rest/v1/ft_jobs')), 'no job created');
});

test('job insert failure after admission releases the quota', async () => {
  settings.insertFails = true;
  const r = await handler(start(VALID));
  assert.equal(r.statusCode, 503);
  assert.ok(calls.some((u) => u.includes('/rpc/ft_release')), 'admission released');
});

test('successful start admits once and releases nothing', async () => {
  const r = await handler(start(VALID));
  assert.equal(r.statusCode, 202);
  assert.equal(calls.filter((u) => u.includes('/rpc/ft_admit')).length, 1);
  assert.ok(!calls.some((u) => u.includes('/rpc/ft_release')));
  assert.ok(calls[0].includes('/rpc/ft_admit'), 'admission is the first database call');
});

test('bid-start rejects an exhausted budget before parsing', async () => {
  settings.ratesUsed = 5;
  const r = await handler(event({
    action: 'bid-start', text: 'too short', title: 'Fictional bid', source: 'fixture',
    processingConsent: true,
    answers: { deadline: '2027-02-01', hours: 40, eligibility: 'yes', performance: 'similar', evidence: 'most' },
  }));
  // 429 from the quota pre-check, not 413 from the parser, and the
  // authoritative ft_bidcheck_start admission is never reached.
  assert.equal(r.statusCode, 429);
  assert.ok(!calls.some((u) => u.includes('ft_bidcheck_start')));
});
