'use strict';
// Cross-system constants regression (Dec 27, 2026 E2E audit): plan prices,
// quotas and trial terms are duplicated across JS, HTML and SQL with no
// check tying them together, which is how the ft_admit 'contact' kind and
// the grant checkout plans drifted apart unnoticed. This test parses every
// source as text and pins them all to one canonical table: changing a price
// or quota in one place without the others fails here first.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// Canonical: plan id -> price (USD), interval, monthly allowance.
const PLANS = {
  pro: { amount: 299, interval: 'month', allowance: 5 },
  growth: { amount: 699, interval: 'month', allowance: 20 },
  enterprise: { amount: 1299, interval: 'month', allowance: 60 },
  'grant-starter': { amount: 19, interval: 'month', allowance: 1 },
  'grant-plus': { amount: 49, interval: 'month', allowance: 5 },
  'grant-pro': { amount: 99, interval: 'month', allowance: 15 },
  'grant-starter-annual': { amount: 192, interval: 'year', allowance: 1 },
  'grant-plus-annual': { amount: 492, interval: 'year', allowance: 5 },
  'grant-pro-annual': { amount: 984, interval: 'year', allowance: 15 },
};
const PLAN_IDS = Object.keys(PLANS);
const money = (n) => '$' + n.toLocaleString('en-US');

function migrations() {
  return fs.readdirSync(path.join(root, 'supabase/migrations')).sort()
    .map((file) => ({ file, sql: read('supabase/migrations/' + file) }));
}
// Last definition wins, matching how the migrations apply in filename order.
function latestMatch(pattern) {
  let found = null;
  for (const { file, sql } of migrations()) {
    for (const m of sql.matchAll(pattern)) found = { file, groups: m.slice(1) };
  }
  return found;
}
const quotedList = (s) => [...s.matchAll(/'([^']+)'/g)].map((m) => m[1]);

test('lib/customer-care.js plans match the canonical nine plans', () => {
  const js = read('netlify/functions/lib/customer-care.js');
  const seen = {};
  for (const m of js.matchAll(/'?([a-z-]+)'?\s*:\s*\{price:'[^']+',allowance:(\d+),amount:(\d+),interval:'(month|year)'\}/g)) {
    seen[m[1]] = { allowance: Number(m[2]), amount: Number(m[3]) / 100, interval: m[4] };
  }
  assert.deepEqual(seen, PLANS);
  // Card-required 14-day trial at checkout.
  assert.match(js, /'subscription_data\[trial_period_days\]':'14'/);
  assert.match(js, /payment_method_collection:'always'/);
});

test('lib/credits.js QUOTAS match canonical monthly allowances and prices', () => {
  const js = read('netlify/functions/lib/credits.js');
  const quotas = {};
  for (const m of js.matchAll(/'([A-Za-z ]+) \(\$([\d,]+)\/mo\)':\s*(\d+)/g)) {
    quotas[m[1]] = { amount: Number(m[2].replace(/,/g, '')), allowance: Number(m[3]) };
  }
  assert.deepEqual(quotas, {
    Pro: { amount: 299, allowance: 5 },
    Growth: { amount: 699, allowance: 20 },
    Enterprise: { amount: 1299, allowance: 60 },
    'Grant Starter': { amount: 19, allowance: 1 },
    'Grant Plus': { amount: 49, allowance: 5 },
    'Grant Pro': { amount: 99, allowance: 15 },
  });
});

test('pricing.html prices, annual totals and allowances match canonical', () => {
  const html = read('pricing.html');
  for (const [name, plan] of [['Pro', PLANS.pro], ['Growth', PLANS.growth], ['Enterprise', PLANS.enterprise]]) {
    assert.ok(html.includes(name + ' — ' + money(plan.amount) + '/month'), name + ' heading price');
    assert.ok(html.includes('<strong>' + plan.allowance + ' proposals</strong> per month'), name + ' allowance');
  }
  const nums = [...html.matchAll(/class="grant-price-num" data-monthly="\$(\d+)" data-annual="\$(\d+)"/g)]
    .map((m) => ({ monthly: Number(m[1]), annualMonthly: Number(m[2]) }));
  assert.deepEqual(nums.map((n) => n.monthly), [19, 49, 99], 'grant monthly prices in page order');
  const periods = [...html.matchAll(/billed annually \(\$(\d+) per year\)/g)].map((m) => Number(m[1]));
  assert.deepEqual(periods, [192, 492, 984], 'grant annual totals');
  for (const [i, id] of ['grant-starter', 'grant-plus', 'grant-pro'].entries()) {
    assert.equal(nums[i].annualMonthly * 12, PLANS[id + '-annual'].amount, id + ' annual display math');
    assert.ok(html.includes('<strong>' + PLANS[id].allowance + ' grant'), id + ' allowance');
  }
  assert.match(html, /14-day free trial; a payment card is required/);
  // Every plan id is reachable from a pricing CTA route.
  for (const id of PLAN_IDS) assert.ok(html.includes(":'" + id + "'"), 'pricing route for ' + id);
});

test('grants.html prices and trial copy match canonical', () => {
  const html = read('grants.html');
  for (const [name, id] of [['Grant Starter', 'grant-starter'], ['Grant Plus', 'grant-plus'], ['Grant Pro', 'grant-pro']]) {
    assert.ok(html.includes('"name": "' + name + '", "price": "' + PLANS[id].amount + '"'), name + ' offer price');
    assert.ok(html.includes(name + ' is ' + money(PLANS[id].amount) + ' a month for ' + PLANS[id].allowance), name + ' FAQ price/allowance');
  }
  assert.match(html, /14-day trial that requires a payment card/);
});

test('auth-journey signup plans and customer hub match canonical', () => {
  const journey = read('assets/auth-journey.mjs');
  const ids = journey.match(/export const PLAN_IDS=\[([^\]]+)\]/);
  assert.ok(ids, 'PLAN_IDS exported');
  assert.deepEqual(quotedList(ids[1]), PLAN_IDS);
  for (const [id, plan] of Object.entries(PLANS)) {
    const price = money(plan.amount) + (plan.interval === 'year' ? '/year' : '/month');
    assert.ok(journey.includes("price:'" + price + "'"), id + ' signup price ' + price);
    assert.ok(journey.includes("allowance:'" + plan.allowance + ' '), id + ' signup allowance');
  }
  const hub = read('assets/customer-hub.mjs');
  const hubPlans = hub.match(/for\(const plan of \[([^\]]+)\]\)/);
  assert.ok(hubPlans, 'hub plan list');
  assert.deepEqual(quotedList(hubPlans[1]), PLAN_IDS);
  for (const [id, plan] of Object.entries(PLANS)) {
    assert.ok(hub.includes(money(plan.amount) + (plan.interval === 'year' ? '/year' : '/month')), id + ' hub price');
  }
  assert.match(hub, /card-required 14-day trial/);
});

test('SQL checkout plan lists and quota list match canonical', () => {
  const fn = latestMatch(/if p_plan not in \(([^)]+)\)/g);
  assert.ok(fn, 'cc_begin_checkout plan list');
  assert.deepEqual(quotedList(fn.groups[0]).sort(), [...PLAN_IDS].sort(), 'latest cc_begin_checkout in ' + fn.file);
  const check = latestMatch(/check\(plan in \(([^)]+)\)/g);
  assert.ok(check, 'cc_checkouts plan check');
  assert.deepEqual(quotedList(check.groups[0]).sort(), [...PLAN_IDS].sort(), 'latest cc_checkouts check in ' + check.file);
  const quota = latestMatch(/p_quota not in \(([\d,]+)\)/g);
  assert.ok(quota, 'credit quota list');
  const sqlQuotas = quota.groups[0].split(',').map(Number).sort((a, b) => a - b);
  const allowances = [...new Set(Object.values(PLANS).map((p) => p.allowance))].sort((a, b) => a - b);
  assert.deepEqual(sqlQuotas, allowances, 'latest quota list in ' + quota.file);
});

test('every ft_admit caller kind is in the latest migration allowlist', () => {
  const admit = latestMatch(/if p_kind not in \(([^)]+)\) or p_limit<1/g);
  assert.ok(admit, 'ft_admit allowlist definition');
  const allowlist = new Set(quotedList(admit.groups[0]));
  assert.ok(allowlist.has('contact'), "'contact' restored in " + admit.file);

  const callers = new Map(); // kind -> first file that uses it
  const scan = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir + '/' + entry.name;
      if (entry.isDirectory()) scan(rel);
      else if (entry.name.endsWith('.js')) {
        for (const m of read(rel).matchAll(/p_kind\s*:\s*['"]([a-z-]+)['"]/g)) {
          if (!callers.has(m[1])) callers.set(m[1], rel);
        }
      }
    }
  };
  scan('netlify/functions');
  // Internal SQL callers (ft_lead admits 'email', ft_bidcheck_start 'shred').
  for (const { file, sql } of migrations()) {
    for (const m of sql.matchAll(/perform public\.ft_admit\([^,]+,'([a-z-]+)'/g)) {
      if (!callers.has(m[1])) callers.set(m[1], 'supabase/migrations/' + file);
    }
  }
  assert.ok(callers.size >= 10, 'found ft_admit callers: ' + [...callers.keys()].join(','));
  for (const [kind, file] of callers) {
    assert.ok(allowlist.has(kind), "ft_admit kind '" + kind + "' used by " + file +
      ' is missing from the latest allowlist (' + admit.file + '): ' + [...allowlist].join(','));
  }
  // ft_release, when present, must accept exactly the same kinds.
  const release = latestMatch(/create or replace function public\.ft_release[\s\S]*?if p_kind not in \(([^)]+)\)/g);
  if (release) assert.deepEqual(quotedList(release.groups[0]).sort(), [...allowlist].sort(), 'ft_release allowlist in ' + release.file);
});
