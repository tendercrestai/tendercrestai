const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../netlify/functions/lib/proposal-core');

// Clubbed Dec 10, 2026 follow-ups (seed-library live checks), fixed
// Dec 12, 2026 inside PR #152 at Archit's direction:
// (a) bare share-link refusal was silent in the UI;
// (b) Evidence header kept reading "supported (human-confirmed)"
//     after sample-library removal rejected the backing mapping;
// (c) Proposal gaps kept linking to a deleted project.

function sweptState() {
  const s = core.initial('T', 'C');
  s.requirements = [{id: 'req-1', text: 'The supplier shall provide a service desk.', mandatory: 'Yes', category: 'Technical', status: 'Needs Review', support: 'supported', sources: [], trace: core.defaultTrace()}];
  s.requirements[0].stableId = core.stableRequirementId(s.requirements[0]);
  s.sections = [{id: 'sec-1', title: 'Solution', requirementIds: ['req-1'], text: '', revision: 0, status: 'draft', claims: [], unverified: true}];
  // Accepted sample mapping, human-confirmed supported coverage, then
  // kb_sample_remove sweeps it in SQL: rejected + stale + reason.
  s.evidence = [{id: 'map-1', requirementId: 'req-1', kind: 'answer', answerId: 'a1', revision: 0, sample: true,
    question: 'SAMPLE - Q', text: 'SAMPLE A', citations: [], decision: 'rejected', stale: true,
    support: 'supported',
    reason: 'Sample library removed: this mapping used sample (fictional demo) evidence. Re-match with real company evidence.'}];
  const t = s.requirements[0].trace;
  t.coverage = 'supported'; t.coverageSource = 'human-confirmed'; t.needsReconfirmation = false;
  return s;
}

test('(b) refresh reconciles coverage after the sample-removal sweep', () => {
  const next = core.refresh(sweptState(), 0);
  const r = next.requirements[0];
  assert.equal(r.trace.coverage, 'missing-evidence');
  assert.equal(r.support, 'missing evidence');
  assert.equal(r.trace.needsReconfirmation, true);
  assert.ok(r.trace.history.some(h => h.action === 'coverage-reconciled'));
});

test('(b) refresh leaves a manual coverage judgement with no swept mapping untouched', () => {
  const s = sweptState();
  s.evidence = [];
  const next = core.refresh(s, 0);
  assert.equal(next.requirements[0].trace.coverage, 'supported');
  assert.equal(next.requirements[0].trace.needsReconfirmation, false);
});

test('(b) refresh keeps supported coverage when a real accepted mapping still backs it', () => {
  const s = sweptState();
  s.evidence.push({id: 'map-2', requirementId: 'req-1', kind: 'answer', answerId: 'a2', revision: 0,
    question: 'Real Q', text: 'Real A', citations: [], decision: 'accepted', stale: false, support: 'supported', reason: 'Matches.'});
  const next = core.refresh(s, 0);
  assert.equal(next.requirements[0].trace.coverage, 'supported');
  assert.equal(next.requirements[0].support, 'supported');
});

const workspace = fs.readFileSync(path.join(__dirname, '..', 'assets', 'workspace.mjs'), 'utf8');

test('(a) share-link creation surfaces the server refusal inline in the form', () => {
  assert.match(workspace, /shareError\.setAttribute\('role','alert'\)/);
  assert.match(workspace, /catch\(e\)\{shareError\.textContent=e\.message;shareError\.hidden=false;throw e;\}/);
});

test('(b) evidence header shows the reconfirmation flag', () => {
  assert.match(workspace, /\(t\.coverage\|\|'not-assessed'\)\+\(t\.needsReconfirmation\?' · NEEDS RECONFIRMATION':''\)/);
});

test('(c) returning to the dashboard reloads proposal gaps and usage', () => {
  const line = workspace.split('\n').find(l => l.startsWith('function showProjects(){'));
  assert.ok(line, 'showProjects must exist');
  assert.match(line, /loadProposalGaps\(\)/);
  assert.match(line, /loadProposalUsage\(\)/);
});
