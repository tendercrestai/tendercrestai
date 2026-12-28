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
  if (PLANS[price.id]) return PLANS[price.id];
  const byLookup = typeof price.lookup_key === 'string' && LOOKUP_PLANS[price.lookup_key];
  if (byLookup && price.unit_amount === byLookup[1]) return byLookup;
  const interval = price.recurring && price.recurring.interval;
  const byAmount = AMOUNT_PLANS[price.unit_amount + ':' + interval];
  if (byAmount && price.currency === 'usd') return byAmount;
  return null;
}
const EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'customer.subscription.paused', 'customer.subscription.resumed', 'invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required']);
const response = (statusCode, message) => ({statusCode, headers:{'Content-Type':'application/json','Cache-Control':'no-store'},body:JSON.stringify({message})});
const id = value => typeof value === 'string' ? value : value?.id;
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
    const testPrice=items[0]?.price;const testPriceValid=testPlan&&testPrice?.currency==='usd'&&testPrice.unit_amount===testPlan[1]&&(testPrice.recurring?.interval==='month'||testPrice.recurring?.interval==='year')&&testPrice.recurring?.interval_count===1;
    const plan=items.length===1 && items[0].quantity===1 && (isTest?(testPriceValid&&testPlan):resolvePlan(items[0].price));
    if(!plan) throw new Error('Unsupported price requires review');
    const item = items[0];
    // Trial eligibility must stop at Stripe's trial_end, even when the item
    // reports a longer billing interval. Renewal then uses the paid interval.
    const periodStart = sub.status==='trialing' ? sub.trial_start : item.current_period_start;
    const periodEnd = sub.status==='trialing' ? sub.trial_end : item.current_period_end;
    if (!Number.isInteger(periodStart) || !Number.isInteger(periodEnd) || periodEnd <= periodStart) throw new Error('Billing period requires review');
    const enabled=['active','trialing'].includes(sub.status);
    const paid=sub.latest_invoice?.paid===true || sub.latest_invoice?.status==='paid';
    // A paid Checkout event alone never grants an unpaid/currently inactive subscription.
    const state=sub.pause_collection ? 'Past Due' : sub.status==='trialing' ? 'Trialing' : sub.status==='active' && paid ? 'Active' : ['past_due','unpaid','active','paused'].includes(sub.status) ? 'Past Due' : 'Canceled';
    if(enabled) {
      const all=await stripe('subscriptions?customer='+encodeURIComponent(customerId)+'&status=all&limit=100');
      if(all.has_more || all.data.filter(s=>['active','trialing'].includes(s.status)).length!==1) throw new Error('Multiple subscriptions require review');
    }
    const email=customer.email.trim().toLowerCase();
    const literal=value=>"'"+value.replace(/\\/g,'\\\\').replace(/'/g,"\\'")+"'";
    const formula='OR({Stripe Subscription ID}='+literal(subscriptionId)+',{Stripe Customer ID}='+literal(customerId)+',LOWER(TRIM({Billing Email}))='+literal(email)+')';
    const headers={Authorization:'Bearer '+AIRTABLE_PAT,'Content-Type':'application/json'};
    const found=await request(ROOT+'?maxRecords=10&filterByFormula='+encodeURIComponent(formula),{headers});
    if(!Array.isArray(found.records)) throw new Error('Ambiguous company requires review');
    // Duplicate Companies rows for one customer (legacy Make/Airtable
    // automation created two for the Dec 2026 Grant Starter customer)
    // must not strand billing sync on a permanent 503. Sync every
    // matching row to the same Stripe state so no stale duplicate can
    // keep granting access; merging/deleting rows stays a manual step.
    const matches=found.records;
    const existing=matches.find(r=>r.fields['Stripe Subscription ID']===subscriptionId) || matches[0];
    const previousSubscription = existing?.fields['Stripe Subscription ID'];
    if(previousSubscription && previousSubscription!==subscriptionId) {
      // An old subscription's delayed deletion must not cancel its replacement.
      if(!enabled) return response(200,'Superseded subscription ignored');
      const previous = await stripe('subscriptions/'+encodeURIComponent(previousSubscription));
      if(['active','trialing','past_due','unpaid','paused'].includes(previous.status)) throw new Error('Conflicting company subscription');
    }
    // Never create inactive accounts; canceled events still update an existing account by ID.
    if(!existing && !['Active','Trialing'].includes(state)) return response(200,'No eligible account to provision');
    const fields={'Billing Email':email,'Stripe Customer ID':customerId,'Stripe Subscription ID':subscriptionId,'Subscription Tier':plan[0],'Status':state,'Complimentary Access':false,'Billing Period Start':new Date(periodStart*1000).toISOString(),'Billing Period End':new Date(periodEnd*1000).toISOString()};
    // Existing legacy quota formulas use minor units, despite the currency field display.
    // Preserve that representation until an explicit schema migration is performed.
    fields['Amount Paid']=plan[1];
    if(!existing) fields['Company Name']=customer.name || email;
    if(state==='Active' && paid && Number.isFinite(sub.latest_invoice?.status_transitions?.paid_at)) fields['Last Billing Date']=new Date(sub.latest_invoice.status_transitions.paid_at*1000).toISOString().slice(0,10);
    fields['Cancellation Date']=sub.canceled_at ? new Date(sub.canceled_at*1000).toISOString().slice(0,10) : null;
    const body={records:matches.length ? matches.map(r=>({id:r.id,fields})) : [{fields}],typecast:false};
    if(!existing) body.performUpsert={fieldsToMergeOn:['Stripe Subscription ID']};
    const updated=await request(ROOT,{method:'PATCH',headers,body:JSON.stringify(body)});
    if(process.env.CUSTOMER_CARE_ENABLED==='true'&&sub.metadata?.tendercrest_user_id){const kb=require('./lib/knowledge-base');const uid=sub.metadata.tendercrest_user_id;if(!kb.UUID.test(uid))throw Error('Invalid billing identity metadata');const companyId=updated.records?.[0]?.id||existing?.id;if(!companyId)throw Error('Billing record missing');await kb.rpc(kb.configuration(),'cc_bind_billing',{p_user:uid,p_company:companyId,p_customer:customerId,p_subscription:subscriptionId});}
    await require('./lib/growth-analytics').billing(sub,customer,state);
    return response(200,'Billing synchronized');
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

