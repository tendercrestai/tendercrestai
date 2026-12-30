// Minimal offline support for public pages only (Dec 29, 2026).
//
// Deliberately conservative: the ONLY thing ever cached is the static
// offline page. Public navigations are network-first and fall back to
// that page when the network fails; nothing is runtime-cached, so there
// is no stale pricing, no stale JS/CSS after a deploy, and no chance of
// an authenticated response landing in Cache Storage. Auth, workspace,
// knowledge, compliance, share, upload and API/function traffic is never
// intercepted at all: the fetch handler returns without respondWith, so
// those requests behave exactly as they did before this worker existed.
const CACHE = 'tendercrest-offline-v1';
const OFFLINE_URL = '/offline.html';
// Path prefixes that must never be intercepted or served the offline
// fallback. A signed-in or document-bearing surface failing offline must
// fail as itself, not as a marketing page.
const PRIVATE_PAGE = /^\/(auth|workspace|knowledge|compliance|share|rfp-upload|account|signin|sign-in|signup)(\.html)?\/?$/;
const PRIVATE_PREFIXES = ['/.netlify/', '/api/', '/oauth', '/mcp'];
function isPrivatePath(pathname) {
  // Exact page names only: the public /knowledge-base.html marketing page
  // still gets the offline fallback, the gated /knowledge.html does not.
  return PRIVATE_PAGE.test(pathname)
    || PRIVATE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: 'reload' })))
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
  if (request.mode !== 'navigate') return;
  event.respondWith(
    fetch(request).catch(async () => {
      const cached = await caches.match(OFFLINE_URL);
      return cached || new Response('You are offline.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    })
  );
});
