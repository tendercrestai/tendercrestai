const crypto = require('node:crypto');
const ROOT = 'https://api.airtable.com/v0/appsaqdp3UZdhB2VH/tbliWnP6ThqA02G5L';
const PLANS = {
  price_1UJqs7FinOspVJZ4xHjda0xZ: ['Pro ($299/mo)', 29900],
  price_1UJquQFinOspVJZ4MQWPDG5c: ['Growth ($699/mo)', 69900],
  price_1UJqwTFinOspVJZ4VPhpCVcG: ['Enterprise ($1,299/mo)', 129900],
  price_1UfZQtFinOspVJZ4GAFUfR9E: ['Grant Starter ($19/mo)', 1900],
  price_1UfZQtFinOspVJZ4VRoOq73B: ['Grant Plus ($49/mo)', 4900],
  price_1UfZQtFinOspVJZ4xeJ09OEA: ['Grant Pro ($99/mo)', 9900],
  // Annual grant prices (Dec 4, 2026): without these, an annual purchase
  // hit "Unsupported price requires review" -> 503 -> Stripe retried
  // forever and the buyer got no account. The tier label is the monthly
  // equivalent on purpose: credits.js QUOTAS is keyed by this label and
  // the Airtable Subscription Tier choices already contain it, so the
  // buyer gets the monthly allowance. Amount Paid is the annual amount
  // in minor units (19200 = $192/yr), matching the legacy representation.
  // Annual quota (Dec 4, 2026, Archit's decision: monthly reset): the
  // Stripe billing period for annual is 1 year, but credits.js
  // entitlement() windows an annual subscription to the current calendar
  // month, so the monthly quota (1/5/15) resets on the 1st.
  price_1Ufb7KFinOspVJZ4ZIpRRDKf: ['Grant Starter ($19/mo)', 19200],
  price_1Ufb7QFinOspVJZ4spWD0MDw: ['Grant Plus ($49/mo)', 49200],
  price_1Ufb7RFinOspVJZ48hJdfj6j: ['Grant Pro ($99/mo)', 98400]
};
// Plan resolution falls back to lookup_key and amount+interval so
// recreating a price in Stripe can never strand a paying customer on
// permanent 503s (verified Dec 27, 2026: live prices match PLANS).
// Every fallback must also match currency (usd) and billing interval:
// a same-amount price in another currency or interval is a different
// product and must never resolve to a TenderCrest plan (Dec 27 audit).
const LOOKUP_PLANS = {
  pro: ['Pro ($299/mo)', 29900], growth: ['Growth ($699/mo)', 69900],
  enterprise: ['Enterprise ($1,299/mo)', 129900],
  'grant-starter': ['Grant Starter ($19/mo)', 1900],
  'grant-plus': ['Grant Plus ($49/mo)', 4900],
  'grant-pro': ['Grant Pro ($99/mo)', 9900],
  'grant-starter-annual': ['Grant Starter ($19/mo)', 19200],
  'grant-plus-annual': ['Grant Plus ($49/mo)', 49200],
  'grant-pro-annual': ['Grant Pro ($99/mo)', 98400]
};
const AMOUNT_PLANS = {
  '29900:month': ['Pro ($299/mo)', 29900], '69900:month': ['Growth ($699/mo)', 69900],
  '129900:month': ['Enterprise ($1,299/mo)', 129900],
  '1900:month': ['Grant Starter ($19/mo)', 1900], '4900:month': ['Grant Plus ($49/mo)', 4900],
  '9900:month': ['Grant Pro ($99/mo)', 9900],
  '19200:year': ['Grant Starter ($19/mo)', 19200], '49200:year': ['Grant Plus ($49/mo)', 49200],
  '98400:year': ['Grant Pro ($99/mo)', 98400]
};
function resolvePlan(price) {
  if (!price) return null;
  const interval = price.recurring && price.recurring.interval;
  const intervalCount = price.recurring && price.recurring.interval_count;
  if (intervalCount !== undefined && intervalCount !== 1) return null;
  if (PLANS[price.id]) {
    // Exact known price ID, but never honor it in another currency.
    if (price.currency !== undefined && price.currency !== 'usd') return null;
    return PLANS[price.id];
  }
  if (price.currency !== 'usd') return null;
  const byLookup = typeof price.lookup_key === 'string' && LOOKUP_PLANS[price.lookup_key];
  if (byLookup && price.unit_amount === byLookup[1]) {
    const expectedInterval = price.lookup_key.endsWith('-annual') ? 'year' : 'month';
    if (interval === expectedInterval) return byLookup;
  }
  const byAmount = AMOUNT_PLANS[price.unit_amount + ':' + interval];
  if (byAmount) return byAmount;
  return null;
}
// Includes invoice.payment_action_required so SCA/3-D Secure renewals
// sync promptly instead of waiting for a later subscription event, and
// paused/resumed so collection pauses are reflected (Dec 27 audit).
// NOTE: the Stripe dashboard webhook endpoint must also subscribe to
// these event types; that is a dashboard setting, not code.
const EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'customer.subscription.paused', 'customer.subscription.resumed', 'invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required']);
const response = (statusCode, message) => ({statusCode, headers:{'Content-Type':'application/json','Cache-Control':'no-store'},body:JSON.stringify({message})});
const id = value => typeof value === 'string' ? value : value?.id;
// Structured review log: internal IDs and reason only, never email or
// other customer data. Permanent conflicts are logged here and answered
// 200 so one bad record can never freeze the endpoint into Stripe
// disabling it; transient upstream failures still throw -> 503 retry.
function review(flag, detail) {
  console.error(JSON.stringify({event:'billing_review', flag, ...detail}));
}
function verified(body, signature, secret) {
  const parts = String(signature || '').split(',').map(x=>x.split('='));
  const timestamp = parts.find(x=>x[0]==='t')?.[1];
  if (!/^\d+$/.test(timestamp || '') || Math.abs(Date.now()/1000-Number(timestamp))>300) return false;
  const expected = crypto.createHmac('sha256',secret).update(timestamp+'.'+body).digest();
  return parts.filter(x=>x[0]==='v1').some(x=>/^[a-f0-9]{64}$/i.test(x[1]||'') && crypto.timingSafeEqual(expected,Buffer.from(x[1],'hex')));
}
async function request(url, options) {
  const res=await fetch(url,{...options,signal:AbortSignal.timeout(10000)});
  if(!res.ok) throw new Error('Upstream request failed');
  return res.json();
}
exports.handler = async event => {
  if(event.httpMethod!=='POST') return response(405,'Method not allowed');
  let source;try{source=require('./lib/billing-source').billingSource();}catch{return response(503,'Billing environment needs review');}
  const isTest=source.test,ROOT=source.root+'/'+source.company;
  const STRIPE_WEBHOOK_SECRET=isTest?process.env.STRIPE_TEST_WEBHOOK_SECRET:process.env.STRIPE_WEBHOOK_SECRET,STRIPE_READ_KEY=isTest?process.env.STRIPE_TEST_KEY:process.env.STRIPE_READ_KEY,AIRTABLE_PAT=source.pat;
  if(!STRIPE_WEBHOOK_SECRET || !STRIPE_READ_KEY || !AIRTABLE_PAT) return response(503,'Billing synchronization is not configured');
  const raw=event.isBase64Encoded ? Buffer.from(event.body||'','base64') : Buffer.from(event.body||'','utf8');
  if(raw.length>1000000) return response(413,'Request too large');
  const signature=Object.entries(event.headers||{}).find(([key])=>key.toLowerCase()==='stripe-signature')?.[1];
  if(!verified(raw,signature,STRIPE_WEBHOOK_SECRET)) return response(400,'Invalid signature');
  let hook;
  try {hook=JSON.parse(raw.toString('utf8'));} catch {return response(400,'Invalid payload');}
  if(hook.livemode!==!isTest) return response(400,'Billing event mode must match the deployment');
  if(!EVENTS.has(hook.type)) return response(200,'Event ignored');
  try {
    const object=hook.data?.object;
    const subscriptionId=hook.type.startsWith('customer.subscription.') ? object?.id : id(object?.subscription) || id(object?.parent?.subscription_details?.subscription);
    if(!subscriptionId || !/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) return response(200,'No subscription to synchronize');
    const stripe = path => request('https://api.stripe.com/v1/'+path,{headers:{Authorization:'Bearer '+STRIPE_READ_KEY,'Stripe-Version':'2026-08-26.dahlia'}});
    // Fetch current Stripe state: event order and retries never dictate entitlements.
    const sub=await stripe('subscriptions/'+encodeURIComponent(subscriptionId)+'?expand%5B%5D=latest_invoice');
    if(sub.livemode!==!isTest || id(sub.customer) === undefined) throw new Error('Unexpected subscription');
    const customerId=id(sub.customer);
    const customer=await stripe('customers/'+encodeURIComponent(customerId));
    if(customer.deleted || !customer.email) throw new Error('Billing customer requires review');
    const items=sub.items?.data||[];
    const testPlan=isTest&&sub.metadata?.tendercrest_test==='true'&&{pro:['Pro ($299/mo)',29900],growth:['Growth ($699/mo)',69900],enterprise:['Enterprise ($1,299/mo)',129900],'grant-starter':['Grant Starter ($19/mo)',1900],'grant-plus':['Grant Plus ($49/mo)',4900],'grant-pro':['Grant Pro ($99/mo)',9900],'grant-starter-annual':['Grant Starter ($19/mo)',19200],'grant-plus-annual':['Grant Plus ($49/mo)',49200],'grant-pro-annual':['Grant Pro ($99/mo)',98400]}[sub.metadata?.tendercrest_plan];
    // Multi-item subscriptions (e.g. a plan plus an add-on line) must not
    // 503 forever: pick the item that resolves to a known plan. If
    // several items resolve, the highest-amount known plan is the main
    // plan and the rest are flagged for review.
    const knownItems=items.filter(item=>item.quantity===1).map(item=>{
      const price=item.price;
      const plan=isTest
        ? (testPlan&&price?.currency==='usd'&&price.unit_amount===testPlan[1]&&(price.recurring?.interval==='month'||price.recurring?.interval==='year')&&price.recurring?.interval_count===1 ? testPlan : null)
        : resolvePlan(price);
      return plan ? {item,plan} : null;
    }).filter(Boolean);
    if(!knownItems.length) throw new Error('Unsupported price requires review');
    knownItems.sort((a,b)=>b.plan[1]-a.plan[1]);
    const {item,plan}=knownItems[0];
    const reviewFlags=[];
    if(items.length>1) { reviewFlags.push('multi_item_subscription'); review('multi_item_subscription',{subscriptionId,itemCount:items.length,knownItems:knownItems.length}); }
    // Trial eligibility must stop at Stripe's trial_end, even when the item
    // reports a longer billing interval. Renewal then uses the paid interval.
    const periodStart = sub.status==='trialing' ? sub.trial_start : item.current_period_start;
    const periodEnd = sub.status==='trialing' ? sub.trial_end : item.current_period_end;
    if (!Number.isInteger(periodStart) || !Number.isInteger(periodEnd) || periodEnd <= periodStart) throw new Error('Billing period requires review');
    const enabled=['active','trialing'].includes(sub.status);
    const paid=sub.latest_invoice?.paid===true || sub.latest_invoice?.status==='paid';
    // A paid Checkout event alone never grants an unpaid/currently inactive subscription.
    // pause_collection stays 'Past Due': access is cut while collection is
    // paused, and no verified Airtable 'Paused' Status choice exists yet;
    // writing an unknown choice with typecast:false would fail the PATCH
    // and freeze sync. Add the choice in Airtable before relabeling.
    const state=sub.pause_collection ? 'Past Due' : sub.status==='trialing' ? 'Trialing' : sub.status==='active' && paid ? 'Active' : ['past_due','unpaid','active','paused'].includes(sub.status) ? 'Past Due' : 'Canceled';
    if(enabled) {
      // Double-completed abandoned checkouts can leave two active/trialing
      // subscriptions on one customer. Freezing on 503 punished the paying
      // customer; instead sync only the winning subscription (paid/active
      // first, then newest) and flag the duplicate for manual
      // cancel/refund review. No subscription is auto-canceled here:
      // canceling/refunding is a money decision for a human.
      const all=await stripe('subscriptions?customer='+encodeURIComponent(customerId)+'&status=all&limit=100');
      const live=(Array.isArray(all.data)?all.data:[]).filter(s=>['active','trialing'].includes(s.status));
      if(all.has_more) { reviewFlags.push('subscription_list_truncated'); review('subscription_list_truncated',{customerId}); }
      if(live.length>1) {
        const winner=[...live].sort((a,b)=>(a.status==='active'?0:1)-(b.status==='active'?0:1)||(b.created||0)-(a.created||0)||String(b.id).localeCompare(String(a.id)))[0];
        reviewFlags.push('duplicate_active_subscriptions');
        review('duplicate_active_subscriptions',{customerId,winnerSubscriptionId:winner.id,subscriptionIds:live.map(s=>s.id)});
        if(winner.id!==subscriptionId && live.some(s=>s.id===subscriptionId)) return response(200,'Duplicate subscription flagged for review; newest paid subscription remains synchronized');
      }
    }
    const email=customer.email.trim().toLowerCase();
    const accountEmail=typeof sub.metadata?.tendercrest_account_email==='string' ? sub.metadata.tendercrest_account_email.trim().toLowerCase() : null;
    if(accountEmail && accountEmail!==email) { reviewFlags.push('checkout_email_mismatch'); review('checkout_email_mismatch',{subscriptionId,customerId}); }
    const literal=value=>"'"+value.replace(/\\/g,'\\\\').replace(/'/g,"\\'")+"'";
    const formula='OR({Stripe Subscription ID}='+literal(subscriptionId)+',{Stripe Customer ID}='+literal(customerId)+',LOWER(TRIM({Billing Email}))='+literal(email)+')';
    const headers={Authorization:'Bearer '+AIRTABLE_PAT,'Content-Type':'application/json'};
    // Paginate past the old maxRecords=10 cap so stale duplicates beyond
    // the first page are seen and synced instead of silently granting
    // access. Airtable pageSize max is 100; cap pages to bound work.
    const matches=[];
    let offset=null,pages=0;
    do {
      const page=await request(ROOT+'?pageSize=100&filterByFormula='+encodeURIComponent(formula)+(offset?'&offset='+encodeURIComponent(offset):''),{headers});
      if(!Array.isArray(page.records)) throw new Error('Ambiguous company requires review');
      matches.push(...page.records);
      offset=typeof page.offset==='string'&&page.offset ? page.offset : null;
      pages++;
    } while(offset && pages<20);
    if(offset) { reviewFlags.push('airtable_matches_truncated'); review('airtable_matches_truncated',{subscriptionId,customerId,fetched:matches.length}); }
    // Target selection (Dec 27 audit): the old OR match overwrote every
    // row sharing the billing email, so a shared billing email could
    // hijack another company's row. Now:
    // - Rows bound to this subscription or customer ID are targets.
    //   True duplicates sharing the same IDs (the Dec 2026 Grant Starter
    //   case) all sync to the same state so no stale duplicate grants
    //   access; merging/deleting rows stays a manual step.
    // - A row bound to a DIFFERENT customer/subscription is never
    //   overwritten; it is logged as a conflict.
    // - Email-only rows (no Stripe IDs bound) are targeted only when
    //   there is no ID match and exactly one such row. Multiple
    //   ambiguous email-only rows are left untouched and logged; a new
    //   ID-bound row is created instead (Payment-Link buyers still bind
    //   by email when their row is unambiguous).
    const targets=[],emailOnly=[];
    let supersededOnly=false;
    for(const record of matches) {
      const boundSub=record.fields?.['Stripe Subscription ID']||null;
      const boundCustomer=record.fields?.['Stripe Customer ID']||null;
      if(boundSub===subscriptionId) {
        if(boundCustomer && boundCustomer!==customerId) { reviewFlags.push('airtable_customer_mismatch'); review('airtable_customer_mismatch',{recordId:record.id,subscriptionId,boundCustomerId:boundCustomer,customerId}); }
        targets.push(record);
      } else if(boundCustomer===customerId && !boundSub) {
        targets.push(record);
      } else if(boundCustomer===customerId && boundSub) {
        // Same customer, previous subscription on the row.
        if(!enabled) { supersededOnly=true; continue; }
        if(!/^sub_[A-Za-z0-9]+$/.test(boundSub)) {
          reviewFlags.push('airtable_previous_subscription_invalid');
          review('airtable_previous_subscription_invalid',{recordId:record.id,customerId});
          continue;
        }
        let previous=null;
        try { previous=await stripe('subscriptions/'+encodeURIComponent(boundSub)); }
        catch { reviewFlags.push('airtable_previous_subscription_unreadable'); review('airtable_previous_subscription_unreadable',{recordId:record.id,previousSubscriptionId:boundSub,customerId}); continue; }
        if(['active','trialing','past_due','unpaid','paused'].includes(previous.status)) {
          // Duplicate/overlapping subscription on the same customer. The
          // winner check above already ensured this subscription is the
          // one to sync (or the previous is not active/trialing), so
          // retarget the row instead of freezing on a permanent 503.
          reviewFlags.push('airtable_previous_subscription_still_live');
          review('airtable_previous_subscription_still_live',{recordId:record.id,previousSubscriptionId:boundSub,previousStatus:previous.status,subscriptionId});
        }
        targets.push(record);
      } else if(!boundSub && !boundCustomer) {
        emailOnly.push(record);
      } else {
        reviewFlags.push('airtable_row_bound_elsewhere');
        review('airtable_row_bound_elsewhere',{recordId:record.id,boundSubscriptionId:boundSub,boundCustomerId:boundCustomer,subscriptionId,customerId});
      }
    }
    let syncTargets=targets;
    // Email-only binding requires a paid/trialing subscription as proof;
    // an inactive subscription must never bind to (or cancel) a row by
    // email alone. Once bound, later past_due/canceled events match by ID.
    if(!targets.length && emailOnly.length===1 && ['Active','Trialing'].includes(state)) syncTargets=emailOnly;
    else if(emailOnly.length) {
      const flag=targets.length?'airtable_email_duplicate_not_synced':emailOnly.length===1?'airtable_email_match_not_bound_inactive':'airtable_email_match_ambiguous';
      reviewFlags.push(flag);
      review(flag,{subscriptionId,customerId,emailOnlyRecordIds:emailOnly.map(r=>r.id)});
    }
    const existing=syncTargets.find(r=>r.fields?.['Stripe Subscription ID']===subscriptionId) || syncTargets[0] || null;
    if(!existing && supersededOnly && !syncTargets.length && !enabled) return response(200,'Superseded subscription ignored');
    // Never create inactive accounts; canceled events still update an existing account by ID.
    if(!existing && !['Active','Trialing'].includes(state)) return response(200,'No eligible account to provision');
    const fields={'Billing Email':email,'Stripe Customer ID':customerId,'Stripe Subscription ID':subscriptionId,'Subscription Tier':plan[0],'Status':state,'Complimentary Access':false,'Billing Period Start':new Date(periodStart*1000).toISOString(),'Billing Period End':new Date(periodEnd*1000).toISOString()};
    // Existing legacy quota formulas use minor units, despite the currency field display.
    // Preserve that representation until an explicit schema migration is performed.
    fields['Amount Paid']=plan[1];
    if(!existing) fields['Company Name']=customer.name || email;
    if(state==='Active' && paid && Number.isFinite(sub.latest_invoice?.status_transitions?.paid_at)) fields['Last Billing Date']=new Date(sub.latest_invoice.status_transitions.paid_at*1000).toISOString().slice(0,10);
    fields['Cancellation Date']=sub.canceled_at ? new Date(sub.canceled_at*1000).toISOString().slice(0,10) : null;
    // Airtable accepts at most 10 records per PATCH; chunk so syncing
    // more than 10 duplicates cannot fail the whole write.
    const updatedRecords=[];
    const rowsToWrite=syncTargets.length ? syncTargets.map(r=>({id:r.id,fields})) : [{fields}];
    for(let i=0;i<rowsToWrite.length;i+=10) {
      const body={records:rowsToWrite.slice(i,i+10),typecast:false};
      if(!existing) body.performUpsert={fieldsToMergeOn:['Stripe Subscription ID']};
      const updated=await request(ROOT,{method:'PATCH',headers,body:JSON.stringify(body)});
      if(Array.isArray(updated.records)) updatedRecords.push(...updated.records);
    }
    if(process.env.CUSTOMER_CARE_ENABLED==='true'&&sub.metadata?.tendercrest_user_id){
      const kb=require('./lib/knowledge-base');const uid=sub.metadata.tendercrest_user_id;
      const companyId=existing?.id||updatedRecords[0]?.id;
      if(!kb.UUID.test(uid)) {
        // Permanent metadata problem: retrying can never fix it, so log
        // for review and still acknowledge; Airtable is already synced.
        reviewFlags.push('billing_identity_metadata_invalid');
        review('billing_identity_metadata_invalid',{subscriptionId,customerId,companyId:companyId||null});
      } else if(!companyId) {
        throw Error('Billing record missing');
      } else {
        try {
          await kb.rpc(kb.configuration(),'cc_bind_billing',{p_user:uid,p_company:companyId,p_customer:customerId,p_subscription:subscriptionId});
        } catch(error) {
          // cc_bind_billing raises PT409 (identity conflict) / 42501
          // (unverified identity), mapped by kb.database to 409/403.
          // Those are permanent: log a structured diagnostic, keep the
          // Airtable sync, and return 200 so Stripe does not retry into
          // disabling the endpoint. Transient DB errors (503) rethrow
          // so Stripe retries; the Airtable PATCH above is idempotent.
          if(error && (error.status===409||error.status===403)) {
            reviewFlags.push('billing_identity_conflict');
            review('billing_identity_conflict',{subscriptionId,customerId,companyId,status:error.status});
          } else throw error;
        }
      }
    }
    await require('./lib/growth-analytics').billing(sub,customer,state);
    return response(200,'Billing synchronized'+(reviewFlags.length?' (flagged for review: '+[...new Set(reviewFlags)].join(', ')+')':''));
  } catch (error) {
    // Stripe retries non-2xx deliveries. Do not acknowledge failed Airtable writes.
    // Log the internal reason category only (our own generic messages, no
    // customer data or secrets) so Netlify logs distinguish unsupported
    // price vs ambiguous/conflicting Airtable rows vs upstream failures.
    // Dec 27, 2026: the live 503s were duplicate Companies rows for one
    // customer tripping the ambiguous-account guard, not price mapping.
    console.error('Billing synchronization failed:', error && error.message ? error.message : 'unknown');
    return response(503,'Billing synchronization requires retry or account review');
  }
};
