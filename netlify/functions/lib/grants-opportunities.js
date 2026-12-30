const kb = require('./knowledge-base');
const F = require('./free-tools');
const D = require('./funder-dossier');
const SEARCH_URL = 'https://api.grants.gov/v1/api/search2';
const DETAIL_URL = 'https://api.grants.gov/v1/api/fetchOpportunity';
const DETAIL_PAGE = 'https://www.grants.gov/search-results-detail/';
const GUIDE = 'https://www.grants.gov/api/api-guide';
const MAX_RESPONSE = 2 * 1024 * 1024;
const STATUSES = 'posted|forecasted';
const ID = /^\d{1,12}$/;
const MONTHS = {jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11};
const SEARCH_NOTICE = 'Federal grant opportunities from Grants.gov. These are grants, not federal contracts. Contracts live on the SAM.gov feed. Results are cached for up to one hour. Award amounts and eligibility are not in the search feed; open the grant on Grants.gov for the award ceiling, award floor, eligibility and the full funding opportunity. Verify the deadline, eligibility, attachments and amendments on the original grant before you apply.';
// Grants feed daily admission budget (Dec 9, 2026 fix): the anonymous
// free-tool budget for kind='grants' was 10 per client IP and 50 shared
// across all visitors per UTC day, and one assistant run on a cold cache
// could burn up to 12 admissions (two searches plus ten details) — more
// than the whole per-IP day — leaving the feed dead for that IP until
// UTC midnight. The budget is now 50 per IP / 500 shared, and one
// assistant run admits once (see admitGrants). The limits are caller
// args to ft_admit, so no migration is needed to change them.
const GRANTS_DAILY_LIMIT = 50;
const GRANTS_DAILY_GLOBAL_LIMIT = 500;
const GRANTS_LIMIT_MESSAGE = 'The free grants feed has reached its daily limit (50 uses per visitor per day, 500 shared across all visitors). The limit resets at midnight UTC. Try again after the reset, or open the grant on Grants.gov.';
const DETAIL_NOTICE = 'Grants.gov synopses are not complete funding opportunity packages. Attachments are not imported. Paste or upload the full funding opportunity and verify the deadline, eligibility and all amendments.';
function grantId(value) {
 if (typeof value !== 'string') kb.fail(400, 'Enter a Grants.gov grant URL or opportunity ID.');
 if (ID.test(value)) return value;
 let u; try { u = new URL(value); } catch { kb.fail(400, 'Use an original Grants.gov grant URL.'); }
 const m = u.pathname.match(/^\/search-results-detail\/(\d{1,12})\/?$/);
 if (u.protocol !== 'https:' || u.hostname !== 'www.grants.gov' || u.username || u.password || u.port || !m) kb.fail(400, 'Use an original Grants.gov grant URL.');
 return m[1];
}
function grantDate(value) {
 if (typeof value !== 'string') return null;
 const m = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
 if (!m) return null;
 const month = Number(m[1]), day = Number(m[2]), year = Number(m[3]);
 if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) return null;
 const date = new Date(Date.UTC(year, month - 1, day));
 if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
 return date.toISOString().slice(0, 10);
}
function detailDate(value) {
 if (typeof value !== 'string' || !value.trim()) return null;
 const stamped = value.match(/^(\d{4})-(\d{2})-(\d{2})-\d{2}-\d{2}-\d{2}$/);
 if (stamped) {
  const date = new Date(Date.UTC(Number(stamped[1]), Number(stamped[2]) - 1, Number(stamped[3])));
  if (date.getUTCFullYear() === Number(stamped[1]) && date.getUTCMonth() === Number(stamped[2]) - 1 && date.getUTCDate() === Number(stamped[3])) return date.toISOString().slice(0, 10);
  return null;
 }
 const slash = grantDate(value.trim());
 if (slash) return slash;
 const parsed = Date.parse(value.trim());
 if (!Number.isFinite(parsed)) return null;
 return new Date(parsed).toISOString().slice(0, 10);
}
function money(value) {
 if (typeof value === 'number') return Number.isFinite(value) ? value : null;
 if (typeof value !== 'string') return null;
 const text = value.trim().toLowerCase();
 if (!text || text === 'none' || text === 'n/a') return null;
 const amount = Number(text.replace(/[$,]/g, ''));
 return Number.isFinite(amount) ? amount : null;
}
// Grants.gov titles and agency names arrive with raw HTML entities
// (&ndash; &mdash; &rsquo; …). The frontend renders them with textContent,
// so an undecided entity shows literally. Decode the common named
// entities plus numeric ones; unknown entities are left as-is rather than
// dropped. Single pass only: a double-encoded "&amp;ndash;" decodes to the
// literal "&ndash;", never to a dash, so markup can never be smuggled in.
const NAMED_ENTITIES = {
 '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'",
 '&ndash;': '–', '&mdash;': '—', '&rsquo;': '’', '&lsquo;': '‘', '&rdquo;': '”', '&ldquo;': '“',
 '&hellip;': '…', '&copy;': '©', '&reg;': '®', '&trade;': '™', '&bull;': '•', '&middot;': '·',
 '&eacute;': 'é', '&egrave;': 'è', '&aacute;': 'á', '&agrave;': 'à', '&iacute;': 'í', '&oacute;': 'ó',
 '&uacute;': 'ú', '&ntilde;': 'ñ', '&ccedil;': 'ç', '&uuml;': 'ü', '&ouml;': 'ö', '&auml;': 'ä',
 '&sect;': '§', '&para;': '¶', '&deg;': '°', '&plusmn;': '±', '&times;': '×', '&divide;': '÷',
 '&frac12;': '½', '&frac14;': '¼', '&frac34;': '¾', '&larr;': '←', '&rarr;': '→', '&harr;': '↔',
 '&darr;': '↓', '&uarr;': '↑', '&ne;': '≠', '&le;': '≤', '&ge;': '≥', '&infin;': '∞',
 '&alpha;': 'α', '&beta;': 'β', '&gamma;': 'γ', '&delta;': 'δ', '&pi;': 'π', '&sigma;': 'σ', '&omega;': 'ω',
};
function decodeEntities(value) {
 if (typeof value !== 'string') return value;
 return value.replace(/&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (m, body) => {
  if (body[0] === '#') {
   const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
   return code > 31 && code < 0x110000 ? String.fromCodePoint(code) : '';
  }
  const named = NAMED_ENTITIES['&' + body + ';'];
  return named !== undefined ? named : m;
 });
}
// Word-boundary truncation: never cut a word in half, so long titles end
// on a whole word. Falls back to a hard cut for one long word. (Mirror of
// truncateWord in assets/ui-helpers.mjs, which the CommonJS backend
// cannot import.)
function truncateWord(value, max) {
 const text = String(value ?? '');
 if (text.length <= max) return text;
 const cut = text.lastIndexOf(' ', max);
 if (cut <= 0) return text.slice(0, max) + '…';
 return text.slice(0, cut) + '…';
}
function plain(value) {
 if (typeof value !== 'string') return '';
 return decodeEntities(value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, ' ')).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
}
function cleanText(value) {
 // Control characters stored by the source become one space each, never
 // a replacement glyph; the original punctuation is unrecoverable.
 return String(value ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function normalize(hit) {
 if (!hit || typeof hit !== 'object') return null;
 const id = typeof hit.id === 'number' && Number.isSafeInteger(hit.id) ? String(hit.id) : hit.id;
 if (typeof id !== 'string' || !ID.test(id)) return null;
 const number = typeof hit.number === 'string' && hit.number.trim() ? hit.number.trim() : (typeof hit.oppNumber === 'string' && hit.oppNumber.trim() ? hit.oppNumber.trim() : null);
 if (!number) return null;
 if (typeof hit.title !== 'string' || !hit.title.trim()) return null;
 const status = typeof hit.oppStatus === 'string' ? hit.oppStatus.trim().toLowerCase() : '';
 if (status !== 'posted' && status !== 'forecasted') return null;
 const posted = grantDate(hit.openDate);
 if (!posted) return null;
 const agency = typeof hit.agencyName === 'string' && hit.agencyName.trim() ? hit.agencyName.trim() : (typeof hit.agency === 'string' && hit.agency.trim() ? hit.agency.trim() : (typeof hit.agencyCode === 'string' && hit.agencyCode.trim() ? hit.agencyCode.trim() : 'Agency not supplied'));
 return {id, number: cleanText(decodeEntities(number)).slice(0, 200), title: truncateWord(cleanText(decodeEntities(hit.title)), 500), agency: truncateWord(cleanText(decodeEntities(agency)), 500), posted, deadline: grantDate(hit.closeDate), status, url: DETAIL_PAGE + id, provider: 'grants'};
}
async function cached(c, key, fetcher) {
 let rows;
 try {
  rows = await F.db(c, 'ft_cache?key=eq.' + key + '&expires_at=gt.' + encodeURIComponent(new Date().toISOString()));
 } catch {
  // A cache-read blip is a miss, never a failed feed: the fetch below
  // still runs and the caller still gets a result.
  rows = [];
 }
 if (rows[0]) return {...rows[0].body, cached: true};
 const body = await fetcher();
 // A cache-write blip must not discard a good fetch: the caller already
 // has the result, and the next call simply fetches again.
 try { await kb.rpc(c, 'ft_cache_put', {p_key: key, p_body: body}); } catch { /* Best-effort cache. */ }
 return {...body, cached: false};
}
async function post(c, event, url, body, timeoutMs) {
 let response;
 try {
  response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)});
 } catch { kb.fail(503, 'Grants.gov could not be reached. Please retry later or visit Grants.gov.'); }
 if (!response.ok) kb.fail(response.status === 429 ? 429 : 503, 'Grants.gov could not return grants right now (HTTP ' + response.status + '). Please retry later or visit Grants.gov.');
 if (Number(response.headers.get('content-length')) > MAX_RESPONSE) kb.fail(503, 'The Grants.gov response exceeded the supported size. Visit the original source.');
 let text;
 try { text = await response.text(); } catch { kb.fail(503, 'Grants.gov response was interrupted. Please retry later.'); }
 if (Buffer.byteLength(text) > MAX_RESPONSE) kb.fail(503, 'The Grants.gov response exceeded the supported size. Visit the original source.');
 let parsed;
 try { parsed = JSON.parse(text); } catch { kb.fail(503, 'Grants.gov returned an unsupported response. No grants are implied.'); }
 if (!parsed || typeof parsed !== 'object' || parsed.errorcode !== 0 || !parsed.data || typeof parsed.data !== 'object') kb.fail(503, 'Grants.gov could not return grants right now. Please retry later or visit Grants.gov.');
 return parsed.data;
}
// Admit one grants-feed use against the ft_admit daily budget. The
// shared P0001 mapping in knowledge-base.js says "Knowledge usage or
// retry limit reached.", which is wrong here: the public feed never
// reads an org allowance and never touches AI/knowledge quota, so an
// exhausted grants budget is translated to the grants-specific message
// naming the real limit and its UTC-midnight reset. The handler in
// netlify/functions/grants-opportunities.js translates the same text
// again as defence in depth; this mapping must not move into the
// shared helper, whose other callers rely on it.
// admission is the assistant's shared {done:false} token: the first
// sub-call of a run admits and marks it, later sub-calls skip, so one
// run costs 1 admission, not up to 12. It is marked only after a
// successful admit: a failed admit leaves it unset, so a later sub-call
// retries admission instead of fetching Grants.gov unadmitted (the
// assistant swallows detail failures, so marking before the call
// would let a run bypass the budget entirely). Direct search/detail
// calls pass no token and admit as before.
async function admitGrants(c, caller, admission) {
 if (admission && admission.done) return;
 try {
  await kb.rpc(c, 'ft_admit', {p_ip: caller, p_kind: 'grants', p_limit: GRANTS_DAILY_LIMIT, p_global: GRANTS_DAILY_GLOBAL_LIMIT});
 } catch (e) {
  if (e && e.status === 429) kb.fail(429, GRANTS_LIMIT_MESSAGE);
  throw e;
 }
 if (admission) admission.done = true;
}
async function search(c, event, p, admission) {
 const keyword = p.keyword ?? '', page = p.page ?? 0, cursor = p.cursor ?? null;
 if (typeof keyword !== 'string' || keyword.length > 100 || /[\x00-\x1f]/.test(keyword) || !Number.isInteger(page) || page < 0 || page > 9 || (cursor !== null && (!Number.isInteger(cursor) || cursor < 0 || cursor > 1000))) kb.fail(400, 'Use a keyword up to 100 characters and a supported results page.');
 const start = cursor === null ? page * 25 : cursor;
 const key = F.mac('grants:v2:' + JSON.stringify([keyword, start, new Date().toISOString().slice(0, 10)]));
 const data = await cached(c, key, async () => {
  const caller = event && event.grantAlertsScheduled === true ? F.mac(new Date().toISOString().slice(0, 10) + ':grant-alerts-scheduled') : F.ip(event);
  await admitGrants(c, caller, admission);
  const today = new Date().toISOString().slice(0, 10);
  const yearAgo = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const isOpen = x => x.deadline ? x.deadline >= today : x.posted >= yearAgo;
  // Cursor overfetch (Dec 29, 2026): filtering closed/stale hits out of a
  // single 25-row upstream page left short pages and a next-page offset
  // that skipped nothing but showed holes. Fetch further upstream pages
  // (bounded) until 25 open grants are collected, and return nextCursor
  // pointing at the first unreturned raw hit, so nothing is skipped or
  // repeated between pages.
  const items = [], seen = new Set();
  let total = null, nextCursor = null, record = start;
  for (let batch = 0; batch < 4 && items.length < 25; batch++) {
   const body = {oppStatuses: STATUSES, rows: 25, startRecordNum: record};
   if (keyword.trim()) body.keyword = keyword.trim();
   const d = await post(c, event, SEARCH_URL, body, 12000);
   if (!Array.isArray(d.oppHits)) kb.fail(503, 'Grants.gov returned an unsupported response. No grants are implied.');
   if (Number.isSafeInteger(d.hitCount)) total = d.hitCount;
   let consumed = d.oppHits.length;
   for (let i = 0; i < d.oppHits.length; i++) {
    const item = normalize(d.oppHits[i]);
    if (!item || !isOpen(item) || seen.has(item.id)) continue;
    if (items.length >= 25) { consumed = i; break; }
    seen.add(item.id); items.push(item);
   }
   record += consumed;
   if (d.oppHits.length < 25) { nextCursor = null; break; }
   nextCursor = record;
   if (total !== null && record >= total) { nextCursor = null; break; }
  }
  return {items, total, nextCursor, hasMore: nextCursor !== null, checkedAt: new Date().toISOString()};
 });
 return {...data, notice: SEARCH_NOTICE, guide: GUIDE};
}
async function detail(c, event, value, admission) {
 const id = grantId(value);
 const data = await cached(c, F.mac('grants:detail:' + id), async () => {
  await admitGrants(c, F.ip(event), admission);
  const d = await post(c, event, DETAIL_URL, {opportunityId: Number(id)}, 10000);
  const block = d.synopsis || d.forecast;
  if (!block || typeof block !== 'object') kb.fail(404, 'This grant is not available through Grants.gov right now. Paste the funding opportunity text instead.');
  if (String(d.id) !== id) kb.fail(404, 'This grant was not returned by Grants.gov. Paste the funding opportunity text instead.');
  if (typeof d.opportunityNumber !== 'string' || !d.opportunityNumber.trim() || typeof d.opportunityTitle !== 'string' || !d.opportunityTitle.trim()) kb.fail(404, 'This grant was not returned by Grants.gov. Paste the funding opportunity text instead.');
  const agency = typeof block.agencyName === 'string' && block.agencyName.trim() ? block.agencyName.trim() : (d.agencyDetails && typeof d.agencyDetails.agencyName === 'string' && d.agencyDetails.agencyName.trim() ? d.agencyDetails.agencyName.trim() : (typeof d.owningAgencyCode === 'string' && d.owningAgencyCode.trim() ? d.owningAgencyCode.trim() : 'Agency not supplied'));
  const alns = [...(Array.isArray(d.alns) ? d.alns.map(a => a.alnNumber) : []), ...(Array.isArray(d.cfdas) ? d.cfdas.map(a => a.cfdaNumber) : [])].filter(x => typeof x === 'string' && x.trim()).slice(0, 10);
  let text = plain(block.synopsisDesc || block.description || block.forecastDesc || '');
  let notice = DETAIL_NOTICE;
  if (text.length > 100000) { text = ''; notice += ' The source description exceeds the tool input limit.'; }
  return {item: {id, number: cleanText(decodeEntities(d.opportunityNumber.trim())).slice(0, 200), title: truncateWord(cleanText(decodeEntities(d.opportunityTitle.trim())), 500), agency: truncateWord(cleanText(decodeEntities(agency)), 500), posted: detailDate(block.postingDateStr) || detailDate(block.postingDate), deadline: detailDate(block.responseDate) || detailDate(block.responseDateDesc), status: d.docType === 'forecast' ? 'forecasted' : 'posted', url: DETAIL_PAGE + id, provider: 'grants', awardCeiling: money(block.awardCeiling), awardFloor: money(block.awardFloor), eligibility: typeof block.applicantEligibilityDesc === 'string' ? plain(block.applicantEligibilityDesc).slice(0, 1000) : null, assistanceListings: alns}, text, notice};
 });
 return data;
}
// --- Funder dossier (Feature 2, Dec 8, 2026) ---
// Agency name, award ceiling/floor and eligibility come from the feed
// detail action; past federal awards come from USAspending. The
// USAspending history is cached per agency for 24 hours in ft_cache via
// ft_cache_put_ttl (the shared cached() helper is bound to ft_cache_put
// and its hardcoded 1-hour expiry, and it always caches, while an
// outage must never pin an "unavailable" message for a day, so the
// dossier keeps its own cache path). Only a genuine USAspending result
// is cached: a failed lookup returns available:false without writing,
// and the cache write itself is best effort, so the dossier keeps
// working with fresh lookups until the ft_cache_put_ttl migration is
// applied. The cache key carries the fiscal years, so a new fiscal
// window never reuses last year's history.
const DOSSIER_CACHE_HOURS = 24;
// Dossier history admits exactly once per dossier action, through the
// detail() call in the same action: dossierHistory() performs no
// ft_admit of its own. (It used to admit a second time under the
// 'grants-dossier' kind; one assistant run plus a few dossier clicks
// could then exhaust the small shared daily budget, so the second
// admission is gone. The 20261208050000 migration that added the kind
// stays applied and harmless.) The 24-hour ft_cache history cache
// (ft_cache_put_ttl) is kept, and the cache key uses the mapped
// top-tier agency name so sub-agency spellings share one entry.
async function dossierHistory(c, event, agency, window) {
 const key = F.mac('grants:dossier:' + D.topTierAgency(agency) + ':' + window.fiscalYears.join('-'));
 let rows;
 try {
  rows = await F.db(c, 'ft_cache?key=eq.' + key + '&expires_at=gt.' + encodeURIComponent(new Date().toISOString()));
 } catch {
  // A cache-read blip is a miss, never a failed dossier: fetch below.
  rows = [];
 }
 if (rows[0]) return {...rows[0].body, cached: true};
 let history;
 try {
  history = await D.fetchFunderHistory(agency, window);
 } catch {
  return {available: false, reason: 'Funder history unavailable right now. USAspending could not be reached; try again later.', cached: false};
 }
 try { await kb.rpc(c, 'ft_cache_put_ttl', {p_key: key, p_body: history, p_hours: DOSSIER_CACHE_HOURS}); } catch { /* Best-effort cache: a fresh result is still returned. */ }
 return {...history, cached: false};
}
async function dossier(c, event, value, now, agencyHint) {
 // E2E #8: the dossier used to fetch the Grants.gov detail first and
 // only then the USAspending history, paying both latencies in series
 // (about 60 seconds observed cold). When the caller already knows the
 // agency (feed card or board project), the history starts with the
 // detail instead of after it; the detail still supplies ceiling, floor
 // and eligibility, and a history failure still degrades to detail-only.
 const hint = typeof agencyHint === 'string' && agencyHint.trim() && agencyHint !== 'Agency not supplied' ? agencyHint.trim() : null;
 if (hint) {
  const window = D.fiscalWindow(now);
  const [detailResult, historyResult] = await Promise.allSettled([detail(c, event, value), dossierHistory(c, event, hint, window)]);
  if (detailResult.status !== 'fulfilled') throw detailResult.reason;
  const item = detailResult.value.item;
  const history = historyResult.status === 'fulfilled' ? historyResult.value : {available: false, reason: 'Funder history unavailable right now. Try again later.'};
  return {agency: item.agency, awardCeiling: item.awardCeiling, awardFloor: item.awardFloor, eligibility: item.eligibility, history};
 }
 const d = await detail(c, event, value);
 const item = d.item;
 if (!item.agency || item.agency === 'Agency not supplied') {
  return {agency: item.agency, awardCeiling: item.awardCeiling, awardFloor: item.awardFloor, eligibility: item.eligibility, history: {available: false, reason: 'The Grants.gov record does not name an agency, so past awards cannot be looked up.'}};
 }
 const window = D.fiscalWindow(now);
 // The panel is decoupled from history: a history failure (admission,
 // cache, USAspending, timeout) returns the detail with history marked
 // unavailable, instead of throwing the whole response away. The detail
 // was already fetched inside this call, so ceiling, floor and
 // eligibility still render.
 let history;
 try {
  history = await dossierHistory(c, event, item.agency, window);
 } catch {
  history = {available: false, reason: 'Funder history unavailable right now. Try again later.'};
 }
 return {agency: item.agency, awardCeiling: item.awardCeiling, awardFloor: item.awardFloor, eligibility: item.eligibility, history};
}
// --- Plain-language prospecting assistant (Feature 1, Dec 8, 2026) ---
// Rules-based, explainable matching over the live Grants.gov feed: no
// semantic index, no new AI vendor. Every reason cites the feed field it
// used. Fields the feed does not carry (geography, funding use) are stored
// with the run but never filter and never produce a reason.
const ASSISTANT_MAX_DESCRIPTION = 2000;
const ASSISTANT_MAX_MATCHES = 25;
const ASSISTANT_MAX_DETAILS = 10;
const ASSISTANT_FUNDING_USES = ['Project/Program', 'General Operating', 'Capital', 'Other'];
const ASSISTANT_ORG_TYPES = ['Nonprofit', 'Government', 'Education', 'Other'];
const ASSISTANT_SIZE_BANDS = ['none', 'under-25k', '25k-100k', '100k+'];
const ASSISTANT_SIZE_LABELS = {'under-25k': 'under $25k', '25k-100k': '$25k-$100k', '100k+': '$100k+'};
const ASSISTANT_GEOGRAPHY_KINDS = ['nationwide', 'state', 'county'];
const ASSISTANT_STOPWORDS = new Set('a an and are as at be by can could do for from has have how in into is it its of on or our should the their they this to was we what when where which who will with would you your'.split(' '));
const ASSISTANT_ELIGIBILITY = {
 Nonprofit: {test: /nonprofit|non-profit|501\s*\(c\)/i, label: 'nonprofits'},
 Government: {test: /government|tribal/i, label: 'government applicants'},
 Education: {test: /education|school|university|college|institution of higher education/i, label: 'education applicants'},
};
function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function validLocalToday(value) {
 // A caller-supplied local date (YYYY-MM-DD): the browser's local date,
 // not the server's UTC date. Strictly validated; anything else falls
 // back to the UTC date, never to an invented one.
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
 return new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value ? value : null;
}
function daysUntil(dateStr, today) {
 if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
 // Residual (Dec 9, 2026, agent B): this used the UTC date, so in
 // evening hours the assistant's "Closes in N days" could differ by one
 // from the client-side daysLeft(), which uses the local date. The
 // caller passes its local date; without one, UTC today is the fallback.
 const base = validLocalToday(today);
 let todayUtc;
 if (base) { const [by, bm, bd] = base.split('-').map(Number); todayUtc = Date.UTC(by, bm - 1, bd); }
 else { const now = new Date(); todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()); }
 const [y, m, d] = dateStr.split('-').map(Number);
 return Math.round((Date.UTC(y, m - 1, d) - todayUtc) / 86400000);
}
function deriveKeywords(description) {
 const words = String(description || '').toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];
 const seen = new Set(), out = [];
 for (const w of words) {
  if (w.length < 3 || ASSISTANT_STOPWORDS.has(w) || seen.has(w)) continue;
  seen.add(w); out.push(w);
  if (out.length >= 8) break;
 }
 return out;
}
function suggestProjectName(description) {
 const words = String(description || '').match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];
 const name = words.slice(0, 8).join(' ');
 if (!name) return 'Grant program';
 return name.length > 200 ? name.slice(0, 200).trim() : name;
}
function normalizeAssistantInput(input) {
 if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Describe your program to find matching grants.');
 const description = input.description;
 if (typeof description !== 'string' || !description.trim() || description.length > ASSISTANT_MAX_DESCRIPTION || /[\x00-\x1f]/.test(description)) kb.fail(400, 'Describe your program in up to 2,000 characters.');
 const answers = input.answers === undefined ? {} : input.answers;
 if (!answers || typeof answers !== 'object' || Array.isArray(answers)) kb.fail(400, 'Answer the clarifying questions or skip them.');
 for (const k of Object.keys(answers)) if (!['fundingUse', 'orgType', 'size', 'geography'].includes(k)) kb.fail(400, 'Unexpected assistant answer.');
 const blank = v => v === undefined || v === null || v === '';
 const fundingUse = blank(answers.fundingUse) ? null : answers.fundingUse;
 if (fundingUse !== null && !ASSISTANT_FUNDING_USES.includes(fundingUse)) kb.fail(400, 'Choose a funding use: Project/Program, General Operating, Capital or Other.');
 const orgType = blank(answers.orgType) ? null : answers.orgType;
 if (orgType !== null && !ASSISTANT_ORG_TYPES.includes(orgType)) kb.fail(400, 'Choose an organization type: Nonprofit, Government, Education or Other.');
 let size = blank(answers.size) ? null : answers.size;
 if (size === 'no-minimum' || size === 'no-maximum') size = 'none';
 if (size !== null && !ASSISTANT_SIZE_BANDS.includes(size)) kb.fail(400, 'Choose a grant size band or skip the question.');
 let geography = null;
 const g = answers.geography;
 if (g !== undefined && g !== null && g !== '') {
  if (typeof g === 'string') {
   if (!ASSISTANT_GEOGRAPHY_KINDS.includes(g)) kb.fail(400, 'Choose nationwide, one state or one county.');
   geography = {kind: g, place: null};
  } else if (typeof g === 'object' && !Array.isArray(g)) {
   if (!ASSISTANT_GEOGRAPHY_KINDS.includes(g.kind)) kb.fail(400, 'Choose nationwide, one state or one county.');
   const place = g.place === undefined || g.place === null ? null : g.place;
   if (place !== null && (typeof place !== 'string' || place.length > 200 || /[\x00-\x1f]/.test(place))) kb.fail(400, 'State or county names are up to 200 characters.');
   geography = {kind: g.kind, place: place && place.trim() ? place.trim() : null};
  } else kb.fail(400, 'Choose nationwide, one state or one county.');
 }
 return {description: description.trim(), answers: {fundingUse, orgType, size, geography}};
}
function scoreAssistantItem(item, norm, detail, today) {
 const keywords = deriveKeywords(norm.description);
 const title = String(item.title || ''), agency = String(item.agency || '');
 const titleHits = [], agencyHits = [];
 for (const k of keywords) {
  const re = new RegExp('\\b' + escapeRegExp(k), 'i');
  if (re.test(title)) titleHits.push(k);
  else if (re.test(agency)) agencyHits.push(k);
 }
 const keywordScore = titleHits.length + agencyHits.length;
 const reasons = [];
 if (titleHits.length) reasons.push('Title matches your words: ' + titleHits.join(', '));
 if (agencyHits.length) reasons.push('Agency matches your words: ' + agencyHits.join(', '));
 let eligibilityScore = 0, sizeScore = 0;
 const orgType = norm.answers.orgType;
 if (orgType && ASSISTANT_ELIGIBILITY[orgType] && detail && typeof detail.eligibility === 'string' && ASSISTANT_ELIGIBILITY[orgType].test.test(detail.eligibility)) {
  eligibilityScore = 1;
  reasons.push('Eligibility lists ' + ASSISTANT_ELIGIBILITY[orgType].label);
 }
 const size = norm.answers.size;
 if (size && ASSISTANT_SIZE_LABELS[size] && detail) {
  const ceiling = typeof detail.awardCeiling === 'number' ? detail.awardCeiling : null;
  const floor = typeof detail.awardFloor === 'number' ? detail.awardFloor : null;
  const amount = ceiling !== null ? ceiling : floor;
  const field = ceiling !== null ? 'Award ceiling' : 'Award floor';
  let inside = false;
  if (amount !== null) {
   if (size === 'under-25k') inside = amount <= 25000;
   else if (size === '25k-100k') inside = amount >= 25000 && amount <= 100000;
   else if (size === '100k+') inside = amount >= 100000;
  }
  if (inside) { sizeScore = 1; reasons.push(field + ' $' + amount.toLocaleString('en-US') + ' is inside your ' + ASSISTANT_SIZE_LABELS[size] + ' band'); }
 }
 let deadlineScore = 0;
 const days = daysUntil(item.deadline, today);
 if (days !== null && days >= 0) {
  deadlineScore = 1;
  reasons.push(days === 0 ? 'Closes today' : 'Closes in ' + days + (days === 1 ? ' day' : ' days'));
 }
 return {item, score: keywordScore * 2 + eligibilityScore * 3 + sizeScore * 3 + deadlineScore, reasons, keywordScore, eligibilityScore, sizeScore};
}
function matchAssistant(items, input, detailsById, today) {
 const norm = normalizeAssistantInput(input);
 const details = detailsById && typeof detailsById === 'object' ? detailsById : {};
 const scored = (Array.isArray(items) ? items : []).map(item => scoreAssistantItem(item, norm, details[item.id] || null, today)).filter(x => x.keywordScore > 0 || x.eligibilityScore > 0 || x.sizeScore > 0);
 scored.sort((a, b) => b.score - a.score || (a.item.deadline || '9999').localeCompare(b.item.deadline || '9999') || b.item.posted.localeCompare(a.item.posted));
 return scored.slice(0, ASSISTANT_MAX_MATCHES).map(({item, score, reasons}) => {
  // The detail is already fetched for scoring: merge its ceiling and
  // floor into the returned match, so a saved match carries the award
  // ceiling to the workspace and the board can show the Amount. Without
  // this an assistant-saved grant could never carry a ceiling.
  const merged = {...item};
  const d = details[item.id];
  if (d) {
   if (typeof d.awardCeiling === 'number') merged.awardCeiling = d.awardCeiling;
   if (typeof d.awardFloor === 'number') merged.awardFloor = d.awardFloor;
  }
  return {item: merged, score, reasons};
 });
}
async function assistant(c, event, input) {
 const norm = normalizeAssistantInput(input);
 const keywords = deriveKeywords(norm.description);
 let keyword = keywords.join(' ');
 if (keyword.length > 100) { keyword = keyword.slice(0, 100); const cut = keyword.lastIndexOf(' '); keyword = (cut > 0 ? keyword.slice(0, cut) : keyword).trim(); }
 let items = [];
 // One admission per assistant run (Dec 9, 2026 fix): the shared token
 // below is threaded through every internal search/detail call, so a
 // cold-cache run admits once. Before this, each sub-call admitted on
 // its own — up to 12 admissions for one run — and a fresh run could
 // exhaust the whole per-IP daily budget and leave the feed dead.
 const admission = {done: false};
 if (keyword) items = (await search(c, event, {keyword, page: 0}, admission)).items;
 if (items.length < 5) {
  const blank = await search(c, event, {keyword: '', page: 0}, admission);
  const seen = new Set(items.map(x => x.id));
  for (const x of blank.items) if (!seen.has(x.id)) { seen.add(x.id); items.push(x); }
 }
 // Pass 1 ranks by keyword overlap so the detail fetches stay bounded;
 // detail is cached, so at most ten fetches run per assistant call.
 const pass1 = items.map(item => ({item, kw: scoreAssistantItem(item, norm, null, input.today).keywordScore}));
 pass1.sort((a, b) => b.kw - a.kw || (a.item.deadline || '9999').localeCompare(b.item.deadline || '9999') || b.item.posted.localeCompare(a.item.posted));
 const detailsById = {};
 for (const {item} of pass1.slice(0, ASSISTANT_MAX_DETAILS)) {
  try { const d = await detail(c, event, item.id, admission); detailsById[item.id] = d.item; } catch { /* No detail for this grant: it still scores on keywords and deadline. */ }
 }
 const matches = matchAssistant(items, norm, detailsById, input.today);
 // The project name comes from the best match's opportunity title, not
 // from the user's description: a description-derived name ("We run a
 // housing program for low income") is truncated mid-phrase and says
 // nothing about the grant the project is for (E2E #20). The
 // description-derived name is only the fallback when nothing matched.
 const suggestedName = matches.length ? matches[0].item.title.slice(0, 200) : suggestProjectName(norm.description);
 return {matches, suggestedName, keywords, message: matches.length ? null : 'No grants in the live Grants.gov feed matched your description and answers. Try broader wording or skip more questions.', notice: SEARCH_NOTICE, guide: GUIDE};
}
module.exports = {grantId, grantDate, detailDate, money, plain, decodeEntities, truncateWord, normalize, search, detail, dossier, dossierHistory, DOSSIER_CACHE_HOURS, GRANTS_DAILY_LIMIT, GRANTS_DAILY_GLOBAL_LIMIT, GRANTS_LIMIT_MESSAGE, assistant, matchAssistant, normalizeAssistantInput, deriveKeywords, suggestProjectName, daysUntil, ASSISTANT_MAX_DESCRIPTION, ASSISTANT_MAX_MATCHES, ASSISTANT_MAX_DETAILS, ASSISTANT_FUNDING_USES, ASSISTANT_ORG_TYPES, ASSISTANT_SIZE_BANDS, ASSISTANT_GEOGRAPHY_KINDS, SEARCH_URL, DETAIL_URL, DETAIL_PAGE, GUIDE};
