const {test} = require('node:test'), assert = require('node:assert/strict');
const kb = require('../netlify/functions/lib/knowledge-base');
const S = require('../netlify/functions/lib/sam-opportunities');

// E2E audit Dec 9, 2026, finding #6: SAM.gov pages came back short
// (24 of 25 unfiltered, 16 of 41 for "generator"). Root cause: the
// server asked the API for 25 raw rows per page and normalize then
// dropped rows with a bad noticeId, so the UI page shrank and the
// dropped rows were unreachable on any page. The fix fills each page
// from the valid sequence: scan 100-row windows from offset 0 until
// enough valid rows exist for the requested page, then slice the page
// out of the valid rows. The fixture universe below has only 16 valid
// rows in the first 100 raw rows (and all 100 valid in the next 100),
// so the old single-window code returns 5 rows for page 0 while the
// fixed code returns a full 25, with page 1 disjoint from page 0.
function hex32(i) { return i.toString(16).padStart(32, '0'); }
const UNIVERSE = Array.from({length: 200}, (_, i) => {
  const valid = i < 100 ? (i % 6 === 0 && i <= 90) : true;
  return {noticeId: valid ? hex32(i) : 'bad', title: 'Notice ' + i, fullParentPathName: 'DEPT OF DEFENSE', postedDate: '2026-12-01', active: 'Yes'};
});
async function withSamMock(fn) {
  const saved = {fetch: global.fetch, rpc: kb.rpc, key: process.env.SAM_GOV_API_KEY, secret: process.env.ANALYTICS_SIGNING_SECRET};
  process.env.SAM_GOV_API_KEY = '<redacted>';
  process.env.ANALYTICS_SIGNING_SECRET = 'fixture-secret-at-least-32-chars-long';
  kb.rpc = async () => null;
  const calls = [];
  global.fetch = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'database.invalid') return new Response('[]', {status: 200});
    assert.equal(u.hostname, 'api.sam.gov');
    const offset = Number(u.searchParams.get('offset') || 0);
    const limit = Number(u.searchParams.get('limit') || 25);
    calls.push({offset, limit});
    return new Response(JSON.stringify({opportunitiesData: UNIVERSE.slice(offset, offset + limit), totalRecords: 200}), {status: 200});
  };
  try {
    await fn(calls);
  } finally {
    global.fetch = saved.fetch; kb.rpc = saved.rpc;
    if (saved.key === undefined) delete process.env.SAM_GOV_API_KEY; else process.env.SAM_GOV_API_KEY = saved.key;
    if (saved.secret === undefined) delete process.env.ANALYTICS_SIGNING_SECRET; else process.env.ANALYTICS_SIGNING_SECRET = saved.secret;
  }
}
const C = {url: 'https://database.invalid', serviceKey: 'fixture'};
const E = {headers: {'x-nf-client-connection-ip': '192.0.2.1'}};

test('SAM search fills a full 25-row page from the valid sequence', async () => {
  await withSamMock(async (calls) => {
    const page0 = await S.search(C, E, {});
    assert.equal(page0.items.length, 25);
    assert.equal(page0.total, 200);
    assert.ok(calls.some((c) => c.limit === 100), 'the search must scan 100-row windows, got: ' + JSON.stringify(calls));
    const page1 = await S.search(C, E, {page: 1});
    assert.equal(page1.items.length, 25);
    const ids0 = new Set(page0.items.map((x) => x.id));
    assert.equal(page1.items.filter((x) => ids0.has(x.id)).length, 0, 'page 1 must not repeat page 0 rows');
  });
});

test('SAM normalize drops short NAICS codes instead of showing or padding them', () => {
  const base = {noticeId: 'a'.repeat(32), title: 'Fictional fixture', active: 'Yes'};
  assert.equal(S.normalize({...base, naicsCode: 332}).naics, null);
  assert.equal(S.normalize({...base, naicsCode: '332'}).naics, null);
  assert.equal(S.normalize({...base, naicsCode: 123456}).naics, '123456');
  assert.equal(S.normalize({...base, naicsCode: '123456'}).naics, '123456');
});

test('SAM normalize falls back for placeholder agency paths and strips control characters', () => {
  const base = {noticeId: 'a'.repeat(32), title: 'Fictional fixture', active: 'Yes'};
  assert.equal(S.normalize({...base, fullParentPathName: '_'}).agency, 'Agency not supplied');
  assert.equal(S.normalize({...base, fullParentPathName: 'DEPT OF DEFENSE._'}).agency, 'DEPT OF DEFENSE');
  assert.equal(S.normalize({...base, fullParentPathName: '_', department: '_', organizationName: 'Fire Eye Trellix'}).agency, 'Fire Eye Trellix');
  assert.equal(S.normalize({...base, title: 'CUNY Central Office \u001a Office Renovation'}).title, 'CUNY Central Office Office Renovation');
});
