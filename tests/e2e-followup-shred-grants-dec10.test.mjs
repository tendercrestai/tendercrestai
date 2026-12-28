// E2E follow-up fix build, slice 2 (Dec 10, 2026): regression tests for
// items 1, 11, 15, 17, 19, 20, 22. All fixtures are fictional.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
process.env.TZ = 'America/Los_Angeles';
process.env.ANALYTICS_SIGNING_SECRET = 'test-secret-that-is-long-enough-for-hmac';
process.env.FREE_TOOLS_ENABLED = 'true';
process.env.COMPLIANCE_AI_API_KEY = 'fictional-key';
process.env.COMPLIANCE_AI_MODEL = 'fictional-model';
const ai = require('../netlify/functions/lib/compliance-ai');
const shredLib = require('../netlify/functions/lib/sentence-shred');
const F = require('../netlify/functions/lib/free-tools');
const core = require('../netlify/functions/lib/proposal-core.js');
const S = require('../netlify/functions/lib/proposal-service');
const {createHandler: proposalsHandler} = require('../netlify/functions/proposals');
const G = require('../netlify/functions/lib/grants-opportunities');
const helpers = await import('../assets/ui-helpers.mjs');

const cedarText = readFileSync(new URL('./fixtures/e2e-followup-cedar-falls-20261210.txt', import.meta.url), 'utf8');
const fhipText = readFileSync(new URL('./fixtures/e2e-followup-fhip-nofo-20261210.txt', import.meta.url), 'utf8');

// --- Item 1 + 11: Cedar Falls RFP through the shred pipeline -----------
async function cedarPipeline() {
  const prep = await F.prepare({text: cedarText, title: 'Cedar Falls RFP', source: 'fictional'});
  const segments = prep.chunks[0];
  const documents = prep.documents;
  const result = await ai.analyzeChunk(segments, documents, async (url, options) => {
    const body = JSON.parse(options.body);
    const catalog = JSON.parse(body.messages[1].content).excerpt_catalog;
    const pick = (...prefixes) => prefixes.flatMap((p) => catalog.filter((e) => e.text.startsWith(p)).map((e) => e.id));
    // Coarse model, mimicking the Dec 10 E2E selections: scope item (1)
    // only, vendor-requirement parts 1-3 only; everything else omitted.
    const selected = pick('(1) Help desk', 'Vendor must have', 'at least 2 staff', 'a SOC 2 Type II');
    const content = JSON.stringify({requirements: selected.map((id) => ({excerpt_id: id, category: 'Technical', mandatory: 'Yes', uncertain: false})), facts: []});
    return Response.json({choices: [{finish_reason: 'stop', message: {content}}]});
  });
  return {prep, segments, documents, result};
}
const reqText = (rows) => rows.map((r) => r.requirement);
const idx = (rows, needle) => reqText(rows).findIndex((t) => t.includes(needle));

test('item 1: Cedar Falls shred splits multi-item paragraphs and synthesises what the model omitted', async () => {
  const {result} = await cedarPipeline();
  const rows = result.requirements;
  // Scope items (1)-(5) each get a row, including (2) 24x7 monitoring.
  for (const needle of ['(1) Help desk', '(2) 24x7 network monitoring', '(3) Cybersecurity', '(4) On-site technician', '(5) Monthly service reports']) {
    assert.ok(idx(rows, needle) >= 0, 'missing scope item: ' + needle);
  }
  // The eight semicolon-separated vendor requirements each get a row.
  for (const needle of ['Vendor must have 5+ years', 'at least 2 staff holding', 'SOC 2 Type II', 'cyber liability insurance', 'disaster recovery plan', 'pricing in a fixed monthly fee', 'three municipal references', 'transition plan covering the first 30 days']) {
    assert.ok(idx(rows, needle) >= 0, 'missing vendor requirement: ' + needle);
  }
  // Both deadlines are requirements, not lost.
  assert.ok(idx(rows, 'Proposals due January 20, 2027') >= 0, 'proposals-due requirement missing');
  assert.ok(idx(rows, 'Questions due January 5, 2027') >= 0, 'questions-due requirement missing');
  // Document order is preserved through the pipeline.
  const order = ['Proposals due January 20', 'Questions due January 5', '(1) Help desk', '(2) 24x7', '(3) Cybersecurity', '(4) On-site', '(5) Monthly', 'Vendor must have', 'at least 2 staff', 'SOC 2 Type II', 'cyber liability', 'disaster recovery', 'pricing in a fixed', 'three municipal references', 'transition plan', 'Technical approach 40 points', 'experience and references 30 points', 'staffing and certifications 15 points', 'price 15 points'];
  let prev = -1;
  for (const needle of order) {
    const at = idx(rows, needle);
    assert.ok(at > prev, needle + ' out of document order');
    prev = at;
  }
  // Background facts are extracted.
  const scopeFact = result.facts.find((f) => f.type === 'Scope of Work');
  assert.ok(scopeFact && scopeFact.value.includes('450 staff'), 'background Scope of Work fact missing');
  const deadlineFact = result.facts.find((f) => f.type === 'Submission Deadline');
  assert.ok(deadlineFact && deadlineFact.value === 'January 20, 2027', 'Submission Deadline fact missing or wrong: ' + JSON.stringify(deadlineFact));
});

test('item 11: Cedar Falls evaluation weights populate evaluationWeight, so the review does not say "not stated"', async () => {
  const {result, documents} = await cedarPipeline();
  const evalRows = result.requirements.filter((r) => r.category === 'Evaluation');
  assert.deepEqual(evalRows.map((r) => r.evaluation_weight), ['40 points', '30 points', '15 points', '15 points']);
  // Imported into a project, the evaluator review carries the weights.
  const workspace = {analysis: {id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', fingerprint: 'f'.repeat(64), status: 'Completed', documents, facts: result.facts, warnings: [], processed: 1, total_chunks: 1}, requirements: result.requirements.map((r, i) => ({...r, id: 'req-' + i, original_requirement: r.requirement}))};
  const state = core.imported(core.initial('Cedar Falls', 'Fictional Org'), workspace);
  const review = core.reviewDraft(state, {id: 'user-1'});
  const factors = review.factors.filter((f) => f.weight !== null);
  assert.equal(factors.length, 4, 'four weighted evaluation factors expected');
  assert.deepEqual(factors.map((f) => f.weight), ['40 points', '30 points', '15 points', '15 points']);
  assert.ok(factors.every((f) => f.weightNote === null), 'no factor may carry the "not stated" note');
  // Draft sections follow requirements order: cybersecurity before the
  // on-site technician, as in the RFP scope order.
  const titles = state.sections.map((s) => s.title);
  assert.ok(titles.findIndex((t) => t.includes('Cybersecurity')) < titles.findIndex((t) => t.includes('On-site technician')), 'section order shuffled the RFP scope order');
});

test('item 1: a model-selected multi-item quote splits into one row per item', () => {
  const paragraph = 'Requirements: Vendor must have 5+ years of municipal IT experience; at least 2 staff holding Security+ certification and 1 staff holding CISSP; a SOC 2 Type II report or equivalent; cyber liability insurance of at least $2M; a disaster recovery plan with RTO under 4 hours; pricing in a fixed monthly fee plus hourly rates for out-of-scope work; 3 customer references; a 30-day transition plan.';
  const segments = [{id: 's1', document_id: 'doc', page: 1, section: null, text: paragraph}];
  const docs = [{id: 'doc', name: 'Fictional RFP'}];
  const out = ai.validateOutput({requirements: [{segment_id: 's1', quote: paragraph, category: 'Other', mandatory: 'Yes', weight: null, uncertain: false}], facts: []}, segments, docs);
  assert.equal(out.requirements.length, 8, 'whole paragraph must become 8 requirements, got: ' + JSON.stringify(reqText(out.requirements)));
  const evalSentence = 'Evaluation: Technical approach 40 points, experience and references 30 points, staffing and certifications 15 points, price 15 points.';
  const seg2 = [{id: 's1', document_id: 'doc', page: 1, section: null, text: evalSentence}];
  const out2 = ai.validateOutput({requirements: [{segment_id: 's1', quote: evalSentence, category: 'Other', mandatory: 'Yes', weight: null, uncertain: false}], facts: []}, seg2, docs);
  assert.equal(out2.requirements.length, 4);
  assert.deepEqual(out2.requirements.map((r) => r.evaluation_weight), ['40 points', '30 points', '15 points', '15 points']);
  assert.ok(out2.requirements.every((r) => r.category === 'Evaluation'));
});

test('item 1: sentence shred agrees with linked requirements and classifies eligibility', async () => {
  const {prep, result} = await cedarPipeline();
  assert.equal(shredLib.classifySentence('Vendor must have 5+ years of municipal IT experience').category, 'eligibility');
  assert.equal(shredLib.classifySentence('(2) 24x7 network monitoring with 15-minute alert response.', 'Scope').isRequirement, true);
  const reqs = result.requirements.map((r, i) => ({id: 'req-' + i, stableId: 'REQ-' + String(i).padStart(4, '0'), text: r.requirement, sources: r.sources}));
  const shred = shredLib.shredSentences(prep.chunks[0], prep.documents, reqs);
  assert.equal(shred.counts.unlinkedRequirements, 0, 'every Yes row must link to a requirement: ' + JSON.stringify(shred.rows.filter((r) => r.isRequirement && !r.requirementId).map((r) => r.sentence)));
  const scope2 = shred.rows.find((r) => r.sentence.startsWith('(2) 24x7'));
  assert.ok(scope2 && scope2.isRequirement, 'scope (2) must be a requirement in the shred');
  const questions = shred.rows.find((r) => r.sentence.startsWith('Questions due'));
  assert.ok(questions && questions.isRequirement && questions.requirementId, 'questions-due sentence must be a requirement linked to one');
  const vendor = shred.rows.find((r) => r.sentence.startsWith('Vendor must have'));
  assert.ok(vendor && vendor.category === 'eligibility', 'vendor-requirements paragraph must classify eligibility, got ' + (vendor && vendor.category));
});

// --- Item 15(c): FHIP NOFO with a deadline-only model -------------------
test('item 15(c): FHIP synopsis shred extracts eligibility, activities, evaluation and the closing date', async () => {
  const prep = await F.prepare({text: fhipText, title: 'FHIP NOFO', source: 'fictional'});
  const segments = prep.chunks[0];
  const result = await ai.analyzeChunk(segments, prep.documents, async (url, options) => {
    const body = JSON.parse(options.body);
    const catalog = JSON.parse(body.messages[1].content).excerpt_catalog;
    const closing = catalog.find((e) => e.text.startsWith('Application closing date:'));
    const content = JSON.stringify({requirements: closing ? [{excerpt_id: closing.id, category: 'Submission', mandatory: 'Yes', uncertain: false}] : [], facts: []});
    return Response.json({choices: [{finish_reason: 'stop', message: {content}}]});
  }, {grant: true});
  const rows = result.requirements;
  assert.ok(idx(rows, 'Application closing date: January 1, 2027') >= 0, 'closing-date requirement missing');
  assert.ok(idx(rows, 'Eligibility: Only qualified private') >= 0, 'eligibility requirement missing');
  assert.ok(idx(rows, 'at least 2 years of experience conducting fair housing') >= 0, 'eligibility experience requirement missing');
  for (const needle of ['(1) Intake, investigation', '(2) Testing for discriminatory', '(3) Litigation support', '(4) Education and outreach', '(5) Capacity building']) {
    assert.ok(idx(rows, needle) >= 0, 'missing eligible activity: ' + needle);
  }
  const evalRows = rows.filter((r) => r.category === 'Evaluation');
  assert.deepEqual(evalRows.map((r) => r.evaluation_weight), ['25 points', '20 points', '25 points', '15 points', '15 points']);
  assert.ok(!rows.some((r) => r.requirement.includes('Late applications will not be accepted')), 'buyer-side statement must not become a requirement');
  const deadlineFact = result.facts.find((f) => f.type === 'Submission Deadline');
  assert.ok(deadlineFact && deadlineFact.value === 'January 1, 2027', 'Submission Deadline fact missing: ' + JSON.stringify(result.facts));
});

// --- Item 15(a): free-shredder save bridge ------------------------------
test('item 15(a): a completed free shred copies into the workspace as an owned analysis', async () => {
  const job = {id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', status: 'Completed',
    documents: [{id: 'd1', name: 'Fictional RFP'}], chunks: [{id: 'c1'}], warnings: [],
    requirements: [
      {requirement: 'The vendor must provide three references.', category: 'Eligibility', mandatory: 'Yes', evaluation_weight: null, sources: [{quote: 'The vendor must provide three references.', page: 1}], uncertain: false, recommendation: 'Provide source-backed company evidence and have a reviewer assess this requirement.'},
      {requirement: 'Technical evaluation weight: 40%.', category: 'Evaluation', mandatory: 'Unclear', evaluation_weight: '40%', sources: [{quote: 'Technical evaluation weight: 40%.', page: 1}], uncertain: false, recommendation: 'x'},
      {requirement: '', category: 'Other', mandatory: 'Yes', evaluation_weight: null, sources: [], uncertain: false},
    ]};
  const user = {id: '11111111-1111-4111-8111-111111111111'};
  const copy = F.buildWorkspaceCopy(job, user.id);
  assert.equal(copy.analysis.engine_version, 'free-shred-v1');
  assert.equal(copy.analysis.status, 'Completed');
  assert.equal(copy.analysis.fingerprint.length, 64);
  assert.equal(copy.requirements.length, 2, 'only citable requirements copy');
  assert.equal(copy.skipped.length, 1, 'the empty requirement is skipped, not copied');
  assert.equal(copy.requirements[1].evaluation_weight, '40%');
  const calls = [];
  const fakeWrite = async (c, path, opts) => {
    calls.push({path, method: opts && opts.method});
    if (path.startsWith('rfp_compliance_analyses?user_id')) return [];
    if (path.startsWith('rfp_compliance_analyses?select')) return [{id: copy.analysis.id}];
    if (path.startsWith('rfp_compliance_requirements')) return copy.requirements.map(() => ({id: 'r'}));
    return [];
  };
  const saved = await F.saveToWorkspace({}, job, user, fakeWrite);
  assert.equal(saved.analysisId, copy.analysis.id);
  assert.equal(saved.requirements, 2);
  assert.ok(calls.some((c) => c.path.startsWith('rfp_compliance_analyses?select') && c.method === 'POST'));
  assert.ok(calls.some((c) => c.path.startsWith('rfp_compliance_requirements') && c.method === 'POST'));
  // A second save is idempotent: the existing analysis id comes back
  // and no insert runs.
  const fakeWrite2 = async (c, path) => {
    if (path.startsWith('rfp_compliance_analyses?user_id')) return [{id: copy.analysis.id}];
    throw Error('must not write on a repeat save: ' + path);
  };
  const saved2 = await F.saveToWorkspace({}, job, user, fakeWrite2);
  assert.equal(saved2.analysisId, copy.analysis.id);
  assert.equal(saved2.requirements, 0);
  // An incomplete job cannot be saved.
  assert.throws(() => F.buildWorkspaceCopy({...job, status: 'Processing'}, user.id), (e) => e.status === 409);
});

// --- Item 17: a project created from the grants feed is a grant project -
const UID = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
function proposalsHarness() {
  const env = {...process.env};
  for (const n of ['WORKSPACE', 'EVIDENCE', 'BUILDER', 'COLLABORATION', 'BID']) process.env['PROPOSAL_' + n + '_ENABLED'] = 'true';
  const original = {config: S.kb.configuration, auth: S.kb.authenticate, rpc: S.rpc, project: S.project, members: S.members, db: S.db, workspace: S.workspace, commit: S.commit};
  S.kb.configuration = () => ({}); S.kb.authenticate = async () => ({user: {id: UID}, token: 'test'});
  let created = null;
  S.rpc = async (c, n, args) => { if (n === 'create') created = args; return UID; };
  const p = {id: UID, org_id: ORG, created_by: UID, revision: 4, evidence_epoch: 0, state: core.initial('Grant X', 'Org', true)};
  S.project = async () => structuredClone(p);
  S.members = async () => [{user_id: UID, role: 'manager', orgRole: 'owner'}];
  S.db = async () => []; S.workspace = async (c, u, v) => ({project: v});
  S.commit = async (c, u, old, state) => { p.state = state; p.revision = old.revision + 1; return {...old, state, revision: old.revision + 1}; };
  return {env, original, created: () => created, restore() { for (const [k, v] of Object.entries(original)) { if (k === 'config') S.kb.configuration = v; else if (k === 'auth') S.kb.authenticate = v; else S[k] = v; } process.env = env; }};
}
const pevent = (body) => ({httpMethod: 'POST', headers: {authorization: 'Bearer x'}, body: JSON.stringify(body)});
test('item 17: create with a linked opportunity is a grant project, with the detail close date preferred', async () => {
  const h = proposalsHarness();
  try {
    const detail = {item: {awardCeiling: 1500000, deadline: '2027-01-01'}};
    const r = await proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */,grantDetail: async () => detail})(pevent({action: 'create', orgId: ORG, title: 'FHIP', company: 'Bid Lab Demo', grant: false, grantNotice: '362827', grantAgency: 'Department of Housing and Urban Development', grantAwardCeiling: null, grantDeadline: '2026-12-31'}));
    assert.equal(r.statusCode, 200, r.body);
    const state = h.created().p_state;
    assert.equal(state.grant, true, 'a linked opportunity makes a grant project even when grant is false');
    assert.equal(state.grantNotice, '362827');
    assert.equal(state.grantAgency, 'Department of Housing and Urban Development');
    assert.equal(state.grantAwardCeiling, 1500000);
    assert.equal(state.pipeline.deadline, '2027-01-01', 'the detail record close date wins over the stale search date');
  } finally { h.restore(); }
});

// --- Item 19: feed close dates ------------------------------------------
test('item 19: date-only close dates render as the stored calendar day', () => {
  assert.equal(helpers.formatLocalDate('2027-01-01'), new Date(2027, 0, 1).toLocaleDateString());
  assert.equal(helpers.formatLocalDate('2026-12-31'), new Date(2026, 11, 31).toLocaleDateString());
  // The old UTC-midnight parse rendered 2027-01-01 as 12/31/2026 in US
  // timezones; the local parse must not.
  assert.notEqual(new Date('2027-01-01').toLocaleDateString(), helpers.formatLocalDate('2027-01-01'));
  assert.equal(helpers.formatLocalDate('not a date'), 'not a date');
});
function grantHit(over = {}) {
  return {id: '362827', number: 'OFH-2600-DC-021C', title: 'Fictional FHIP grant', agency: 'Fictional Agency', agencyName: 'Fictional Agency Name', agencyCode: 'FA', openDate: '11/01/2026', closeDate: '01/01/2027', oppStatus: 'posted', docType: 'synopsis', ...over};
}
function grantDetailFixture() {
  return {id: 362827, opportunityNumber: 'OFH-2600-DC-021C', opportunityTitle: 'Fictional FHIP grant', owningAgencyCode: 'FA', docType: 'synopsis', synopsis: {synopsisDesc: '<p>Fictional grant synopsis.</p>', agencyName: 'Fictional Agency Name', agencyContactName: 'Fictional Contact', agencyContactEmail: 'contact@example.invalid', postingDate: 'Nov 1, 2026 12:00:00 AM EDT', postingDateStr: '2026-11-01-00-00-00', responseDate: 'Jan 01, 2027 12:00:00 AM EST', responseDateDesc: 'Jan 01, 2027', costSharing: 'No', awardCeiling: '$1,500,000', awardFloor: '$100,000', applicantTypes: ['Nonprofits'], fundingInstruments: ['Grant'], fundingActivityCategories: ['Housing'], applicantEligibilityDesc: '<p>Eligible applicants only.</p>'}};
}
function grantFixtureHarness() {
  const kb = require('../netlify/functions/lib/knowledge-base');
  const saved = {fetch: global.fetch, rpc: kb.rpc, db: F.db};
  const state = {cache: {}, hits: [grantHit()], hitCount: 1, detail: grantDetailFixture()};
  F.db = async (c, path) => { const m = path.match(/key=eq\.([^&]+)/); return m && state.cache[m[1]] ? [{body: state.cache[m[1]]}] : []; };
  kb.rpc = async (c, name, p) => { if (name === 'ft_admit') return null; if (name === 'ft_cache_put') { state.cache[p.p_key] = p.p_body; return null; } throw Error('Unexpected RPC ' + name); };
  global.fetch = async (url, o) => {
    if (url === G.DETAIL_URL) return new Response(JSON.stringify({errorcode: 0, msg: 'Webservice Succeeds', data: state.detail}));
    if (url === G.SEARCH_URL) return new Response(JSON.stringify({errorcode: 0, msg: 'Webservice Succeeds', data: {hitCount: state.hitCount, oppHits: state.hits}}));
    throw Error('Unexpected URL ' + url);
  };
  return {state, c: {}, e: {headers: {'x-nf-client-connection-ip': '192.0.2.1'}}, restore() { global.fetch = saved.fetch; kb.rpc = saved.rpc; F.db = saved.db; }};
}
test('item 19: search and detail agree on the FHIP close date (2027-01-01, not 12/31/2026)', async () => {
  const h = grantFixtureHarness();
  try {
    const first = await G.search(h.c, h.e, {keyword: 'FHIP', page: 0});
    assert.equal(first.items[0].deadline, '2027-01-01');
    const det = await G.detail(h.c, h.e, '362827');
    assert.equal(det.item.deadline, '2027-01-01');
    assert.equal(helpers.formatLocalDate(det.item.deadline), new Date(2027, 0, 1).toLocaleDateString());
  } finally { h.restore(); }
});

// --- Item 20: consent banner scroll padding + grants Enter --------------
function makeEl(tag) {
  const el = {tagName: tag.toUpperCase(), id: '', children: [], style: {cssText: ''}, dataset: {}, attributes: {}, textContent: '', hidden: false, disabled: false, type: '', href: '', onclick: null, offsetHeight: 300, _focused: false,
    append(...nodes) { for (const n of nodes) el.children.push(n); return el; },
    removeChild(n) { const i = el.children.indexOf(n); if (i >= 0) el.children.splice(i, 1); return n; },
    setAttribute(k, v) { el.attributes[k] = String(v); if (k === 'data-consent-id') el.dataset.consentId = String(v); },
    getAttribute(k) { return el.attributes[k] ?? null; },
    querySelector() { return null; },
    focus() { el._focused = true; }};
  Object.defineProperty(el, 'firstChild', {get() { return el.children[0] || null; }});
  return el;
}
test('item 20: the consent banner reserves scroll padding while visible and releases it when hidden', async () => {
  const body = makeEl('body');
  const documentElement = {style: {}};
  globalThis.document = {createElement: (tag) => makeEl(tag), body, documentElement, querySelector: () => null};
  const banner = await import('../assets/consent-banner.mjs');
  const state = {saved: null};
  banner.registerConsentOption({id: 'analytics', title: 'analytics', summary: 'analytics summary', detailsHref: '/security.html', state, readChoice: () => state.saved, saveChoice: (allowed) => { state.saved = {allowed, expires: Date.now() + 1000}; return true; }, onDecision: () => {}, shouldPrompt: () => !state.saved, canAllow: () => true});
  await new Promise((r) => setTimeout(r, 10));
  const el = body.children.find((c) => c.id === 'consent-banner');
  assert.ok(el, 'banner is created');
  assert.equal(el.hidden, false, 'banner shows while choices are pending');
  assert.equal(body.style.paddingBottom, '300px');
  assert.equal(documentElement.style.scrollPaddingBottom, '300px', 'scroll padding keeps scrolled-into-view controls above the fixed banner');
  const actions = el.children[el.children.length - 1];
  actions.children[1].onclick(); // Decline all
  assert.equal(el.hidden, true, 'banner hides once every choice is saved');
  assert.equal(body.style.paddingBottom, '');
  assert.equal(documentElement.style.scrollPaddingBottom, '');
  delete globalThis.document;
});
test('item 20: grants search submits on Enter and the breakdown link carries the NOFO flag', () => {
  const src = readFileSync(new URL('../assets/grants-opportunities.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes("addEventListener('keydown'"), 'keyword field needs an explicit Enter handler');
  assert.ok(src.includes("e.key==='Enter'"), 'Enter key must trigger the search');
  assert.ok(src.includes('formatLocalDate'), 'dates must render through formatLocalDate');
  assert.ok(src.includes("workspaceGrantUrl(item)+'&nofo=1'"), 'signed-in breakdown must land on the workspace RFP tab with the NOFO flag');
  assert.ok(src.includes("workspaceGrantUrl(best)+'&assistant=1'"), 'assistant fallback must carry the opportunity, not only the title');
});

// --- Item 22 + 1(h): board progress, delete refresh, shred re-run -------
test('item 22: board progress prefers readiness over the pipeline-task count', () => {
  assert.equal(helpers.boardProgressLine({done: 3, total: 9}, {done: 0, total: 0}), '3 of 9 readiness items done');
  assert.equal(helpers.boardProgressLine(null, {done: 0, total: 0}), '0 of 0 done');
  assert.equal(helpers.boardProgressLine(null, {done: 2, total: 5}), '2 of 5 done');
  const src = readFileSync(new URL('../assets/workspace.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('boardProgressLine(boardProgress.get(p.id),pl)'), 'board must render the readiness progress line');
  assert.ok(src.includes("action:'readiness'"), 'board must fetch readiness per grant project');
  assert.ok(src.includes('Promise.all([projects(),loadGrantsBoard()])'), 'showProjects must await the board reload, so a delete refreshes the board');
  assert.ok(src.includes('BOARD_PROGRESS_LIMIT'), 'readiness fetch must be capped');
});
test('item 1(h): re-breaking the shred reports what changed', () => {
  assert.equal(helpers.shredRerunMessage(null, {total: 12, requirements: 5, linked: 5}), 'Sentence shred saved: 12 sentences, 5 requirements, 5 linked.');
  assert.equal(helpers.shredRerunMessage({total: 12, requirements: 5, linked: 5}, {total: 12, requirements: 5, linked: 5}), 'Sentence shred re-run: no changes (12 sentences, 5 requirements, 5 linked).');
  assert.equal(helpers.shredRerunMessage({total: 11, requirements: 3, linked: 3}, {total: 12, requirements: 5, linked: 5}), 'Sentence shred re-run: 12 sentences, 5 requirements, 5 linked (was 11 sentences, 3 requirements, 3 linked).');
  const src = readFileSync(new URL('../assets/workspace.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('shredRerunMessage(beforeCounts,after)'), 'sentenceShredPanel must report the before/after shred counts');
  assert.ok(src.includes("params.get('nofo')==='1'"), 'workspace must land on the RFP tab for a feed NOFO link');
  const freeSrc = readFileSync(new URL('../assets/free-tools.mjs', import.meta.url), 'utf8');
  assert.ok(freeSrc.includes('result-save-workspace'), 'shredder must offer a save-to-workspace button');
  assert.ok(freeSrc.includes("action:'save'"), 'save button must call the save action');
  const shredderHtml = readFileSync(new URL('../shredder.html', import.meta.url), 'utf8');
  assert.ok(shredderHtml.includes('id="result-save-workspace"'), 'shredder page must contain the save button');
});
