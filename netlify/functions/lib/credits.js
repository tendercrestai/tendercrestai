const { RequestError } = require('./rfp-security');
const QUOTAS = { 'Pro ($299/mo)': 5, 'Growth ($699/mo)': 20, 'Enterprise ($1,299/mo)': 60, 'Grant Starter ($19/mo)': 1, 'Grant Plus ($49/mo)': 5, 'Grant Pro ($99/mo)': 15 };
const FAILED = new Set(['Failed', 'Quota Exceeded']);
// Single source for the Stripe customer portal login link. The same URL
// is hard-coded as a static link in auth.html and index.html (public
// pages cannot import this module); tests/billing-quota-dec29.test.mjs
// asserts all three stay identical. It is a generic login link: Stripe
// emails a sign-in link to the billing address, so exposing it to the
// signed-in account holder grants nothing by itself.
const PORTAL_URL = 'https://billing.stripe.com/p/login/dRm9AT6PcaJT44U622dby00';
function billingError(status, message, code, billingUrl) {
  const error = new RequestError(status, message);
  if (code) error.code = code;
  if (billingUrl) error.billingUrl = billingUrl;
  return error;
}

function monthlyPeriod(createdTime, now = Date.now()) {
  const origin = new Date(createdTime);
  if (!Number.isFinite(origin.getTime())) return { start: NaN, end: NaN };
  const current = new Date(now);
  let offset = (current.getUTCFullYear() - origin.getUTCFullYear()) * 12 + current.getUTCMonth() - origin.getUTCMonth();
  const boundary = months => {
    const total = origin.getUTCFullYear() * 12 + origin.getUTCMonth() + months;
    const year = Math.floor(total / 12), month = total - year * 12;
    const day = Math.min(origin.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
    return Date.UTC(year, month, day, origin.getUTCHours(), origin.getUTCMinutes(), origin.getUTCSeconds(), origin.getUTCMilliseconds());
  };
  if (boundary(offset) > now && now >= origin.getTime()) offset--;
  // Never grant access before the account was actually created.
  if (now < origin.getTime()) offset = 0;
  return { start: boundary(offset), end: boundary(offset + 1) };
}

// Annual billing periods span a year; the quota window for one is the
// current UTC calendar month inside it, so the monthly allowance resets
// on the 1st. Clipped to the billing period, so a first or last partial
// month starts/ends at the billing boundary.
const ANNUAL_PERIOD_MS = 300 * 86400000;
function calendarMonthWindow(start, end, now) {
  const current = new Date(now);
  const monthStart = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), 1);
  const monthEnd = Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1);
  return { start: Math.max(start, monthStart), end: Math.min(end, monthEnd) };
}

function entitlement(company, now = Date.now()) {
  const fields = company.fields || {};
  const trial = fields.Status === 'Trialing' && !fields['Stripe Subscription ID'];
  const complimentary = fields['Complimentary Access'] === true && fields.Status === 'Active' && !fields['Stripe Subscription ID'];
  const calendar = complimentary ? monthlyPeriod(company.createdTime, now) : null;
  const start = calendar ? calendar.start : Date.parse(fields['Billing Period Start'] || (trial ? company.createdTime : ''));
  const end = calendar ? calendar.end : fields['Billing Period End'] ? Date.parse(fields['Billing Period End']) : trial ? start + 30 * 86400000 : NaN;
  if (!['Active', 'Trialing'].includes(fields.Status)) {
    if (fields.Status === 'Past Due') {
      throw billingError(403, 'Your payment is past due. Update your card in the billing portal to resume drafting and sending.', 'subscription_past_due', PORTAL_URL);
    }
    throw billingError(403, 'Your subscription is inactive. Manage it through the Billing Portal.', 'subscription_required', fields['Stripe Subscription ID'] ? PORTAL_URL : '/pricing');
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new RequestError(503, 'Your billing period needs synchronization. Please contact support.');
  }
  if (now < start || now >= end) {
    // Expired with a paid subscription on file reads as past due (renewal
    // payment pending) and goes straight to the portal; an expired free
    // trial is simply inactive and goes to pricing.
    if (fields['Stripe Subscription ID']) {
      throw billingError(403, 'Your allowance has expired or renewal payment is pending. Update your card in the billing portal.', 'subscription_past_due', PORTAL_URL);
    }
    throw billingError(403, 'Your allowance has expired or renewal payment is pending.', 'subscription_required', '/pricing');
  }
  // Annual subscriptions reset their monthly allowance each calendar month
  // (Dec 4, 2026): the Stripe billing period spans a year, so using it as
  // the quota window would give an annual buyer one monthly allowance for
  // the whole year. The window is the current UTC calendar month, clipped
  // to the billing period, so the allowance resets on the 1st. Monthly,
  // trial and complimentary subscriptions are untouched.
  let window = { start, end };
  if (!calendar && !trial && end - start >= ANNUAL_PERIOD_MS) {
    window = calendarMonthWindow(start, end, now);
  }
  // Legacy unlinked trial (Trialing, no Stripe subscription): 60 credits
  // for 30 days is the historical Enterprise trial and stays for rows
  // with no recorded tier. But a complimentary account left in Trialing
  // status with a recorded lower tier (e.g. Grant Starter) must not mint
  // 60 credits: a recorded Subscription Tier caps the trial quota.
  // Calculated Tier cannot be the signal here: its Airtable formula maps
  // every unlinked Trialing row to Enterprise. Perpetual complimentary
  // access still requires Status Active (product/ops decision, Dec 29
  // 2026): Trialing always expires, complimentary flag or not.
  const recordedTierQuota = QUOTAS[fields['Subscription Tier'] || ''];
  const quota = trial ? (recordedTierQuota || 60) : QUOTAS[fields['Subscription Tier'] || (complimentary ? fields['Calculated Tier'] : '')];
  if (!quota) throw new RequestError(503, 'Your subscription plan needs review.');
  return { start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString(), quota };
}

async function rpc(config, name, body) {
  const response = await fetch(config.url + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: config.serviceKey, Authorization: 'Bearer ' + config.serviceKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new RequestError(503, 'Credit verification is temporarily unavailable.');
  return response.json();
}

// Read existing linked rows in bounded batches. Old submissions without a
// reservation marker remain chargeable; new rows are counted in Postgres only.
// A linked Airtable record that was deleted must not break the usage page:
// count the records that exist and report the missing ones on the result
// (history().missingIds) instead of throwing.
async function history(company, root, headers) {
  const ids = company.fields['Proposals Pipeline'] || [];
  const records = [];
  if (!Array.isArray(ids) || ids.some(id => !/^rec[A-Za-z0-9]+$/.test(id))) {
    throw new RequestError(503, 'Account usage needs review.');
  }
  for (let i = 0; i < ids.length; i += 40) {
    const batch = ids.slice(i, i + 40);
    const query = new URLSearchParams({ filterByFormula: 'OR(' + batch.map(id => "RECORD_ID()='" + id + "'").join(',') + ')' });
    for (const field of ['Created Date', 'Pipeline Status', 'Credit Reservation ID', 'Proposal Name']) query.append('fields[]', field);
    let offset;
    do {
      if (offset) query.set('offset', offset);
      const response = await fetch(root + '/'+require('./billing-source').billingSource().proposals+'?' + query, { headers, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new RequestError(503, 'Account usage is temporarily unavailable.');
      const data = await response.json();
      if (!Array.isArray(data.records)) throw new RequestError(503, 'Account usage needs review.');
      records.push(...data.records);
      offset = data.offset;
    } while (offset);
  }
  const wanted = new Set(ids);
  const seen = new Map();
  for (const record of records) {
    if (!record || typeof record.id !== 'string' || !wanted.has(record.id) || seen.has(record.id)) continue;
    seen.set(record.id, record);
  }
  const found = [...seen.values()];
  const missingIds = ids.filter(id => !seen.has(id));
  if (missingIds.length) {
    console.warn('Account usage: ' + missingIds.length + ' linked proposal record(s) missing for company ' + company.id + '; counting the records that exist.');
  }
  found.missingIds = missingIds;
  return found;
}

// Usage history ledger: one entry per proposal credit, newest first.
// Sources, in priority order per credit:
//  - proposal_credit_reservations (Postgres, the authoritative credit record
//    since Oct 13, 2026): status reserved/queued/uncertain/released.
//  - the linked Airtable Proposals Pipeline row: its Proposal Name labels
//    the job; its Pipeline Status labels legacy rows without a marker.
// A credit is listed once: a reservation and its Airtable row (matched by
// record_id, or by the reservation marker) merge into one entry. Legacy
// Airtable rows without a marker are listed from Airtable alone. No counts
// are invented: entries come only from rows that exist, and a deleted linked
// record is reported as missingLinkedRecords instead of breaking the page.
const LEDGER_PAGE_SIZE = 20;
const LEDGER_MAX_ROWS = 1000;
const LEDGER_EFFECTS = {
  reserved: { effect: 'held', status: 'Credit held — in progress' },
  queued: { effect: 'used', status: 'Credit used' },
  uncertain: { effect: 'held', status: 'Credit held — outcome being verified' },
  released: { effect: 'released', status: 'Credit released' }
};
function ledgerTime(value) { const at = Date.parse(value || ''); return Number.isFinite(at) ? at : 0; }
function mergeLedgerEntries({ reservations = [], submissions = [], uploads = [], pipelineRows = [], period = null }) {
  const subsById = new Map(submissions.map(s => [s.id, s]));
  const uploadsById = new Map(uploads.map(u => [u.id, u]));
  const pipeById = new Map(pipelineRows.map(r => [r.id, r]));
  const pipeByMarker = new Map();
  for (const row of pipelineRows) { const marker = row.fields?.['Credit Reservation ID']; if (typeof marker === 'string' && marker) pipeByMarker.set(marker, row); }
  const inPeriod = date => period ? ledgerTime(date) >= Date.parse(period.start) && ledgerTime(date) < Date.parse(period.end) : null;
  const entries = [];
  const seenPipe = new Set();
  for (const res of reservations) {
    const sub = subsById.get(res.submission_id);
    const pipe = (res.record_id && pipeById.get(res.record_id)) || pipeByMarker.get(res.submission_id);
    if (pipe) seenPipe.add(pipe.id);
    const upload = sub?.document_id ? uploadsById.get(sub.document_id) : null;
    const name = pipe?.fields?.['Proposal Name'] || upload?.file_name || null;
    const mapping = LEDGER_EFFECTS[res.status] || { effect: 'held', status: 'Credit held' };
    entries.push({ date: res.reserved_at || null, label: name || 'Proposal submission', reference: typeof res.submission_id === 'string' ? res.submission_id.slice(0, 8) : '', effect: mapping.effect, status: mapping.status, inCurrentPeriod: inPeriod(res.reserved_at), submissionId: res.submission_id || null });
  }
  for (const row of pipelineRows) {
    if (seenPipe.has(row.id)) continue;
    const fields = row.fields || {};
    const failed = FAILED.has(fields['Pipeline Status']);
    const date = fields['Created Date'] || row.createdTime || null;
    entries.push({ date, label: fields['Proposal Name'] || 'Proposal submission', reference: typeof row.id === 'string' ? row.id.slice(0, 8) : '', effect: failed ? 'failed' : 'used', status: failed ? 'Failed — no credit used' : 'Credit used', inCurrentPeriod: inPeriod(date), submissionId: typeof fields['Credit Reservation ID'] === 'string' ? fields['Credit Reservation ID'] : null });
  }
  entries.sort((a, b) => ledgerTime(b.date) - ledgerTime(a.date) || String(a.reference).localeCompare(String(b.reference)));
  return entries;
}
async function ledger(config, company, user, root, headers, page = 0, now = Date.now()) {
  if (!/^rec[A-Za-z0-9]+$/.test(company.id || '')) throw new RequestError(503, 'Your billing account needs review.');
  if (!Number.isSafeInteger(page) || page < 0 || page > 1000) throw new RequestError(400, 'Invalid ledger page.');
  // History stays readable when the plan is inactive or expired: the period
  // only marks which entries fall in the current billing period, and an
  // unusable period means no entry is marked rather than an error page.
  let period = null;
  try { const ent = entitlement(company, now); period = { start: ent.start, end: ent.end }; } catch { period = null; }
  const serviceHeaders = { apikey: config.serviceKey, Authorization: 'Bearer ' + config.serviceKey };
  const read = async path => {
    const r = await fetch(config.url + '/rest/v1/' + path, { headers: serviceHeaders, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new RequestError(503, 'Usage history is temporarily unavailable.');
    const rows = await r.json();
    if (!Array.isArray(rows)) throw new RequestError(503, 'Usage history needs review.');
    return rows;
  };
  const reservations = await read('proposal_credit_reservations?company_id=eq.' + company.id + '&select=submission_id,user_id,company_id,status,record_id,reserved_at&order=reserved_at.desc&limit=' + LEDGER_MAX_ROWS);
  const submissionIds = [...new Set(reservations.map(r => r.submission_id).filter(id => typeof id === 'string' && id))];
  const submissions = submissionIds.length ? await read('rfp_submissions?id=in.(' + submissionIds.join(',') + ')&user_id=eq.' + user.id + '&select=id,document_id,status,created_at') : [];
  const documentIds = [...new Set(submissions.map(s => s.document_id).filter(id => typeof id === 'string' && id))];
  const uploads = documentIds.length ? await read('rfp_uploads?id=in.(' + documentIds.join(',') + ')&user_id=eq.' + user.id + '&select=id,file_name') : [];
  const pipelineRows = await history(company, root, headers);
  const entries = mergeLedgerEntries({ reservations, submissions, uploads, pipelineRows, period });
  const start = page * LEDGER_PAGE_SIZE;
  return { entries: entries.slice(start, start + LEDGER_PAGE_SIZE), page, hasMore: start + LEDGER_PAGE_SIZE < entries.length, total: entries.length, ...(pipelineRows.missingIds?.length ? { missingLinkedRecords: pipelineRows.missingIds.length } : {}) };
}

async function reserve(config, user, submissionId, company, root, headers) {
  const period = entitlement(company);
  const records = await history(company, root, headers);
  let legacyUsed = 0;
  for (const record of records) {
    const fields = record.fields || {};
    const marker = fields['Credit Reservation ID'];
    if (marker && FAILED.has(fields['Pipeline Status'])) {
      await rpc(config, 'release_failed_credit', {
        p_submission_id: marker, p_company_id: company.id, p_record_id: record.id
      });
    }
    if (!marker && !FAILED.has(fields['Pipeline Status'])) {
      const created = Date.parse(fields['Created Date'] || record.createdTime);
      if (!Number.isFinite(created)) throw new RequestError(503, 'Account usage needs review.');
      if (created >= Date.parse(period.start) && created < Date.parse(period.end)) legacyUsed++;
    }
  }
  const result = await rpc(config, 'reserve_proposal_credit', {
    p_submission_id: submissionId, p_user_id: user.id, p_company_id: company.id,
    p_period_start: period.start, p_period_end: period.end, p_quota: period.quota,
    p_legacy_used: legacyUsed
  });
  if (result.code === 'already_held') throw new RequestError(503, 'Your previous submission credit is still being verified. Please try again shortly.');
  if (result.code === 'quota_exceeded') throw new RequestError(429, 'Your proposal allowance for this billing period has been reached.');
  if (result.code === 'period_expired') throw new RequestError(403, 'Your allowance has expired or renewal payment is pending.');
  if (result.code !== 'reserved') throw new RequestError(503, 'Credit verification needs review.');
}

async function finish(config, submissionId, status, recordId) {
  return rpc(config, 'finish_proposal_credit', {
    p_submission_id: submissionId, p_status: status, p_record_id: recordId || null
  });
}

// Reconcile an 'uncertain' credit reservation: an Airtable insert was
// dispatched but its response was never confirmed, so the credit is held and
// the submission cannot be retried. Release the credit ONLY when no Airtable
// Proposals Pipeline row carries this submission's reservation marker.
// Never releases a reservation whose Airtable record exists.
// Safe degradation: if the release RPC does not exist yet (migration
// 20261115090000 not applied) or any check fails, the credit stays held and
// the caller is told to retry later; nothing user-visible fails and no
// reservation is released on a guess.
async function reconcileUncertain(config, submissionId, root, headers) {
  let reservation;
  try {
    const response = await fetch(config.url + '/rest/v1/proposal_credit_reservations?submission_id=eq.' + submissionId + '&select=submission_id,company_id,status,record_id', {
      headers: { apikey: config.serviceKey, Authorization: 'Bearer ' + config.serviceKey },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return { released: false, reason: 'reservation-unavailable' };
    reservation = (await response.json())[0];
  } catch (error) {
    console.error('Uncertain credit reconciliation: reservation read failed for submission ' + submissionId + '; credit stays held.');
    return { released: false, reason: 'reservation-unavailable' };
  }
  if (!reservation || reservation.status !== 'uncertain') {
    return { released: false, reason: reservation ? 'not-uncertain' : 'not-found' };
  }
  // Belt and braces: a record id on the reservation means the queue row exists.
  if (reservation.record_id) return { released: false, recordExists: true, recordId: reservation.record_id };
  try {
    const query = new URLSearchParams({
      filterByFormula: "{Credit Reservation ID} = '" + submissionId + "'",
      maxRecords: '1'
    });
    const response = await fetch(root + '/' + require('./billing-source').billingSource().proposals + '?' + query, { headers, signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
      console.error('Uncertain credit reconciliation: Airtable check failed for submission ' + submissionId + '; credit stays held.');
      return { released: false, reason: 'airtable-unavailable' };
    }
    const data = await response.json();
    if (Array.isArray(data.records) && data.records.length) {
      return { released: false, recordExists: true, recordId: data.records[0].id };
    }
  } catch (error) {
    console.error('Uncertain credit reconciliation: Airtable check failed for submission ' + submissionId + '; credit stays held.');
    return { released: false, reason: 'airtable-unavailable' };
  }
  try {
    await rpc(config, 'release_uncertain_credit', {
      p_submission_id: submissionId, p_company_id: reservation.company_id
    });
    return { released: true };
  } catch (error) {
    console.error('Uncertain credit reconciliation: release_uncertain_credit unavailable for submission ' + submissionId + ' (migration 20261115090000 may not be applied yet); credit stays held.');
    return { released: false, reason: 'release-unavailable' };
  }
}

// Read-only balance: mirror reservation accounting without reserving/releasing credits.
async function computeSummary(config,company,root,headers,now=Date.now()) {
  if (!/^rec[A-Za-z0-9]+$/.test(company.id||'')) throw new RequestError(503,'Your billing account needs review.');
  const fields=company.fields||{},plan=fields['Subscription Tier']||(fields['Complimentary Access']===true?fields['Calculated Tier']:null);
  let period;
  try { period=entitlement(company,now); } catch(e) {
    if(e.status!==403)throw e;
    // Past due is its own state (direct portal link, no trial offer);
    // lumping it into 'inactive' made the hub offer a fresh trial to a
    // customer who only needs to update a card, and made the workspace
    // banner call cancelled accounts past due.
    const pastDue=e.code==='subscription_past_due';
    return {available:false,state:pastDue?'past_due':'inactive',plan:plan||null,message:e.message,billingUrl:e.billingUrl||(pastDue?PORTAL_URL:'/pricing')};
  }
  const records=await history(company,root,headers);
  const missingLinkedRecords=(records.missingIds||[]).length;
  const failed=new Map(records.filter(r=>FAILED.has(r.fields?.['Pipeline Status'])&&r.fields?.['Credit Reservation ID']).map(r=>[r.fields['Credit Reservation ID'],r.id]));
  let legacyUsed=0;
  for(const r of records){const f=r.fields||{};if(f['Credit Reservation ID']||FAILED.has(f['Pipeline Status']))continue;const at=Date.parse(f['Created Date']||r.createdTime);if(!Number.isFinite(at))throw new RequestError(503,'Account usage needs review.');if(at>=Date.parse(period.start)&&at<Date.parse(period.end))legacyUsed++;}
  let held=0;
  for(let offset=0;offset<10000;offset+=1000){
    const q=new URLSearchParams({company_id:'eq.'+company.id,status:'neq.released',and:'(reserved_at.gte.'+period.start+',reserved_at.lt.'+period.end+')',select:'submission_id,record_id,status',order:'submission_id.asc',limit:'1000',offset:String(offset)});
    const r=await fetch(config.url+'/rest/v1/proposal_credit_reservations?'+q,{headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey},signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw new RequestError(503,'Account usage is temporarily unavailable.');
    const rows=await r.json();if(!Array.isArray(rows))throw new RequestError(503,'Account usage needs review.');
    held+=rows.filter(r=>!(r.status==='queued'&&r.record_id&&failed.get(r.submission_id)===r.record_id)).length;
    if(rows.length<1000){const trial=fields.Status==='Trialing';return {available:true,state:trial?'trial':'active',plan:plan||(trial?'Legacy Enterprise trial':null),allowance:period.quota,used:held+legacyUsed,remaining:Math.max(0,period.quota-held-legacyUsed),periodStart:period.start,periodEnd:period.end,nextResetAt:trial?null:period.end,trialEndsAt:trial?period.end:null,asOf:new Date(now).toISOString(),...(missingLinkedRecords?{missingLinkedRecords}:{})};}
  }
  throw new RequestError(503,'Account usage needs review.');
}

// The usage page is reloaded often and repeats a full Airtable history read
// plus a Postgres scan on every call. Cache a computed balance briefly
// (60 s, per company and billing period) so repeated loads are cheap; a
// balance is at most 60 s stale and never cached across billing periods.
// Failures are never cached. reserve() never reads this cache.
const SUMMARY_CACHE_TTL_MS = 60000;
const summaryCache = new Map();
function clearUsageCache() { summaryCache.clear(); }
async function summary(config,company,root,headers,now=Date.now()) {
  const fields=company.fields||{};
  const cacheKey=[company.id,fields.Status,fields['Complimentary Access']===true?'comp':'',fields['Stripe Subscription ID']?'sub':'',fields['Subscription Tier']||fields['Calculated Tier']||'',fields['Billing Period Start']||'',fields['Billing Period End']||'',company.createdTime||'',new Date(now).getUTCFullYear()+'-'+new Date(now).getUTCMonth()].join('|');
  const cached=summaryCache.get(cacheKey);
  if (cached && now-cached.at<SUMMARY_CACHE_TTL_MS) return cached.value;
  const value=await computeSummary(config,company,root,headers,now);
  summaryCache.set(cacheKey,{at:now,value});
  return value;
}
module.exports = { PORTAL_URL, entitlement, monthlyPeriod, calendarMonthWindow, reserve, finish, rpc, summary, reconcileUncertain, clearUsageCache, ledger, mergeLedgerEntries, LEDGER_PAGE_SIZE };
