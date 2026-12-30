// Priority safe E2E fixes (Dec 29, 2026): team invite + share revoke for
// no-plan users, pricing toggle pressed state, focus management,
// placeholder aria-labels, contrast/tap targets, stale free-tool banner,
// grants count labelling, auth loading flash, grant/proposal separation,
// Team->Enterprise display alias, Delaware IDs with _/. characters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const entitlement = require('../netlify/functions/lib/entitlement');
const knowledge = require('../netlify/functions/knowledge');
const shareFn = require('../netlify/functions/proposal-share');
const socrata = require('../netlify/functions/lib/socrata-opportunities');
const { grantsCountLine, planCardId } = await import('../assets/ui-helpers.mjs');

test('invite preview/accept are entitlement-exempt, general access is not', async () => {
  assert.equal(knowledge.entitlementMode({ action: 'invitePreview' }), 'exempt');
  assert.equal(knowledge.entitlementMode({ action: 'inviteAccept' }), 'exempt');
  assert.equal(knowledge.entitlementMode({ action: 'list' }), 'read');
  assert.equal(knowledge.entitlementMode({ action: 'search' }), 'write');
  // Exempt never touches billing: no config/email needed, no 403.
  assert.deepEqual(await entitlement.requireEntitlement(null, {}, 'exempt'),
    { state: 'exempt', company: null });
});

test('no-plan invitee can preview and accept through the knowledge handler', async () => {
  process.env.KB_ENABLED = 'true';
  const kb = require('../netlify/functions/lib/knowledge-base');
  const saved = { configuration: kb.configuration, authenticate: kb.authenticate, rpc: kb.rpc };
  kb.configuration = () => ({});
  kb.authenticate = async () => ({ user: { id: '11111111-1111-4111-8111-111111111111', email: 'invitee@example.com' }, token: 'fixture' });
  kb.rpc = async (c, name, p) => {
    if (name === 'kb_discovery_admit') return null;
    assert.equal(name, 'kb_invite_access');
    return { name: 'Owner Org', role: 'editor', accepted: p.p_accept, org_id: '22222222-2222-4222-8222-222222222222' };
  };
  try {
    // Real entitlement gate: exempt actions pass with no plan at all.
    const handler = knowledge.createHandler({ requireEntitlement: entitlement.requireEntitlement });
    for (const action of ['invitePreview', 'inviteAccept']) {
      const r = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action, token: 'a'.repeat(64) }) });
      assert.equal(r.statusCode, 200, action + ' ' + r.body);
    }
  } finally { Object.assign(kb, saved); }
});

test('share list/revoke are exempt but create/followup stay gated', async () => {
  assert.equal(shareFn.entitlementMode('list'), 'exempt');
  assert.equal(shareFn.entitlementMode('revoke'), 'exempt');
  assert.equal(shareFn.entitlementMode('create'), 'write');
  assert.equal(shareFn.entitlementMode('followup'), 'write');
  assert.equal(shareFn.entitlementMode('followups'), 'read');
});

test('cancelled/no-plan owner can list and revoke own share links', async () => {
  process.env.PROPOSAL_WORKSPACE_ENABLED = 'true';
  const S = require('../netlify/functions/lib/proposal-service');
  const kb = S.kb;
  const saved = { configuration: kb.configuration, authenticate: kb.authenticate, project: S.project, rpc: S.rpc };
  const projectId = '33333333-3333-4333-8333-333333333333';
  const shareId = '44444444-4444-4444-8444-444444444444';
  kb.configuration = () => ({});
  kb.authenticate = async () => ({ user: { id: '11111111-1111-4111-8111-111111111111', email: 'cancelled@example.com' }, token: 'fixture' });
  // Membership/role enforcement still runs for exempt actions.
  let roleChecks = [];
  S.project = async (c, user, id, roles) => { roleChecks.push(roles); return { id, org_id: '22222222-2222-4222-8222-222222222222', state: {} }; };
  S.rpc = async (c, name) => name === 'proposal_share_revoke' ? { id: shareId } : [];
  try {
    const handler = shareFn.createHandler({ requireEntitlement: entitlement.requireEntitlement });
    const list = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'list', projectId }) });
    assert.equal(list.statusCode, 200, list.body);
    const revoke = await handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ action: 'revoke', projectId, shareId }) });
    assert.equal(revoke.statusCode, 200, revoke.body);
    assert.equal(JSON.parse(revoke.body).revoked, true);
    assert.deepEqual(roleChecks[1], ['manager', 'author']); // revoke still role-gated
  } finally { kb.configuration = saved.configuration; kb.authenticate = saved.authenticate; S.project = saved.project; S.rpc = saved.rpc; }
});

test('Delaware detail IDs allow underscore, dot and hyphen', () => {
  assert.equal(socrata.detailId('NCC2704-WELD_TRAIN', 'delaware'), 'NCC2704-WELD_TRAIN');
  assert.equal(socrata.detailId('ABC.123_X-9', 'delaware'), 'ABC.123_X-9');
  for (const bad of ['-ABC', '_ABC', 'A B', 'A/B', "A'B", '']) {
    assert.throws(() => socrata.detailId(bad, 'delaware'), e => e.status === 400, bad);
  }
});

test('grants count line separates page items from total and explains sparse pages', () => {
  const line = grantsCountLine(11, 1357, 0);
  assert.match(line, /Page 1: showing 11 grants on this page of 1,357 matching grants in total/);
  assert.match(line, /up to 25 per page/);
  assert.match(line, /This page is short because/);
  assert.doesNotMatch(grantsCountLine(25, 1357, 0), /This page is short/);
  assert.match(grantsCountLine(3, null, 1), /Page 2: showing 3 grants on this page \(up to 25 per page\)/);
  assert.ok(read('assets/grants-opportunities.mjs').includes('grantsCountLine(d.items.length,d.total,page)'));
});

test('legacy Team plan label displays/maps as Enterprise, prices untouched', () => {
  assert.equal(planCardId('Team ($1,299/mo)'), 'enterprise');
  assert.equal(planCardId('Enterprise ($1,299/mo)'), 'enterprise');
  assert.ok(read('assets/account-usage.mjs').includes("replace(/^Team(?=\\s|\\(|$)/,'Enterprise')"));
});

test('pricing toggle has visible pressed state and padding', () => {
  const css = read('assets/public-pages.css');
  assert.match(css, /#grant-monthly,#grant-annual\{padding:/);
  assert.match(css, /\[aria-pressed="true"\]\{background:#1d4ed8;color:#fff/);
});

test('focus management: auth view switch, mobile nav Escape, demo picker', () => {
  const auth = read('auth.html');
  assert.ok(auth.includes('function show(view, moveFocus = false)'));
  assert.ok(auth.includes('show(button.dataset.view, true)'));
  assert.ok(auth.includes('h.tabIndex = -1; h.focus();'));
  const nav = read('assets/site-session.mjs');
  assert.ok(nav.includes('classList.contains("nav-open")'));
  assert.ok(nav.includes('button.focus()'));
  const demo = read('assets/interactive-demo.mjs');
  assert.ok(demo.includes("render('picker')"));
  assert.ok(demo.includes("if(focus==='picker')picker.focus();"));
});

test('auth has a static loading sign-in removed by JS', () => {
  const auth = read('auth.html');
  assert.ok(auth.includes('<p id="auth-loading" role="status">Loading sign-in…</p>'));
  assert.ok(auth.includes('const loading = $("auth-loading"); if (loading) loading.remove();'));
});

test('placeholder-only workspace/share inputs have aria-labels', () => {
  const ws = read('assets/workspace.mjs');
  for (const label of ['Budget item', 'Budget amount in USD', 'Budget note',
    'Pricing line description', 'Pricing line amount', 'Pricing line quantity',
    'Pricing line minimum quantity', 'Pricing line maximum quantity',
    'Pricing line discount percent', 'Pricing choice group (optional)',
    'Pricing line amount type', 'Pricing line billing period', 'Pricing line quantity mode']) {
    assert.ok(ws.includes(`setAttribute('aria-label','${label}')`), label);
  }
  assert.ok(read('assets/share.mjs').includes("setAttribute('aria-label','Your full name')"));
});

test('contrast and tap targets: compliance focus, input borders, 44px links', () => {
  const compliance = read('assets/compliance.css');
  assert.ok(compliance.includes(':focus-visible{outline:3px solid #a16207'));
  assert.ok(!compliance.includes('#60a5fa'));
  assert.ok(compliance.includes('border:1px solid #64748b'));
  assert.ok(read('assets/free-tools.css').includes('border:1px solid #5b6b82'));
  assert.ok(read('assets/workspace.css').includes('border:1px solid #5b6b82'));
  const pub = read('assets/public-pages.css');
  assert.match(pub, /footer nav a\{[^}]*min-height:44px/);
  assert.match(pub, /summary\{min-height:44px/);
  const auth = read('auth.html');
  assert.ok(auth.includes('border: 1px solid #64748b'));
  assert.match(auth, /\.link \{[^}]*min-height: 44px/s);
});

test('free shredder and bid check clear stale status and hide resume on render', () => {
  for (const f of ['assets/free-tools.mjs', 'assets/bid-check.mjs']) {
    const src = read(f);
    assert.ok(src.includes("$('tool-status').textContent='';"), f);
    assert.ok(src.includes('resumeEl.hidden=true'), f);
  }
});

test('proposals home excludes grants; grants skip pricing and Send & Track landing', () => {
  const ws = read('assets/workspace.mjs');
  assert.ok(ws.includes('const proposalProjects=data.projects.filter(p=>!p.grant);'));
  assert.ok(ws.includes('if(!s.grant)pricingCard(parent,s);'));
  assert.ok(ws.includes("view.project.state.grant&&tab==='Send & Track')tab='Overview'"));
  assert.ok(!ws.includes('Sharing and tracking are for RFP proposals. Grant projects export from here.'));
  assert.ok(read('workspace.html').includes('Grant projects are under the Grants tab above.'));
});
