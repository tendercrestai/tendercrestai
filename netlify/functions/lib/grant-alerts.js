// Saved searches and daily email alerts for new Grants.gov matches
// (Feature 5, Dec 8, 2026).
//
// A saved search stores the feed keyword plus the page filters (sort
// order and geography). Geography is recorded but never filters: the
// Grants.gov feed carries no state or county per grant, exactly as the
// prospecting assistant already records geography without filtering on
// it. New matches are compared by opportunity number against
// last_seen_notice_ids from the previous run.
//
// The daily runner emails at most one alert per saved search per day,
// at most 5 alert emails per organization per day, and nothing when a
// run finds no new matches. The first run of a search has no previous
// run, so every match on that first page is new and is emailed (up to
// the 10 listed); the run then records what it saw, so the second run
// only emails genuinely new arrivals. A run that cannot reach the feed
// or cannot send the email updates nothing, so the next day retries
// with the same baseline instead of silently dropping the new matches.
//
// Alerts reuse the Resend sender (hello@tendercrestai.com) and the same
// org-level grant-reminders toggle (kb_organizations.
// grant_reminders_enabled) as the Feature 4 deadline reminders. The
// unsubscribe link is the same shape Feature 4 implemented: a link to
// the project Overview, where the toggle lives. There is no
// one-click unauthenticated toggle-off endpoint, for alerts or for
// reminders, so none is invented here.
//
// The runner calls the live feed through G.search with the scheduled
// caller flag, so it admits under the grants ft_admit budget (10 per
// caller, 50 shared per UTC day) like any other feed caller; a cache
// hit admits nothing. It never bypasses the rate limit. No allowance
// or quota change: saved searches and alerts do not consume allowance.
const kb = require('./knowledge-base');
const F = require('./free-tools');
const G = require('./grants-opportunities');
const S = require('./proposal-service');
const MAX_SAVED_SEARCHES = 20;
const MAX_ALERT_EMAILS_PER_ORG_PER_DAY = 5;
const MAX_LISTED_MATCHES = 10;
const ALERT_SENDER = 'TenderCrest AI <hello@tendercrestai.com>';
const ORIGIN_PATTERN = /^https:\/\/(?:www\.tendercrestai\.com|[a-z0-9-]+\.netlify\.app)$/;
const SORTS = ['posted', 'deadline'];
const GEOGRAPHY_KINDS = ['nationwide', 'state', 'county'];
function dayKey(date) { return new Date(date).toISOString().slice(0, 10); }
function normalizeSavedSearchFilters(filters) {
 if (filters === undefined || filters === null) return {sort: 'posted', geography: null};
 if (!filters || typeof filters !== 'object' || Array.isArray(filters)) kb.fail(400, 'Saved search filters must be an object.');
 for (const k of Object.keys(filters)) if (!['sort', 'geography'].includes(k)) kb.fail(400, 'Unexpected saved search filter.');
 const sort = filters.sort === undefined || filters.sort === null ? 'posted' : filters.sort;
 if (!SORTS.includes(sort)) kb.fail(400, 'Choose newest posted first or close date first.');
 let geography = null;
 const g = filters.geography;
 if (g !== undefined && g !== null) {
  if (typeof g === 'string') {
   if (!GEOGRAPHY_KINDS.includes(g)) kb.fail(400, 'Choose nationwide, one state or one county.');
   geography = {kind: g, place: null};
  } else if (typeof g === 'object' && !Array.isArray(g)) {
   if (!GEOGRAPHY_KINDS.includes(g.kind)) kb.fail(400, 'Choose nationwide, one state or one county.');
   const place = g.place === undefined || g.place === null ? null : g.place;
   if (place !== null && (typeof place !== 'string' || place.length > 200 || /[\x00-\x1f]/.test(place))) kb.fail(400, 'State or county names are up to 200 characters.');
   geography = {kind: g.kind, place: g.kind === 'nationwide' ? null : (place && place.trim() ? place.trim() : null)};
  } else kb.fail(400, 'Choose nationwide, one state or one county.');
 }
 return {sort, geography};
}
function normalizeSavedSearch(input) {
 if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Save a search with a name and a keyword.');
 const name = input.name;
 if (typeof name !== 'string' || !name.trim() || name.trim().length > 200) kb.fail(400, 'Saved search names are 1 to 200 characters.');
 const keyword = input.keyword === undefined || input.keyword === null ? '' : input.keyword;
 if (typeof keyword !== 'string' || keyword.length > 100 || /[\x00-\x1f]/.test(keyword)) kb.fail(400, 'Saved search keywords are up to 100 characters.');
 return {name: name.trim(), keyword, filters: normalizeSavedSearchFilters(input.filters)};
}
function normalizeSearchName(name) {
 if (typeof name !== 'string' || !name.trim() || name.trim().length > 200) kb.fail(400, 'Saved search names are 1 to 200 characters.');
 return name.trim();
}
// Alert settings per saved search (Dec 9, 2026, E2E #14): a search can
// be paused (no alert emails until resumed; the alert history is kept,
// so resuming does not re-email old matches) and its frequency can be
// daily or weekly. Weekly alerts go out on one weekday (0 Sunday to 6
// Saturday), chosen when weekly is picked. Daily ignores the weekday.
function normalizeSavedSearchSettings(input) {
 if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Save alert settings with a pause state and a frequency.');
 const paused = input.paused;
 if (typeof paused !== 'boolean') kb.fail(400, 'Pause must be true or false.');
 const frequency = input.frequency;
 if (frequency !== 'daily' && frequency !== 'weekly') kb.fail(400, 'Choose daily or weekly alerts.');
 const weekday = input.weekday;
 if (frequency === 'weekly') {
  if (!Number.isSafeInteger(weekday) || weekday < 0 || weekday > 6) kb.fail(400, 'Choose a weekday for weekly alerts.');
  return {paused, frequency, weekday};
 }
 if (weekday !== undefined && weekday !== null) kb.fail(400, 'Daily alerts have no weekday.');
 return {paused, frequency, weekday: null};
}
function newMatches(items, lastSeen) {
 const seen = new Set(Array.isArray(lastSeen) ? lastSeen.filter(x => typeof x === 'string') : []);
 return (Array.isArray(items) ? items : []).filter(x => x && typeof x.number === 'string' && x.number && !seen.has(x.number));
}
function feedUrl(origin, keyword) {
 return origin + '/opportunities/grants' + (keyword ? '?keyword=' + encodeURIComponent(keyword) : '');
}
function formatCloseDate(item) {
 return typeof item.deadline === 'string' && item.deadline ? item.deadline : 'Close date not stated';
}
function buildAlertEmail(search, matches, origin) {
 const total = matches.length;
 const listed = matches.slice(0, MAX_LISTED_MATCHES);
 const lines = [total + (total === 1 ? ' new grant matched' : ' new grants matched') + ' your saved search "' + search.name + '".'];
 for (const item of listed) lines.push('- ' + item.title + ' (' + item.agency + ') - Close date: ' + formatCloseDate(item) + ' - ' + item.url);
 if (total > listed.length) lines.push('And ' + (total - listed.length) + ' more new matches. See the full results: ' + feedUrl(origin, search.keyword));
 else lines.push('See the full results: ' + feedUrl(origin, search.keyword));
 lines.push('Pause this search or change its frequency on the Grants.gov feed. You can also turn off grant email alerts for this organization in the project Overview: ' + origin + '/workspace.html');
 return {subject: 'TenderCrest AI: ' + total + (total === 1 ? ' new grant for ' : ' new grants for ') + '"' + search.name + '"', text: lines.join('\n')};
}
async function run(config, deps = {}) {
 const now = deps.now || new Date();
 const db = deps.db || S.db;
 const rpc = deps.rpc || S.rpc;
 const searchFn = deps.searchFn || ((c, event, p) => G.search(c, event, p));
 const send = deps.send || fetch;
 if (!F.enabled()) return {disabled: true, searched: 0, sent: 0, skipped: 0, failed: 0};
 const today = dayKey(now);
 const orgRows = await db(config, 'kb_organizations?select=id,grant_reminders_enabled');
 const orgEnabled = new Map((Array.isArray(orgRows) ? orgRows : []).map(o => [o.id, o.grant_reminders_enabled !== false]));
 const searches = await db(config, 'grant_saved_searches?select=*&order=created_at.asc&limit=500');
 const sentByOrg = new Map();
 let searched = 0, sent = 0, skipped = 0, failed = 0;
 for (const search of Array.isArray(searches) ? searches : []) {
  if (orgEnabled.get(search.org_id) === false) { skipped++; continue; }
  if (search.paused === true) { skipped++; continue; }
  // Weekly searches send only on their weekday (UTC day); other days
  // skip without touching last_run_at, so nothing is consumed.
  if (search.frequency === 'weekly' && Number.isSafeInteger(search.alert_weekday) && search.alert_weekday !== now.getUTCDay()) { skipped++; continue; }
  if (search.last_run_at && dayKey(search.last_run_at) === today) { skipped++; continue; }
  if ((sentByOrg.get(search.org_id) || 0) >= MAX_ALERT_EMAILS_PER_ORG_PER_DAY) { skipped++; continue; }
  let result;
  try {
   result = await searchFn(config, {grantAlertsScheduled: true}, {keyword: typeof search.keyword === 'string' ? search.keyword : '', page: 0});
  } catch { failed++; continue; }
  searched++;
  const items = Array.isArray(result.items) ? result.items.filter(x => x && typeof x.number === 'string' && x.number) : [];
  const currentNumbers = items.map(x => x.number);
  const fresh = newMatches(items, search.last_seen_notice_ids);
  if (!fresh.length) {
   try { await db(config, 'grant_saved_searches?id=eq.' + search.id, {method: 'PATCH', body: {last_run_at: now.toISOString(), last_seen_notice_ids: currentNumbers}}); }
   catch { failed++; }
   continue;
  }
  let email = null;
  try { email = await rpc(config, 'grant_alert_target', {p_user: search.user_id}); } catch { email = null; }
  if (typeof email !== 'string' || !email) { skipped++; continue; }
  const origin = process.env.PROPOSAL_PUBLIC_ORIGIN;
  if (!origin || !ORIGIN_PATTERN.test(origin) || !process.env.RESEND_API_KEY) { failed++; continue; }
  const {subject, text} = buildAlertEmail(search, fresh, origin);
  let delivered = false;
  try {
   const r = await send('https://api.resend.com/emails', {method: 'POST', headers: {Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json', 'Idempotency-Key': 'grant-alert-' + search.id + '-' + today}, body: JSON.stringify({from: ALERT_SENDER, to: [email], subject, text}), signal: AbortSignal.timeout(15000)});
   if (r.ok) { const receipt = await r.json(); delivered = typeof receipt.id === 'string' && !!receipt.id; }
  } catch { delivered = false; }
  if (!delivered) { failed++; continue; }
  try { await db(config, 'grant_saved_searches?id=eq.' + search.id, {method: 'PATCH', body: {last_run_at: now.toISOString(), last_seen_notice_ids: currentNumbers}}); }
  catch { failed++; continue; }
  sent++;
  sentByOrg.set(search.org_id, (sentByOrg.get(search.org_id) || 0) + 1);
 }
 return {disabled: false, searched, sent, skipped, failed};
}
module.exports = {MAX_SAVED_SEARCHES, MAX_ALERT_EMAILS_PER_ORG_PER_DAY, MAX_LISTED_MATCHES, ALERT_SENDER, dayKey, normalizeSavedSearchFilters, normalizeSavedSearch, normalizeSearchName, normalizeSavedSearchSettings, newMatches, feedUrl, buildAlertEmail, run};
