// Funder dossier (Feature 2, Dec 8, 2026): past federal awards from the
// agency behind a Grants.gov match, via the public USAspending API
// (no key, no auth). Grants.gov funders are federal agencies, not private
// foundations, so no IRS 990 lookup applies here and none is built.
//
// Verified API facts (Dec 8, 2026): POST
// https://api.usaspending.gov/api/v2/search/spending_by_award/ with
// filters {time_period, award_type_codes, agencies} and fields
// ['Award ID','Recipient Name','Award Amount']; sort 'Award Amount',
// order 'desc', page 1, limit 100. The grants award-type group is
// 02 Block Grant, 03 Formula Grant, 04 Project Grant, 05 Cooperative
// Agreement, F001 Grant, F002 Cooperative Agreement (per the API's own
// group list); contract and grant codes must never be mixed in one
// request. A wrong agency name returns HTTP 200 with an empty results
// array, not an error, so the agency name must match USAspending's
// exact name string and an empty result is reported honestly, never
// as a fabricated match or a zero that looks like a fact.
//
// Totals are exact when the agency has at most DOSSIER_MAX_PAGES * 100
// awards in the window (the search is paged until hasNext is false).
// Above that the totals cover the largest 500 awards and the response
// says so (partial: true). The award count comes from the companion
// spending_by_award_count endpoint, and the median comes from the page
// holding the middle award when sorted ascending, so both stay exact
// even for large agencies. Every USAspending failure throws a plain
// Error; the caller turns it into an available:false history, never a
// failed dossier.
const USASPENDING_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';
const USASPENDING_COUNT_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_award_count/';
const GRANT_AWARD_TYPE_CODES = ['02', '03', '04', '05', 'F001', 'F002'];
const DOSSIER_FIELDS = ['Award ID', 'Recipient Name', 'Award Amount'];
const DOSSIER_SOURCE = 'USAspending API';
const DOSSIER_PAGE_SIZE = 100;
const DOSSIER_MAX_PAGES = 5;
const DOSSIER_TIMEOUT_MS = 10000;
const DOSSIER_MAX_RESPONSE = 2 * 1024 * 1024;
// US federal fiscal year: October 1 to September 30. The window covers
// the last three fiscal years ending at the request date: it starts on
// October 1 two fiscal years back and ends today, so the current fiscal
// year is included to date rather than only completed years.
function fiscalWindow(now) {
 const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
 const year = d.getUTCFullYear(), month = d.getUTCMonth();
 const fy = month >= 9 ? year + 1 : year;
 return {startDate: (fy - 3) + '-10-01', endDate: d.toISOString().slice(0, 10), fiscalYears: [fy - 2, fy - 1, fy]};
}
function fiscalLabel(window) {
 return 'fiscal years ' + window.fiscalYears.join(', ');
}
// Grants.gov names are often sub-agencies (Administration for
// Children and Families under HHS, National Institutes of Health under
// HHS); USAspending only matches its exact top-tier agency name and
// returns HTTP 200 with an empty result set for a non-top-tier name,
// which the panel then reports honestly as "no awards found". Map the
// common sub-agency names to their USAspending top-tier agency before
// querying, so those grants show history instead of an empty result.
// Keys are normalized the same way topTierAgency normalizes its input
// (lowercase, no periods, single spaces); an unmapped name passes
// through unchanged, so a new or renamed agency never breaks the
// lookup, it just falls back to the honest no-awards message.
const SUB_AGENCY_TO_TOP_TIER = {
 'administration for children and families': 'Department of Health and Human Services',
 'national institutes of health': 'Department of Health and Human Services',
 'centers for disease control and prevention': 'Department of Health and Human Services',
 'food and drug administration': 'Department of Health and Human Services',
 'substance abuse and mental health services administration': 'Department of Health and Human Services',
 'health resources and services administration': 'Department of Health and Human Services',
 'agency for healthcare research and quality': 'Department of Health and Human Services',
 'indian health service': 'Department of Health and Human Services',
 'centers for medicare and medicaid services': 'Department of Health and Human Services',
 'office of the assistant secretary for health': 'Department of Health and Human Services',
 'administration for community living': 'Department of Health and Human Services',
 'administration for strategic preparedness and response': 'Department of Health and Human Services',
 'national institute of standards and technology': 'Department of Commerce',
 'national oceanic and atmospheric administration': 'Department of Commerce',
 'economic development administration': 'Department of Commerce',
 'census bureau': 'Department of Commerce',
 'us census bureau': 'Department of Commerce',
 'international trade administration': 'Department of Commerce',
 'minority business development agency': 'Department of Commerce',
 'national telecommunications and information administration': 'Department of Commerce',
 'geological survey': 'Department of the Interior',
 'us geological survey': 'Department of the Interior',
 'bureau of land management': 'Department of the Interior',
 'national park service': 'Department of the Interior',
 'fish and wildlife service': 'Department of the Interior',
 'us fish and wildlife service': 'Department of the Interior',
 'bureau of reclamation': 'Department of the Interior',
 'bureau of indian affairs': 'Department of the Interior',
 'office of surface mining reclamation and enforcement': 'Department of the Interior',
 'federal emergency management agency': 'Department of Homeland Security',
 'us citizenship and immigration services': 'Department of Homeland Security',
 'us customs and border protection': 'Department of Homeland Security',
 'transportation security administration': 'Department of Homeland Security',
 'us coast guard': 'Department of Homeland Security',
 'cybersecurity and infrastructure security agency': 'Department of Homeland Security',
 'federal aviation administration': 'Department of Transportation',
 'federal highway administration': 'Department of Transportation',
 'federal transit administration': 'Department of Transportation',
 'national highway traffic safety administration': 'Department of Transportation',
 'federal railroad administration': 'Department of Transportation',
 'maritime administration': 'Department of Transportation',
 'office of energy efficiency and renewable energy': 'Department of Energy',
 'office of science': 'Department of Energy',
 'national nuclear security administration': 'Department of Energy',
 'office of fossil energy and carbon management': 'Department of Energy',
 'advanced research projects agency-energy': 'Department of Energy',
 'employment and training administration': 'Department of Labor',
 'occupational safety and health administration': 'Department of Labor',
 'wage and hour division': 'Department of Labor',
 'bureau of labor statistics': 'Department of Labor',
 'mine safety and health administration': 'Department of Labor',
 'farm service agency': 'Department of Agriculture',
 'natural resources conservation service': 'Department of Agriculture',
 'forest service': 'Department of Agriculture',
 'rural development': 'Department of Agriculture',
 'national institute of food and agriculture': 'Department of Agriculture',
 'animal and plant health inspection service': 'Department of Agriculture',
 'food and nutrition service': 'Department of Agriculture',
 'agricultural marketing service': 'Department of Agriculture',
 'office of justice programs': 'Department of Justice',
 'national institute of justice': 'Department of Justice',
 'office on violence against women': 'Department of Justice',
 'bureau of justice assistance': 'Department of Justice',
 'office for victims of crime': 'Department of Justice',
 'drug enforcement administration': 'Department of Justice',
 'federal bureau of investigation': 'Department of Justice',
 'office of elementary and secondary education': 'Department of Education',
 'office of postsecondary education': 'Department of Education',
 'institute of education sciences': 'Department of Education',
 'office of special education and rehabilitative services': 'Department of Education',
 'office of career technical and adult education': 'Department of Education',
 'office of public and indian housing': 'Department of Housing and Urban Development',
 'office of community planning and development': 'Department of Housing and Urban Development',
 'office of fair housing and equal opportunity': 'Department of Housing and Urban Development',
 'office of housing': 'Department of Housing and Urban Development',
 'federal housing administration': 'Department of Housing and Urban Development',
 'office of policy development and research': 'Department of Housing and Urban Development',
 'veterans health administration': 'Department of Veterans Affairs',
 'veterans benefits administration': 'Department of Veterans Affairs',
 'national cemetery administration': 'Department of Veterans Affairs',
 'bureau of educational and cultural affairs': 'Department of State',
 'bureau of population refugees and migration': 'Department of State',
 'bureau of democracy human rights and labor': 'Department of State',
 'defense advanced research projects agency': 'Department of Defense',
 'office of the secretary of defense': 'Department of Defense',
 'us army': 'Department of Defense',
 'department of the army': 'Department of Defense',
 'us navy': 'Department of Defense',
 'department of the navy': 'Department of Defense',
 'us air force': 'Department of Defense',
 'department of the air force': 'Department of Defense',
 'us marine corps': 'Department of Defense',
 'defense logistics agency': 'Department of Defense',
 'internal revenue service': 'Department of the Treasury',
 'community development financial institutions fund': 'Department of the Treasury',
};
function normalizeAgencyName(value) {
 return String(value || '').trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
}
function topTierAgency(agency) {
 if (typeof agency !== 'string' || !agency.trim()) return agency;
 return SUB_AGENCY_TO_TOP_TIER[normalizeAgencyName(agency)] || agency.trim();
}
function buildFilters(agency, window) {
 return {
  time_period: [{start_date: window.startDate, end_date: window.endDate}],
  award_type_codes: [...GRANT_AWARD_TYPE_CODES],
  agencies: [{type: 'awarding', tier: 'toptier', name: topTierAgency(agency)}],
 };
}
function buildUsaspendingBody(agency, window, page, order) {
 return {filters: buildFilters(agency, window), fields: [...DOSSIER_FIELDS], sort: 'Award Amount', order: order || 'desc', page: page || 1, limit: DOSSIER_PAGE_SIZE};
}
function buildUsaspendingCountBody(agency, window) {
 return {filters: buildFilters(agency, window)};
}
function round2(value) {
 return Math.round(value * 100) / 100;
}
function normalizeUsaspendingRow(row) {
 if (!row || typeof row !== 'object') return null;
 const amount = row['Award Amount'];
 if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
 const awardId = row['Award ID'];
 const recipient = row['Recipient Name'];
 return {
  awardId: awardId === undefined || awardId === null ? null : String(awardId).slice(0, 200),
  recipient: typeof recipient === 'string' && recipient.trim() ? recipient.trim().slice(0, 500) : 'Recipient not named',
  amount,
 };
}
function medianOf(values) {
 const sorted = [...values].sort((a, b) => a - b);
 const n = sorted.length;
 if (!n) return null;
 const mid = Math.floor(n / 2);
 return n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
// Pure aggregation over normalized rows (any order; the top 5 are picked
// after sorting by amount descending). Empty input is not a zero: it is
// an available:false shape, so the panel says so instead of showing a
// zero that looks like a fact.
function aggregateAwards(rows) {
 const awards = (Array.isArray(rows) ? rows : []).filter(r => r && typeof r.amount === 'number' && Number.isFinite(r.amount));
 if (!awards.length) return {available: false, reason: 'No grant awards from this agency were found in the period.'};
 const sorted = [...awards].sort((a, b) => b.amount - a.amount);
 const total = awards.reduce((sum, a) => sum + a.amount, 0);
 return {
  available: true,
  totalObligations: round2(total),
  awardCount: awards.length,
  medianAward: round2(medianOf(awards.map(a => a.amount))),
  topAwards: sorted.slice(0, 5).map(a => ({awardId: a.awardId, recipient: a.recipient, amount: a.amount})),
 };
}
async function usaspendingPost(url, body, timeoutMs) {
 let response;
 try {
  response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs || DOSSIER_TIMEOUT_MS)});
 } catch { throw new Error('USAspending could not be reached.'); }
 if (!response.ok) throw new Error('USAspending returned HTTP ' + response.status + '.');
 if (Number(response.headers.get('content-length')) > DOSSIER_MAX_RESPONSE) throw new Error('USAspending returned an unsupported response.');
 let text;
 try { text = await response.text(); } catch { throw new Error('USAspending response was interrupted.'); }
 if (Buffer.byteLength(text) > DOSSIER_MAX_RESPONSE) throw new Error('USAspending returned an unsupported response.');
 let parsed;
 try { parsed = JSON.parse(text); } catch { throw new Error('USAspending returned an unsupported response.'); }
 if (!parsed || typeof parsed !== 'object') throw new Error('USAspending returned an unsupported response.');
 return parsed;
}
function hasNext(parsed) {
 return !!(parsed && parsed.page_metadata && parsed.page_metadata.hasNext);
}
function normalizeResults(parsed) {
 if (!parsed || !Array.isArray(parsed.results)) throw new Error('USAspending returned an unsupported response.');
 return parsed.results.map(normalizeUsaspendingRow).filter(Boolean);
}
// 1-based median positions in ascending order; lo and hi are equal for
// an odd count, adjacent for an even one.
function medianPositions(count) {
 return {lo: Math.floor((count + 1) / 2), hi: Math.ceil((count + 1) / 2)};
}
function medianPageRequests(count) {
 const {lo, hi} = medianPositions(count);
 const pages = [...new Set([Math.ceil(lo / DOSSIER_PAGE_SIZE), Math.ceil(hi / DOSSIER_PAGE_SIZE)])];
 return {pages, lo, hi};
}
async function fetchFunderHistory(agency, window) {
 if (typeof agency !== 'string' || !agency.trim()) throw new Error('An agency name is required to look up past awards.');
 const label = fiscalLabel(window);
 const settled = await Promise.allSettled([
  usaspendingPost(USASPENDING_COUNT_URL, buildUsaspendingCountBody(agency, window)),
  usaspendingPost(USASPENDING_URL, buildUsaspendingBody(agency, window, 1, 'desc')),
 ]);
 const countRes = settled[0].status === 'fulfilled' ? settled[0].value : null;
 const firstRes = settled[1].status === 'fulfilled' ? settled[1].value : null;
 // The count is best effort: if the count endpoint fails, the count and
 // the median fall back to what the award pages show, and the panel
 // labels them as partial rather than failing.
 let count = null;
 if (countRes && countRes.results && typeof countRes.results === 'object') {
  const n = countRes.results.grants;
  if (typeof n === 'number' && Number.isFinite(n) && n >= 0) count = Math.floor(n);
 }
 if (!firstRes) throw new Error('USAspending award search failed.');
 const firstRows = normalizeResults(firstRes);
 if (count === 0 && firstRows.length) count = null; // inconsistent count: trust the awards
 if (!firstRows.length) {
  return {available: false, reason: 'No grant awards from this agency were found in ' + label + '. The agency name may not match USAspending records exactly.'};
 }
 let rows = firstRows;
 let complete = !hasNext(firstRes);
 // Round 2 runs in parallel: the remaining descending pages for the
 // totals, plus the ascending page(s) holding the median award when the
 // exact count is known and the totals will be partial.
 const extraPages = [];
 if (!complete) for (let p = 2; p <= DOSSIER_MAX_PAGES; p++) extraPages.push(p);
 let medianPages = [], lo = 0, hi = 0;
 if (!complete && count !== null && count > rows.length) { const m = medianPageRequests(count); medianPages = m.pages; lo = m.lo; hi = m.hi; }
 const batch2 = await Promise.allSettled([
  ...extraPages.map(p => usaspendingPost(USASPENDING_URL, buildUsaspendingBody(agency, window, p, 'desc'))),
  ...medianPages.map(p => usaspendingPost(USASPENDING_URL, buildUsaspendingBody(agency, window, p, 'asc'))),
 ]);
 for (let i = 0; i < extraPages.length; i++) {
  const s = batch2[i];
  if (s.status !== 'fulfilled') break;
  let pageRows;
  try { pageRows = normalizeResults(s.value); } catch { break; }
  if (!pageRows.length) break;
  rows = rows.concat(pageRows);
  if (!hasNext(s.value)) { complete = true; break; }
 }
 let medianAward = null;
 if (complete) {
  medianAward = aggregateAwards(rows).medianAward;
 } else if (medianPages.length) {
  // The median page(s) are ascending and page-aligned: the row for a
  // 1-based position sits at (pos - 1) % 100 inside its page.
  const ascByPage = [];
  for (let i = 0; i < medianPages.length; i++) {
   const s = batch2[extraPages.length + i];
   if (s.status !== 'fulfilled') { ascByPage.length = 0; break; }
   try { ascByPage.push(normalizeResults(s.value)); } catch { ascByPage.length = 0; break; }
  }
  if (ascByPage.length === medianPages.length) {
   const valueAt = pos => {
    const idx = medianPages.indexOf(Math.ceil(pos / DOSSIER_PAGE_SIZE));
    if (idx < 0) return null;
    const row = ascByPage[idx][(pos - 1) % DOSSIER_PAGE_SIZE];
    return row ? row.amount : null;
   };
   const vLo = valueAt(lo), vHi = valueAt(hi);
   if (vLo !== null && vHi !== null) medianAward = round2((vLo + vHi) / 2);
  }
 }
 const agg = aggregateAwards(rows);
 const history = {
  available: true,
  source: DOSSIER_SOURCE,
  fiscalYears: [...window.fiscalYears],
  totalObligations: agg.totalObligations,
  awardCount: count !== null ? count : (complete ? agg.awardCount : null),
  medianAward,
  topAwards: agg.topAwards,
  partial: !complete,
 };
 if (!complete) history.awardsIncluded = rows.length;
 return history;
}
module.exports = {USASPENDING_URL, USASPENDING_COUNT_URL, GRANT_AWARD_TYPE_CODES, DOSSIER_FIELDS, DOSSIER_SOURCE, DOSSIER_PAGE_SIZE, DOSSIER_MAX_PAGES, DOSSIER_TIMEOUT_MS, SUB_AGENCY_TO_TOP_TIER, topTierAgency, fiscalWindow, fiscalLabel, buildUsaspendingBody, buildUsaspendingCountBody, normalizeUsaspendingRow, medianOf, aggregateAwards, medianPositions, fetchFunderHistory};
