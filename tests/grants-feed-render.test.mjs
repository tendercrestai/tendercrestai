import {test} from 'node:test';
import assert from 'node:assert/strict';

// E2E audit Dec 9, 2026, finding #1: the Grants.gov feed rendered the
// literal error "shred is not defined" with zero results, on load and for
// every keyword, while the prospecting assistant on the same page worked.
// Root cause: render() in assets/grants-opportunities.mjs built the
// "Break into requirements" anchor into a local named `breakdown`, but the
// actions row appended an undeclared `shred`, so the first card threw
// ReferenceError: shred is not defined inside search()'s try, and the
// catch displayed the error as the feed status with no live data shown.
// The assistant path never touched that line, which is why it kept
// working. This test executes the real module against a stubbed DOM and a
// stubbed search response, and fails on the old code (status reads
// "shred is not defined", no cards) and passes once the actions row
// appends `breakdown`.
class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.href = '';
  }
  append(...nodes) { for (const n of nodes) this.children.push(n); return this; }
  replaceChildren(...nodes) { this.children = [...nodes]; return this; }
  remove() { this.children = []; }
  setAttribute() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  scrollIntoView() {}
}
const byId = new Map();
function el(id) {
  if (!byId.has(id)) byId.set(id, new FakeEl(id));
  return byId.get(id);
}
globalThis.document = {
  getElementById: (id) => el(id),
  createElement: (tag) => new FakeEl(tag),
  querySelectorAll: () => [],
  querySelector: () => null,
  documentElement: {dataset: {}},
};
globalThis.location = {search: '', href: 'https://www.tendercrestai.com/opportunities/grants'};
globalThis.localStorage = {length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {}};
globalThis.sessionStorage = {length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {}};
const GRANT = {
  id: '362880', number: 'OFH-2600-DC-021A',
  title: 'Fair Housing Initiatives Program - Education and Outreach Initiative',
  agency: 'Department of Housing and Urban Development',
  posted: '2026-11-01', deadline: '2027-01-01', status: 'posted',
  url: 'https://www.grants.gov/search-results-detail/362880', provider: 'grants',
};
globalThis.fetch = async (url) => {
  if (String(url).includes('grants-opportunities')) {
    return Response.json({items: [GRANT], total: 1, checkedAt: '2026-12-09T12:00:00.000Z', notice: 'Federal grant opportunities from Grants.gov.', cached: false});
  }
  return new Response('{}', {status: 503});
};

test('grants feed renders live results instead of "shred is not defined"', async () => {
  await import('../assets/grants-opportunities.mjs');
  // The module fires search() at import; wait for the fetch + render.
  for (let i = 0; i < 100 && el('grants-status').textContent === ''; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(el('grants-status').textContent, 'Page 1: showing 1 grant on this page of 1 matching grant in total (up to 25 per page).');
  assert.match(el('grants-source-status').textContent, /1 active opportunities shown on this page of 1 matching in total/);
  const cards = el('grants-notices').children;
  assert.equal(cards.length, 1);
  const texts = [];
  (function walk(node) {
    if (typeof node.textContent === 'string' && node.textContent) texts.push(node.textContent);
    for (const child of node.children || []) walk(child);
  })(cards[0]);
  assert.ok(texts.includes('Break into requirements'), 'the card must link to Break into requirements, got: ' + texts.join(' | '));
  assert.ok(texts.includes('View original grant on Grants.gov'));
  assert.ok(texts.includes('Start a grant proposal'));
  assert.equal(el('grants-previous').disabled, true);
  assert.equal(el('grants-next').disabled, true);
});
