const kb = require('./knowledge-base');
const F = require('./free-tools');
const CALENDAR = 'https://pr-webs-vendor.des.wa.gov/bidcalendar.aspx';
const DETAILS = 'https://pr-webs-vendor.des.wa.gov/Search_BidDetails.aspx?ID=';
const MAX_RESPONSE = 4 * 1024 * 1024;
const ID = /^\d{1,12}$/;
const SEARCH_NOTICE = 'Washington solicitation notices from WEBS, the State of Washington\'s procurement portal, listing the public bid calendar\'s first page (soonest-closing first). The calendar states the close date only, with no closing time; a notice that states no readable close date is shown as close date not stated instead of guessing. No estimated value is published by this feed. Results are cached for up to one hour. Full solicitation documents need a free WEBS login. Verify the closing time, amendments, eligibility and documents on the original notice before you act.';
const SEARCH_NOTICE_MULTI = 'Washington solicitation notices from WEBS, the State of Washington\'s procurement portal, listing the public bid calendar\'s soonest-closing notices across {pages} calendar pages. The calendar states the close date only, with no closing time; a notice that states no readable close date is shown as close date not stated instead of guessing. No estimated value is published by this feed. Results are cached for up to one hour. Full solicitation documents need a free WEBS login. Verify the closing time, amendments, eligibility and documents on the original notice before you act.';
const DETAIL_NOTICE = 'This is the public bid calendar summary only, not the full solicitation package. Full solicitation documents need a free WEBS login. Paste or upload the full solicitation and verify the deadline, eligibility and all amendments.';
function websId(value) {
 if (typeof value !== 'string') kb.fail(400, 'Enter a WEBS bid calendar URL or solicitation ID.');
 if (ID.test(value)) return value;
 let u; try { u = new URL(value); } catch { kb.fail(400, 'Use an original WEBS bid details URL.'); }
 const m = u.pathname.match(/^\/Search_BidDetails\.aspx$/);
 const id = u.searchParams.get('ID');
 if (u.protocol !== 'https:' || u.hostname !== 'pr-webs-vendor.des.wa.gov' || u.username || u.password || u.port || !m || !id || !ID.test(id)) kb.fail(400, 'Use an original WEBS bid details URL.');
 return id;
}
function plain(value) {
 if (typeof value !== 'string') return '';
 return value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => { const c = Number(n); return c > 31 && c < 0x110000 ? String.fromCodePoint(c) : ''; }).replace(/&#x([0-9a-fA-F]+);/g, (m, n) => { const c = parseInt(n, 16); return c > 31 && c < 0x110000 ? String.fromCodePoint(c) : ''; }).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
function nthSunday(year, month, n) {
 const first = new Date(Date.UTC(year, month, 1));
 return 1 + ((7 - first.getUTCDay()) % 7) + (n - 1) * 7;
}
function pacificOffsetMinutes(year, month, day) {
 // Pacific daylight time runs from the second Sunday of March through the
 // first Sunday of November; the close date is read at end of day, so the
 // March transition Sunday itself is daylight time and the November
 // transition Sunday itself is standard time.
 const dstStart = nthSunday(year, 2, 2);
 const dstEnd = nthSunday(year, 10, 1);
 const afterStart = month > 2 || (month === 2 && day >= dstStart);
 const beforeEnd = month < 10 || (month === 10 && day < dstEnd);
 return afterStart && beforeEnd ? -420 : -480;
}
function parseCloseDate(value) {
 if (typeof value !== 'string') return null;
 const m = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
 if (!m) return null;
 const month = Number(m[1]), day = Number(m[2]), year = 2000 + Number(m[3]);
 if (month < 1 || month > 12 || year < 2000 || year > 2100) return null;
 if (day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
 const offset = pacificOffsetMinutes(year, month - 1, day);
 return new Date(Date.UTC(year, month - 1, day, 23 - offset / 60, 59, 59)).toISOString();
}
function parseRow(block) {
 const link = block.match(/DetailsHyperlink" href="Search_BidDetails\.aspx\?ID=(\d+)">([^<]+)<\/a>/);
 if (!link) return null;
 const ref = block.match(/Ref#:\s*([^<]+?)\s*<br/i);
 if (!ref) return null;
 const close = block.match(/(\d{1,2})\/(\d{1,2})\/(\d{2})/);
 const desc = block.match(/Ref#:[^<]*<br\s*\/?>([\s\S]*?)(?:<div[^>]*SolicitationsUpdatePanel|<\/td>)/i);
 const contact = block.match(/<\/div>\s*<\/td><td[^>]*>\s*<span[^>]*>([^<]*)<\/span>/);
 // Source titles carry literal "**" markup (e.g. "**LEGAL NOTICE**") and
 // control characters; strip the markup at the source, not in the UI.
 return {id: link[1], title: link[2].replace(/\*\*/g, '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim(), reference: ref[1].replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim(), closeText: close ? close[0] : null, description: desc ? plain(desc[1]).slice(0, 2000) : '', contact: contact ? contact[1].trim() : null, url: DETAILS + link[1]};
}
// ASP.NET postback state for the calendar pager: the grid posts
// __EVENTTARGET=<grid> with __EVENTARGUMENT=Page$N and the viewstate
// chained from the previous response.
function hiddenValue(html, name) {
 const tag = html.match(new RegExp('<input[^>]*name="' + name + '"[^>]*>', 'i'));
 if (!tag) return null;
 const v = tag[0].match(/value="([^"]*)"/i);
 return v ? v[1] : null;
}
function formState(html) {
 return {viewstate: hiddenValue(html, '__VIEWSTATE'), eventvalidation: hiddenValue(html, '__EVENTVALIDATION'), generator: hiddenValue(html, '__VIEWSTATEGENERATOR')};
}
function parsePager(html) {
 const found = {};
 const re = /__doPostBack\('([^']+)','Page\$(\d+)'\)/g;
 let m; while ((m = re.exec(html))) { const n = Number(m[2]); if (Number.isSafeInteger(n)) found[m[1]] = Math.max(found[m[1]] || 1, n); }
 if (found.DataGrid1) return {target: 'DataGrid1', pages: found.DataGrid1};
 const targets = Object.keys(found);
 if (!targets.length) return {target: null, pages: 1};
 return {target: targets[0], pages: found[targets[0]]};
}
function parseCalendar(html) {
 if (typeof html !== 'string' || !/id="DataGrid1"/.test(html)) kb.fail(503, 'The WEBS bid calendar returned an unsupported response. No notices are implied.');
 const grid = html.slice(html.indexOf('id="DataGrid1"'));
 const blocks = grid.split(/<tr class="grid_item(?:_alt)?">/);
 const rows = blocks.slice(1).map(parseRow).filter(Boolean);
 if (!rows.length) kb.fail(503, 'The WEBS bid calendar returned no readable notices. Visit the original source.');
 return rows;
}
function normalize(raw) {
 if (!raw || typeof raw !== 'object') return null;
 if (!ID.test(raw.id) || typeof raw.title !== 'string' || !raw.title) return null;
 return {id: raw.id, reference: typeof raw.reference === 'string' && raw.reference ? raw.reference.slice(0, 200) : null, title: raw.title.slice(0, 500), agency: 'Agency not supplied', posted: null, deadline: parseCloseDate(raw.closeText), url: raw.url, provider: 'webs', description: typeof raw.description === 'string' ? raw.description.slice(0, 2000) : '', contact: typeof raw.contact === 'string' && raw.contact ? raw.contact.slice(0, 200) : null};
}
async function cached(c, key, fetcher) {
 // Best-effort cache (Dec 27, 2026): a cache read/write blip must not
 // 503 a feed whose upstream is healthy.
 let rows = [];
 try { rows = await F.db(c, 'ft_cache?key=eq.' + key + '&expires_at=gt.' + encodeURIComponent(new Date().toISOString())); } catch { /* miss */ }
 if (rows[0]) return {...rows[0].body, cached: true};
 const body = await fetcher();
 try { await kb.rpc(c, 'ft_cache_put', {p_key: key, p_body: body}); } catch { /* serve the fresh fetch anyway */ }
 return {...body, cached: false};
}
async function fetchCalendarHtml(options, fatal) {
 let response;
 try { response = await fetch(CALENDAR, {...options, redirect: 'error', signal: AbortSignal.timeout(30000)}); } catch { if (fatal) kb.fail(503, 'The WEBS bid calendar could not be reached. Please retry later or visit WEBS.'); return null; }
 if (!response.ok) { if (fatal) kb.fail(response.status === 429 ? 429 : 503, 'The WEBS bid calendar could not return notices right now (HTTP ' + response.status + '). Please retry later or visit WEBS.'); return null; }
 if (Number(response.headers.get('content-length')) > MAX_RESPONSE) { if (fatal) kb.fail(503, 'The WEBS bid calendar exceeded the supported size. Visit the original source.'); return null; }
 let text;
 try { text = await response.text(); } catch { if (fatal) kb.fail(503, 'The WEBS bid calendar response was interrupted. Please retry later.'); return null; }
 if (Buffer.byteLength(text) > MAX_RESPONSE) { if (fatal) kb.fail(503, 'The WEBS bid calendar exceeded the supported size. Visit the original source.'); return null; }
 return text;
}
const MAX_CALENDAR_PAGES = 5;
async function fetchCalendar(c, event) {
 await kb.rpc(c, 'ft_admit', {p_ip: F.ip(event), p_kind: 'webs', p_limit: 10, p_global: 50});
 const first = await fetchCalendarHtml({headers: {Accept: 'text/html,application/xhtml+xml'}}, true);
 const rows = parseCalendar(first);
 // E2E audit Dec 9, 2026, finding #7: the lane showed only the first
 // calendar page (25 notices) because the snapshot fetched the calendar
 // once. The calendar is an ASP.NET DataGrid with a numeric pager, so
 // follow it with chained __doPostBack page requests. A page that adds
 // no new rows (a failed postback returns page 1 again) or fails to
 // load ends the walk, so a wrong postback format degrades to the old
 // first-page-only snapshot instead of an error; only page 1 failing
 // is fatal. Capped at 5 calendar pages to bound latency.
 const pager = parsePager(first);
 let calendarPages = 1;
 let state = formState(first);
 const seen = new Set(rows.map(r => r.id));
 if (pager.target && pager.pages > 1 && state.viewstate) {
  for (let page = 2; page <= Math.min(pager.pages, MAX_CALENDAR_PAGES); page++) {
   const body = new URLSearchParams({__EVENTTARGET: pager.target, __EVENTARGUMENT: 'Page$' + page, __VIEWSTATE: state.viewstate});
   if (state.eventvalidation) body.set('__EVENTVALIDATION', state.eventvalidation);
   if (state.generator) body.set('__VIEWSTATEGENERATOR', state.generator);
   const text = await fetchCalendarHtml({method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html,application/xhtml+xml'}, body}, false);
   if (text === null) break;
   let pageRows;
   try { pageRows = parseCalendar(text); } catch { break; }
   const fresh = pageRows.filter(r => !seen.has(r.id));
   if (!fresh.length) break;
   for (const r of fresh) seen.add(r.id);
   rows.push(...fresh);
   calendarPages = page;
   const next = formState(text);
   if (!next.viewstate) break;
   state = next;
  }
 }
 return {rows, calendarPages};
}
async function snapshot(c, event) {
 return cached(c, F.mac('webs:snapshot:v2'), async () => {
  const fetched = await fetchCalendar(c, event);
  const seen = new Set();
  const records = fetched.rows.map(normalize).filter(Boolean).filter(x => { if (seen.has(x.id)) return false; seen.add(x.id); return true; });
  return {records, checkedAt: new Date().toISOString(), calendarPages: fetched.calendarPages};
 });
}
async function search(c, event, p) {
 const keyword = p.keyword ?? '', page = p.page ?? 0;
 if (typeof keyword !== 'string' || keyword.length > 100 || /[\x00-\x1f]/.test(keyword) || !Number.isInteger(page) || page < 0 || page > 9) kb.fail(400, 'Use a keyword up to 100 characters and a supported results page.');
 const data = await snapshot(c, event);
 const open = data.records.filter(x => !x.deadline || Date.parse(x.deadline) >= Date.now());
 const needle = keyword.trim().toLocaleLowerCase('en-US');
 const matched = open.filter(x => !needle || [x.title, x.agency, x.reference || '', x.description || ''].join(' ').toLocaleLowerCase('en-US').includes(needle));
 matched.sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999') || a.id.localeCompare(b.id));
 return {items: matched.slice(page * 25, page * 25 + 25), page, hasMore: matched.length > (page + 1) * 25, total: matched.length, checkedAt: data.checkedAt, cached: data.cached, notice: data.calendarPages > 1 ? SEARCH_NOTICE_MULTI.replace('{pages}', String(data.calendarPages)) : SEARCH_NOTICE};
}
async function detail(c, event, value) {
 const id = websId(value);
 const data = await cached(c, F.mac('webs:detail:' + id), async () => {
  const item = (await snapshot(c, event)).records.find(x => x.id === id);
  if (!item) kb.fail(404, 'This Washington opportunity is not in the current WEBS bid calendar. It may have closed or changed. Paste or upload the original solicitation instead.');
  let text = item.title + '\nReference: ' + (item.reference || 'Not supplied') + '\nClose date: ' + (item.deadline ? new Date(item.deadline).toLocaleDateString('en-US', {timeZone: 'America/Los_Angeles'}) : 'not stated') + '\n' + (item.description || '');
  if (item.contact) text += '\nContact: ' + item.contact;
  let notice = DETAIL_NOTICE;
  if (text.length > 100000) { text = ''; notice += ' The source description exceeds the tool input limit.'; }
  return {item, text, notice};
 });
 return data;
}
module.exports = {websId, parseCloseDate, parseRow, parseCalendar, parsePager, formState, plain, normalize, search, detail, CALENDAR, DETAILS};
