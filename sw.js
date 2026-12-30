// Minimal offline support for public pages only (Dec 29, 2026).
//
// Deliberately conservative: only the static offline page, an exact
// allowlist of public shell pages (no query strings) and their public
// CSS are ever cached, network-first, so offline reads are read-only
// copies of public pages and no authenticated response can land in
// Cache Storage. Auth, workspace,
// knowledge, compliance, share, upload and API/function traffic is never
// intercepted at all: the fetch handler returns without respondWith, so
// those requests behave exactly as they did before this worker existed.
const CACHE = 'tendercrest-offline-v2';
const OFFLINE_URL = '/offline.html';
// Path prefixes that must never be intercepted or served the offline
// fallback. A signed-in or document-bearing surface failing offline must
// fail as itself, not as a marketing page.
const PRIVATE_PAGE = /^\/(auth|workspace|knowledge|compliance|share|rfp-upload|account|signin|sign-in|signup|ocr)(\.html)?(\/|$)/;
const PRIVATE_PREFIXES = ['/.netlify/', '/api/', '/oauth', '/mcp', '/.well-known/oauth'];
// Read-only offline shell (Dec 29, 2026): only these exact public pages
// (no query string, so no token-bearing URL can enter the cache) and
// their public stylesheets may be cached, network-first. Everything
// else keeps the previous behaviour: public navigations fall back to
// the offline page, private/API traffic is never intercepted.
const SHELL_PAGES = new Set(['/', '/index.html', '/pricing', '/pricing.html', '/opportunities', '/opportunities.html', '/demo.html', '/product-overview.html', '/offline.html']);
const SHELL_ASSETS = new Set(['/assets/site-chrome.css', '/assets/public-pages.css', '/assets/product-film.css']);
function isPrivatePath(pathname) {
  // Exact page names only: the public /knowledge-base.html marketing page
  // still gets the offline fallback, the gated /knowledge.html does not.
  return PRIVATE_PAGE.test(pathname)
    || PRIVATE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL, ...SHELL_ASSETS].map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  let url;
  try { url = new URL(request.url); } catch { return; }
  if (url.origin !== self.location.origin) return;
  if (isPrivatePath(url.pathname)) return;
  // Only top-level page navigations get the offline fallback. Assets,
  // feeds and fetches keep their normal network behaviour (and their
  // normal failure modes) instead of receiving an HTML page they cannot
  // parse.
  const shellPage = request.mode === 'navigate' && !url.search && SHELL_PAGES.has(url.pathname);
  const shellAsset = SHELL_ASSETS.has(url.pathname) && !url.search;
  if (!shellPage && !shellAsset && request.mode !== 'navigate') return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if ((shellPage || shellAsset) && response.ok) {
        const cache = await caches.open(CACHE);
        await cache.put(url.pathname, response.clone());
      }
      return response;
    } catch {
      if (shellPage || shellAsset) {
        const cached = await caches.match(url.pathname);
        if (cached) return cached;
      }
      if (request.mode !== 'navigate') throw new Error('offline');
      const cached = await caches.match(OFFLINE_URL);
      return cached || new Response('You are offline.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  })());
});
