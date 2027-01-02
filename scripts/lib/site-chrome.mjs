// Shared site header and footer for public pages, rendered by the build
// (scripts/build-site.mjs) from a single source of truth. Source pages
// carry <!-- @site-header --> / <!-- @site-footer --> placeholders where
// their old header/footer used to be. Pages that keep their own chrome
// (the app, auth, verification file) are left untouched.
//
// The homepage keeps its tab header and its footer extras (tab links,
// the Terms & Disclaimers modal button, the Stripe billing-portal link);
// every other public page gets the standard header and footer. The
// footer link columns are identical on every page (E2E audit Dec 9,
// logged-out #10: the "sparse vs rich" footer the audit reported does
// not reproduce in the built HTML — the columns were already shared;
// the real defects were the "My Account" casing, fixed below, and the
// dead "#portal" anchor, fixed in the extras).
//
// Link targets follow the site's existing conventions: clean URLs only
// where netlify.toml has a rewrite (/tools/shredder, /opportunities,
// /teardowns, /compare, /partners, /pricing, /affiliates, /about);
// .html suffixes elsewhere (/demo.html, /product.html, /samples.html,
// /contact.html, /security.html, /privacy.html, /terms.html, /auth.html).
// Nav simplification (Dec 29, 2026): the same ten destinations, grouped
// so the mobile menu panel scans as three short lists instead of one
// twelve-row wall. Group labels render only in the mobile panel (see
// .site-nav-group in assets/site-chrome.css); desktop keeps the single
// inline row. No destination was dropped, so no existing link breaks:
// every href below is byte-identical to the flat list it replaced, and
// the footer columns still carry the full set as well.
const NAV_GROUPS = [
  { title: 'Free tools & feeds', links: [
    { label: 'Free Shredder', href: '/tools/shredder' },
    { label: 'Bid Checker', href: '/tools/bid-check' },
    { label: 'Opportunities', href: '/opportunities' },
    { label: 'Grants', href: '/grants' },
  ] },
  { title: 'Product', links: [
    { label: 'Interactive demo', href: '/demo.html' },
    { label: 'Compare', href: '/compare' },
    { label: 'Pricing', href: '/pricing' },
  ] },
  { title: 'Resources', links: [
    { label: 'Guides', href: '/guides' },
    { label: 'Teardowns', href: '/teardowns' },
    { label: 'Partners', href: '/affiliates' },
  ] },
];
const COLUMNS = [
  { title: 'Product', links: [
    ['Free Shredder', '/tools/shredder'],
    ['Bid Checker', '/tools/bid-check'],
    ['Opportunities', '/opportunities'],
    ['Teardowns', '/teardowns'],
    ['Interactive demo', '/demo.html'],
    ['Compare', '/compare'],
    ['Consultant workspace', '/consultant'],
    ['Grant Mode', '/grants'],
    ['For GovCon small business', '/for/govcon-small-business'],
    ['For nonprofits', '/for/nonprofits'],
    ['Pricing', '/pricing'],
  ] },
  { title: 'Company', links: [
    ['About', '/about'],
    ['Become a Partner', '/affiliates'],
    ['Partner tools', '/partners'],
    ['Contact', '/contact.html'],
    ['My account', '/auth.html', 'customer-auth-link'],
  ] },
  { title: 'Resources', links: [
    ['Guides', '/guides'],
    ['Grants.gov feed', '/opportunities/grants'],
    ['Spanish grant writing', '/for/spanish-grant-writing'],
    ['Washington WEBS', '/opportunities/washington'],
    ['How it works', '/product.html'],
    ['Sample deliverables', '/samples.html'],
    ['Serverdex', 'https://serverdex.io/server/io-github-tendercrestai-tendercrest-ai'],
  ] },
  { title: 'Compare', links: [
    ['Responsive', '/compare/responsive'],
    ['Loopio', '/compare/loopio'],
    ['Qvidian', '/compare/qvidian'],
    ['XaitPorter', '/compare/xait'],
    ['ChatGPT & Claude', '/compare/chatgpt'],
    ['Grantable', '/compare/grantable'],
    ['Granted AI', '/compare/granted-ai'],
    ['GrantParty', '/compare/grantparty'],
    ['DeepRFP', '/compare/deeprfp'],
    ['1up', '/compare/1up'],
    ['Instrumentl', '/compare/instrumentl'],
    ['AutoRFP.ai', '/compare/autorfp'],
    ['PandaDoc', '/compare/pandadoc'],
    ['Proposify', '/compare/proposify'],
  ] },
  { title: 'Trust', links: [
    ['Security & Data Handling', '/security.html'],
    ['Privacy', '/privacy.html'],
    ['Terms', '/terms.html'],
  ] },
];
function navLinks() {
  return NAV_GROUPS.map((group) =>
    `<span class="site-nav-group" aria-hidden="true">${group.title}</span>` +
    group.links.map((item) => `<a href="${item.href}">${item.label}</a>`).join('')
  ).join('');
}
function actions() {
  // Start-trial routing clarity (Dec 29, 2026): the header button goes
  // to the pricing page to choose a plan first, it does not start a
  // trial by itself. The aria-label says so (and names the 14 days and
  // the card) instead of implying one click starts billing; the visible
  // label stays short for the nav row. assets/site-session.mjs swaps
  // this aria-label out again when the link becomes "Open workspace".
  return `<a href="/auth.html" class="site-login-link">Log in</a><a href="/pricing" class="site-trial-link" aria-label="Start a 14-day free trial: choose a plan on the pricing page first, card required at checkout">Start trial</a>`;
}
function columns() {
  return COLUMNS.map((col) => {
    const links = col.links.map(([label, href, id]) =>
      `<li><a href="${href}" class="footer-link"${id ? ` id="${id}"` : ''}>${label}</a></li>`).join('');
    return `<div class="site-footer-col"><h2>${col.title}</h2><ul>${links}</ul></div>`;
  }).join('');
}
export function siteHeader(page) {
  // Mobile audit Dec 9, 2026, public #1 (BLOCKER): at phone widths the nav
  // was a horizontally scrolling strip with no cue, so the last links
  // ("Free Shredder" cut to "Fre", "Opportunities" to "O") were
  // undiscoverable — on some pages a sideways swipe did not reveal them at
  // all. The nav is now a disclosure on phones: a Menu button toggles the
  // full link list as a vertical panel (wired in assets/site-session.mjs,
  // which already loads in every header). No horizontal scrolling, every
  // link reachable, and the closed header is one slim row. Desktop is
  // unchanged: the button is display:none above 720px.
  const toggle = `<button type="button" class="site-nav-toggle" aria-expanded="false" aria-controls="site-nav-panel">Menu</button>`;
  if (page === 'index.html') {
    return `<header><div class="nav-container"><a href="#overview" class="brand" onclick="switchTab('overview'); return false;"><div class="brand-icon">⚡</div><span>TenderCrest AI</span></a>${toggle}<div class="nav-right"><nav class="nav-tabs" aria-label="Main navigation"><button class="nav-tab-btn active" id="tab-btn-overview" aria-controls="tab-overview" aria-pressed="true" onclick="switchTab('overview')">Platform Overview</button><button class="nav-tab-btn" id="tab-btn-pricing" aria-controls="tab-pricing" aria-pressed="false" onclick="switchTab('pricing')">Pricing &amp; Plans</button><button class="nav-tab-btn" id="tab-btn-portal" aria-controls="tab-portal" aria-pressed="false" onclick="switchTab('portal')">Email a draft</button></nav><nav class="site-nav" id="site-nav-panel" aria-label="Site">${navLinks()}${actions()}</nav></div></div><script type="module" src="/assets/site-session.mjs"></script></header>`;
  }
  return `<header class="site-header"><a class="brand" href="/">TenderCrest AI</a>${toggle}<nav aria-label="Site" class="site-nav" id="site-nav-panel">${navLinks()}${actions()}</nav><script type="module" src="/assets/site-session.mjs"></script></header>`;
}
export function siteFooter(page) {
  let extra = '';
  if (page === 'index.html') {
    // E2E audit Dec 9, logged-out #10: the "Portal" footer link was a
    // dead "#portal" anchor — switchTab('portal') does not open a tab,
    // it redirects to the email-draft sign-in flow. Link to that real
    // destination under the tab's own label instead. Overview and
    // Pricing keep their in-page switch but also carry real /# URLs so
    // they work as links, not just onclick handlers.
    extra = `<div class="site-footer-extra"><a href="/#overview" onclick="switchTab('overview');return false;" class="footer-link">Overview</a><a href="/#pricing" onclick="switchTab('pricing');return false;" class="footer-link">Pricing</a><a href="/auth.html?next=email-draft" class="footer-link">Email a draft</a><button type="button" onclick="openLegalModal()" class="footer-link">Terms &amp; Disclaimers</button><a href="https://billing.stripe.com/p/login/dRm9AT6PcaJT44U622dby00" target="_blank" rel="noopener noreferrer" class="footer-portal-link">Manage / Cancel Subscription</a></div>`;
  }
  const badge = `<div class="site-footer-badge"><a href="https://dodolaunch.com/p/tendercrest-ai?ref=badge" target="_blank"><img src="https://dodolaunch.com/badge/tendercrest-ai?style=light" alt="TenderCrest AI on DodoLaunch" width="200" /></a></div>`;
  return `<footer class="site-footer"><div class="site-footer-cols">${columns()}</div><div id="privacy-choices"><span>Privacy choices: </span></div>${extra}${badge}<div class="site-footer-copy">&copy; 2026 TenderCrest AI. All rights reserved.</div></footer>`;
}
