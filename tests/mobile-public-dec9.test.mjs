// Regression tests for the Dec 9, 2026 public mobile audit
// (branch fix/mobile-public-dec9). Phone viewport 540x1170. Findings are
// numbered as in hidden_files/mobile-audit-public-20261209.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');

// --- Minimal cascade resolver (same approach as mobile-overflow-dec4) -----
function parseCssRules(cssText) {
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  let i = 0;
  const len = text.length;
  function parseBlock(maxWidth, end) {
    while (i < end) {
      const open = text.indexOf('{', i);
      if (open === -1 || open >= end) break;
      const prelude = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < end && depth > 0) {
        if (text[j] === '{') depth += 1;
        else if (text[j] === '}') depth -= 1;
        j += 1;
      }
      const body = text.slice(open + 1, j - 1);
      if (prelude.startsWith('@media')) {
        const m = prelude.match(/max-width\s*:\s*(\d+)px/);
        const nested = m ? Number(m[1]) : null;
        i = open + 1;
        parseBlock(nested, j - 1);
        i = j;
      } else if (prelude) {
        const decls = new Map();
        for (const part of body.split(';')) {
          const colon = part.indexOf(':');
          if (colon === -1) continue;
          decls.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
        }
        rules.push({ selector: prelude.replace(/\s+/g, ' '), maxWidth, decls });
        i = j;
      } else {
        i = j;
      }
    }
  }
  parseBlock(null, len);
  return rules;
}
function styleBlock(html) {
  const m = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(m, 'homepage has a <style> block');
  return m[1];
}
function effectiveValue(rules, selector, property, widthPx) {
  let value;
  for (const rule of rules) {
    if (rule.selector !== selector) continue;
    if (rule.maxWidth !== null && widthPx > rule.maxWidth) continue;
    if (rule.decls.has(property)) value = rule.decls.get(property);
  }
  return value;
}
function mediaBlock(css, width) {
  // Brace-counting extraction: works on pretty and minified stylesheets.
  const start = css.search(new RegExp(`@media\\s*\\(max-width:\\s*${width}px\\)\\s*\\{`));
  if (start === -1) return '';
  const open = css.indexOf('{', start);
  let depth = 1;
  let j = open + 1;
  while (j < css.length && depth > 0) {
    if (css[j] === '{') depth += 1;
    else if (css[j] === '}') depth -= 1;
    j += 1;
  }
  return css.slice(open + 1, j - 1);
}

// --- Finding 1: header nav is a disclosure, not a scrolling strip --------
test('F1: both headers carry a Menu toggle wired to the nav panel', async () => {
  const { siteHeader } = await import('../scripts/lib/site-chrome.mjs');
  for (const page of ['index.html', 'pricing.html']) {
    const header = siteHeader(page);
    assert.match(header, /class="site-nav-toggle"/, `${page} has a nav toggle`);
    assert.match(header, /aria-expanded="false"/, `${page} toggle starts closed`);
    assert.match(header, /aria-controls="site-nav-panel"/, `${page} toggle controls the nav`);
    assert.match(header, /<nav[^>]*id="site-nav-panel"/, `${page} nav has the panel id`);
    assert.match(header, /site-session\.mjs/, `${page} still loads the header session module (toggle wiring + auth sync live there)`);
  }
});

test('F1: at phone widths the nav is hidden until opened, and never scrolls sideways', async () => {
  const css = await read('assets/site-chrome.css');
  const rules = parseCssRules(css);
  // Closed: out of the flow entirely — there is no strip to scroll.
  assert.equal(effectiveValue(rules, '.site-header .site-nav,header .site-nav', 'display', 540), 'none');
  // Open: a full-width vertical panel.
  assert.equal(effectiveValue(rules, '.site-header.nav-open .site-nav,header.nav-open .site-nav', 'display', 540), 'flex');
  assert.equal(effectiveValue(rules, '.site-header.nav-open .site-nav,header.nav-open .site-nav', 'flex-direction', 540), 'column');
  // Desktop: the toggle is hidden and the nav is a normal inline row.
  assert.equal(effectiveValue(rules, '.site-nav-toggle', 'display', 1280), 'none');
  assert.equal(effectiveValue(rules, '.site-header .site-nav,header .site-nav', 'display', 1280), undefined);
  // The old scrolling strip is gone: no overflow-x:auto on .site-nav at 540.
  const mobile = mediaBlock(css, 720);
  assert.doesNotMatch(mobile, /\.site-nav\{[^}]*overflow-x:\s*auto/, 'phone nav has no horizontal scroll');
});

test('F1: the Menu toggle opens, closes, and closes on Escape / link tap', async () => {
  const { bindSiteNavToggle } = await import('../assets/site-session.mjs');
  const listeners = {};
  const headerClasses = new Set();
  const button = {
    dataset: {},
    aria: {},
    setAttribute: (k, v) => { button.aria[k] = v; },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    closest: () => ({ classList: { toggle: (c, force) => { force ? headerClasses.add(c) : headerClasses.delete(c); }, contains: (c) => headerClasses.has(c) } }),
  };
  const nav = { addEventListener: (type, fn) => { listeners['nav:' + type] = fn; } };
  const doc = {
    querySelector: (sel) => (sel === '.site-nav-toggle' ? button : sel === '#site-nav-panel' ? nav : null),
    addEventListener: (type, fn) => { listeners['doc:' + type] = fn; },
  };
  assert.equal(bindSiteNavToggle(doc), true);
  assert.equal(bindSiteNavToggle(doc), false, 'second bind is a no-op (no double toggle)');
  listeners.click();
  assert.ok(headerClasses.has('nav-open'), 'tap opens the panel');
  assert.equal(button.aria['aria-expanded'], 'true');
  listeners.click();
  assert.ok(!headerClasses.has('nav-open'), 'tap again closes the panel');
  listeners.click();
  listeners['doc:keydown']({ key: 'Escape' });
  assert.ok(!headerClasses.has('nav-open'), 'Escape closes the panel');
  listeners.click();
  listeners['nav:click']({ target: { closest: () => ({}) } });
  assert.ok(!headerClasses.has('nav-open'), 'tapping a nav link closes the panel');
});

// --- Finding 5: logo stays on one line ------------------------------------
test('F5: the brand never shrinks or wraps on either header', async () => {
  const css = await read('assets/site-chrome.css');
  assert.match(css, /\.site-header \.brand\{[^}]*white-space:\s*nowrap[^}]*flex:\s*0 0 auto/, 'inner-page brand is nowrap and inflexible');
  assert.match(css, /header \.brand\{white-space:\s*nowrap;flex-shrink:\s*0\}/, 'homepage brand is nowrap and does not shrink');
});

// --- Finding 2: hero CTA buttons fit and wrap ------------------------------
test('F2: hero buttons shrink and wrap instead of running off the viewport', async () => {
  const html = await read('index.html');
  const rules = parseCssRules(styleBlock(html));
  // The grid tracks must be allowed to shrink (minmax(0,1fr)); plain 1fr
  // tracks with min-width:auto blow out past the viewport on long labels.
  assert.equal(effectiveValue(rules, '.hero-actions', 'grid-template-columns', 540), 'minmax(0,1fr) minmax(0,1fr)');
  assert.equal(effectiveValue(rules, '.hero-actions .btn', 'min-width', 540), '0');
  assert.equal(effectiveValue(rules, '.hero-actions .btn', 'white-space', 540), 'normal');
  // Below 480px a single column keeps long labels to two lines at most.
  assert.equal(effectiveValue(rules, '.hero-actions', 'grid-template-columns', 400), 'minmax(0,1fr)');
  // Desktop keeps the wrapping flex row.
  assert.equal(effectiveValue(rules, '.hero-actions', 'display', 1280), 'flex');
});

// --- Finding 3: sticky bottom bar never covers content ----------------------
test('F3: the demo bar starts hidden, is dismissible, and shows only after the hero', async () => {
  const html = await read('index.html');
  assert.match(html, /<div class="mobile-sticky-cta cta-hidden"/, 'bar starts hidden so it cannot cover the hero on first paint');
  assert.match(html, /data-dismiss-sticky-cta/, 'bar has a dismiss button');
  assert.match(html, /sessionStorage\.getItem\('tendercrest\.hide-sticky-demo'\)/, 'dismissal persists for the session');
  assert.match(html, /new IntersectionObserver\([\s\S]*?\)\.observe\(hero\)/, 'bar visibility follows the hero CTAs via IntersectionObserver');
  assert.match(html, /scrollingDown = y > lastY \+ 4/, 'bar hides while scrolling down');
  assert.match(html, /bar\.classList\.toggle\('cta-hidden', !show\)/, 'bar hides/shows by toggling cta-hidden');
  const rules = parseCssRules(styleBlock(html));
  assert.equal(effectiveValue(rules, '.mobile-sticky-cta.cta-hidden', 'transform', 360), 'translateY(110%)');
  assert.equal(effectiveValue(rules, '.mobile-sticky-cta', 'display', 360), 'flex');
  assert.equal(effectiveValue(rules, '.mobile-sticky-cta', 'display', 1280), 'none');
});

// --- Finding 4: comparison tables -------------------------------------------
test('F4: comparison tables get a sticky first column, a scroll cue, and a minimum width', async () => {
  const css = await read('assets/public-pages.css');
  const mobile = mediaBlock(css, 720);
  assert.match(mobile, /\.table-wrap table\{min-width:\s*560px\}/, 'pricing/product tables keep readable columns');
  assert.match(mobile, /th:first-child,.table-wrap td:first-child\{position:\s*sticky;left:\s*0/, 'row headers stick while scrolling sideways');
  assert.match(mobile, /background-attachment:\s*local,local,scroll,scroll/, 'scroll-shadow cue shows which edge still has columns');
  // The homepage chatbot table carries the same rules in its inline style
  // (it does not load public-pages.css).
  const html = await read('index.html');
  const rules = parseCssRules(styleBlock(html));
  assert.equal(effectiveValue(rules, '.table-wrap table', 'min-width', 540), '560px');
  assert.equal(effectiveValue(rules, '.table-wrap th:first-child, .table-wrap td:first-child', 'position', 540), 'sticky');
  assert.equal(effectiveValue(rules, '.table-wrap th:first-child, .table-wrap td:first-child', 'left', 540), '0');
  assert.match(html, /<div class="table-wrap">\s*<table>/, 'chatbot table sits in the scroll container');
});

// --- Finding 6: header reflects the actual session --------------------------
test('F6: the header re-syncs on focus, DOMContentLoaded, and shortly after load', async () => {
  const src = await read('assets/site-session.mjs');
  assert.match(src, /addEventListener\("focus"/, 'returning to the tab re-syncs the header');
  assert.match(src, /addEventListener\("DOMContentLoaded"/, 'a late storage write is picked up after parse');
  assert.match(src, /setTimeout\(\(\) => \{ syncSiteHeaderSession\(\); \}, 1000\)/, 'a delayed re-check catches a token written after parse');
  const html = await read('index.html');
  assert.match(html, /import \{syncSiteHeaderSession\} from "\/assets\/site-session\.mjs"/, 'homepage imports the header sync');
  assert.match(html, /syncSiteHeaderSession\(\);\n\n      return authenticatedUser;/, 'the live auth check re-syncs the header once resolved');
});

test('F6: a token written after the first scan still flips the header', async () => {
  // Fresh module instance with stubbed globals: the header starts logged
  // out, a token appears later, and the focus + delayed re-syncs must
  // flip it to "My account" without a reload.
  const link = { textContent: 'Log in', href: '/auth.html' };
  const trial = { textContent: 'Start trial', href: '/pricing' };
  const store = new Map();
  const storage = {
    length: 0,
    key: (i) => [...store.keys()][i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
  };
  const handlers = {};
  const doc = {
    hidden: false,
    querySelector: (sel) => (sel === '.site-login-link' ? link : sel === '.site-trial-link' ? trial : null),
    addEventListener: (type, fn) => { handlers['doc:' + type] = fn; },
  };
  const saved = {
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    addEventListener: globalThis.addEventListener,
  };
  try {
    globalThis.document = doc;
    globalThis.localStorage = storage;
    globalThis.addEventListener = (type, fn) => { handlers[type] = fn; };
    const mod = await import('../assets/site-session.mjs?mobile-public-dec9');
    assert.equal(link.textContent, 'Log in', 'no token yet: header stays logged out');
    store.set('sb-vfdwaqgfepvoujprtuww-auth-token', JSON.stringify({ access_token: 'tok', refresh_token: 'ref' }));
    storage.length = store.size;
    handlers.focus();
    assert.equal(link.textContent, 'My account', 'focus re-sync picks up the late token');
    assert.equal(trial.textContent, 'Open workspace');
    // The delayed re-check fires on its own timer too: remove the token
    // and let the 1s re-sync flip the header back.
    store.clear();
    storage.length = 0;
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(link.textContent, 'Log in', 'delayed re-sync flips the header back after sign-out');
    assert.equal(typeof mod.syncSiteHeaderSession, 'function');
  } finally {
    globalThis.document = saved.document;
    globalThis.localStorage = saved.localStorage;
    globalThis.addEventListener = saved.addEventListener;
  }
});

// --- Finding 10: walkthrough accordion labels -------------------------------
test('F10: walkthrough summary labels shrink slightly on small phones', async () => {
  const css = await read('assets/public-pages.css');
  const mobile = mediaBlock(css, 500);
  assert.match(mobile, /summary\{font-size:\s*1rem\}/, 'summary labels drop from 1.1rem to 1rem below 500px');
});
