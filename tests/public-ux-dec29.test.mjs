// Public/UX remaining slice (Dec 29, 2026): grouped mobile nav, hero CTA
// reduction, product-overview captions/loading, privacy panel overlap,
// Start-trial routing clarity, minimal offline/PWA, mobile overflow/tap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const read = (p) => readFile(new URL('../' + p, import.meta.url), 'utf8');

test('nav: same ten destinations, grouped for the mobile panel', async () => {
  const { siteHeader } = await import('../scripts/lib/site-chrome.mjs');
  for (const page of ['index.html', 'pricing.html']) {
    const header = siteHeader(page);
    const nav = header.match(/<nav[^>]*id="site-nav-panel"[^>]*>([\s\S]*?)<\/nav>/)[1];
    const hrefs = [...nav.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(hrefs, [
      '/tools/shredder', '/tools/bid-check', '/opportunities', '/grants',
      '/demo.html', '/compare', '/pricing',
      '/guides', '/teardowns', '/affiliates',
      '/auth.html', '/pricing',
    ], page);
    const groups = [...nav.matchAll(/class="site-nav-group"[^>]*>([^<]+)</g)].map((m) => m[1]);
    assert.deepEqual(groups, ['Free tools &amp; feeds'.replace('&amp;', '&'), 'Product', 'Resources'], page);
  }
  const css = await read('assets/site-chrome.css');
  assert.match(css, /\.site-nav-group\{display:none\}/, 'group labels hidden on desktop');
  assert.match(css, /@media \(max-width:1024px\)\{[\s\S]*\.site-nav-group\{display:block/, 'group labels shown in mobile panel');
  assert.match(css, /nav-open \.site-nav\{max-height:calc\(100dvh/, 'open panel cannot exceed the viewport');
  assert.match(css, /overscroll-behavior:contain/, 'panel scroll does not chain to the page');
});

test('start trial routing is explicit and swaps cleanly when signed in', async () => {
  const { siteHeader } = await import('../scripts/lib/site-chrome.mjs');
  const header = siteHeader('pricing.html');
  assert.match(header, /class="site-trial-link" aria-label="Start a 14-day free trial: choose a plan on the pricing page first, card required at checkout">Start trial</);
  const { syncSiteHeaderSession } = await import('../assets/site-session.mjs');
  const attrs = new Map([['aria-label', 'trial label']]);
  const trial = {
    textContent: 'Start trial', href: '/pricing',
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
  };
  const link = { textContent: 'Log in', href: '/auth.html' };
  const doc = { querySelector: (s) => (s === '.site-login-link' ? link : trial) };
  const signedIn = { length: 1, key: () => 'sb-x-auth-token', getItem: () => JSON.stringify({ access_token: 't' }) };
  const signedOut = { length: 0, key: () => null, getItem: () => null };
  syncSiteHeaderSession(doc, signedIn);
  assert.equal(trial.textContent, 'Open workspace');
  assert.equal(attrs.has('aria-label'), false, 'trial aria-label removed for workspace link');
  syncSiteHeaderSession(doc, signedOut);
  assert.equal(trial.textContent, 'Start trial');
  assert.match(attrs.get('aria-label'), /choose a plan on the pricing page first/);
});

test('hero: two buttons, secondary destinations kept as 44px links', async () => {
  const html = await read('index.html');
  const hero = html.match(/<div class="hero-actions">([\s\S]*?)<\/div>/)[1];
  const buttons = [...hero.matchAll(/<a class="btn[^"]*" href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(buttons, ['/demo.html#interactive-demo', '/tools/shredder']);
  const secondary = html.match(/<p class="hero-secondary-links">([\s\S]*?)<\/p>/)[1];
  for (const href of ['#product-film', '#pricing', '/workspace.html'])
    assert.ok(secondary.includes(`href="${href}"`), href);
  assert.match(html, /\.hero-secondary-links a \{[^}]*min-height: 44px/);
  assert.doesNotMatch(html, /\.hero-actions \.btn:last-child/, 'no full-span orphan button rule');
});

test('product overview: captions clear of controls, loading spinner, short cues', async () => {
  const css = await read('assets/product-film.css');
  assert.match(css, /\.film-player--video \.film-play\{top:1rem;bottom:auto\}/, 'play button top-anchored clear of captions and controls');
  assert.match(css, /video::cue\{font-size:clamp\(/, 'caption size is bounded');
  assert.match(css, /\[data-loading="true"\]::after\{[^}]*animation:film-spin/, 'corner spinner while loading');
  assert.match(css, /prefers-reduced-motion:reduce\)\{\.film-player\[data-loading="true"\]::after\{animation:none\}/);
  const js = await read('assets/product-film.mjs');
  assert.match(js, /setLoading\(true\)/);
  assert.match(js, /Loading video…/);
  assert.match(js, /addEventListener\('waiting'/, 'stalls show the spinner too');
  assert.match(js, /aria-busy/);
  const page = await read('product-overview.html');
  assert.match(page, /class="film-player film-player--video"/);
  assert.match(page, /rel="preload" as="image" href="\/assets\/product-film\/poster\.webp"/, 'poster preloads, no blank frame');
  const vtt = await read('assets/product-film/overview.vtt');
  const cues = [...vtt.matchAll(/(\d\d:\d\d\.\d\d\d) --> (\d\d:\d\d\.\d\d\d) line:82%\n([^\n]+)/g)];
  assert.equal(cues.length, 11, 'eleven short cues instead of five long ones');
  assert.equal(cues[0][1], '00:00.000');
  assert.equal(cues.at(-1)[2], '00:30.000');
  for (let i = 1; i < cues.length; i++) assert.equal(cues[i][1], cues[i - 1][2], 'cues are contiguous');
  for (const cue of cues) assert.ok(cue[3].length <= 115, `cue fits a phone frame: ${cue[3]}`);
  assert.match(vtt, /Readiness is not an award guarantee/);
});

test('privacy panel: safe-area, dvh cap, 44px actions, no stacked fixed bars', async () => {
  const js = await read('assets/consent-banner.mjs');
  assert.match(js, /max-height:40dvh/);
  assert.match(js, /env\(safe-area-inset-bottom\)/);
  assert.match(js, /box-sizing:border-box/);
  assert.equal((js.match(/min-height:44px/g) || []).length >= 3, true, 'row, all-actions and details-link targets');
  assert.match(js, /classList\.toggle\('tc-consent-open'/);
  assert.match(js, /min-width:min\(220px,100%\)/, 'row text cannot overflow a narrow phone');
  assert.match(js, /overscroll-behavior:contain/);
  const html = await read('index.html');
  assert.match(html, /body\.tc-consent-open \.mobile-sticky-cta \{ display: none; \}/,
    'sticky demo bar hides while the privacy panel is open');
  const chrome = await read('assets/site-chrome.css');
  assert.match(chrome, /#privacy-choices button[^{]*\{min-height:44px\}/, 'footer privacy buttons are 44px');
});

test('mobile overflow and tap guards in public CSS', async () => {
  const css = await read('assets/public-pages.css');
  assert.match(css, /img,video,iframe\{max-width:100%\}/);
  assert.match(css, /pre\{overflow-x:auto;max-width:100%\}/);
  assert.match(css, /\.button\{display:inline-flex;[^}]*min-height:44px\}/);
  assert.match(css, /input,select,textarea\{max-width:100%;font-size:1rem\}/, 'no iOS focus zoom, no sideways inputs');
  const chrome = await read('assets/site-chrome.css');
  assert.match(chrome, /\.site-nav a\{min-height:44px/);
  assert.match(chrome, /\.site-footer-col a\{display:flex;min-height:44px/, 'footer links are full tap targets on phones');
  assert.match(chrome, /env\(safe-area-inset-bottom\)/, 'footer clears the home indicator');
});

test('manifest and icons are installable-shaped', async () => {
  const manifest = JSON.parse(await read('manifest.webmanifest'));
  assert.equal(manifest.name, 'TenderCrest AI');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.theme_color && manifest.background_color);
  const sizes = manifest.icons.map((i) => i.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
  for (const size of [192, 512]) {
    await import('../scripts/build-site.mjs');
    const png = await readFile(new URL(`../dist/assets/icons/icon-${size}.png`, import.meta.url));
    assert.deepEqual([...png.subarray(1, 4)], [...Buffer.from('PNG')], 'real PNG bytes');
    assert.equal(png.readUInt32BE(16), size, 'icon width');
    assert.equal(png.readUInt32BE(20), size, 'icon height');
  }
});

test('offline page is self-contained and honest', async () => {
  const html = await read('offline.html');
  assert.match(html, /You are offline/);
  assert.match(html, /location\.reload\(\)/, 'retry button');
  assert.doesNotMatch(html, /<script[^>]+src=/, 'no external scripts to fail offline');
  assert.doesNotMatch(html, /google-ads|analytics|rewardful|site-session/, 'no tracking on the offline page');
  assert.match(html, /min-height:44px/);
});

// Drive sw.js with stubs: only public navigations may be intercepted,
// only the offline page may be cached.
async function loadWorker(fetchImpl) {
  const handlers = {};
  const cached = new Map();
  const cache = {
    add: async (req) => { cached.set(new URL(req.url, 'https://www.tendercrestai.com').pathname, 'offline-html'); },
    addAll: async (reqs) => { for (const req of reqs) await cache.add(req); },
    put: async (url, response) => { cached.set(url, await response.text()); },
  };
  const sandbox = {
    URL, Response, Promise, Error,
    // Browsers resolve a relative Request against the worker scope.
    Request: class { constructor(url, opts = {}) { this.url = new URL(url, 'https://www.tendercrestai.com').href; this.cache = opts.cache; } },
    fetch: fetchImpl,
    caches: {
      open: async () => cache,
      keys: async () => ['tendercrest-offline-v2', 'old-cache'],
      delete: async (k) => { sandbox.deleted.push(k); return true; },
      match: async (url) => cached.get(url) ? new Response(cached.get(url)) : undefined,
    },
    deleted: [],
  };
  sandbox.self = {
    location: { origin: 'https://www.tendercrestai.com' },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(await read('sw.js'), sandbox);
  return { handlers, cached, sandbox };
}
function fetchEvent(handlers, request) {
  let responded = null;
  handlers.fetch({ request, respondWith: (p) => { responded = p; } });
  return responded;
}
const nav = (path, extra = {}) => ({
  method: 'GET', mode: 'navigate',
  url: 'https://www.tendercrestai.com' + path, ...extra,
});

test('service worker: private, non-navigation and cross-origin traffic untouched', async () => {
  const { handlers } = await loadWorker(async () => new Response('net'));
  for (const path of ['/auth.html', '/workspace.html', '/knowledge.html', '/compliance.html',
    '/share.html', '/rfp-upload.html', '/.netlify/functions/proposals', '/api/x', '/oauth/token']) {
    assert.equal(fetchEvent(handlers, nav(path)), null, `${path} not intercepted`);
  }
  assert.equal(fetchEvent(handlers, nav('/pricing', { method: 'POST' })), null, 'POST untouched');
  assert.equal(fetchEvent(handlers, nav('/assets/workspace.mjs', { mode: 'no-cors' })), null, 'non-shell assets untouched');
  assert.ok(fetchEvent(handlers, nav('/assets/site-chrome.css', { mode: 'no-cors' })), 'public shell CSS may be cached');
  assert.ok(fetchEvent(handlers, nav('/pricing?token=secret')), 'query navigation still gets offline fallback, never shell cache');
  assert.equal(fetchEvent(handlers, { method: 'GET', mode: 'navigate', url: 'https://example.com/' }), null, 'cross-origin untouched');
});

test('service worker: public navigation is network-first with offline fallback', async () => {
  const online = await loadWorker(async () => new Response('live pricing'));
  const live = await fetchEvent(online.handlers, nav('/pricing'));
  assert.equal(await live.text(), 'live pricing', 'network response wins, nothing stale served');
  // Public marketing page that merely shares a prefix with a gated page.
  assert.ok(fetchEvent(online.handlers, nav('/knowledge-base.html')), 'knowledge-base stays public');

  const offline = await loadWorker(async () => { throw new Error('down'); });
  let installDone;
  offline.handlers.install({ waitUntil: (p) => { installDone = p; } });
  await installDone;
  assert.deepEqual([...offline.cached.keys()].sort(), ['/assets/product-film.css','/assets/public-pages.css','/assets/site-chrome.css','/offline.html'], 'only offline page and public shell CSS precached');
  const fallback = await fetchEvent(offline.handlers, nav('/demo.html'));
  assert.equal(await fallback.text(), 'offline-html');
  let activateDone;
  offline.handlers.activate({ waitUntil: (p) => { activateDone = p; } });
  await activateDone;
  assert.deepEqual(offline.sandbox.deleted, ['old-cache'], 'old caches are dropped on activate');
});

test('build ships PWA on public pages only, offline page undecorated', async () => {
  await import('../scripts/build-site.mjs');
  for (const file of ['offline.html', 'manifest.webmanifest', 'sw.js',
    'assets/pwa-register.mjs', 'assets/icons/icon-192.png', 'assets/icons/icon-512.png']) {
    await readFile(new URL('../dist/' + file, import.meta.url));
  }
  for (const page of ['index.html', 'pricing.html', 'demo.html', 'product-overview.html']) {
    const html = await read('dist/' + page);
    assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/, page);
    assert.match(html, /\/assets\/pwa-register\.mjs/, page);
  }
  for (const page of ['auth.html', 'workspace.html', 'knowledge.html', 'compliance.html', 'share.html', 'rfp-upload.html']) {
    const html = await read('dist/' + page);
    assert.doesNotMatch(html, /manifest\.webmanifest|pwa-register/, `${page} gets no PWA registration`);
  }
  const offline = await read('dist/offline.html');
  assert.doesNotMatch(offline, /google-ads|analytics\.mjs|rewardful|site-session|pwa-register/,
    'offline page ships exactly as written');
  const toml = await read('netlify.toml');
  assert.match(toml, /for = "\/sw\.js"[\s\S]*?Cache-Control = "no-cache"/);
  assert.match(toml, /for = "\/manifest\.webmanifest"[\s\S]*?application\/manifest\+json/);
  const register = await read('assets/pwa-register.mjs');
  assert.match(register, /serviceWorker\.register\('\/sw\.js'/);
  assert.match(register, /isSecureContext/);
});
