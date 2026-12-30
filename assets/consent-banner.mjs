// One combined first-visit consent banner for the four opt-in providers
// (usage analytics, OpenAI advertising, Google measurement, Rewardful
// attribution). Each provider keeps its own localStorage key and its own
// footer "Privacy choices" settings button; this module only renders the
// single banner that replaces the four stacked first-visit panels.
//
// Providers register during their own init. The banner shows when any
// registered provider still needs a choice, and hides once every provider
// has one. It is a fixed bottom banner, so the page hero stays visible
// on first visit. While the banner is visible, the page reserves bottom
// space equal to the banner height, so the footer can still be scrolled
// into view instead of sitting underneath the banner. The panel is a
// flex column: the provider rows scroll inside it while the Allow all /
// Decline all actions stay pinned to the bottom, so they are always
// visible even when the rows are taller than the panel. Providers that load
// on only some pages (OpenAI loads only on the homepage and demo; Google
// loads on all public landing pages) simply do not register elsewhere,
// and the banner renders only the providers present.
//
// The module guards all DOM access so it can be imported in Node for
// tests; registration is a no-op store without a document.
const options = new Map();
const statuses = new Map();
let banner = null;
let renderScheduled = false;
let currentFocusId = null;
let resizeListenerAdded = false;

function doc() {
  return typeof document !== 'undefined' ? document : null;
}
function element(tag, text) {
  const d = doc();
  const e = d.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
}
function hasChoice(option) {
  try {
    return !!option.readChoice();
  } catch {
    return false;
  }
}
function shouldPrompt(option) {
  try {
    return typeof option.shouldPrompt === 'function'
      ? option.shouldPrompt()
      : !hasChoice(option);
  } catch {
    return false;
  }
}
function canAllow(option) {
  try {
    return typeof option.canAllow === 'function' ? option.canAllow() : true;
  } catch {
    return true;
  }
}
function statusText(option) {
  if (statuses.has(option.id)) return statuses.get(option.id);
  try {
    return typeof option.getStatus === 'function' ? option.getStatus() || '' : '';
  } catch {
    return '';
  }
}
function showStatusLink(option) {
  try {
    return !option.statusLink || (typeof option.showStatusLink !== 'function' || option.showStatusLink());
  } catch {
    return false;
  }
}
function stateLabel(option) {
  let saved = null;
  try {
    saved = option.readChoice();
  } catch {
    saved = null;
  }
  if (!saved) return 'Not set';
  return saved.allowed === true ? 'Allowed' : 'Declined';
}
// Keep the footer reachable while the banner is visible: reserve bottom
// space equal to the banner's rendered height, and release it when the
// banner hides. A missing offsetHeight (non-browser import) reserves
// nothing rather than a bogus value. Scroll padding is reserved too, so
// scrollIntoView (used by browsers and automation to bring a control
// into view) lands the control above the fixed banner instead of
// underneath it: the grants search button was repeatedly reported
// "covered" by the banner at small viewport heights.
function syncBodyPadding() {
  const d = doc();
  if (!d || !d.body || !banner) return;
  const height = banner.offsetHeight;
  const visible = (!banner.hidden && height) ? height + 'px' : '';
  d.body.style.paddingBottom = visible;
  // While the panel is open, other fixed bottom bars (the homepage
  // sticky demo bar) hide via this class instead of stacking under it.
  if (d.body.classList && typeof d.body.classList.toggle === 'function') {
    d.body.classList.toggle('tc-consent-open', !!visible);
  }
  const root = d.documentElement;
  if (root && root.style) root.style.scrollPaddingBottom = visible;
}
function ensureBanner() {
  const d = doc();
  if (!d || banner) return banner;
  banner = element('section');
  banner.id = 'consent-banner';
  banner.setAttribute('aria-label', 'Privacy choices');
  banner.hidden = true;
  banner.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:200;max-height:40vh;max-height:40dvh;display:flex;flex-direction:column;box-sizing:border-box;background:#fff;color:#17243b;border-top:1px solid #94a3b8;box-shadow:0 -4px 16px rgb(0 0 0/.12);padding:8px 16px calc(8px + env(safe-area-inset-bottom));font:inherit';
  d.body.append(banner);
  if (typeof window !== 'undefined' && !resizeListenerAdded) {
    resizeListenerAdded = true;
    window.addEventListener('resize', syncBodyPadding);
  }
  return banner;
}
function refocus() {
  const d = doc();
  if (!d || !banner || banner.hidden) return;
  let target = null;
  if (currentFocusId) {
    target = banner.querySelector('[data-consent-id="' + currentFocusId + '"] button');
  }
  if (!target) target = banner.querySelector('button');
  if (target && typeof target.focus === 'function') target.focus();
}
function decide(option, allowed) {
  let saved = true;
  try {
    saved = option.saveChoice(allowed) !== false;
  } catch {
    saved = false;
  }
  if (!saved) {
    setConsentStatus(option.id, 'Your choice could not be saved. Check your browser storage settings; this stays disabled for now.');
  } else {
    try {
      if (option.onDecision) option.onDecision(allowed);
    } catch {
      /* A provider side effect must not break the banner. */
    }
  }
  currentFocusId = option.id;
  render();
  evaluate();
  refocus();
}
function decideAll(allowed) {
  for (const option of options.values()) {
    if (allowed && !canAllow(option)) continue;
    try {
      const saved = option.saveChoice(allowed) !== false;
      if (saved && option.onDecision) option.onDecision(allowed);
    } catch {
      /* A provider side effect must not break the banner. */
    }
  }
  currentFocusId = null;
  render();
  evaluate();
}
function rowFor(option) {
  const row = element('div');
  row.setAttribute('data-consent-id', option.id);
  row.style.cssText = 'display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;border-top:1px solid #e2e8f0;padding:6px 0';
  const text = element('div');
  text.style.cssText = 'flex:1;min-width:min(220px,100%)';
  const title = element('strong', option.title + ' — ' + stateLabel(option));
  text.append(title);
  const summary = element('p', option.summary);
  summary.style.cssText = 'margin:2px 0';
  text.append(summary);
  if (option.detailsHref) {
    const link = element('a', option.detailsText || 'Privacy details');
    link.href = option.detailsHref;
    link.style.cssText = 'display:inline-flex;align-items:center;min-height:44px;padding:4px 2px';
    text.append(link);
  }
  const status = statusText(option);
  if (status) {
    const note = element('p', status);
    note.setAttribute('role', 'status');
    note.style.cssText = 'margin:6px 0 0';
    text.append(note);
    if (option.statusLink && showStatusLink(option)) {
      const home = element('a', option.statusLink.text);
      home.href = option.statusLink.href;
      text.append(home);
    }
  }
  row.append(text);
  const actions = element('div');
  actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
  for (const [label, allowed] of [['Allow', true], ['Decline', false]]) {
    const b = element('button', label);
    b.type = 'button';
    b.style.cssText = 'font:inherit;min-height:44px;padding:10px 14px;border:1px solid #64748b;border-radius:6px;background:#eef2ff;color:#17243b;cursor:pointer';
    if (allowed && !canAllow(option)) b.disabled = true;
    let saved = null;
    try {
      saved = option.readChoice();
    } catch {
      saved = null;
    }
    if (saved && saved.allowed === allowed) b.setAttribute('aria-pressed', 'true');
    b.onclick = () => decide(option, allowed);
    actions.append(b);
  }
  row.append(actions);
  return row;
}
function render() {
  const b = ensureBanner();
  if (!b) return;
  while (b.firstChild) b.removeChild(b.firstChild);
  const heading = element('h2', 'Privacy choices');
  heading.style.cssText = 'margin:0 0 4px;font-size:1rem;flex:none';
  b.append(heading);
  const intro = element('p', 'Choose what TenderCrest AI may measure. Each choice is separate, stored for 30 days, and can be changed anytime from the Privacy choices buttons in the footer.');
  intro.style.cssText = 'margin:0;flex:none';
  b.append(intro);
  const rows = element('div');
  rows.style.cssText = 'flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch';
  for (const option of options.values()) rows.append(rowFor(option));
  b.append(rows);
  const actions = element('div');
  actions.style.cssText = 'display:flex;gap:12px;flex-wrap:wrap;margin-top:8px;flex:none;background:#fff';
  for (const [label, allowed] of [['Allow all', true], ['Decline all', false]]) {
    const button = element('button', label);
    button.type = 'button';
    button.style.cssText = 'font:inherit;min-height:44px;padding:10px 16px;border:1px solid #64748b;border-radius:6px;background:#1d4ed8;color:#fff;cursor:pointer';
    button.onclick = () => decideAll(allowed);
    actions.append(button);
  }
  b.append(actions);
  syncBodyPadding();
}
function evaluate() {
  const b = ensureBanner();
  if (!b) return;
  b.hidden = ![...options.values()].some(shouldPrompt);
  // The panel's inline display:flex (needed for the pinned-actions layout)
  // overrides the browser's built-in [hidden] rule, so hidden alone does
  // not hide the banner. Set display explicitly alongside it.
  b.style.display = b.hidden ? 'none' : 'flex';
  syncBodyPadding();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncBodyPadding);
}
function schedule() {
  if (renderScheduled) return;
  renderScheduled = true;
  setTimeout(() => {
    renderScheduled = false;
    render();
    evaluate();
  }, 0);
}
export function registerConsentOption(option) {
  if (!option || typeof option.id !== 'string') return;
  options.set(option.id, option);
  schedule();
}
export function setConsentStatus(id, text) {
  statuses.set(id, text || '');
  render();
}
// Open the banner on demand, e.g. from a footer "Privacy choices"
// settings button. Shows every registered provider with its current
// choice, so a saved choice can be changed.
export function showConsentBanner(focusId) {
  const b = ensureBanner();
  if (!b) return;
  currentFocusId = focusId || null;
  render();
  b.hidden = false;
  b.style.display = 'flex';
  syncBodyPadding();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncBodyPadding);
  refocus();
}
