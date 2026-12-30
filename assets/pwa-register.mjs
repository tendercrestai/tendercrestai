// Register the minimal offline service worker (public pages only).
// Injected by the build on public pages; never on auth, workspace,
// knowledge, compliance, share or upload pages. The worker itself only
// caches the static offline page and never intercepts private paths
// (see sw.js), so registering it cannot cache account or document data.
// Registration failure (old browser, blocked worker) is silent: the site
// works exactly as before, just without the offline fallback.
try {
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    }, { once: true });
  }
} catch { /* offline support is progressive enhancement only */ }
