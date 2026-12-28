const {test, beforeEach, afterEach} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const wi = require('../netlify/functions/lib/website-import');
const {createHandler} = require('../netlify/functions/knowledge');

const USER = '11111111-1111-4111-8111-111111111111', ORG = '22222222-2222-4222-8222-222222222222', JOB = '44444444-4444-4444-8444-444444444444';
const PUBLIC_IP = '93.184.216.34';
const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json'}});
const page = (title, body, links = []) => '<!doctype html><html><head><title>' + title + '</title><style>.x{display:none}</style></head><body><nav><a href="/">Home</a></nav><h1>' + title + '</h1><p>' + body + '</p>' + links.map(href => '<a href="' + href + '">link</a>').join('') + '<script>var x=1;</script><footer>Footer boilerplate</footer></body></html>';
const longText = 'Acme builds reliable proposal software for government contractors. ';
const lookupPublic = (hostname, opts, cb) => cb(null, [{address: PUBLIC_IP, family: 4}]);
const lookupPrivate = (hostname, opts, cb) => cb(null, [{address: '127.0.0.1', family: 4}]);
const lookupMixed = (hostname, opts, cb) => cb(null, [{address: PUBLIC_IP, family: 4}, {address: '10.0.0.9', family: 4}]);

// --- URL validation ---------------------------------------------------------
test('website URLs must be http/https, credential-free, and bounded', () => {
  assert.equal(wi.validateWebsiteUrl('https://example.com/about').hostname, 'example.com');
  assert.equal(wi.validateWebsiteUrl('HTTP://EXAMPLE.COM').protocol, 'http:');
  for (const bad of ['', 'ftp://example.com', 'javascript:alert(1)', 'https://user:pass@example.com', 'https://', 'example.com', 'x'.repeat(301)]) {
    assert.throws(() => wi.validateWebsiteUrl(bad), e => e.status === 400, bad);
  }
  assert.throws(() => wi.validateWebsiteUrl(42), e => e.status === 400);
});

// --- SSRF: public-IP check -----------------------------------------------------
test('SSRF guard refuses private, loopback, link-local, and metadata IPs', () => {
  for (const ip of ['127.0.0.1', '10.0.0.9', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '169.254.10.20', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.1.2.3']) {
    assert.equal(wi.isPublicIp(ip), false, ip);
  }
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '2606:2800:220:1:248:1893:25c8:1946', '2001:4860:4860::8888']) {
    assert.equal(wi.isPublicIp(ip), true, ip);
  }
  assert.equal(wi.isPublicIp('not-an-ip'), false);
});

test('SSRF guard refuses hosts resolving to any private address', async () => {
  await assert.rejects(wi.assertPublicHost(new URL('https://internal.example.com'), lookupPrivate), /not a public website/);
  await assert.rejects(wi.assertPublicHost(new URL('https://mixed.example.com'), lookupMixed), /not a public website/);
  await wi.assertPublicHost(new URL('https://example.com'), lookupPublic);
  await assert.rejects(wi.assertPublicHost(new URL('https://127.0.0.1/admin'), lookupPublic), /not a public website/);
  await assert.rejects(wi.assertPublicHost(new URL('https://example.com'), (h, o, cb) => cb(Error('NXDOMAIN'))), /could not be resolved/);
});

// --- robots.txt ------------------------------------------------------------------
test('robots.txt groups, longest match, and Allow-on-tie are honored', () => {
  const robots = wi.parseRobotsTxt('User-agent: *\nDisallow: /private/\nAllow: /private/public\nDisallow: /*?sort=\nUser-agent: TenderCrestBot\nDisallow: /bot-only\n');
  assert.equal(wi.isAllowedByRobots(robots, '/about'), true);
  assert.equal(wi.isAllowedByRobots(robots, '/private/page'), false);
  assert.equal(wi.isAllowedByRobots(robots, '/private/public'), true); // longer Allow wins
  assert.equal(wi.isAllowedByRobots(robots, '/search?sort=asc'), false); // wildcard
  assert.equal(wi.isAllowedByRobots(robots, '/bot-only'), false); // bot-specific group applies
  assert.equal(wi.isAllowedByRobots({rules: []}, '/anything'), true);
  const anchored = wi.parseRobotsTxt('User-agent: *\nDisallow: /*.pdf$\n');
  assert.equal(wi.isAllowedByRobots(anchored, '/file.pdf'), false);
  assert.equal(wi.isAllowedByRobots(anchored, '/file.pdf?x=1'), true); // $ anchors the end
});

// --- HTML extraction ---------------------------------------------------------------
test('HTML extraction drops scripts, nav, and footer, and decodes entities', () => {
  const {title, text} = wi.extractTextFromHtml(page('About Acme &amp; Co', longText.repeat(4)), new URL('https://example.com/about'));
  assert.equal(title, 'About Acme & Co');
  assert.match(text, /About Acme/);
  assert.match(text, /reliable proposal software/);
  assert.doesNotMatch(text, /Footer boilerplate|var x=1|display:none/);
});

test('same-site link extraction drops external, binary, and fragment links', () => {
  const html = '<a href="/about">a</a><a href="https://example.com/services">b</a><a href="https://other.com/x">c</a><a href="/file.pdf">d</a><a href="mailto:a@b.com">e</a><a href="#top">f</a><a href="/about">g</a><a href="/img.png">h</a>';
  const links = wi.extractSameSiteLinks(html, new URL('https://example.com/'));
  assert.deepEqual(links.map(l => l.href), ['https://example.com/about', 'https://example.com/services']);
});

test('page filenames are stable, safe, and identifiable as website imports', () => {
  const site = new URL('https://www.example.com/');
  assert.equal(wi.fileNameForPage(site, new URL('https://www.example.com/'), 0), 'website-www-example-com-home.txt');
  assert.equal(wi.fileNameForPage(site, new URL('https://www.example.com/About-Us/'), 1), 'website-www-example-com-about-us.txt');
  assert.ok(!/[/\\]/.test(wi.fileNameForPage(site, new URL('https://www.example.com/a/b?x=1'), 2)));
});

// --- Crawl (stubbed network; no live requests) ---------------------------------------
function stubSite(pages, {robots = null} = {}) {
  return async (url) => {
    const u = new URL(url);
    if (u.pathname === '/robots.txt') return robots === null ? new Response('Not found', {status: 404}) : new Response(robots, {headers: {'Content-Type': 'text/plain'}});
    const entry = pages[u.pathname];
    if (!entry) return new Response('Not found', {status: 404});
    if (typeof entry === 'number') return new Response('', {status: entry});
    return new Response(entry.body, {status: 200, headers: {'Content-Type': entry.type || 'text/html', ...(entry.length ? {'Content-Length': String(entry.length)} : {})}});
  };
}

test('crawl imports the homepage and same-site linked pages', async () => {
  const fetcher = stubSite({
    '/': {body: page('Acme Home', longText.repeat(6), ['/about', '/services', 'https://other.com/evil'])},
    '/about': {body: page('About', longText.repeat(6))},
    '/services': {body: page('Services', longText.repeat(6))},
  });
  const result = await wi.crawlWebsite('https://example.com', {fetcher, lookup: lookupPublic});
  assert.deepEqual(result.pages.map(p => p.url), ['https://example.com/', 'https://example.com/about', 'https://example.com/services']);
  for (const p of result.pages) {
    assert.match(p.fileName, /^website-example-com-.*\.txt$/);
    assert.match(p.text, /^Source: https:\/\/example\.com\//);
    assert.match(p.text, /reliable proposal software/);
  }
  assert.deepEqual(result.skipped, []);
});

test('crawl respects robots.txt and reports skipped pages', async () => {
  const fetcher = stubSite({
    '/': {body: page('Acme Home', longText.repeat(6), ['/about', '/services'])},
    '/about': {body: page('About', longText.repeat(6))},
    '/services': {body: page('Services', longText.repeat(6))},
  }, {robots: 'User-agent: *\nDisallow: /about\n'});
  const result = await wi.crawlWebsite('https://example.com', {fetcher, lookup: lookupPublic});
  assert.deepEqual(result.pages.map(p => p.url), ['https://example.com/', 'https://example.com/services']);
  assert.deepEqual(result.skipped, [{url: 'https://example.com/about', reason: 'robots'}]);
});

test('crawl refuses private hosts, unreachable sites, and empty sites loudly', async () => {
  const fetcher = stubSite({'/': {body: page('Home', longText.repeat(6))}});
  await assert.rejects(wi.crawlWebsite('https://example.com', {fetcher, lookup: lookupPrivate}), e => e.status === 400 && /not a public website/.test(e.message));
  await assert.rejects(wi.crawlWebsite('https://example.com', {fetcher: async () => { throw Error('down'); }, lookup: lookupPublic}), e => e.status === 422 && /no readable text/.test(e.message));
  const empty = stubSite({'/': {body: '<html><head><title>x</title></head><body><nav>menu</nav></body></html>'}});
  await assert.rejects(wi.crawlWebsite('https://example.com', {fetcher: empty, lookup: lookupPublic}), e => e.status === 422);
});

test('crawl caps pages, skips oversized and non-HTML pages, and truncates long text', async () => {
  const pages = {'/': {body: page('Home', longText.repeat(6), Array.from({length: 15}, (_, i) => '/p' + i))}};
  for (let i = 0; i < 15; i++) pages['/p' + i] = {body: page('Page ' + i, longText.repeat(6))};
  pages['/p3'] = {body: 'x'.repeat(10), length: 2 * 1024 * 1024};
  pages['/p4'] = {body: '%PDF-fake', type: 'application/pdf'};
  const result = await wi.crawlWebsite('https://example.com', {fetcher: stubSite(pages), lookup: lookupPublic});
  assert.equal(result.pages.length, wi.MAX_PAGES);
  assert.ok(result.skipped.some(s => s.url === 'https://example.com/p3' && s.reason === 'too-large'));
  assert.ok(result.skipped.some(s => s.url === 'https://example.com/p4' && s.reason === 'not-html'));

  const huge = stubSite({'/': {body: page('Huge', longText.repeat(3000))}});
  const one = await wi.crawlWebsite('https://example.com', {fetcher: huge, lookup: lookupPublic, maxPages: 1});
  assert.equal(one.pages.length, 1);
  assert.match(one.pages[0].text, /\[Truncated: page text exceeded the 100,000-character import limit\.\]/);
});

test('crawl refuses a redirect to a private address', async () => {
  const fetcher = async (url) => {
    if (new URL(url).pathname === '/robots.txt') return new Response('Not found', {status: 404});
    return new Response('', {status: 301, headers: {location: 'http://127.0.0.1/admin'}});
  };
  await assert.rejects(wi.crawlWebsite('https://example.com', {fetcher, lookup: lookupPublic}), /not a public website/);
});

// --- Handler: websiteImport -----------------------------------------------------------
let env, originalFetch, calls, settings, docsByHash, uploads, dispatchCalls;
const event = (body) => ({httpMethod: 'POST', headers: {authorization: 'Bearer <redacted>'}, body: JSON.stringify(body)});
beforeEach(() => {
  env = {...process.env}; originalFetch = global.fetch; calls = []; settings = {}; docsByHash = new Map(); uploads = []; dispatchCalls = 0;
  Object.assign(process.env, {KB_ENABLED: 'true', SUPABASE_URL: 'https://kb-test.invalid', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture', SUPABASE_SERVICE_ROLE_KEY: 'server-only', KB_WORKER_SECRET: 'x'.repeat(48), KB_EMBEDDING_API_KEY: 'private-embedding-key', KB_EMBEDDING_MODEL: 'text-embedding-3-small', DEPLOY_PRIME_URL: 'https://kb-demo.netlify.app'});
  global.fetch = async (url, options = {}) => {
    calls.push({url, options});
    const u = new URL(url);
    let body = null;
    try { body = options.body ? JSON.parse(options.body) : null; } catch { body = null; } // storage uploads carry raw bytes, not JSON
    if (u.pathname === '/auth/v1/user') return json({id: USER, email: 'fixture@example.invalid', email_confirmed_at: '2026-01-01'});
    if (u.pathname === '/rest/v1/kb_memberships') return json([{role: settings.role || 'editor'}]);
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const name = u.pathname.split('/').pop();
      if (name === 'kb_register') {
        if (settings.reimport) return json({id: '00000000-0000-4000-8000-000000000001', org_id: ORG, file_name: 'website-example-com-home.txt', extension: 'txt', mime_type: 'text/plain', size_bytes: body.p_size, sha256: body.p_hash, storage_path: ORG + '/00000000-0000-4000-8000-000000000001/source.txt', status: 'Ready'});
        if (!docsByHash.has(body.p_hash)) {
          const n = docsByHash.size + 1;
          docsByHash.set(body.p_hash, {id: '00000000-0000-4000-8000-00000000000' + n, org_id: ORG, file_name: body.p_name, extension: 'txt', mime_type: 'text/plain', size_bytes: body.p_size, sha256: body.p_hash, storage_path: ORG + '/00000000-0000-4000-8000-00000000000' + n + '/source.txt', status: 'Uploaded'});
        }
        return json(docsByHash.get(body.p_hash));
      }
      if (name === 'kb_enqueue') return json({job_id: JOB, done: !!settings.enqueueDone});
      return json(null);
    }
    if (u.pathname.startsWith('/storage/v1/object/')) { uploads.push({url, body: options.body}); return json({}); }
    if (u.hostname === 'kb-demo.netlify.app') { dispatchCalls++; return json({}, 202); }
    throw Error('Unexpected test network request: ' + u.hostname + u.pathname);
  };
});
afterEach(() => { global.fetch = originalFetch; process.env = env; });

const siteFetcher = stubSite({
  '/': {body: page('Acme Home', longText.repeat(6), ['/about'])},
  '/about': {body: page('About Acme', longText.repeat(6))},
});
const runImport = (body, adapters = {}) => createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */,websiteFetch: siteFetcher, websiteLookup: lookupPublic, ...adapters})(event(body));

test('websiteImport requires consent and owner/editor role before any fetch', async () => {
  let fetched = false;
  const counting = async (...args) => { fetched = true; return siteFetcher(...args); };
  assert.equal((await runImport({action: 'websiteImport', orgId: ORG, url: 'https://example.com', consent: false}, {websiteFetch: counting})).statusCode, 400);
  assert.equal(fetched, false);
  settings.role = 'viewer';
  assert.equal((await runImport({action: 'websiteImport', orgId: ORG, url: 'https://example.com', consent: true}, {websiteFetch: counting})).statusCode, 403);
  assert.equal(fetched, false);
  settings.role = 'editor';
  assert.equal((await runImport({action: 'websiteImport', orgId: ORG, url: 'ftp://example.com', consent: true})).statusCode, 400);
});

test('websiteImport registers each page as a TXT source, uploads bytes, and enqueues the normal pipeline', async () => {
  const r = await runImport({action: 'websiteImport', orgId: ORG, url: 'https://example.com', consent: true});
  assert.equal(r.statusCode, 202, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.imported.length, 2);
  assert.deepEqual(body.skipped, []);
  for (const item of body.imported) {
    assert.equal(item.alreadyImported, false);
    assert.equal(item.ready, false);
    assert.equal(item.dispatchPending, false);
    assert.match(item.fileName, /\.txt$/);
  }
  const registers = calls.filter(c => c.url.endsWith('/rpc/kb_register'));
  assert.equal(registers.length, 2);
  for (let i = 0; i < registers.length; i++) {
    const sent = JSON.parse(registers[i].options.body);
    assert.equal(sent.p_extension, 'txt');
    assert.equal(sent.p_mime, 'text/plain');
    assert.equal(sent.p_user, USER);
    assert.ok(sent.p_size > 100);
    // The registered hash is the hash of the exact bytes stored for the worker.
    assert.equal(sent.p_hash, createHash('sha256').update(uploads[i].body).digest('hex'));
    assert.match(uploads[i].body.toString('utf8'), /^Source: https:\/\/example\.com\//);
    assert.match(uploads[i].body.toString('utf8'), /reliable proposal software/);
  }
  assert.equal(uploads.length, 2);
  assert.equal(calls.filter(c => c.url.endsWith('/rpc/kb_enqueue')).length, 2);
  assert.equal(dispatchCalls, 2);
});

test('websiteImport re-import is idempotent: no duplicate, no re-upload, reports already imported', async () => {
  settings.reimport = true; settings.enqueueDone = true;
  const r = await runImport({action: 'websiteImport', orgId: ORG, url: 'https://example.com', consent: true});
  assert.equal(r.statusCode, 202, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.imported.length, 2);
  assert.ok(body.imported.every(i => i.alreadyImported && i.ready));
  assert.equal(uploads.length, 0); // bytes already stored under the same content hash
  assert.equal(calls.filter(c => c.url.endsWith('/rpc/kb_register')).length, 2);
});

test('websiteImport surfaces an unreachable site instead of an empty source', async () => {
  const r = await runImport({action: 'websiteImport', orgId: ORG, url: 'https://example.com', consent: true}, {websiteFetch: async () => { throw Error('down'); }});
  assert.equal(r.statusCode, 422);
  assert.equal(calls.filter(c => c.url.includes('/rpc/')).length, 0);
});

test('organizations list carries the stored website for one-click import', async () => {
  global.fetch = async (url, options = {}) => {
    calls.push({url, options});
    const u = new URL(url);
    if (u.pathname === '/auth/v1/user') return json({id: USER, email: 'fixture@example.invalid', email_confirmed_at: '2026-01-01'});
    if (u.pathname === '/rest/v1/kb_memberships') return json([{org_id: ORG, role: 'owner', kb_organizations: {id: ORG, name: 'Acme', website: 'https://example.com'}}]);
    throw Error('Unexpected: ' + url);
  };
  const r = await createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(event({action: 'organizations'}));
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(JSON.parse(r.body).organizations[0].kb_organizations.website, 'https://example.com');
  assert.ok(calls.some(c => c.url.includes('website')));
});
