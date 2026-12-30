// The shared site header is rendered statically at build time
// (scripts/lib/site-chrome.mjs), so it says "Log in" on every public page
// even while signed in — the account hub on auth.html knows the session,
// the header never did. That is why the pricing and shredder pages showed
// "Log in" for a signed-in account.
//
// Swap the header links to the signed-in state when a Supabase session
// token is stored locally. No network call: the Supabase JS client keeps
// the session in localStorage under sb-<project-ref>-auth-token, so reading
// it here is synchronous and runs before first paint in practice (module
// scripts are deferred, the header is already parsed). A parseable token
// with an access_token means signed in — sign-out removes the token, and
// an expired token still resolves to the account page, where auth.html
// refreshes the session or shows sign-in. Any failure leaves the header
// exactly as built ("Log in").
//
// Nov 25 full-site review, logged-in #11: a signed-in account must never
// be offered a trial for a plan it may already hold. When signed in, the
// header trial link becomes "Open workspace" pointing at /workspace.html
// instead — the hub trial section and the pricing page still serve a
// signed-in account with no plan, so nothing is hidden, only retargeted.
// Logged-in #10: the shredder reads the same stored session through
// hasStoredSession() to acknowledge a signed-in user.
//
// E2E audit Dec 9, logged-in grants #12: the swap used to run exactly
// once, at module load, and only in the signed-in direction. A page
// loaded while signed out kept saying "Log in" after a sign-in in
// another tab, and a page loaded while signed in kept saying "My
// account" after a sign-out elsewhere, so the same site showed three
// different auth states at once. The sync is now deterministic in both
// directions and re-runs whenever the stored session can have changed:
// a storage event (another tab signed in or out), a tab refocus, and
// pageshow (back/forward navigation). Every run sets both links from
// the stored session, so the header can never disagree with the
// session that is actually stored.
export function hasStoredSession(storage = globalThis.localStorage) {
  try {
    if (!storage) return false;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !key.startsWith("sb-") || !key.endsWith("-auth-token")) continue;
      let session = null;
      try { session = JSON.parse(storage.getItem(key)); } catch { continue; }
      if (session && typeof session.access_token === "string" && session.access_token) return true;
    }
  } catch {}
  return false;
}
// Remove every stored Supabase session from a storage area: the session
// token itself plus the companion keys the client keeps beside it (the
// split user record and the PKCE code verifier). Sign-out through the
// client normally removes these, but a token restored by another tab's
// in-flight refresh after the sign-out needs an explicit sweep, and a
// second stored project must never survive a logout. Unrelated keys are
// left alone. Returns how many keys were removed.
export function clearStoredSessions(storage = globalThis.localStorage) {
  try {
    if (!storage) return 0;
    const doomed = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && key.startsWith("sb-") && key.includes("-auth-token")) doomed.push(key);
    }
    for (const key of doomed) {
      try { storage.removeItem(key); } catch {}
    }
    return doomed.length;
  } catch {}
  return 0;
}
export function syncSiteHeaderSession(doc = document, storage = globalThis.localStorage) {
  try {
    const link = doc.querySelector(".site-login-link");
    if (!link || !storage) return false;
    if (hasStoredSession(storage)) {
      link.textContent = "My account";
      link.href = "/auth.html";
      const trial = doc.querySelector(".site-trial-link");
      if (trial) {
        trial.textContent = "Open workspace";
        trial.href = "/workspace.html";
        // The built link carries a trial-routing aria-label; it must not
        // keep describing a trial once the link opens the workspace.
        if (typeof trial.removeAttribute === "function") trial.removeAttribute("aria-label");
      }
    } else {
      link.textContent = "Log in";
      link.href = "/auth.html";
      const trial = doc.querySelector(".site-trial-link");
      if (trial) {
        trial.textContent = "Start trial";
        trial.href = "/pricing";
        if (typeof trial.setAttribute === "function") trial.setAttribute("aria-label", "Start a 14-day free trial: choose a plan on the pricing page first, card required at checkout");
      }
    }
    try { const mq = globalThis.matchMedia?.("(max-width:1024px)"); mq?.addEventListener?.("change", (e) => { if (!e.matches) setOpen(false); }); } catch {}
    return true;
  } catch {}
  return false;
}
// Mobile nav disclosure (mobile audit Dec 9, 2026, public #1): the header
// nav is a Menu button on phones (see scripts/lib/site-chrome.mjs and
// assets/site-chrome.css). One binding, guarded so a second evaluation
// cannot double-bind; Escape closes, and tapping a link closes too, so
// the panel never lingers over the next page's content.
export function bindSiteNavToggle(doc = document) {
  try {
    const button = doc.querySelector(".site-nav-toggle");
    if (!button || button.dataset.tcNavBound) return false;
    button.dataset.tcNavBound = "1";
    const header = button.closest("header");
    const nav = doc.querySelector("#site-nav-panel");
    const setOpen = (open) => {
      if (!header) return;
      header.classList.toggle("nav-open", open);
      button.setAttribute("aria-expanded", open ? "true" : "false");
    };
    button.addEventListener("click", () => {
      setOpen(!header || !header.classList.contains("nav-open"));
    });
    if (nav) nav.addEventListener("click", (event) => {
      if (event.target && event.target.closest("a")) setOpen(false);
    });
    if (typeof doc.addEventListener === "function") {
      doc.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && header && header.classList.contains("nav-open")) { setOpen(false); if (typeof button.focus === "function") button.focus(); }
      });
    }
    try { const mq = globalThis.matchMedia?.("(max-width:1024px)"); mq?.addEventListener?.("change", (e) => { if (!e.matches) setOpen(false); }); } catch {}
    return true;
  } catch {}
  return false;
}
// Kept name: the original one-direction swap. It now sets both states
// (see syncSiteHeaderSession), so it returns true whenever a header link
// was found and set, in either direction.
export const syncSiteHeaderSessionLink = syncSiteHeaderSession;
try {
  syncSiteHeaderSession();
  bindSiteNavToggle();
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("storage", (event) => {
      if (!event.key || (event.key.startsWith("sb-") && event.key.includes("-auth-token"))) syncSiteHeaderSession();
    });
    globalThis.addEventListener("pageshow", () => { syncSiteHeaderSession(); });
    // Mobile audit Dec 9, 2026, public #6 (MAJOR): the homepage header
    // showed "Log in" while /shredder and /auth.html showed the same
    // browser profile signed in. All three read the same stored token,
    // but only the header trusted a single scan at module-evaluation
    // time: a token the Supabase client writes after parse (for example
    // after an email-link sign-in settles, or after a slow storage write)
    // never reached the header, because a storage event only fires in
    // OTHER tabs and neither pageshow nor visibilitychange fires on a
    // plain first load. The header now re-syncs on every event that can
    // follow a session change in this tab — DOMContentLoaded, window
    // focus, and one delayed re-check after load — and the homepage's own
    // live auth check re-syncs it too (see index.html
    // checkAuthentication), so the header converges on the real session
    // instead of the first scan.
    globalThis.addEventListener("focus", () => { syncSiteHeaderSession(); });
    if (typeof globalThis.setTimeout === "function") {
      globalThis.setTimeout(() => { syncSiteHeaderSession(); }, 1000);
    }
    if (typeof globalThis.document !== "undefined" && globalThis.document && typeof globalThis.document.addEventListener === "function") {
      globalThis.document.addEventListener("DOMContentLoaded", () => { syncSiteHeaderSession(); });
      globalThis.document.addEventListener("visibilitychange", () => {
        if (!globalThis.document.hidden) syncSiteHeaderSession();
      });
    }
  }
} catch {}
