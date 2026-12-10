import {test} from 'node:test';import assert from 'node:assert/strict';import {authDestination,authReturnQuery,loadAuthConfig,initialAuthView,signupPlan} from '../assets/auth-journey.mjs';
const PROJECT='11111111-1111-4111-8111-111111111111';
test('return destinations are internal and allowlisted; project invitations preserve a valid project',()=>{for(const [next,path]of Object.entries({workspace:'/workspace.html',knowledge:'/knowledge.html',compliance:'/compliance.html','rfp-upload':'/rfp-upload.html','email-draft':'/#portal'}))assert.equal(authDestination('?next='+next),path);for(const next of ['https://attacker.invalid','//attacker.invalid','javascript:alert(1)','__proto__','constructor'])assert.equal(authDestination('?next='+encodeURIComponent(next)),null);assert.equal(authDestination('?next=workspace&project='+PROJECT),'/workspace.html#'+PROJECT);assert.equal(authDestination('?next=workspace&project=//attacker.invalid'),'/workspace.html');});
test('confirmation and password recovery carry only the approved continuation, never email or token params',()=>{assert.equal(authReturnQuery('?next=workspace&project='+PROJECT+'&email=private%40example.com&token=private'),'?next=workspace&project='+PROJECT);assert.equal(authReturnQuery('?next=external&token=private'),'');});
test('client authentication loads the deployment-specific public configuration and never falls back to production',async()=>{const config={url:'https://wcrrywzleylmdsqqlise.supabase.co',key:'sb_publishable_fixture',private:'ignored'};assert.deepEqual(await loadAuthConfig(async()=>Response.json(config)),{url:config.url,key:config.key});await assert.rejects(()=>loadAuthConfig(async()=>new Response('{}',{status:503})),/temporarily unavailable/);await assert.rejects(()=>loadAuthConfig(async()=>Response.json({...config,key:'private-key'})),/temporarily unavailable/);});
test('an emailed draft handoff retains an owned analysis identifier across login and confirmation',()=>{assert.equal(authDestination('?next=email-draft&compliance='+PROJECT),'/?compliance='+PROJECT+'#portal');assert.equal(authReturnQuery('?next=email-draft&compliance='+PROJECT+'&email=private@example.com'),'?next=email-draft&compliance='+PROJECT);assert.equal(authDestination('?next=email-draft&compliance=javascript:invalid'),'/#portal');});
test('authenticated checkout continuation preserves only a supported plan and cannot form a redirect loop',()=>{assert.equal(authDestination('?next=checkout&plan=growth'),'/auth.html?plan=growth#checkout');assert.equal(authReturnQuery('?next=checkout&plan=growth&email=private@example.invalid'),'?next=checkout&plan=growth');assert.equal(authDestination('?next=checkout&plan=//attacker.invalid'),'/auth.html#checkout');});
test('mode=signup shows the create-account view first, never the login view',()=>{
 // Finding #11: the old page honored only mode=reset, so a trial
 // visitor sent to /auth.html?mode=signup saw "Welcome back".
 assert.equal(initialAuthView('?mode=signup',false),'signup');
 assert.equal(initialAuthView('?mode=signup&plan=growth',false),'signup');
 assert.equal(initialAuthView('?mode=signup',true),'account');
 assert.equal(initialAuthView('?mode=reset',false),'reset');
 assert.equal(initialAuthView('?mode=reset&plan=growth',true),'reset');
 assert.equal(initialAuthView('',false),'login');
 assert.equal(initialAuthView('?mode=login',false),'login');
 assert.equal(initialAuthView('',true),'account');
});
test('signup plan names only a known plan, never an injected value',()=>{
 assert.deepEqual(signupPlan('?mode=signup&plan=growth'),{id:'growth',name:'Growth',price:'$699/month',allowance:'20 proposals'});
 assert.deepEqual(signupPlan('?plan=grant-plus'),{id:'grant-plus',name:'Grant Plus',price:'$49/month',allowance:'5 grants'});
 assert.equal(signupPlan('?plan=//attacker.invalid'),null);
 assert.equal(signupPlan('?plan=pro%20x'),null);
 assert.equal(signupPlan(''),null);
});
