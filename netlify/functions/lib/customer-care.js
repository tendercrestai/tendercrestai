const kb=require('./knowledge-base'),{createHash}=require('node:crypto');
const enabled=()=>process.env.CUSTOMER_CARE_ENABLED==='true';
const plans={pro:{price:'price_1UJqs7FinOspVJZ4xHjda0xZ',allowance:5,amount:29900,interval:'month'},growth:{price:'price_1UJquQFinOspVJZ4MQWPDG5c',allowance:20,amount:69900,interval:'month'},enterprise:{price:'price_1UJqwTFinOspVJZ4VPhpCVcG',allowance:60,amount:129900,interval:'month'},'grant-starter':{price:'price_1UfZQtFinOspVJZ4GAFUfR9E',allowance:1,amount:1900,interval:'month'},'grant-plus':{price:'price_1UfZQtFinOspVJZ4VRoOq73B',allowance:5,amount:4900,interval:'month'},'grant-pro':{price:'price_1UfZQtFinOspVJZ4xeJ09OEA',allowance:15,amount:9900,interval:'month'},'grant-starter-annual':{price:'price_1Ufb7KFinOspVJZ4ZIpRRDKf',allowance:1,amount:19200,interval:'year'},'grant-plus-annual':{price:'price_1Ufb7QFinOspVJZ4spWD0MDw',allowance:5,amount:49200,interval:'year'},'grant-pro-annual':{price:'price_1Ufb7RFinOspVJZ48hJdfj6j',allowance:15,amount:98400,interval:'year'}};
// A previous subscription blocks checkout only while it can still bill or
// grant access. Ended subscriptions (canceled / incomplete_expired) may
// resubscribe; active, trialing, past_due, unpaid, paused and incomplete
// must switch or fix payment in the billing portal, never buy a duplicate.
const ENDED=new Set(['canceled','incomplete_expired']);
async function db(config,path,options={}){return kb.database(config,path,{...options,service:true});}
async function claimDelivery({to,subject,message,deliveryKey,submissionId}){
 const config=kb.configuration(),uid=await kb.rpc(config,'cc_verified_email_user',{p_email:to});
 if(!deliveryKey||typeof deliveryKey!=='string'||!/^[A-Za-z0-9:_-]{10,150}$/.test(deliveryKey))kb.fail(400,'A stable delivery key is required.');
 const key='relay:'+createHash('sha256').update(deliveryKey).digest('hex');
 return {...await kb.rpc(config,'cc_claim_delivery',{p_key:key,p_user:uid,p_subject:subject,p_body:message,p_submission:submissionId||null,p_recipient_hash:createHash('sha256').update(to.trim().toLowerCase()).digest('hex')}),config,key};
}
// Backward-compatible mapping only when one exact generated body belongs to this verified recipient.
// Ambiguous/old automation payloads are never guessed or globally content-deduplicated.
async function inferLegacyDelivery(to,message){
 try{const config=kb.configuration(),uid=await kb.rpc(config,'cc_verified_email_user',{p_email:to});if(!uid)return null;const source=require('./billing-source').billingSource();if(!source.pat)return null;
 const submissions=await db(config,'rfp_submissions?user_id=eq.'+uid+'&status=eq.queued&record_id=not.is.null&select=id,record_id&order=created_at.desc&limit=25');const valid=submissions.filter(r=>/^rec[A-Za-z0-9]+$/.test(r.record_id));if(!valid.length)return null;
 const q=new URLSearchParams({filterByFormula:'OR('+valid.map(r=>"RECORD_ID()='"+r.record_id+"'").join(',')+')',maxRecords:'25'});const r=await fetch(source.root+'/'+source.proposals+'?'+q,{headers:{Authorization:'Bearer '+source.pat},signal:AbortSignal.timeout(10000)});if(!r.ok)return null;const data=await r.json();if(!Array.isArray(data.records)||data.offset)return null;
 const normalize=value=>require('./proposal-email').normalizeBrand(value).replace(/\r\n?/g,'\n').trim();const target=normalize(message);if(target.length<50)return null;const matches=data.records.filter(row=>valid.some(s=>s.record_id===row.id)&&Object.values(row.fields||{}).some(v=>{const text=typeof v==='string'?v:v&&v.state==='generated'&&v.isStale!==true&&typeof v.value==='string'?v.value:null;return text!==null&&normalize(text)===target;}));if(matches.length!==1||valid.filter(s=>s.record_id===matches[0].id).length!==1)return null;const original=valid.find(s=>s.record_id===matches[0].id);return {deliveryKey:'proposal:'+original.record_id,submissionId:original.id};
 }catch{return null;}
}
async function requestDeletion(config,user,{documentId,kind,reason}){
 kb.uuid(documentId);if(!['rfp','knowledge'].includes(kind))kb.fail(400,'Choose an uploaded RFP or knowledge source.');kb.text(reason,2000);if(reason.trim().length<5)kb.fail(400,'Please provide a deletion reason of at least five characters.');
 let document;
 if(kind==='rfp'){const rows=await db(config,'rfp_uploads?id=eq.'+documentId+'&user_id=eq.'+user.id+'&select=id');document=rows[0];}
 else{const rows=await db(config,'kb_documents?id=eq.'+documentId+'&select=id,org_id');document=rows[0];if(document)await kb.membership(config,user.token,user,document.org_id);const members=document&&await db(config,'kb_memberships?org_id=eq.'+document.org_id+'&user_id=eq.'+user.id+'&active=eq.true&select=role');if(!members?.some(m=>m.role==='owner'))kb.fail(403,'An organization owner must request knowledge deletion.');}
 if(!document)kb.fail(404,'Owned document unavailable.');
 const existing=await db(config,'cc_deletion_requests?user_id=eq.'+user.id+'&document_id=eq.'+documentId+'&kind=eq.'+kind+'&select=id,state');if(existing[0])return existing[0];
 const rows=await db(config,'cc_deletion_requests',{method:'POST',body:{user_id:user.id,document_id:documentId,kind,state:'Review required',reason},fetcher:(url,init)=>fetch(url,{...init,headers:{...init.headers,Prefer:'return=representation'}})});return rows?.[0]||{state:'Review required'};
}
// Paginated Stripe list read (customers/subscriptions/sessions). Returns
// null on any upstream failure so callers decide fail-closed vs best-effort.
async function stripeList(fetcher,key,path){
 const data=[];let startingAfter=null;
 for(let page=0;page<5;page++){
  const url='https://api.stripe.com/v1/'+path+(startingAfter?'&starting_after='+encodeURIComponent(startingAfter):'');
  let r;try{r=await fetcher(url,{headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(10000)});}catch{return null;}
  if(!r.ok)return null;
  const body=await r.json().catch(()=>null);
  if(!body||!Array.isArray(body.data))return null;
  data.push(...body.data);
  if(!body.has_more)return data;
  startingAfter=body.data.at(-1)?.id;
  if(!startingAfter)return null;
 }
 return null; // More than 500 rows: identity cannot be verified safely.
}
// Expire this user's earlier open Checkout sessions for the same Stripe
// customer so an abandoned session cannot be completed later alongside
// the new one (double subscription). Best-effort: the webhook duplicate
// guard is the backstop, so expiry failure must not block checkout.
// Only sessions referencing this user are expired, never another
// account's session that happens to share a legacy customer record.
async function expirePriorSessions(fetcher,key,customerId,userId,exceptSessionId){
 const sessions=await stripeList(fetcher,key,'checkout/sessions?customer='+encodeURIComponent(customerId)+'&status=open&limit=100');
 if(!sessions){console.error(JSON.stringify({event:'billing_review',flag:'checkout_session_expiry_unavailable',customerId}));return;}
 for(const session of sessions){
  if(session.status!=='open'||session.id===exceptSessionId)continue;
  if(session.client_reference_id!==userId&&session.metadata?.tendercrest_user_id!==userId)continue;
  try{
   const r=await fetcher('https://api.stripe.com/v1/checkout/sessions/'+encodeURIComponent(session.id)+'/expire',{method:'POST',headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(10000)});
   if(!r.ok)console.error(JSON.stringify({event:'billing_review',flag:'checkout_session_expire_failed',customerId,sessionId:session.id,status:r.status}));
  }catch{console.error(JSON.stringify({event:'billing_review',flag:'checkout_session_expire_failed',customerId,sessionId:session.id}));}
 }
}
async function checkout(user,{plan,requestKey},fetcher=fetch){
 // No Payment-Link fallback is offered here: links bypass the duplicate
 // and identity checks below. If authenticated checkout is off, support
 // handles billing manually instead of sending users to a raw link.
 if(process.env.AUTHENTICATED_CHECKOUT_ENABLED!=='true')kb.fail(503,'Authenticated checkout is not active. Please contact billing support for help with your plan.');
 if(typeof plan!=='string'||!Object.hasOwn(plans,plan)||!kb.UUID.test(requestKey||'')||!kb.UUID.test(user?.id||''))kb.fail(400,'Choose a supported plan.');
 // Checkout identity is the signed-in account email only. The API takes
 // no email input, so a differing checkout email cannot be requested;
 // the session is bound to a Stripe customer carrying this email (or
 // prefilled with it), and the account email rides in metadata so the
 // webhook can flag any later mismatch.
 const accountEmail=typeof user.email==='string'?user.email.trim().toLowerCase():'';
 if(!/^\S+@[^@\s]+\.[^@\s]+$/.test(accountEmail))kb.fail(400,'A verified account email is required for checkout.');
 const test=process.env.CUSTOMER_CARE_TEST_MODE==='true',key=test?process.env.STRIPE_TEST_KEY:process.env.STRIPE_CHECKOUT_KEY;
 if(!key||test&&!/^(sk|rk)_test_/.test(key)||!test&&!/^(sk|rk)_live_/.test(key))kb.fail(503,'Checkout credentials need review.');
 // Test prices must be configured explicitly; never send a live price to test mode.
 // Plan keys use hyphens (grant-starter); env vars use underscores (STRIPE_TEST_GRANT_STARTER_PRICE).
 const price=test?process.env['STRIPE_TEST_'+plan.toUpperCase().replace(/-/g,'_')+'_PRICE']:plans[plan].price;if(price&&!/^price_[A-Za-z0-9]+$/.test(price))kb.fail(503,'The selected checkout price is not configured.');
 let customerId=null,returning=false;
 if(!test){
  // Duplicate legacy Stripe customers for one email must not permanently
  // 409 resubscribe (Dec 27 audit). Check every customer with this
  // email: any live/billable subscription on any of them blocks a
  // duplicate purchase toward the portal; otherwise reuse the customer
  // with the most subscription history (oldest on ties) so invoices and
  // trial history stay on one record. Customers are never merged or
  // deleted here: Stripe has no merge, and deleting could orphan
  // invoices. Trial eligibility considers history on ALL duplicates, so
  // a second customer record cannot mint a second trial.
  const found=await stripeList(fetcher,key,'customers?email='+encodeURIComponent(accountEmail)+'&limit=100');
  if(!found)kb.fail(503,'Billing identity could not be checked.');
  const candidates=found.filter(c=>c&&typeof c.id==='string'&&!c.deleted&&(!c.email||String(c.email).trim().toLowerCase()===accountEmail));
  let chosen=null,chosenHistory=-1;
  for(const candidate of candidates){
   const subscriptions=await stripeList(fetcher,key,'subscriptions?customer='+encodeURIComponent(candidate.id)+'&status=all&limit=100');
   if(!subscriptions)kb.fail(503,'Subscription history could not be checked.');
   if(subscriptions.some(sub=>!ENDED.has(sub.status)))kb.fail(409,'You already have a subscription. Switch plans or update payment in the billing portal instead of buying a second subscription.');
   if(subscriptions.length) returning=true;
   const created=Number.isSafeInteger(candidate.created)?candidate.created:Number.MAX_SAFE_INTEGER;
   if(subscriptions.length>chosenHistory||subscriptions.length===chosenHistory&&chosen&&created<(Number.isSafeInteger(chosen.created)?chosen.created:Number.MAX_SAFE_INTEGER)){chosen=candidate;chosenHistory=subscriptions.length;}
  }
  if(chosen)customerId=chosen.id;
  else{
   // Create the customer up front with the account email so Checkout is
   // bound to that customer record instead of an editable email field,
   // and later checkouts reuse it. If the checkout key cannot create
   // customers, fall back to prefilled customer_email and log for
   // review rather than breaking checkout; metadata binding still ties
   // the subscription to this account.
   try{
    const r=await fetcher('https://api.stripe.com/v1/customers',{method:'POST',headers:{Authorization:'Bearer '+key,'Idempotency-Key':'tc-customer-'+user.id,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:accountEmail,'metadata[tendercrest_user_id]':user.id}),signal:AbortSignal.timeout(10000)});
    const created=r.ok?await r.json().catch(()=>null):null;
    if(created&&!created.deleted&&/^cus_[A-Za-z0-9]+$/.test(created.id||''))customerId=created.id;
    else console.error(JSON.stringify({event:'billing_review',flag:'checkout_customer_create_failed',status:r.status}));
   }catch{console.error(JSON.stringify({event:'billing_review',flag:'checkout_customer_create_failed'}));}
  }
 }
 const origin=test?process.env.CUSTOMER_CARE_TEST_ORIGIN:'https://www.tendercrestai.com';if(!/^https:\/\/[a-z0-9.-]+\.netlify\.app$/.test(origin||'')&&origin!=='https://www.tendercrestai.com')kb.fail(503,'Checkout origin needs review.');
 const pending=await kb.rpc(kb.configuration(),'cc_begin_checkout',{p_user:user.id,p_key:requestKey,p_plan:plan});
 if(pending.state==='Created'&&pending.url?.startsWith('https://checkout.stripe.com/')){
  if(customerId&&pending.provider_id)await expirePriorSessions(fetcher,key,customerId,user.id,pending.provider_id);
  return {url:pending.url,trialDays:returning?0:14,allowance:plans[plan].allowance,cardRequired:true,returning};
 }
 if(customerId)await expirePriorSessions(fetcher,key,customerId,user.id,null);
 const data=new URLSearchParams({mode:'subscription',allow_promotion_codes:'true',...(price?{'line_items[0][price]':price}:{'line_items[0][price_data][currency]':'usd','line_items[0][price_data][unit_amount]':String(plans[plan].amount),'line_items[0][price_data][recurring][interval]':plans[plan].interval,'line_items[0][price_data][product_data][name]':'TenderCrest fictional '+plan+' QA'}),'line_items[0][quantity]':'1',...(customerId?{customer:customerId}:{customer_email:accountEmail}),client_reference_id:user.id,'metadata[tendercrest_user_id]':user.id,'metadata[tendercrest_account_email]':accountEmail,'subscription_data[metadata][tendercrest_user_id]':user.id,'subscription_data[metadata][tendercrest_account_email]':accountEmail,'subscription_data[metadata][tendercrest_plan]':plan,'subscription_data[metadata][tendercrest_test]':String(test),...(returning?{}:{'subscription_data[trial_period_days]':'14'}),payment_method_collection:'always',success_url:origin+'/auth.html?checkout=complete',cancel_url:origin+'/auth.html?checkout=canceled'});
 let r;try{r=await fetcher('https://api.stripe.com/v1/checkout/sessions',{method:'POST',headers:{Authorization:'Bearer '+key,'Idempotency-Key':'tc-checkout-'+user.id+'-'+pending.request_key,'Content-Type':'application/x-www-form-urlencoded'},body:data,signal:AbortSignal.timeout(15000)});}catch{await kb.rpc(kb.configuration(),'cc_finish_checkout',{p_user:user.id,p_key:pending.request_key,p_state:'Uncertain',p_url:null});kb.fail(503,'Checkout outcome needs verification. Retry retains the same protected request.');}
 if(!r.ok){await kb.rpc(kb.configuration(),'cc_finish_checkout',{p_user:user.id,p_key:pending.request_key,p_state:r.status>=500||[409,429].includes(r.status)?'Uncertain':'Failed',p_url:null});kb.fail(503,'Checkout could not be created. No payment is confirmed.');}const result=await r.json();if(typeof result.url!=='string'||!result.url.startsWith('https://checkout.stripe.com/')||!new RegExp('^cs_'+(test?'test_':'live_')+'[A-Za-z0-9]+$').test(result.id||''))kb.fail(503,'Checkout response could not be verified.');await kb.rpc(kb.configuration(),'cc_finish_checkout',{p_user:user.id,p_key:pending.request_key,p_state:'Created',p_url:result.url,p_provider:result.id||null});return {url:result.url,trialDays:returning?0:14,allowance:plans[plan].allowance,cardRequired:true,returning};
}
async function boundCompany(config,user,root,headers){
 if(!enabled())return null;const rows=await db(config,'cc_billing_bindings?user_id=eq.'+user.id+'&select=company_id');if(!rows[0])return null;
 if(!/^rec[A-Za-z0-9]+$/.test(rows[0].company_id))kb.fail(503,'Billing link needs review.');const r=await fetch(root+'/'+require('./billing-source').billingSource().company+'/'+rows[0].company_id,{headers,signal:AbortSignal.timeout(10000)});if(!r.ok)kb.fail(503,'Linked billing account is temporarily unavailable.');return r.json();
}
module.exports={inferLegacyDelivery,boundCompany,enabled,plans,db,claimDelivery,requestDeletion,checkout};
