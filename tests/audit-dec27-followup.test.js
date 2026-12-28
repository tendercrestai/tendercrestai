// Dec 27, 2026 follow-up to the E2E audit (PR #158 deferred items):
// annual grant authenticated checkout, resubscribe after an ended
// subscription, proposal-send sent-ordering/idempotency, feed cache.
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const kb=require('../netlify/functions/lib/knowledge-base'),C=require('../netlify/functions/lib/customer-care');
const UID='11111111-1111-4111-8111-111111111111',OTHER='22222222-2222-4222-8222-222222222222';
let env,rpc,config;
beforeEach(()=>{env={...process.env};rpc=kb.rpc;config=kb.configuration;
 kb.rpc=async(c,n,p)=>n==='cc_begin_checkout'?{request_key:p.p_key,state:'Pending'}:null;
 kb.configuration=()=>({url:'https://fixture.invalid',key:'public',serviceKey:'private'});});
afterEach(()=>{process.env=env;kb.rpc=rpc;kb.configuration=config;});
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');

test('annual grant plans carry live annual prices, allowances and interval',()=>{
 assert.equal(C.plans['grant-starter-annual'].price,'price_1Ufb7KFinOspVJZ4ZIpRRDKf');
 assert.equal(C.plans['grant-plus-annual'].price,'price_1Ufb7QFinOspVJZ4spWD0MDw');
 assert.equal(C.plans['grant-pro-annual'].price,'price_1Ufb7RFinOspVJZ48hJdfj6j');
 assert.deepEqual(['grant-starter-annual','grant-plus-annual','grant-pro-annual'].map(p=>[C.plans[p].allowance,C.plans[p].amount,C.plans[p].interval]),
  [[1,19200,'year'],[5,49200,'year'],[15,98400,'year']]);
});

test('annual test checkout binds identity with 14-day trial and annual price data',async()=>{
 Object.assign(process.env,{AUTHENTICATED_CHECKOUT_ENABLED:'true',CUSTOMER_CARE_TEST_MODE:'true',STRIPE_TEST_KEY:'sk_test_fixture',CUSTOMER_CARE_TEST_ORIGIN:'https://fixture.netlify.app'});
 delete process.env.STRIPE_TEST_GRANT_PLUS_ANNUAL_PRICE;
 let input;const r=await C.checkout({id:UID,email:'verified@example.invalid'},{plan:'grant-plus-annual',requestKey:OTHER},
  async(url,options)=>{input=options;return Response.json({id:'cs_test_fictional',url:'https://checkout.stripe.com/c/test_fixture'});});
 assert.equal(r.allowance,5);assert.equal(r.trialDays,14);
 assert.equal(input.body.get('line_items[0][price_data][unit_amount]'),'49200');
 assert.equal(input.body.get('line_items[0][price_data][recurring][interval]'),'year');
 assert.equal(input.body.get('subscription_data[trial_period_days]'),'14');
 assert.equal(input.body.get('subscription_data[metadata][tendercrest_user_id]'),UID);
 assert.equal(input.body.get('subscription_data[metadata][tendercrest_plan]'),'grant-plus-annual');
 assert.equal(input.body.get('payment_method_collection'),'always');
});

function liveFetcher(statuses,capture){
 return async(url,options)=>{
  if(url.includes('/v1/customers?'))return Response.json({has_more:false,data:[{id:'cus_fixture'}]});
  if(url.includes('/v1/subscriptions?'))return Response.json({has_more:false,data:statuses.map(status=>({status}))});
  capture.input=options;return Response.json({id:'cs_live_fictional',url:'https://checkout.stripe.com/c/live_fixture'});
 };
}
test('resubscribe after a canceled subscription reuses the customer with no second trial',async()=>{
 Object.assign(process.env,{AUTHENTICATED_CHECKOUT_ENABLED:'true',STRIPE_CHECKOUT_KEY:'sk_live_fixture'});
 delete process.env.CUSTOMER_CARE_TEST_MODE;
 const capture={};const r=await C.checkout({id:UID,email:'verified@example.invalid'},{plan:'grant-starter-annual',requestKey:OTHER},liveFetcher(['canceled'],capture));
 assert.equal(r.returning,true);assert.equal(r.trialDays,0);
 assert.equal(capture.input.body.get('customer'),'cus_fixture');
 assert.equal(capture.input.body.get('customer_email'),null);
 assert.equal(capture.input.body.get('line_items[0][price]'),'price_1Ufb7KFinOspVJZ4ZIpRRDKf');
 assert.equal(capture.input.body.get('subscription_data[trial_period_days]'),null);
 assert.equal(capture.input.body.get('subscription_data[metadata][tendercrest_user_id]'),UID);
});
test('an existing billable subscription blocks duplicate checkout toward the portal',async()=>{
 Object.assign(process.env,{AUTHENTICATED_CHECKOUT_ENABLED:'true',STRIPE_CHECKOUT_KEY:'sk_live_fixture'});
 delete process.env.CUSTOMER_CARE_TEST_MODE;
 for(const status of ['active','trialing','past_due','unpaid','paused','incomplete']){
  await assert.rejects(()=>C.checkout({id:UID,email:'verified@example.invalid'},{plan:'pro',requestKey:OTHER},liveFetcher([status],{})),
   e=>e.status===409&&/billing portal/.test(e.message),status);
 }
});

test('pricing annual links route to annual authenticated checkout plans',()=>{
 const pricing=read('pricing.html');
 assert.match(pricing,/dby06':'grant-starter-annual'/);
 assert.match(pricing,/dby07':'grant-plus-annual'/);
 assert.match(pricing,/dby08':'grant-pro-annual'/);
 assert.ok(!pricing.includes('annualRoutes'));
 const journey=read('assets/auth-journey.mjs');
 for(const plan of ['grant-starter-annual','grant-plus-annual','grant-pro-annual'])assert.ok(journey.includes(plan),plan);
 const migration=read('supabase/migrations/20261227170000_annual_checkout_plans.sql');
 assert.match(migration,/grant-pro-annual/);
});

test('proposal-send idempotency is deterministic and sent records after provider success',()=>{
 const {sendKey}=require('../netlify/functions/proposal-send');
 const a=sendKey('proj','a@example.invalid','S','Body','link');
 assert.equal(a,sendKey('proj','a@example.invalid','S','Body','link'));
 assert.notEqual(a,sendKey('proj','b@example.invalid','S','Body','link'));
 assert.notEqual(a,sendKey('proj','a@example.invalid','S','Other','link'));
 const src=read('netlify/functions/proposal-send.js');
 assert.ok(!src.includes('Math.random'));
 assert.ok(src.indexOf("p_type:'sent'")>src.indexOf('await sendEmail'),"sent event after provider call");
});

test('feeds enable independently and cache failures are best-effort',()=>{
 const F=require('../netlify/functions/lib/free-tools');
 delete process.env.FREE_TOOLS_ENABLED;delete process.env.OPPORTUNITY_FEEDS_ENABLED;
 assert.equal(F.feedsEnabled(),false);
 process.env.OPPORTUNITY_FEEDS_ENABLED='true';
 assert.equal(F.enabled(),false);assert.equal(F.feedsEnabled(),true);
 for(const f of ['opportunities.js','dc-opportunities.js','delaware-opportunities.js','grants-opportunities.js','la-opportunities.js','montgomery-opportunities.js','nyc-opportunities.js','webs-opportunities.js'])
  assert.ok(read('netlify/functions/'+f).includes('F.feedsEnabled()'),f);
 for(const f of ['sam-opportunities.js','dc-opportunities.js','socrata-opportunities.js','webs-opportunities.js','nyc-opportunities.js']){
  const src=read('netlify/functions/lib/'+f);
  assert.match(src,/Best-effort cache|Cache-read blip/,f);
 }
});
