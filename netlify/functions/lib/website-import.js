// Website import (seed-the-library slice 1, Dec 10, 2026).
//
// 1up avoids an empty Knowledge Base by auto-scraping the company website
// at signup ("Our AI will pull some essentials from your website";
// "We've already scraped your website, now it's time to upload your docs").
// This module is TenderCrest's equivalent, on demand instead of at signup:
// fetch a company's public pages and turn each page into a TXT source that
// goes through the NORMAL KB pipeline (kb_register -> storage upload ->
// kb_enqueue -> background worker -> Ready, searchable, usable as evidence
// only through the normal approve flow). The hard evidence gate is
// untouched: importing creates sources, never approved answers.
//
// Guards, all enforced here and unit-tested in tests/website-import.test.js:
//  * http/https only, no credentials in the URL, host required.
//  * SSRF: the host is resolved with dns.lookup and EVERY resolved address
//    must be public (private, loopback, link-local incl. the 169.254.169.254
//    cloud-metadata address, and unspecified ranges are refused). A host
//    that resolves to a mix of public and private addresses is refused.
//    Residual TOCTOU note: the fetch itself re-resolves the host, so a DNS
//    record that flips between the check and the fetch is not fully closed
//    by this check; the check is re-run before every fetched URL (robots,
//    homepage, each linked page, each redirect hop), which bounds the
//    window to one fetch, and the fetched content is only ever stored as
//    inert TXT inside the org's own private KB, never executed or proxied.
//  * robots.txt is respected (TenderCrestBot user-agent group, else *).
//  * Same-site link-following only, homepage + up to 10 linked pages.
//  * Per-page (1 MiB) and per-page-text (100,000 chars, truncated with a
//    visible note) caps; fetch timeout 10s; at most 5 redirects, each hop
//    re-validated.
//  * An import that yields no readable text fails loudly (422) instead of
//    creating a silent empty source.
//
// Idempotency: each page's extracted text is stored as a TXT source whose
// sha256 is the content hash. kb_register() is ON CONFLICT (org_id, sha256)
// DO NOTHING, so re-importing the same URL with unchanged content returns
// the existing document instead of duplicating it; the handler reports
// those pages as alreadyImported. Changed content hashes differently and
// registers as a new source (the old one stays until archived).
//
// No live network in tests: fetch and dns.lookup are injected.
const {isIP} = require('node:net');
const dns = require('node:dns');
const {fail} = require('./knowledge-base');

const USER_AGENT = 'TenderCrestBot/1.0 (+https://www.tendercrestai.com)';
const MAX_PAGES = 11; // homepage + up to 10 linked same-site pages
const MAX_PAGE_BYTES = 1024 * 1024;
const MAX_PAGE_CHARS = 100000;
const FETCH_TIMEOUT_MS = 10000;
const MAX_REDIRECTS = 5;
const MIN_READABLE_CHARS = 100;
const BINARY_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip', 'gz', 'tar', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'mp3', 'mp4', 'avi', 'mov', 'css', 'js', 'json', 'xml', 'rss', 'atom', 'csv']);

// --- URL validation -------------------------------------------------------
function validateWebsiteUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300) fail(400, 'Enter a company website URL.');
  let url;
  try { url = new URL(value.trim()); } catch { fail(400, 'Enter a valid website URL starting with http:// or https://.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail(400, 'Only http:// and https:// website URLs can be imported.');
  if (url.username || url.password) fail(400, 'Website URLs with sign-in credentials cannot be imported.');
  if (!url.hostname) fail(400, 'Enter a valid website URL starting with http:// or https://.');
  return url;
}

// --- SSRF: public-IP check --------------------------------------------------
function isPublicIp(ip) {
  if (typeof ip !== 'string') return false;
  // IPv4-mapped IPv6 (::ffff:127.0.0.1) must be judged as its IPv4 address.
  const mapped = ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip;
  const family = isIP(mapped);
  if (family === 4) {
    const [a, b] = mapped.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return false; // unspecified, private, loopback
    if (a === 172 && b >= 16 && b <= 31) return false; // private
    if (a === 192 && b === 168) return false; // private
    if (a === 169 && b === 254) return false; // link-local, incl. 169.254.169.254 metadata
    if (a >= 224) return false; // multicast + reserved (224-255)
    return true;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return false; // loopback, unspecified
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return false; // fe80::/10 link-local
    if (lower.startsWith('fc') || lower.startsWith('fd')) return false; // fc00::/7 unique-local
    if (lower.startsWith('ff')) return false; // multicast
    return true;
  }
  return false;
}

function lookupAddresses(hostname, lookup = dns.lookup) {
  return new Promise((resolve, reject) => {
    lookup(hostname, {all: true}, (err, addresses) => {
      if (err) return reject(err);
      resolve(Array.isArray(addresses) ? addresses.map(a => (typeof a === 'string' ? a : a.address)) : []);
    });
  });
}

// Refuse the host unless it resolves and every address is public. A literal
// IP hostname is checked directly (no DNS round-trip to spoof).
async function assertPublicHost(url, lookup = dns.lookup) {
  const host = url.hostname;
  if (isIP(host)) {
    if (!isPublicIp(host)) fail(400, 'That website address is not a public website.');
    return;
  }
  let addresses;
  try { addresses = await lookupAddresses(host, lookup); } catch { fail(502, 'The website address could not be resolved. Check the URL and try again.'); }
  if (!addresses.length || !addresses.every(isPublicIp)) fail(400, 'That website address is not a public website.');
}

// --- robots.txt ---------------------------------------------------------------
function parseRobotsTxt(text, agent = 'tendercrestbot') {
  // Groups are {agents: [...], rules: [{path, allow}]}. The group whose
  // agent matches ours (case-insensitive, prefix match per RFC 9309, or
  // '*') applies; when several groups match, their rules combine.
  const groups = [];
  let current = null;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      const name = value.toLowerCase();
      if (!current || current.agents.length && current.sawRule) { current = {agents: [], rules: [], sawRule: false}; groups.push(current); }
      current.agents.push(name);
    } else if ((field === 'allow' || field === 'disallow') && current) {
      current.sawRule = true;
      if (value) current.rules.push({path: value, allow: field === 'allow'});
    }
  }
  const applicable = groups.filter(g => g.agents.some(a => a === '*' || agent.startsWith(a) || a.startsWith(agent)));
  const rules = applicable.flatMap(g => g.rules);
  return {rules, hasGroups: groups.length > 0};
}

function robotsPatternToRegExp(pattern) {
  // RFC 9309: '*' matches any sequence, a trailing '$' anchors the end.
  // The anchor must be stripped BEFORE escaping: escaping first would
  // turn it into a literal '\$' and the rule would never match.
  const anchored = pattern.endsWith('$');
  const core = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = core.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + escaped + (anchored ? '$' : '.*$'));
}

function isAllowedByRobots(robots, path) {
  if (!robots || !robots.rules.length) return true;
  let best = null;
  for (const rule of robots.rules) {
    const re = robotsPatternToRegExp(rule.path);
    if (!re.test(path)) continue;
    // Longest matching pattern wins; on a tie, Allow wins (RFC 9309 §2.3).
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}

// --- HTML -> text + links -------------------------------------------------------
const ENTITY_MAP = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : m;
    }
    return Object.hasOwn(ENTITY_MAP, entity) ? ENTITY_MAP[entity] : m;
  });
}

function extractTextFromHtml(html, pageUrl) {
  let text = String(html || '');
  const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim() : '';
  // Drop non-content: scripts, styles, navigation, footers, forms, media.
  text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<template[\s\S]*?<\/template>/gi, ' ').replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ').replace(/<form[\s\S]*?<\/form>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ');
  // Block elements become line breaks so headings and paragraphs stay apart.
  text = text.replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' ');
  text = decodeEntities(text).split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');
  return {title, text};
}

function extractSameSiteLinks(html, baseUrl) {
  const links = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
    let href = (match[1] || '').trim();
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) continue;
    let resolved;
    try { resolved = new URL(href, baseUrl); } catch { continue; }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
    if (resolved.origin !== baseUrl.origin) continue; // same-site only
    if (resolved.username || resolved.password) continue;
    resolved.hash = '';
    const ext = resolved.pathname.split('.').pop().toLowerCase();
    if (resolved.pathname.includes('.') && BINARY_EXTENSIONS.has(ext)) continue;
    const key = resolved.href;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(resolved);
  }
  return links;
}

function fileNameForPage(siteUrl, pageUrl, index) {
  const host = siteUrl.hostname.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'website';
  let slug = pageUrl.pathname.replace(/\/+$/, '').split('/').filter(Boolean).join('-') || 'home';
  slug = slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'home';
  if (index === 0) slug = 'home';
  return ('website-' + host + '-' + slug).slice(0, 190) + '.txt';
}

// --- fetching -----------------------------------------------------------------
async function readCapped(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const bytes = Buffer.from(await response.arrayBuffer());
    return {bytes, over: bytes.length > maxBytes};
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let over = false;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { over = true; try { await reader.cancel(); } catch { /* body already gone */ } break; }
    chunks.push(value);
  }
  return {bytes: Buffer.concat(chunks), over};
}

// One GET with manual redirect handling; every hop is re-validated and its
// host re-checked, so a redirect to an internal address is refused too.
async function fetchPage(url, {fetcher, lookup}) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHost(current, lookup);
    let response;
    try {
      response = await fetcher(current.href, {headers: {'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml'}, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)});
    } catch {
      return {ok: false, reason: 'unreachable'};
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers && typeof response.headers.get === 'function' ? response.headers.get('location') : null;
      if (!location || hop === MAX_REDIRECTS) return {ok: false, reason: 'redirect-limit'};
      try { current = new URL(location, current); } catch { return {ok: false, reason: 'unreachable'}; }
      if (current.protocol !== 'http:' && current.protocol !== 'https:') return {ok: false, reason: 'blocked'};
      if (current.username || current.password) return {ok: false, reason: 'blocked'};
      continue;
    }
    if (response.status === 404 || response.status === 410) return {ok: false, reason: 'unreachable'};
    if (!response.ok) return {ok: false, reason: 'unreachable'};
    const contentType = (response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-type') : '') || '';
    if (contentType && !/text\/html|application\/xhtml\+xml/.test(contentType)) return {ok: false, reason: 'not-html'};
    const contentLength = Number(response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : NaN);
    if (Number.isFinite(contentLength) && contentLength > MAX_PAGE_BYTES) return {ok: false, reason: 'too-large'};
    const {bytes, over} = await readCapped(response, MAX_PAGE_BYTES);
    if (over) return {ok: false, reason: 'too-large'};
    return {ok: true, url: current, html: bytes.toString('utf8')};
  }
  return {ok: false, reason: 'redirect-limit'};
}

async function fetchRobots(siteUrl, {fetcher, lookup}) {
  // robots.txt is plain text, so it cannot go through fetchPage (HTML-only):
  // fetch it directly. Any failure (missing file, redirect, timeout) means
  // "no robots.txt", i.e. allowed — the standard fallback.
  const robotsUrl = new URL('/robots.txt', siteUrl);
  try {
    await assertPublicHost(robotsUrl, lookup);
    const response = await fetcher(robotsUrl.href, {headers: {'User-Agent': USER_AGENT, Accept: 'text/plain'}, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)});
    if (!response.ok) return {rules: [], hasGroups: false};
    const {bytes, over} = await readCapped(response, MAX_PAGE_BYTES);
    if (over) return {rules: [], hasGroups: false};
    return parseRobotsTxt(bytes.toString('utf8'));
  } catch { return {rules: [], hasGroups: false}; }
}

// Breadth-first crawl: homepage first, then its same-site links in document
// order. Throws (RequestError) when nothing usable was imported, so the
// caller never reports a silent empty source.
async function crawlWebsite(startValue, options = {}) {
  const fetcher = options.fetcher || fetch;
  const lookup = options.lookup || dns.lookup;
  const maxPages = Number.isSafeInteger(options.maxPages) && options.maxPages > 0 ? options.maxPages : MAX_PAGES;
  const siteUrl = validateWebsiteUrl(startValue);
  const robots = await fetchRobots(siteUrl, {fetcher, lookup});
  const pages = [];
  const skipped = [];
  const queue = [siteUrl];
  const visited = new Set();
  while (queue.length && pages.length < maxPages) {
    const pageUrl = queue.shift();
    if (visited.has(pageUrl.href)) continue;
    visited.add(pageUrl.href);
    if (!isAllowedByRobots(robots, pageUrl.pathname + pageUrl.search)) { skipped.push({url: pageUrl.href, reason: 'robots'}); continue; }
    const fetched = await fetchPage(pageUrl, {fetcher, lookup});
    if (!fetched.ok) { skipped.push({url: pageUrl.href, reason: fetched.reason}); continue; }
    const {title, text} = extractTextFromHtml(fetched.html, fetched.url);
    const body = text.replace(/\s/g, '');
    if (body.length < MIN_READABLE_CHARS) { skipped.push({url: fetched.url.href, reason: 'no-text'}); continue; }
    let bodyText = text;
    if (bodyText.length > MAX_PAGE_CHARS) bodyText = bodyText.slice(0, MAX_PAGE_CHARS) + '\n[Truncated: page text exceeded the ' + MAX_PAGE_CHARS.toLocaleString('en-US') + '-character import limit.]';
    const header = 'Source: ' + fetched.url.href + '\nImported from website: ' + siteUrl.href + '\nImported: ' + new Date().toISOString().slice(0, 10) + (title ? '\nPage title: ' + title : '') + '\n\n';
    const index = pages.length;
    pages.push({url: fetched.url.href, fileName: fileNameForPage(siteUrl, fetched.url, index), text: header + bodyText});
    if (pages.length < maxPages) {
      for (const link of extractSameSiteLinks(fetched.html, fetched.url)) {
        if (!visited.has(link.href) && !queue.some(q => q.href === link.href)) queue.push(link);
      }
    }
  }
  if (!pages.length) {
    const reasons = [...new Set(skipped.map(s => s.reason))].join(', ') || 'unreachable';
    fail(422, 'The website returned no readable text to import (' + reasons + '). Check the URL, or upload the pages as files instead.');
  }
  return {url: siteUrl.href, pages, skipped};
}

module.exports = {
  USER_AGENT, MAX_PAGES, MAX_PAGE_BYTES, MAX_PAGE_CHARS, FETCH_TIMEOUT_MS,
  validateWebsiteUrl, isPublicIp, lookupAddresses, assertPublicHost,
  parseRobotsTxt, isAllowedByRobots, robotsPatternToRegExp,
  decodeEntities, extractTextFromHtml, extractSameSiteLinks, fileNameForPage,
  fetchPage, fetchRobots, crawlWebsite,
};
