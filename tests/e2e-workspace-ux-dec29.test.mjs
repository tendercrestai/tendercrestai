// Workspace UX remaining (Dec 29, 2026 E2E): 429 evidence gaps grouped /
// searched / paginated, approvals + usage loading/timeout/error with
// retry, whole-proposal preview scroll + empty cover/pricing, 177 grant
// sections grouped/searched/paginated, compliance saved-analyses empty
// state + single numbering, pricing before the section editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const { groupEvidenceGaps, sectionGroupSummary, previewSectionDisplay, paginateList } =
  await import('../assets/ui-helpers.mjs');
const { exportRows } = await import('../assets/compliance-export.mjs');

test('evidence gaps group by org + project with category counts, order kept', () => {
  const gaps = Array.from({ length: 429 }, (_, i) => ({
    orgName: 'Org A', projectId: 'p' + (i % 3), projectTitle: 'Project ' + (i % 3),
    stableId: 'REQ-' + i, category: i % 2 ? 'Technical' : 'Eligibility', text: 'Gap ' + i,
  }));
  const page = paginateList(gaps, 0, 25);
  assert.equal(page.items.length, 25);
  assert.equal(page.total, 429);
  assert.equal(page.totalPages, 18);
  const groups = groupEvidenceGaps(page.items);
  assert.deepEqual(groups.map(g => g.projectTitle), ['Project 0', 'Project 1', 'Project 2']);
  assert.equal(groups.reduce((n, g) => n + g.gaps.length, 0), 25);
  assert.equal(Object.values(groups[0].categories).reduce((a, b) => a + b, 0), groups[0].gaps.length);
  assert.deepEqual(groupEvidenceGaps([]), []);
  assert.equal(groupEvidenceGaps([{ projectTitle: 'P' }])[0].categories.Uncategorized, 1);
});

test('dashboard gaps panel searches, paginates 25, groups, and retries', () => {
  const ws = read('assets/workspace.mjs');
  const gaps = ws.slice(ws.indexOf('async function loadProposalGaps()'),
    ws.indexOf('async function loadProposalUsage()'));
  assert.ok(gaps.includes("field(host,'Search evidence gaps','search','')"));
  assert.ok(gaps.includes('paginateList(filtered,page,25)'));
  assert.ok(gaps.includes('groupEvidenceGaps(paged.items)'));
  assert.ok(gaps.includes('appendPager(list,paged'));
  assert.ok(gaps.includes("status.textContent='Loading proposal gaps…'"));
  assert.ok(gaps.includes('dashboardRetry(host'));
  // One org failing no longer hides the others.
  assert.ok(gaps.includes('const failures=[]'));
});

test('approvals and usage reset loading, time out at 20s, keep partials, retry', () => {
  const ws = read('assets/workspace.mjs');
  assert.ok(ws.includes('const DASHBOARD_LOAD_TIMEOUT_MS=20000;'));
  assert.ok(ws.includes("label+' timed out after 20 seconds. Use Retry below.'"));
  for (const [fn, loading] of [
    ['loadProposalUsage', 'Loading proposal usage…'],
    ['loadApprovalInbox', 'Loading approvals…'],
    ['loadClientUsage', 'Loading client usage…'],
  ]) {
    const body = ws.slice(ws.indexOf('async function ' + fn));
    assert.ok(body.includes(loading), fn);
    assert.ok(body.includes('dashboardApi('), fn);
    assert.ok(body.includes('dashboardRetry('), fn);
  }
  // Partial success wording, not a blanket failure.
  assert.ok(ws.includes('Some organizations failed to load; see Retry below.'));
  assert.ok(ws.includes("loaded?'Nothing awaiting your approval.'"));
});

test('whole-proposal preview scrolls to result and never shows blank sections', () => {
  const cw = read('assets/customer-workspace.mjs');
  assert.ok(cw.includes('previewSectionDisplay(d,{pricingRows:s.pricing?.rows||[]'));
  assert.ok(cw.includes('area.scrollIntoView();'));
  assert.ok(cw.includes('with no draft text yet (marked below, never shown blank)'));
  // Display-only guidance: accept still sends the server preview.
  assert.ok(cw.includes("mutate('acceptStudio',{contentHash:result.contentHash,confirmReplace:true})"));
});

test('empty cover/pricing preview text uses known facts, else guidance', () => {
  assert.equal(previewSectionDisplay({ title: 'Technical', text: 'Real text' }), 'Real text');
  const pricing = previewSectionDisplay({ title: 'Pricing', text: '  ' },
    { pricingRows: [{ description: 'Hosting', amount: 500, billing: 'monthly', optional: true }] });
  assert.match(pricing, /Hosting · \$500 · monthly · optional/);
  assert.match(pricing, /pricing table above the section editor/);
  assert.match(previewSectionDisplay({ title: 'Pricing', text: '' }, {}),
    /No pricing yet\. Add lines in the Pricing table/);
  const cover = previewSectionDisplay({ title: 'Cover', text: '' },
    { projectTitle: 'City RFP', companyName: 'Acme' });
  assert.match(cover, /City RFP\nAcme/);
  assert.match(previewSectionDisplay({ title: 'Cover page', text: '' }, {}), /No cover text yet/);
  assert.match(previewSectionDisplay({ title: 'Staffing', text: '' }, {}), /No text yet for/);
});

test('177 sections: status groups, search, 25-per-page browser, reuse capped', () => {
  const sections = Array.from({ length: 177 }, (_, i) => ({
    id: 's' + i, title: 'Section ' + i,
    status: i % 3 ? 'draft' : 'approved', unverified: i % 5 === 0,
  }));
  const summary = sectionGroupSummary(sections);
  assert.equal(summary.reduce((n, g) => n + g.count, 0), 177);
  assert.equal(summary.find(g => g.status === 'approved').count, 59);
  assert.ok(summary.every(g => g.unverified >= 0));
  const ws = read('assets/workspace.mjs');
  assert.ok(ws.includes('if(s.sections.length<=25)return;'));
  assert.ok(ws.includes("select(browserHost,'Section status'"));
  assert.ok(ws.includes('paginateList(matching,sectionPage,25)'));
  assert.ok(ws.includes('sectionSearchText(x,s).toLowerCase().includes(q)'));
  assert.ok(ws.includes('picker.value=x.id;show();area.scrollIntoView();'));
  const cw = read('assets/customer-workspace.mjs');
  assert.ok(cw.includes('reusable.slice(0,10)'));
  assert.ok(cw.includes('Showing the first 10 of '));
});

test('pricing card sits before the section editor in the Draft tab', () => {
  const ws = read('assets/workspace.mjs');
  const draft = ws.slice(ws.indexOf('function draftTab(parent,s)'),
    ws.indexOf('function reviewTab(parent,s)'));
  const pricing = draft.indexOf('if(!s.grant)pricingCard(parent,s);');
  const editor = draft.indexOf("'Filter sections by title'");
  assert.ok(pricing > -1 && editor > -1 && pricing < editor);
});

test('compliance saved analyses: loading, empty, and error are distinct', () => {
  const c = read('assets/compliance.mjs');
  assert.ok(c.includes('new Option("Loading saved analyses…","")'));
  assert.ok(c.includes('new Option("No saved analyses yet — upload an RFP above","")'));
  assert.ok(c.includes('Saved analyses could not be loaded — reload the page to retry'));
  const ws = read('assets/workspace.mjs');
  assert.ok(ws.includes("'Loading saved analyses…'"));
  assert.ok(ws.includes("'No saved analyses yet — upload an RFP above'"));
  assert.ok(ws.includes("'Choose a saved analysis'"));
});

test('compliance rows carry one numbering system (stable REQ id only)', () => {
  const c = read('assets/compliance.mjs');
  assert.ok(!c.includes('padStart(4,"0")'), 'no positional R#### label');
  assert.ok(c.includes('const label=stableRequirementId(row);'));
  assert.ok(c.includes('stableRequirementId(r)+" · "+truncate(r.requirement,80)'));
  const rows = exportRows({
    analysis: { status: 'Partial', id: 'a1', warnings: [] },
    requirements: [{ id: 'row-1', requirement: 'Do x', category: 'Eligibility',
      mandatory: 'Yes', sources: [], evaluation_weight: null, status: 'Needs Review',
      evidence: '', evidence_reference: '', response_owner: '', comments: '',
      recommendation: '', original_requirement: 'Do x', uncertain: false, duplicate_count: 0 }],
  });
  assert.equal(rows[1][0], 'row-1');
  assert.ok(!/^R\d{4}/.test(rows[1][0]));
  assert.match(rows[1][18], /^REQ-/); // Stable Requirement ID column kept
});
