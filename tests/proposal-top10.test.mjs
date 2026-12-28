import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const share=require('../netlify/functions/lib/proposal-share');
const core=require('../netlify/functions/lib/proposal-core');
const S=require('../netlify/functions/lib/proposal-service');
const {createHandler}=require('../netlify/functions/proposal-share');
process.env.ANALYTICS_SIGNING_SECRET='test-signing-secret-at-least-32-chars-long';

// Proposal top 10, PR 1: share, track, and price (Dec 9, 2026). One
// section per feature; each section is independently readable.
// Feature 1 is share links + the per-document tracking hub.

// --- Feature 1: signed share tokens ---

test('feature 1: share token round-trips and a tampered token is rejected',()=>{
 const id='11111111-1111-4111-8111-111111111111';
 const token=share.sign(id);
 assert.equal(share.verifyShareToken(token),id);
 assert.throws(()=>share.verifyShareToken(token.slice(0,-1)+'0'),e=>e.status===401&&/invalid/.test(e.message));
 assert.throws(()=>share.verifyShareToken('not-a-token'),e=>e.status===401&&/invalid/.test(e.message));
 // A bare share id is not a token: the link is incomplete, not forged.
 // It fails before any database call, so no view is ever recorded.
 assert.throws(()=>share.verifyShareToken(id),e=>e.status===401&&/incomplete/.test(e.message));
});
test('feature 1: a free-tools job token never verifies as a share token',()=>{
 const F=require('../netlify/functions/lib/free-tools');
 const jobToken=F.sign('11111111-1111-4111-8111-111111111111');
 assert.throws(()=>share.verifyShareToken(jobToken),e=>e.status===401);
});
test('feature 1: share state distinguishes active, expired, revoked and missing',()=>{
 assert.equal(share.shareState(null),'not-found');
 assert.equal(share.shareState({revoked_at:'2026-12-09T00:00:00Z'}),'revoked');
 assert.equal(share.shareState({expires_at:'2020-01-01T00:00:00Z'}),'expired');
 assert.equal(share.shareState({expires_at:new Date(Date.now()+86400000).toISOString()}),'active');
 assert.equal(share.shareState({expires_at:null}),'active');
});

// --- Feature 1: public view model ---

function projectFixture(){const s=core.initial('Fictional','Fictional');s.sections=[{id:'sec-a',title:'Introduction',text:'We will deliver the work on time.',revision:0,status:'draft',claims:[],unverified:false,requirementIds:[]},{id:'sec-b',title:'Empty section',text:'',revision:0,status:'draft',claims:[],unverified:false,requirementIds:[]},{id:'sec-c',title:'Placeholder only',text:'[NEEDS INPUT: staffing plan]',revision:0,status:'draft',claims:[],unverified:false,requirementIds:[]}];s.requirements=[{id:'r1',text:'Submit by Friday.',mandatory:'Yes',category:'Administrative',status:'Needs Review',support:'needs review',sources:[]}];s.comments=[{actor:'someone',createdAt:'2026-12-09',text:'Internal only'}];return {id:'11111111-1111-4111-8111-111111111111',revision:4,org_id:'22222222-2222-4222-8222-222222222222',state:s,evidence_epoch:0};}
test('feature 1: public view shares only drafted sections and no internal data',()=>{
 const view=share.publicView(projectFixture(),{id:'33333333-3333-4333-8333-333333333333',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,created_at:'2026-12-09T00:00:00Z'});
 assert.equal(view.title,'Fictional');
 assert.equal(view.sections.length,1);
 assert.equal(view.sections[0].title,'Introduction');
 assert.equal(view.sectionsShared,1);
 assert.equal(view.sectionsTotal,3);
 assert.ok(!('comments' in view)&&!('requirements' in view)&&!JSON.stringify(view).includes('Internal only'));
 assert.ok(!JSON.stringify(view).includes('NEEDS INPUT'));
});

// --- Feature 1: tracking hub model ---

test('feature 1: hub counts one open per recipient and feeds newest first',()=>{
 const shares=[{id:'a',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:null,created_at:'2026-12-09T00:00:00Z',first_viewed_at:'2026-12-09T01:00:00Z',last_viewed_at:'2026-12-09T02:00:00Z'},{id:'b',recipient_name:'Sam',recipient_email:'sam@example.com',expires_at:null,revoked_at:null,created_at:'2026-12-09T00:00:00Z',first_viewed_at:null,last_viewed_at:null}];
 const events=[{id:'e1',share_id:'a',event_type:'view',section_id:null,seconds:null,detail:{},created_at:'2026-12-09T01:00:00Z'},{id:'e2',share_id:'a',event_type:'view',section_id:null,seconds:null,detail:{},created_at:'2026-12-09T02:00:00Z'},{id:'e3',share_id:'a',event_type:'dwell',section_id:'sec-a',seconds:42,detail:{},created_at:'2026-12-09T01:30:00Z'}];
 const hub=share.hubModel(shares,events);
 assert.equal(hub.shares[0].viewed,true);
 assert.equal(hub.shares[1].viewed,false);
 assert.equal(hub.shares[0].totalDwellSeconds,42);
 assert.deepEqual(hub.shares[0].dwellBySection,{'sec-a':42});
 assert.ok(Date.parse(hub.feed[0].at)>=Date.parse(hub.feed[1].at));
 assert.ok(hub.feed.some(f=>f.kind==='created'&&f.recipientName==='Sam'));
});

// --- Feature 1: proposal-share handler ---

const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
let original,env,role,calls,shareRow,projectRow;
const event=body=>({httpMethod:'POST',headers:{'x-nf-client-connection-ip':'127.0.0.1',authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
beforeEach(()=>{env={...process.env};process.env.PROPOSAL_WORKSPACE_ENABLED='true';original={};for(const key of ['rpc','project','db'])original[key]=S[key];original.config=S.kb.configuration;original.auth=S.kb.authenticate;original.kbRpc=S.kb.rpc;S.kb.configuration=()=>({});S.kb.rpc=async(c,n)=>{calls.push(n);};S.kb.authenticate=async e=>{if(!e.headers.authorization)S.kb.fail(401,'Sign in');return {user:{id},token:'test'};};calls=[];role='manager';shareRow={id:other,project_id:id,org_id:other,recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:null,first_viewed_at:null,last_viewed_at:null,created_at:'2026-12-09T00:00:00Z'};projectRow=projectFixture();
 S.rpc=async(c,n,args)=>{calls.push(n);if(n==='proposal_share_open')return [shareRow];if(n==='proposal_share_view')return {...shareRow,first_viewed_at:'2026-12-09T01:00:00Z',last_viewed_at:'2026-12-09T01:00:00Z'};if(n==='proposal_share_create')return {...shareRow,id:'44444444-4444-4444-8444-444444444444'};if(n==='proposal_share_list')return [shareRow];if(n==='proposal_share_events')return [];if(n==='proposal_share_revoke')return {...shareRow,revoked_at:'2026-12-09T03:00:00Z'};if(n==='ft_admit'||n==='proposal_share_dwell'||n==='proposal_share_select')return;throw Error('unexpected rpc '+n);};
 S.project=async(c,u,x,roles)=>{if(x!==id)S.kb.fail(403,'Denied');if(roles&&!roles.includes(role))S.kb.fail(403,'Denied');return projectRow;};
 S.db=async()=> [projectRow];});
afterEach(()=>{for(const [k,v]of Object.entries(original)){if(k==='config')S.kb.configuration=v;else if(k==='auth')S.kb.authenticate=v;else if(k==='kbRpc')S.kb.rpc=v;else S[k]=v;}process.env=env;});
const run=body=>createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(event(body));
test('feature 1: public view returns the public model and records one open',async()=>{
 const token=share.sign(other);const r=await run({action:'view',token});assert.equal(r.statusCode,200);const v=JSON.parse(r.body).view;assert.equal(v.sections.length,1);assert.equal(v.recipientName,'Pat');assert.ok(calls.includes('proposal_share_view'));assert.ok(calls.includes('ft_admit'));
});
test('feature 1: expired and revoked links return 410, bad tokens 401',async()=>{
 shareRow.expires_at='2020-01-01T00:00:00Z';let r=await run({action:'view',token:share.sign(other)});assert.equal(r.statusCode,410);assert.match(JSON.parse(r.body).error,/expired/);
 shareRow.expires_at=null;shareRow.revoked_at='2026-12-09T00:00:00Z';r=await run({action:'view',token:share.sign(other)});assert.equal(r.statusCode,410);assert.match(JSON.parse(r.body).error,/revoked/);
 shareRow.revoked_at=null;r=await run({action:'view',token:'bad.token'});assert.equal(r.statusCode,401);assert.match(JSON.parse(r.body).error,/invalid/);
});
test('feature 1: a bare share id reads as an incomplete link, not an invalid one, and never reaches the database',async()=>{
 // Dec 9, 2026 live check: opening share.html?t=<bare proposal_shares
 // id> returned 401 'Share link is invalid.' with no view recorded,
 // even though the share was active. The id alone is not the token;
 // the issued link is <id>.<hmac>. The page must say the link is
 // incomplete so the recipient uses the full link, and validation must
 // still fail before proposal_share_open or ft_admit run.
 const r=await run({action:'view',token:other});assert.equal(r.statusCode,401);assert.match(JSON.parse(r.body).error,/incomplete/);
 assert.ok(!calls.includes('proposal_share_open'));
 assert.ok(!calls.includes('proposal_share_view'));
 assert.ok(!calls.includes('ft_admit'));
});
test('share page diagnostic: a failed load shows the HTTP status, so 401 (bad token) reads differently from 404 (no share row)',()=>{
 const {readFileSync}=require('node:fs');
 const src=readFileSync(new URL('../assets/share.mjs',import.meta.url),'utf8');
 assert.ok(src.includes("e.status=r.status"));
 assert.ok(src.includes("(e.status?' (HTTP '+e.status+')':'')"));
 // A revoked link already reads as revoked, not invalid: the handler
 // returns 410 with its own message, and the page shows it.
 assert.ok(src.includes("e.message||'This proposal could not be loaded.'"));
});
test('feature 1: create validates recipient and expiry; viewer cannot create or revoke',async()=>{
 let r=await run({action:'create',projectId:id,recipientName:'Pat',recipientEmail:'not-an-email'});assert.equal(r.statusCode,400);
 r=await run({action:'create',projectId:id,recipientName:'Pat',recipientEmail:'pat@example.com',expiresAt:'2020-01-01'});assert.equal(r.statusCode,400);
 r=await run({action:'create',projectId:id,recipientName:'Pat',recipientEmail:'pat@example.com'});assert.equal(r.statusCode,200);const created=JSON.parse(r.body);assert.equal(share.verifyShareToken(created.token),'44444444-4444-4444-8444-444444444444');
 role='viewer';r=await run({action:'create',projectId:id,recipientName:'Pat',recipientEmail:'pat@example.com'});assert.equal(r.statusCode,403);
 r=await run({action:'revoke',projectId:id,shareId:other});assert.equal(r.statusCode,403);
 role='manager';r=await run({action:'revoke',projectId:id,shareId:other});assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).revoked,true);
 r=await run({action:'list',projectId:id});assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).hub.shares.length,1);
});
// --- Feature 7: interactive pricing tables ---

function pricingFixture(){return {rows:[
 {id:'r1',description:'Implementation',amount:1000,amountType:'amount',billing:'one-off',quantity:1,quantityMode:'fixed',quantityMin:null,quantityMax:null,optional:false,discount:0,choiceGroup:null},
 {id:'r2',description:'Monthly support',amount:100,amountType:'amount',billing:'monthly',quantity:2,quantityMode:'fixed',quantityMin:null,quantityMax:null,optional:false,discount:10,choiceGroup:null},
 {id:'r3',description:'Training (optional)',amount:500,amountType:'amount',billing:'one-off',quantity:1,quantityMode:'fixed',quantityMin:null,quantityMax:null,optional:true,discount:0,choiceGroup:null},
 {id:'r4',description:'Extra users',amount:50,amountType:'amount',billing:'monthly',quantity:1,quantityMode:'client',quantityMin:1,quantityMax:5,optional:false,discount:0,choiceGroup:null},
 {id:'r5',description:'Volume discount',amount:10,amountType:'percent',billing:'monthly',quantity:1,quantityMode:'fixed',quantityMin:null,quantityMax:null,optional:false,discount:0,choiceGroup:null},
 {id:'r6',description:'Standard support',amount:200,amountType:'amount',billing:'monthly',quantity:1,quantityMode:'fixed',quantityMin:null,quantityMax:null,optional:false,discount:0,choiceGroup:'Support tier'},
 {id:'r7',description:'Premium support',amount:400,amountType:'amount',billing:'monthly',quantity:1,quantityMode:'fixed',quantityMin:null,quantityMax:null,optional:false,discount:0,choiceGroup:'Support tier'}],choiceGroups:{'Support tier':{forceChoice:true}}};}
test('feature 7: pricing totals use sender defaults (optional off, forced choice first row, client qty at minimum)',()=>{
 const t=core.pricingTotals(pricingFixture(),null);
 assert.equal(t.totals['one-off'],1000);
 // monthly: support 100*2*0.9=180 + users 50*1=50 + standard 200 = 430; percent 10% of 430 = 43
 assert.equal(t.totals.monthly,473);
 assert.equal(t.lines.find(l=>l.rowId==='r3').included,false);
 assert.equal(t.lines.find(l=>l.rowId==='r6').included,true);
 assert.equal(t.lines.find(l=>l.rowId==='r7').included,false);
 assert.equal(t.lines.find(l=>l.rowId==='r5').lineTotal,43);
});
test('feature 7: recipient selections change totals server-side; client quantity clamps to min/max',()=>{
 const t=core.pricingTotals(pricingFixture(),{r3:{selected:true},r4:{quantity:99},r6:{selected:false},r7:{selected:true}});
 assert.equal(t.totals['one-off'],1500);
 // monthly: 180 + users clamped to 5*50=250 + premium 400 = 830; percent 10% = 83
 assert.equal(t.totals.monthly,913);
});
test('feature 7: forced-choice group with nothing selected fails; unknown selections fail',()=>{
 assert.throws(()=>core.pricingTotals(pricingFixture(),{r6:{selected:false},r7:{selected:false}}),e=>/Choose at least one/.test(e.message));
 assert.throws(()=>core.validatePricingSelections(pricingFixture(),{nope:{selected:true}}),e=>/Unknown pricing line/.test(e.message));
 assert.throws(()=>core.validatePricingSelections(pricingFixture(),{r4:{quantity:-1}}),e=>/quantity must be a number from 0 up/.test(e.message));
});
test('feature 7: normalizePricing rejects bad rows, bad billing, percent over 100 and client min above max',()=>{
 const bad=(rows,choiceGroups)=>()=>core.normalizePricing({rows,choiceGroups:choiceGroups||{}});
 assert.throws(bad([{id:'x',description:'Bad',amount:-1}]),e=>/0 to 1,000,000,000/.test(e.message));
 assert.throws(bad([{id:'x',description:'Bad',amount:10,billing:'weekly'}]),e=>/Billing must be/.test(e.message));
 assert.throws(bad([{id:'x',description:'Bad',amount:150,amountType:'percent'}]),e=>/0 to 100/.test(e.message));
 assert.throws(bad([{id:'x',description:'Bad',amount:10,quantityMode:'client',quantityMin:5,quantityMax:2}]),e=>/maximum must be at least the minimum/.test(e.message));
 assert.throws(bad(Array.from({length:51},(_,i)=>({id:'r'+i,description:'Line',amount:1}))),e=>/at most 50/.test(e.message));
 assert.throws(bad([{id:'x',description:'Bad',amount:10}],{H:{forceChoice:false}}),e=>/has no pricing lines/.test(e.message));
});
test('feature 7: pricing action saves the table on the project; export model carries server totals',async()=>{
 const s=core.initial('Fictional','Fictional');
 const saved=core.apply(s,'pricing',{rows:pricingFixture().rows,choiceGroups:pricingFixture().choiceGroups},'11111111-1111-4111-8111-111111111111',{});
 assert.equal(saved.pricing.rows.length,7);
 assert.equal(saved.pricing.updatedBy,'11111111-1111-4111-8111-111111111111');
 const E=require('../netlify/functions/lib/proposal-export');
 const m=E.model({id:'11111111-1111-4111-8111-111111111111',revision:1,evidence_epoch:0,state:saved},true);
 assert.equal(m.pricingTotals.totals['one-off'],1000);
 assert.equal(m.pricingTotals.totals.monthly,473);
 const rendered=await E.pdf(m);
 assert.ok(rendered.pages>=1);
 assert.ok(rendered.bytes.subarray(0,5).equals(Buffer.from('%PDF-')));
});
test('feature 7: public view carries pricing and defaults; select event validates and recomputes',async()=>{
 const s=core.initial('Fictional','Fictional');s.sections=[{id:'sec-a',title:'Intro',text:'We will deliver.',revision:0,status:'draft',claims:[],unverified:false}];
 const p=core.apply(s,'pricing',{rows:pricingFixture().rows,choiceGroups:pricingFixture().choiceGroups},'11111111-1111-4111-8111-111111111111',{});
 projectRow={...projectFixture(),state:p};
 shareRow.expires_at=null;shareRow.revoked_at=null;
 const token=share.sign(other);
 let r=await run({action:'view',token});assert.equal(r.statusCode,200);const v=JSON.parse(r.body).view;assert.equal(v.pricingTotals.totals['one-off'],1000);assert.equal(v.pricingTotals.totals.monthly,473);
 r=await run({action:'event',token,type:'select',selections:{r3:{selected:true},r4:{quantity:3}}});assert.equal(r.statusCode,200);const totals=JSON.parse(r.body).totals.totals;assert.equal(totals['one-off'],1500);assert.equal(totals.monthly,583);
 r=await run({action:'event',token,type:'select',selections:{bogus:{selected:true}}});assert.equal(r.statusCode,400);
});

// --- Feature 10: section engagement + unanswered-gap reporting ---

test('feature 10: gaps list requirements with no accepted evidence, excluding procedural, excluded and grant projects',()=>{
 const G=require('../netlify/functions/lib/proposal-gaps');
 const s=core.initial('Fictional','Fictional');
 s.requirements=[
  {id:'r-gap',text:'Provide three past performance references.',mandatory:'Yes',category:'Past Performance',status:'Needs Review',support:'needs review',sources:[]},
  {id:'r-covered',text:'Provide audited financial statements.',mandatory:'Yes',category:'Financial',status:'Needs Review',support:'needs review',sources:[]},
  {id:'r-proc',text:'Submit the proposal by the stated deadline.',mandatory:'Yes',category:'Submission',status:'Needs Review',support:'needs review',sources:[]},
  {id:'r-excl',text:'Out of scope item.',mandatory:'No',category:'Other',status:'Needs Review',support:'needs review',sources:[],disposition:'not applicable',reviewReason:'Not applicable to this proposal.',reviewedBy:'11111111-1111-4111-8111-111111111111'}];
 s.evidence=[{id:'e1',requirementId:'r-covered',decision:'accepted',stale:false,expired:false,citations:[],facts:[],text:'Audited statements attached.'}];
 const grant=core.initial('Grant X','Fictional',true);
 grant.requirements=[{id:'r-grant-gap',text:'Show community need.',mandatory:'Yes',category:'Eligibility',status:'Needs Review',support:'needs review',sources:[]}];
 const out=G.computeGaps([{id:'p1',state:s},{id:'p2',state:grant}]);
 assert.equal(out.gaps.length,1);
 assert.equal(out.gaps[0].requirementId,'r-gap');
 assert.equal(out.gaps[0].projectTitle,'Fictional');
 assert.equal(out.truncated,false);
});
test('feature 10: gaps cap per project and interleave, and report the true total (PR2 M11)',()=>{
 const G=require('../netlify/functions/lib/proposal-gaps');
 const s=core.initial('Fictional','Fictional');
 s.requirements=Array.from({length:250},(_,i)=>({id:'r'+i,text:'Requirement '+i,mandatory:'Yes',category:'Other',status:'Needs Review',support:'needs review',sources:[]}));
 const out=G.computeGaps([{id:'p1',state:s}]);
 // One project can no longer dominate the wall: at most 25 of its gaps
 // show, and the total is the true count, not the cap.
 assert.equal(out.gaps.length,25);
 assert.equal(out.total,250);
 assert.equal(out.truncated,true);
 // Two projects interleave round-robin: the small project's gaps all
 // appear, in order, instead of being crowded out by the large one.
 const big=core.initial('Big','Fictional');
 big.requirements=Array.from({length:100},(_,i)=>({id:'b'+i,text:'Big requirement '+i,mandatory:'Yes',category:'Other',status:'Needs Review',support:'needs review',sources:[]}));
 const small=core.initial('Small','Fictional');
 small.requirements=Array.from({length:3},(_,i)=>({id:'s'+i,text:'Small requirement '+i,mandatory:'Yes',category:'Other',status:'Needs Review',support:'needs review',sources:[]}));
 const mixed=G.computeGaps([{id:'p-big',state:big},{id:'p-small',state:small}]);
 assert.equal(mixed.gaps.length,28);
 assert.equal(mixed.total,103);
 assert.deepEqual(mixed.gaps.filter(g=>g.projectId==='p-small').map(g=>g.requirementId),['s0','s1','s2']);
 assert.equal(mixed.gaps[0].requirementId,'b0');
 assert.equal(mixed.gaps[1].requirementId,'s0');
});
test('feature 10: usage totals count shares, opens, drafted words and sign-offs with an honest average',()=>{
 const G=require('../netlify/functions/lib/proposal-gaps');
 const s=core.initial('Fictional','Fictional');
 s.sections=[{id:'sec-a',title:'Intro',text:'We will deliver the work on time.',revision:0,status:'draft',claims:[],unverified:false}];
 s.finalApproval={actor:'11111111-1111-4111-8111-111111111111',reason:'Approved.',contentHash:'x',evidenceEpoch:0,createdAt:'2026-12-09T00:00:00Z'};
 const s2=core.initial('Second','Fictional');
 s2.sections=[{id:'sec-a',title:'Intro',text:'Hello world.',revision:0,status:'draft',claims:[],unverified:false}];
 const shares=[{project_id:'p1',first_viewed_at:'2026-12-09T01:00:00Z'},{project_id:'p1',first_viewed_at:null},{project_id:'p2',first_viewed_at:'2026-12-09T01:00:00Z'}];
 const u=G.computeUsage([{id:'p1',state:s,created_at:'2026-12-04T00:00:00Z'},{id:'p2',state:s2,created_at:'2026-12-08T00:00:00Z'}],shares);
 assert.equal(u.projects,2);
 assert.equal(u.shared,3);
 assert.equal(u.viewed,2);
 assert.equal(u.wordsDrafted,9);
 assert.equal(u.signed,1);
 assert.equal(u.avgTimeToSignature,5);
 assert.ok(u.avgTimeToSignatureBasis.includes('1 signed proposal'));
 const empty=G.computeUsage([{id:'p2',state:s2,created_at:'2026-12-08T00:00:00Z'}],[]);
 assert.equal(empty.signed,0);
 assert.equal(empty.avgTimeToSignature,null);
 assert.equal(empty.avgTimeToSignatureBasis,null);
});
test('feature 10: usage counts completed draft previews once, never twice (PR2 M11)',()=>{
 const G=require('../netlify/functions/lib/proposal-gaps');
 const s=core.initial('Fictional','Fictional');
 s.sections=[{id:'sec-a',title:'Intro',text:'[NEEDS INPUT: evidence]',revision:0,status:'draft',claims:[],unverified:false}];
 // The saved section is only a placeholder, so the completed preview's
 // seven words count as drafted words.
 const withPreview=G.computeUsage([{id:'p1',state:s,created_at:'2026-12-04T00:00:00Z'}],[],[{projectId:'p1',sectionId:'sec-a',text:'We will deliver the work on time.'}]);
 assert.equal(withPreview.wordsDrafted,7);
 // Once the preview is accepted into the section, it counts once.
 s.sections[0].text='We will deliver the work on time.';
 const accepted=G.computeUsage([{id:'p1',state:s,created_at:'2026-12-04T00:00:00Z'}],[],[{projectId:'p1',sectionId:'sec-a',text:'We will deliver the work on time.'}]);
 assert.equal(accepted.wordsDrafted,7);
 // A placeholder-only preview adds no words of its own.
 const placeholder=G.computeUsage([{id:'p1',state:s,created_at:'2026-12-04T00:00:00Z'}],[],[{projectId:'p1',sectionId:'sec-a',text:'[NEEDS INPUT: evidence]'}]);
 assert.equal(placeholder.wordsDrafted,7);
});
test('feature 10: gaps and usage actions read org projects the caller can see',async()=>{
 const P=require('../netlify/functions/proposals');
 const s=core.initial('Fictional','Fictional');
 s.requirements=[{id:'r-gap',text:'Provide three past performance references.',mandatory:'Yes',category:'Past Performance',status:'Needs Review',support:'needs review',sources:[]}];
 s.sections=[{id:'sec-a',title:'Intro',text:'We will deliver the work on time.',revision:0,status:'draft',claims:[],unverified:false}];
 const orgId='22222222-2222-4222-8222-222222222222';
 const projects=[{id:'11111111-1111-4111-8111-111111111111',org_id:orgId,title:'Fictional',created_at:'2026-12-04T00:00:00Z',state:s}];
 const origConfig=S.kb.configuration,origAuth=S.kb.authenticate,origDb=S.kb.database,origRpc=S.rpc,origSdb=S.db;
 S.kb.configuration=()=>({});S.kb.authenticate=async()=>({user:{id},token:'test'});S.kb.database=async()=>projects;S.rpc=async()=>{};S.db=async()=>[{project_id:projects[0].id,first_viewed_at:'2026-12-09T01:00:00Z'}];
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  let r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'gaps',orgId}));assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).gaps.length,1);
  r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'usage',orgId}));assert.equal(r.statusCode,200);const u=JSON.parse(r.body);assert.equal(u.shared,1);assert.equal(u.viewed,1);assert.equal(u.wordsDrafted,7);
 }finally{S.kb.configuration=origConfig;S.kb.authenticate=origAuth;S.kb.database=origDb;S.rpc=origRpc;S.db=origSdb;}
});



// --- Feature 3: sentence-level compliance shred ---

const shredLib=require('../netlify/functions/lib/sentence-shred');
test('feature 3: classifier marks obligations as requirements and optionals, blanks and background as non-requirements',()=>{
 assert.deepEqual(shredLib.classifySentence('The contractor shall provide cloud hosting.'),{isRequirement:true,category:'technical',justification:'States an obligation ("shall").'});
 assert.equal(shredLib.classifySentence('Bidders must submit three copies.').isRequirement,true);
 assert.equal(shredLib.classifySentence('Submit proof of insurance of at least $1,000,000.').isRequirement,true);
 assert.equal(shredLib.classifySentence('All quotes are due December 31, 2026.').isRequirement,true);
 assert.equal(shredLib.classifySentence('Bidders may submit questions.').isRequirement,false);
 assert.equal(shredLib.classifySentence('An additional presentation is optional.').isRequirement,false);
 assert.equal(shredLib.classifySentence('This RFP describes the background of the program.').isRequirement,false);
 assert.equal(shredLib.classifySentence('TBD').isRequirement,false);
 assert.equal(shredLib.classifySentence('').isRequirement,false);
 assert.equal(shredLib.classifySentence('The contract price shall not exceed $500,000.').category,'financial');
 assert.equal(shredLib.classifySentence('The contractor shall indemnify the government against liability.').category,'legal');
 assert.equal(shredLib.classifySentence('Provide a project management plan with milestones.').category,'management');
});
function shredSegments(){
 return [
  {id:'seg1',text:'Proposals are due December 31, 2026. Bidders must submit three copies. This RFP describes the background of the program.',page:1,section:'Instructions',document_id:'doc1'},
  {id:'seg2',text:'The contractor shall provide cloud hosting. Submit proof of insurance of at least $1,000,000.',page:2,section:'Scope',document_id:'doc1'},
  {id:'seg3',text:'TBD',page:2,section:'Scope',document_id:'doc1'},
 ];
}
test('feature 3: shred has one row per sentence with page, requirement flag, category, justification and requirement links',()=>{
 const requirements=[{id:'r1',stableId:'REQ-ABCDEF0123',text:'Submit proof of insurance of at least $1,000,000.',sources:[{quote:'Submit proof of insurance of at least $1,000,000.',page:2,section:'Scope',document_id:'doc1'}]}];
 const out=shredLib.shredSentences(shredSegments(),[{id:'doc1',name:'RFP.pdf'}],requirements);
 assert.equal(out.rows.length,6);
 assert.equal(out.truncated,false);
 assert.deepEqual(out.rows.map(r=>r.sentence),['Proposals are due December 31, 2026.','Bidders must submit three copies.','This RFP describes the background of the program.','The contractor shall provide cloud hosting.','Submit proof of insurance of at least $1,000,000.','TBD']);
 assert.deepEqual(out.rows.map(r=>r.page),[1,1,1,2,2,2]);
 assert.deepEqual(out.rows.map(r=>r.isRequirement),[true,true,false,true,true,false]);
 assert.ok(out.rows.every(r=>shredLib.SHRED_CATEGORIES.includes(r.category)&&typeof r.justification==='string'&&r.justification.length>0));
 const linked=out.rows.find(r=>r.sentence.startsWith('Submit proof'));
 assert.equal(linked.requirementId,'r1');
 assert.equal(linked.stableId,'REQ-ABCDEF0123');
 assert.equal(out.rows.filter(r=>r.requirementId).length,1);
 assert.equal(out.counts.total,6);
 assert.equal(out.counts.requirements,4);
 assert.equal(out.counts.nonRequirements,2);
 assert.equal(out.counts.linked,1);
});
test('feature 3: shred XLSX is a real workbook with the matrix headers and rows',async()=>{
 const {sentenceShredXlsx}=await import('../assets/compliance-export.mjs');
 const out=shredLib.shredSentences(shredSegments(),[{id:'doc1',name:'RFP.pdf'}],[]);
 const bytes=sentenceShredXlsx({at:'2026-12-09T00:00:00Z',rows:out.rows,counts:out.counts,truncated:false});
 assert.ok(Buffer.from(bytes).subarray(0,2).equals(Buffer.from('PK')));
 const text=new TextDecoder().decode(bytes);
 for(const h of ['Page','Sentence','Is Requirement','Category','Justification','Linked Requirement'])assert.ok(text.includes(h),h);
 assert.ok(text.includes('The contractor shall provide cloud hosting.'));
 assert.ok(text.includes('does not map requirements to proposal answers'));
});
test('feature 3: sentenceShred action stores rows on the project and commits sentence.shredded',async()=>{
 const P=require('../netlify/functions/proposals');
 const analysisId='55555555-5555-4555-8555-555555555555';
 const state=core.initial('Fictional','Fictional');
 state.analysis={id:analysisId};
 state.requirements=[{id:'r1',stableId:'REQ-ABCDEF0123',text:'Submit proof of insurance of at least $1,000,000.',mandatory:'Yes',category:'Legal',status:'Needs Review',support:'needs review',sources:[{quote:'Submit proof of insurance of at least $1,000,000.',page:2,section:'Scope',document_id:'doc1'}]}];
 projectRow={...projectFixture(),state,revision:4,evidence_epoch:0};
 process.env.PROPOSAL_EVIDENCE_ENABLED='true';
 const savedRpc=S.rpc,savedKbRpc=S.kb.rpc,savedDb=S.db,savedProject=S.project,savedDatabase=S.kb.database;
 let committed=null;
 S.rpc=async(c,n,args)=>{if(n==='admit')return;if(n==='people')return [];throw Error('unexpected rpc '+n);};
 S.kb.rpc=async(c,n,args)=>{if(n==='pw_admit')return;if(n==='pw_people')return [];if(n==='pw_commit'){committed=args;return {...projectRow,revision:5,state:args.p_state,evidence_epoch:0};}throw Error('unexpected kb rpc '+n);};
 // proposal-service internals call the module-local db, which is
 // kb.database — not the exported S.db — so the member rows go here.
 S.kb.database=async(c,path)=>{if(String(path).startsWith('pw_members'))return [{user_id:id,role:'manager',email_opt_in:true}];if(String(path).startsWith('kb_memberships'))return [{user_id:id,role:'owner'}];return [];};
 S.db=async(c,path)=>{if(path.startsWith('pw_members'))return [{user_id:id,role:'manager',email_opt_in:true}];if(path.startsWith('kb_memberships'))return [{user_id:id,role:'owner'}];return [];};
 S.project=async()=>projectRow;
 try{
  const handler=P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */,compliance:async()=>({statusCode:200,body:JSON.stringify({analysis:{id:analysisId,documents:[{id:'doc1',name:'RFP.pdf',segments:shredSegments()}]}})})});
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  const r=await handler(ev({action:'sentenceShred',projectId:id,revision:4,evidenceEpoch:0}));
  assert.equal(r.statusCode,200);
  assert.equal(committed.p_operation,'sentence.shredded');
  const shred=committed.p_state.sentenceShred;
  assert.equal(shred.rows.length,6);
  assert.equal(shred.counts.requirements,4);
  assert.equal(shred.rows.find(x=>x.sentence.startsWith('Submit proof')).requirementId,'r1');
  assert.equal(shred.analysisId,analysisId);
 }finally{S.rpc=savedRpc;S.kb.rpc=savedKbRpc;S.db=savedDb;S.project=savedProject;S.kb.database=savedDatabase;delete process.env.PROPOSAL_EVIDENCE_ENABLED;}
});
test('feature 3: sentenceShred without a stored analysis is a 409, not a silent empty shred',async()=>{
 const P=require('../netlify/functions/proposals');
 const state=core.initial('Fictional','Fictional');
 projectRow={...projectFixture(),state,revision:4,evidence_epoch:0};
 process.env.PROPOSAL_EVIDENCE_ENABLED='true';
 const savedRpc=S.rpc,savedProject=S.project,savedKbRpc=S.kb.rpc,savedDb=S.db,savedDatabase=S.kb.database;
 S.rpc=async(c,n)=>{if(n==='admit')return;throw Error('unexpected rpc '+n);};
 S.kb.rpc=async(c,n)=>{if(n==='pw_people')return [];throw Error('unexpected kb rpc '+n);};
 S.kb.database=async(c,path)=>{if(String(path).startsWith('pw_members'))return [{user_id:id,role:'manager',email_opt_in:true}];if(String(path).startsWith('kb_memberships'))return [{user_id:id,role:'owner'}];return [];};
 S.db=async(c,path)=>{if(path.startsWith('pw_members'))return [{user_id:id,role:'manager',email_opt_in:true}];if(path.startsWith('kb_memberships'))return [{user_id:id,role:'owner'}];return [];};
 S.project=async()=>projectRow;
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  const r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'sentenceShred',projectId:id,revision:4,evidenceEpoch:0}));
  assert.equal(r.statusCode,409);
 }finally{S.rpc=savedRpc;S.project=savedProject;S.kb.rpc=savedKbRpc;S.db=savedDb;S.kb.database=savedDatabase;delete process.env.PROPOSAL_EVIDENCE_ENABLED;}
});
test('feature 3: export package includes sentence-shred.xlsx once a shred is saved',async()=>{
 const E=require('../netlify/functions/lib/proposal-export');
 const s=core.initial('Fictional','Fictional');
 s.sections=[{id:'sec-a',title:'Intro',text:'We will deliver.',revision:0,status:'draft',claims:[],unverified:false}];
 const out=shredLib.shredSentences(shredSegments(),[{id:'doc1',name:'RFP.pdf'}],[]);
 s.sentenceShred={at:'2026-12-09T00:00:00Z',analysisId:'55555555-5555-4555-8555-555555555555',rows:out.rows,counts:out.counts,truncated:false};
 const files=await E.packageFiles({id:'11111111-1111-4111-8111-111111111111',revision:1,evidence_epoch:0,state:s},{draft:true});
 assert.ok(files.files['sentence-shred.xlsx']);
 assert.ok(files.files['sentence-shred.xlsx'].subarray(0,2).equals(Buffer.from('PK')));
 assert.ok(files.manifest.files.some(f=>f.name==='sentence-shred.xlsx'));
});

test('feature 3 fix: the sentence-shred buttons use the plain-language label',()=>{
 // The live check found the run control still reading "Run sentence
 // shred" after the UX rename ("Shred" becomes "Break into
 // requirements" on buttons). Both the run and re-run buttons use the
 // plain-language label now.
 const {readFileSync}=require('node:fs');
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 // PR2 shred re-run nit (Dec 9, 2026): the first-run button reads
 // "Break into requirements" and the re-run button "Break into
 // requirements again"; the RFP-tab button picks between them on whether
 // requirements already exist.
 assert.ok(ws.includes("button(s.requirements.length?'Break into requirements again':'Break into requirements'"), "RFP-tab shred button does not switch label on existing requirements");
 assert.ok(ws.includes("button('Break into requirements again'"), "re-run shred button missing");
 assert.ok(!ws.includes('Run sentence shred'));
 assert.ok(!ws.includes('Re-run sentence shred'));
});

// --- Feature 8: template gallery + reusable content library ---

const T=require('../netlify/functions/lib/proposal-templates');
const L=require('../netlify/functions/lib/proposal-library');
test('feature 8: a template structure becomes unverified draft sections with no claims or requirement links',()=>{
 const sections=T.sectionsFromTemplate([{title:'Cover letter',text:'[NEEDS INPUT: address the buyer.]'},{title:'Pricing',text:'See the pricing table.'}],'11111111-1111-4111-8111-111111111111');
 assert.equal(sections.length,2);
 assert.ok(sections.every(x=>x.status==='draft'&&x.unverified===true&&x.claims.length===0&&x.requirementIds.length===0&&x.revision===0));
 assert.equal(sections[0].title,'Cover letter');
 assert.throws(()=>T.normalizeTemplate({name:'Bad',type:'unknown',sections:[{title:'A',text:'x'}]}),e=>/template type/.test(e.message));
 assert.throws(()=>T.normalizeTemplate({name:'Bad',type:'cover',sections:[]}),e=>/1 to 50 sections/.test(e.message));
});
test('feature 8: block validation rejects bad types and bad pricing payloads, and caps at 200 per org',()=>{
 assert.throws(()=>L.normalizeBlock({name:'Bad',type:'unknown',content:{sections:[{title:'A',text:'x'}]}}),e=>/block type/.test(e.message));
 assert.throws(()=>L.normalizeBlock({name:'Bad',type:'standard-section',content:{sections:[]}}),e=>/at least one section/.test(e.message));
 assert.throws(()=>L.normalizeBlock({name:'Bad',type:'pricing-table',content:{sections:[],pricing:{rows:[{id:'x',description:'Bad',amount:-1}]}}}),e=>/0 to 1,000,000,000/.test(e.message));
 const ok=L.normalizeBlock({name:'Pricing',type:'pricing-table',content:{sections:[{title:'Pricing',text:'See table.'}],pricing:{rows:[{id:'r1',description:'Implementation',amount:1000}],choiceGroups:{}}}});
 assert.equal(ok.content.pricing.rows.length,1);
 assert.equal(L.LIBRARY_LIMIT,200);
});
test('feature 8: block matching ranks name hits first and falls back to most recent with no keyword hit',()=>{
 const entries=[
  {id:'b1',name:'Standard signature',type:'signature-block',content:{sections:[{title:'Signature',text:'Best regards, the team'}]},updatedAt:'2026-12-08T00:00:00Z'},
  {id:'b2',name:'Pricing intro',type:'standard-section',content:{sections:[{title:'Pricing',text:'Our signature pricing approach'}]},updatedAt:'2026-12-09T00:00:00Z'},
 ];
 const ranked=L.matchBlocks('signature block for the proposal',entries);
 assert.equal(ranked[0].id,'b1');
 assert.ok(ranked[0].score>ranked[1].score);
 const fallback=L.matchBlocks('zzzqqq',entries);
 assert.equal(fallback[0].id,'b2');
 assert.equal(fallback[0].score,0);
});
test('feature 8: inserting a block adds unverified draft sections and applies its pricing table; review still requires evidence confirmation',()=>{
 const s=core.initial('Fictional','Fictional');
 const after=core.apply(s,'insertContentBlock',{block:{sections:[{title:'Signature block',text:'Best regards.'}],pricing:{rows:[{id:'r1',description:'Implementation',amount:1000}],choiceGroups:{}}}},'11111111-1111-4111-8111-111111111111',{});
 assert.equal(after.sections.length,1);
 assert.equal(after.sections[0].status,'draft');
 assert.equal(after.sections[0].unverified,true);
 assert.deepEqual(after.sections[0].claims,[]);
 assert.equal(after.pricing.rows.length,1);
 assert.throws(()=>core.apply(after,'reviewSection',{sectionId:after.sections[0].id,sectionRevision:0,status:'approved',reason:'Looks fine.',confirmEvidence:false},'11111111-1111-4111-8111-111111111111',{reviewer:true,members:[]}),e=>/Resolve placeholders and confirm/.test(e.message));
});
function feature8Stubs({templateRow=null,blockRow=null,blockCount=0}={}){
 const savedRpc=S.rpc,savedKbRpc=S.kb.rpc,savedDb=S.db,savedProject=S.project,savedDatabase=S.kb.database;
 const calls=[];
 S.rpc=async(c,n,args)=>{calls.push([n,args]);if(n==='admit')return;if(n==='people')return [];if(n==='create')return '66666666-6666-4666-8666-666666666666';throw Error('unexpected rpc '+n);};
 S.kb.rpc=async(c,n,args)=>{if(n==='pw_admit')return;if(n==='pw_people')return [];if(n==='pw_commit')return {...projectRow,revision:projectRow.revision+1,state:args.p_state,evidence_epoch:0};throw Error('unexpected kb rpc '+n);};
 S.kb.database=async(c,path)=>{if(String(path).startsWith('pw_members'))return [{user_id:id,role:'manager',email_opt_in:true}];if(String(path).startsWith('kb_memberships'))return [{user_id:id,role:'owner'}];return [];};
 S.db=async(c,path,options)=>{
  if(String(path).startsWith('kb_memberships'))return [{user_id:id}];
  if(String(path).startsWith('proposal_templates?id=eq.'))return templateRow?[templateRow]:[];
  if(String(path).startsWith('proposal_templates?select='))return templateRow?[templateRow]:[];
  if(String(path).startsWith('proposal_content_blocks?id=eq.'))return blockRow?[blockRow]:[];
  if(String(path).startsWith('proposal_content_blocks?org_id=eq.')&&String(path).includes('select=id&limit=201'))return Array.from({length:blockCount},(_,i)=>({id:'b'+i}));
  if(String(path).startsWith('proposal_content_blocks?org_id=eq.'))return blockRow?[blockRow]:[];
  if(options&&options.method==='POST')return [{...(options.body||{}),id:'77777777-7777-4777-8777-777777777777'}];
  return [];
 };
 S.project=async()=>projectRow;
 return {savedRpc,savedKbRpc,savedDb,savedProject,savedDatabase,calls,restore(){S.rpc=savedRpc;S.kb.rpc=savedKbRpc;S.db=savedDb;S.project=savedProject;S.kb.database=savedDatabase;}};
}
test('feature 8: templateCreate builds a new draft project from a built-in template',async()=>{
 const P=require('../netlify/functions/proposals');
 const templateRow={id:'88888888-8888-4888-8888-888888888888',org_id:null,name:'Cover letter',type:'cover',structure:{sections:[{title:'Cover letter',text:'[NEEDS INPUT: address the buyer.]'},{title:'Contact',text:'[NEEDS INPUT: point of contact.]'}]},created_at:'2026-12-09T00:00:00Z'};
 const h=feature8Stubs({templateRow});
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  const r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'templateCreate',orgId:'22222222-2222-4222-8222-222222222222',templateId:templateRow.id,title:'Acme proposal'}));
  assert.equal(r.statusCode,200);
  assert.equal(JSON.parse(r.body).id,'66666666-6666-4666-8666-666666666666');
  const created=h.calls.find(([n])=>n==='create');
  assert.equal(created[1].p_state.sections.length,2);
  assert.ok(created[1].p_state.sections.every(x=>x.status==='draft'&&x.unverified===true));
  assert.equal(created[1].p_title,'Acme proposal');
 }finally{h.restore();}
});
test('feature 8: templateList returns built-ins plus the org templates, and a foreign org template cannot start a project',async()=>{
 const P=require('../netlify/functions/proposals');
 const templateRow={id:'88888888-8888-4888-8888-888888888888',org_id:null,name:'Cover letter',type:'cover',structure:{sections:[{title:'Cover letter',text:'x'}]},created_at:'2026-12-09T00:00:00Z'};
 const h=feature8Stubs({templateRow});
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  let r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'templateList',orgId:'22222222-2222-4222-8222-222222222222'}));
  assert.equal(r.statusCode,200);
  assert.equal(JSON.parse(r.body).templates.length,1);
  assert.equal(JSON.parse(r.body).templates[0].typeLabel,'Cover');
  const foreign={...templateRow,org_id:'99999999-9999-4999-8999-999999999999'};
  const h2=feature8Stubs({templateRow:foreign});
  try{
   r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'templateCreate',orgId:'22222222-2222-4222-8222-222222222222',templateId:foreign.id,title:'Acme proposal'}));
   assert.equal(r.statusCode,404);
  }finally{h2.restore();}
 }finally{h.restore();}
});
test('feature 8: contentBlockSave enforces the 200-entry cap and contentBlockInsert commits the block as draft sections',async()=>{
 const P=require('../netlify/functions/proposals');
 const blockRow={id:'77777777-7777-4777-8777-777777777777',org_id:'22222222-2222-4222-8222-222222222222',name:'Signature',type:'signature-block',content:{sections:[{title:'Signature',text:'Best regards.'}]},created_at:'2026-12-09T00:00:00Z',updated_at:'2026-12-09T00:00:00Z'};
 const state=core.initial('Fictional','Fictional');
 projectRow={...projectFixture(),state,revision:4,evidence_epoch:0};
 process.env.PROPOSAL_BUILDER_ENABLED='true';
 const h=feature8Stubs({blockRow,blockCount:200});
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  let r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'contentBlockSave',orgId:'22222222-2222-4222-8222-222222222222',name:'Extra',type:'standard-section',content:{sections:[{title:'A',text:'x'}]}}));
  assert.equal(r.statusCode,400);
  const h2=feature8Stubs({blockRow,blockCount:0});
  try{
   r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'contentBlockSave',orgId:'22222222-2222-4222-8222-222222222222',name:'Signature',type:'signature-block',content:{sections:[{title:'Signature',text:'Best regards.'}]}}));
   assert.equal(r.statusCode,200);
   assert.equal(JSON.parse(r.body).block.name,'Signature');
   let committed=null;
   const origKbRpc=S.kb.rpc;
   S.kb.rpc=async(c,n,args)=>{if(n==='pw_admit')return;if(n==='pw_people')return [];if(n==='pw_commit'){committed=args;return {...projectRow,revision:5,state:args.p_state,evidence_epoch:0};}throw Error('unexpected kb rpc '+n);};
   try{
    r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'contentBlockInsert',projectId:id,revision:4,evidenceEpoch:0,blockId:blockRow.id}));
    assert.equal(r.statusCode,200);
    assert.equal(committed.p_operation,'section.saved');
    assert.equal(committed.p_state.sections.length,1);
    assert.equal(committed.p_state.sections[0].title,'Signature');
    assert.equal(committed.p_state.sections[0].unverified,true);
   }finally{S.kb.rpc=origKbRpc;}
  }finally{h2.restore();}
 }finally{h.restore();delete process.env.PROPOSAL_BUILDER_ENABLED;}
});

// --- Feature 9: approval as a workflow step ---
const approvalLib=require('../netlify/functions/lib/proposal-approval');
const approverA='33333333-3333-4333-8333-333333333333',approverB='44444444-4444-4444-8444-444444444444';
function approvalRow(overrides={}){return {id:'55555555-5555-4555-8555-555555555555',project_id:id,org_id:other,approver_id:approverA,submitted_by:id,note:'',status:'pending',comment:'',submitted_revision:4,created_at:'2026-12-09T00:00:00Z',decided_at:null,updated_at:'2026-12-09T00:00:00Z',...overrides};}
const approvalMembers=[{user_id:id,role:'manager'},{user_id:approverA,role:'reviewer'},{user_id:approverB,role:'reviewer'}];
const labelOf=x=>({[id]:'Archit',[approverA]:'Pat',[approverB]:'Sam'})[x]||x;
test('feature 9: approvalSummary derives none, in-review, approved, changes-requested and outdated from the latest submission only',()=>{
 assert.equal(approvalLib.approvalSummary([],labelOf).status,'none');
 assert.equal(approvalLib.approvalSummary([approvalRow()],labelOf).status,'in-review');
 const approved=approvalLib.approvalSummary([approvalRow({approver_id:approverA,status:'approved',decided_at:'2026-12-09T01:00:00Z'}),approvalRow({id:'66666666-6666-4666-8666-666666666666',approver_id:approverB,status:'approved',decided_at:'2026-12-09T02:00:00Z'})],labelOf);
 assert.equal(approved.status,'approved');
 assert.deepEqual(approved.approvedBy.map(a=>a.label),['Pat','Sam']);
 const changes=approvalLib.approvalSummary([approvalRow({approver_id:approverA,status:'approved',decided_at:'2026-12-09T01:00:00Z'}),approvalRow({id:'66666666-6666-4666-8666-666666666666',approver_id:approverB,status:'changes-requested',comment:'Rewrite the pricing.',decided_at:'2026-12-09T02:00:00Z'})],labelOf);
 assert.equal(changes.status,'changes-requested');
 assert.equal(changes.requestedChanges.label,'Sam');
 assert.equal(changes.requestedChanges.comment,'Rewrite the pricing.');
 const outdated=approvalLib.approvalSummary([approvalRow({approver_id:approverA,status:'approved',decided_at:'2026-12-09T01:00:00Z'}),approvalRow({id:'66666666-6666-4666-8666-666666666666',approver_id:approverB,status:'outdated'})],labelOf);
 assert.equal(outdated.status,'outdated');
 // An older approved submission does not hide a newer pending one.
 const mixed=approvalLib.approvalSummary([approvalRow({submitted_revision:3,status:'approved',decided_at:'2026-12-08T01:00:00Z'}),approvalRow({id:'66666666-6666-4666-8666-666666666666',submitted_revision:4})],labelOf);
 assert.equal(mixed.status,'in-review');
 assert.equal(mixed.approvers.length,1);
});
test('feature 9: submit validation rejects unknown, non-team, viewer, duplicate and too many approvers',()=>{
 assert.throws(()=>approvalLib.normalizeApprovalSubmit({approverIds:['99999999-9999-4999-8999-999999999999']},approvalMembers),e=>/project team/.test(e.message));
 assert.throws(()=>approvalLib.normalizeApprovalSubmit({approverIds:[approverA,approverA]},approvalMembers),e=>/once/.test(e.message));
 assert.throws(()=>approvalLib.normalizeApprovalSubmit({approverIds:Array.from({length:11},(_,i)=>'77777777-7777-4777-8777-77777777777'+i)},approvalMembers),e=>/1 to 10/.test(e.message));
 assert.throws(()=>approvalLib.normalizeApprovalSubmit({approverIds:[approverA],note:'x'.repeat(2001)},approvalMembers),e=>/exceeds the supported limit/.test(e.message));
 assert.throws(()=>approvalLib.normalizeApprovalSubmit({approverIds:[id]},[{user_id:id,role:'viewer'}]),e=>/project team/.test(e.message));
 assert.deepEqual(approvalLib.normalizeApprovalSubmit({approverIds:[approverA,approverB],note:'Please review.'},approvalMembers),{approverIds:[approverA,approverB],note:'Please review.'});
});
test('feature 9: decision validation requires a comment for changes-requested only',()=>{
 assert.throws(()=>approvalLib.normalizeApprovalDecision({decision:'changes-requested',comment:''}),e=>/comment/.test(e.message));
 assert.throws(()=>approvalLib.normalizeApprovalDecision({decision:'maybe'}),e=>/Approve or request/.test(e.message));
 assert.deepEqual(approvalLib.normalizeApprovalDecision({decision:'approved'}),{decision:'approved',comment:''});
 assert.deepEqual(approvalLib.normalizeApprovalDecision({decision:'changes-requested',comment:'Fix the totals.'}),{decision:'changes-requested',comment:'Fix the totals.'});
});
function feature9Stubs({approvals=[]}={}){
 const savedRpc=S.rpc,savedKbRpc=S.kb.rpc,savedDb=S.db,savedProject=S.project,savedDatabase=S.kb.database;
 const dbCalls=[],committed=[];
 const store=approvals.map(r=>({...r}));
 S.rpc=async(c,n)=>{if(n==='admit')return;if(n==='people')return [];throw Error('unexpected rpc '+n);};
 S.kb.rpc=async(c,n,args)=>{if(n==='pw_admit')return;if(n==='pw_people')return [];if(n==='pw_commit'){committed.push(args);return {...projectRow,revision:projectRow.revision+1,state:args.p_state,evidence_epoch:0};}throw Error('unexpected kb rpc '+n);};
 S.kb.database=async(c,path,options)=>{
  const p=String(path);
  if(p.startsWith('pw_members'))return [{user_id:id,role:'manager',email_opt_in:true},{user_id:approverA,role:'reviewer',email_opt_in:true},{user_id:approverB,role:'reviewer',email_opt_in:true}];
  if(p.startsWith('kb_memberships'))return [{user_id:id,role:'owner'},{user_id:approverA,role:'reviewer'},{user_id:approverB,role:'reviewer'}];
  if(p.startsWith('proposal_approvals')){
   dbCalls.push(['kb',p,options]);
   if(options&&options.method==='PATCH'){
    const lt=p.match(/submitted_revision=lt\.(\d+)/);
    for(const row of store)if(row.status==='pending'&&(!lt||row.submitted_revision<Number(lt[1])))Object.assign(row,options.body);
    return [];
   }
   return [...store];
  }
  return [];
 };
 S.db=async(c,path,options)=>{
  const p=String(path);
  dbCalls.push(['S',p,options]);
  if(p.startsWith('kb_memberships'))return [{user_id:id}];
  if(p.startsWith('proposal_approvals')){
   if(options&&options.method==='POST'){const row={...(options.body||{}),id:'66666666-6666-4666-8666-666666666666',created_at:'2026-12-09T00:00:00Z',decided_at:null,updated_at:'2026-12-09T00:00:00Z'};store.push(row);return [row];}
   if(options&&options.method==='PATCH'){
    const idMatch=p.match(/(?:[?&])id=eq\.([0-9a-f-]+)/i);
    for(const row of store){if(idMatch){if(row.id===idMatch[1])Object.assign(row,options.body);}else if(row.status==='pending')Object.assign(row,options.body);}
    return [];
   }
   let rows=[...store];
   const idMatch=p.match(/(?:[?&])id=eq\.([0-9a-f-]+)/i);
   if(idMatch)rows=rows.filter(r=>r.id===idMatch[1]);
   const approverMatch=p.match(/approver_id=eq\.([0-9a-f-]+)/i);
   if(approverMatch)rows=rows.filter(r=>r.approver_id===approverMatch[1]);
   if(p.includes('status=eq.pending'))rows=rows.filter(r=>r.status==='pending');
   return rows;
  }
  return [];
 };
 S.project=async()=>projectRow;
 return {savedRpc,savedKbRpc,savedDb,savedProject,savedDatabase,dbCalls,committed,store,restore(){S.rpc=savedRpc;S.kb.rpc=savedKbRpc;S.db=savedDb;S.project=savedProject;S.kb.database=savedDatabase;}};
}
test('feature 9: S.commit marks pending approvals outdated on the next saved revision, and a missing table never fails the save',async()=>{
 const savedRpc=S.kb.rpc,savedDatabase=S.kb.database;
 const patches=[];
 S.kb.rpc=async(c,n,args)=>{if(n==='pw_commit')return {...projectRow,revision:5,state:args.p_state,evidence_epoch:0};throw Error('unexpected kb rpc '+n);};
 S.kb.database=async(c,path,options)=>{if(String(path).startsWith('proposal_approvals')){patches.push([String(path),options]);return [];}return [];};
 try{
  const saved=await S.commit({}, {id}, projectRow, projectRow.state, 'section.saved');
  assert.equal(saved.revision,5);
  assert.equal(patches.length,1);
  assert.ok(patches[0][0].includes('status=eq.pending&submitted_revision=lt.5'));
  assert.equal(patches[0][1].body.status,'outdated');
  // A commit whose saved row is missing (or a table that does not exist
  // yet) must not fail the state save itself.
  S.kb.rpc=async(c,n)=>{if(n==='pw_commit')return undefined;throw Error('unexpected kb rpc '+n);};
  S.kb.database=async()=>{throw Error('relation "proposal_approvals" does not exist');};
  const saved2=await S.commit({},{id},projectRow,projectRow.state,'section.saved');
  assert.equal(saved2,undefined);
 }finally{S.kb.rpc=savedRpc;S.kb.database=savedDatabase;}
});
test('feature 9: approvalSubmit inserts one pending row per approver and rejects an unknown approver',async()=>{
 const P=require('../netlify/functions/proposals');
 projectRow=projectFixture();
 const h=feature9Stubs();
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  let r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'approvalSubmit',projectId:id,revision:4,evidenceEpoch:0,approverIds:[approverA,approverB],note:'Please review.'}));
  assert.equal(r.statusCode,200);
  assert.equal(h.store.length,2);
  assert.ok(h.store.every(x=>x.status==='pending'&&x.submitted_revision===4&&x.note==='Please review.'));
  assert.deepEqual(h.store.map(x=>x.approver_id).sort(),[approverA,approverB].sort());
  r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'approvalSubmit',projectId:id,revision:4,evidenceEpoch:0,approverIds:['99999999-9999-4999-8999-999999999999']}));
  assert.equal(r.statusCode,400);
 }finally{h.restore();}
});
test('feature 9: approvalDecide lets only the named approver decide once, and changes-requested needs a comment',async()=>{
 const P=require('../netlify/functions/proposals');
 projectRow=projectFixture();
 const mine=approvalRow({approver_id:id});
 const h=feature9Stubs({approvals:[mine]});
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  let r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'approvalDecide',projectId:id,revision:4,evidenceEpoch:0,approvalId:mine.id,decision:'changes-requested',comment:''}));
  assert.equal(r.statusCode,400);
  r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'approvalDecide',projectId:id,revision:4,evidenceEpoch:0,approvalId:mine.id,decision:'approved',comment:null}));
  assert.equal(r.statusCode,200);
  assert.equal(h.store[0].status,'approved');
  assert.ok(h.store[0].decided_at);
  r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'approvalDecide',projectId:id,revision:4,evidenceEpoch:0,approvalId:mine.id,decision:'approved',comment:null}));
  assert.equal(r.statusCode,409);
  // A different approver's row is not decidable by the caller.
  const h2=feature9Stubs({approvals:[approvalRow()]});
  try{
   r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'approvalDecide',projectId:id,revision:4,evidenceEpoch:0,approvalId:approvalRow().id,decision:'approved',comment:null}));
   assert.equal(r.statusCode,403);
  }finally{h2.restore();}
 }finally{h.restore();}
});
test('feature 9: saving a section after submission marks the pending approval outdated until re-submitted',async()=>{
 const P=require('../netlify/functions/proposals');
 projectRow=projectFixture();
 process.env.PROPOSAL_BUILDER_ENABLED='true';
 const h=feature9Stubs();
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  let r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'approvalSubmit',projectId:id,revision:4,evidenceEpoch:0,approverIds:[approverA]}));
  assert.equal(r.statusCode,200);
  assert.equal(h.store[0].status,'pending');
  r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'saveSection',projectId:id,revision:4,evidenceEpoch:0,sectionId:'sec-a',sectionRevision:0,text:'We will deliver the work on time, in two phases.'}));
  assert.equal(r.statusCode,200);
  assert.equal(h.committed.length,1);
  assert.equal(h.store[0].status,'outdated');
  const patch=h.dbCalls.find(([where,path])=>where==='kb'&&String(path).startsWith('proposal_approvals')&&String(path).includes('submitted_revision=lt.5'));
  assert.ok(patch,'expected the outdated PATCH at the new revision');
 }finally{h.restore();delete process.env.PROPOSAL_BUILDER_ENABLED;}
});
test('feature 9: approvalInbox returns only the caller pending approvals with project titles',async()=>{
 const P=require('../netlify/functions/proposals');
 projectRow=projectFixture();
 const h=feature9Stubs({approvals:[approvalRow({approver_id:id}),approvalRow({id:'77777777-7777-4777-8777-777777777777',approver_id:approverA})]});
 // The inbox handler reads project titles through S.db, so wrap the
 // feature-9 stub's S.db to answer the title lookup.
 const innerDb=S.db;
 S.db=async(c,path,options)=>{if(String(path).startsWith('pw_projects?id=in.'))return [{id,title:'Fictional'}];return innerDb(c,path,options);};
 try{
  const ev=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  const r=await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({action:'approvalInbox',orgId:other}));
  assert.equal(r.statusCode,200);
  const body=JSON.parse(r.body);
  assert.equal(body.approvals.length,1);
  assert.equal(body.approvals[0].approverId,id);
  assert.equal(body.approvals[0].projectTitle,'Fictional');
 }finally{h.restore();}
});
