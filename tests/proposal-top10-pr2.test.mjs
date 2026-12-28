import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const share=require('../netlify/functions/lib/proposal-share');
const core=require('../netlify/functions/lib/proposal-core');
const S=require('../netlify/functions/lib/proposal-service');
process.env.ANALYTICS_SIGNING_SECRET='test-secret-that-is-long-enough-123456';

// Proposal top 10, PR 2: review, check, send, follow up (Dec 9, 2026).
// One section per feature; each section is independently readable.
// Share.html deploy fix (Commit 1): the public share page and its
// module were in the repo but missing from scripts/build-site.mjs, so
// every share link 404d in production. The build test asserts the files
// deploy; this file asserts the hub behaviour the same live run caught.

// --- Share.html fix: revoked links appear in the activity feed ---

test('share fix: a revoked link adds a revoked entry to the activity feed',()=>{
 const shares=[{id:'a',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:'2026-12-09T03:00:00Z',created_at:'2026-12-09T00:00:00Z',first_viewed_at:null,last_viewed_at:null}];
 const hub=share.hubModel(shares,[]);
 assert.ok(hub.feed.some(f=>f.kind==='revoked'&&f.recipientName==='Pat'&&f.text==='Link revoked for Pat'));
 assert.equal(hub.feed.filter(f=>f.kind==='revoked').length,1);
});
test('share fix: sent and sign events appear in the activity feed',()=>{
 const shares=[{id:'a',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:null,created_at:'2026-12-09T00:00:00Z',first_viewed_at:'2026-12-09T01:00:00Z',last_viewed_at:'2026-12-09T01:00:00Z'}];
 const events=[
  {id:'e1',share_id:'a',event_type:'sent',section_id:null,seconds:null,detail:{subject:'Proposal for review'},created_at:'2026-12-09T00:30:00Z'},
  {id:'e2',share_id:'a',event_type:'view',section_id:null,seconds:null,detail:{},created_at:'2026-12-09T01:00:00Z'},
  {id:'e3',share_id:'a',event_type:'sign',section_id:null,seconds:null,detail:{name:'Pat'},created_at:'2026-12-09T02:00:00Z'}];
 const hub=share.hubModel(shares,events);
 assert.ok(hub.feed.some(f=>f.kind==='sent'&&f.recipientName==='Pat'));
 assert.ok(hub.feed.some(f=>f.kind==='sign'&&f.recipientName==='Pat'));
 assert.equal(hub.feed[0].kind,'sign');
});

// --- Feature 2: evaluator-style proposal reviewer ---

function trace(coverage,approved){
 return {coverage,coverageSource:'human-confirmed',explanation:'',reviewedBy:'11111111-1111-4111-8111-111111111111',reviewedAt:'2026-12-09T00:00:00Z',reviewedRequirementRevision:0,reviewedEvidenceEpoch:0,reviewedResponseRevision:0,needsReconfirmation:false,responseApproval:{status:approved?'approved':'not-approved',reviewedBy:null,reviewedAt:null,reviewedRequirementRevision:null,reviewedEvidenceEpoch:null,reviewedResponseRevision:null,responseHash:null},history:[]};
}
function reviewFixture(){
 const s=core.initial('Fictional','Fictional');
 s.requirements=[
  {id:'r1',text:'Provide three past performance references.',mandatory:'Yes',category:'Past Performance',evaluationWeight:null,status:'Needs Review',support:'needs review',sources:[],trace:trace('supported',true)},
  {id:'r2',text:'Provide audited financial statements.',mandatory:'Yes',category:'Financial',evaluationWeight:null,status:'Needs Review',support:'needs review',sources:[],trace:trace('missing-evidence',false)},
  {id:'r3',text:'Describe the management approach.',mandatory:'No',category:'Evaluation',evaluationWeight:null,status:'Needs Review',support:'needs review',sources:[],trace:trace('partially-supported',false)},
  {id:'r4',text:'Show relevant experience.',mandatory:'Yes',category:'Evaluation',evaluationWeight:40,status:'Needs Review',support:'needs review',sources:[],trace:trace('supported',true)}];
 s.sections=[
  {id:'sec-a',title:'Past performance',requirementIds:['r1'],text:'We delivered three similar projects on time and on budget.',revision:0,status:'draft',claims:[],unverified:false},
  {id:'sec-b',title:'Financial',requirementIds:['r2'],text:'Our financial position is strong.',revision:0,status:'draft',claims:[],unverified:false},
  {id:'sec-c',title:'Management',requirementIds:['r3'],text:'',revision:0,status:'draft',claims:[],unverified:false},
  {id:'sec-d',title:'Experience',requirementIds:['r4'],text:'Fifteen years delivering federal IT modernization.',revision:0,status:'draft',claims:[],unverified:false}];
 return s;
}
test('feature 2: review counts section health, refuses blank weights, and ends Not ready with a critical action',()=>{
 const run=core.reviewDraft(reviewFixture(),'11111111-1111-4111-8111-111111111111');
 assert.equal(run.verdict,'Not ready for submission');
 assert.equal(run.counts.compliant,2);
 assert.equal(run.counts.nonCompliant,2);
 assert.equal(run.counts.partiallyCompliant,0);
 assert.equal(run.counts.actions.critical,1);
 const critical=run.actions.find(a=>a.priority==='Critical');
 assert.ok(critical.text.includes('financial statements'));
 assert.ok(critical.text.includes('Specific information is missing'));
 assert.ok(critical.fix.length>0);
 const blankWeight=run.factors.find(f=>f.requirementId==='r3');
 assert.equal(blankWeight.weight,null);
 assert.ok(blankWeight.weightNote.includes('not stated'));
 assert.equal(blankWeight.rating,'Weak');
 const weighted=run.factors.find(f=>f.requirementId==='r4');
 assert.equal(weighted.weight,40);
 assert.equal(weighted.rating,'Strong');
 assert.ok(run.note.includes('never invented')||run.note.includes('never assumed'));
});
test('feature 2: a fully supported, drafted and approved proposal is Ready to send',()=>{
 const s=reviewFixture();
 for(const r of s.requirements)r.trace=trace('supported',true);
 for(const sec of s.sections)if(!sec.text)sec.text='Drafted response text.';
 const run=core.reviewDraft(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(run.verdict,'Ready to send');
 assert.equal(run.counts.nonCompliant,0);
 assert.equal(run.counts.actions.critical,0);
 assert.equal(run.counts.actions.high,0);
});
test('feature 2: review runs are saved with timestamps, re-runnable, capped at ten, and never edit the draft',()=>{
 const s=reviewFixture();
 const actor='11111111-1111-4111-8111-111111111111';
 let saved=core.apply(s,'reviewRun',{},actor,{});
 assert.equal(saved.reviewRuns.length,1);
 assert.equal(saved.reviewRuns[0].verdict,'Not ready for submission');
 assert.equal(saved.sections[0].text,'We delivered three similar projects on time and on budget.');
 for(let i=0;i<11;i++)saved=core.apply(saved,'reviewRun',{},actor,{});
 assert.equal(saved.reviewRuns.length,10);
 assert.ok(Date.parse(saved.reviewRuns[9].at)>=Date.parse(saved.reviewRuns[0].at));
});
test('feature 2: sections with no linked requirements are not-assessed, never silently compliant',()=>{
 const s=core.initial('Fictional','Fictional');
 s.sections=[{id:'sec-a',title:'Cover',requirementIds:[],text:'Cover text.',revision:0,status:'draft',claims:[],unverified:false}];
 const run=core.reviewDraft(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(run.counts.notAssessed,1);
 assert.equal(run.counts.compliant,0);
});

// --- Feature 4: guided send wizard ---

const sendHandler=require('../netlify/functions/proposal-send');
const shareHandler=require('../netlify/functions/proposal-share');
const sendProjectId='11111111-1111-4111-8111-111111111111',sendOrgId='22222222-2222-4222-8222-222222222222';
let sendOrig,sendEnv,sendCalls,sendEmails,sendJobs,sendQueries,sendRole;
function sendProject(){const s=core.initial('Fictional','Fictional');s.sections=[{id:'sec-a',title:'Introduction',text:'We will deliver the work on time.',revision:0,status:'draft',claims:[],unverified:false}];s.finalApproval={actor:'11111111-1111-4111-8111-111111111111',reason:'Approved',contentHash:core.contentHash(s),evidenceEpoch:0,createdAt:'2026-12-09T00:00:00Z'};return {id:sendProjectId,revision:4,org_id:sendOrgId,state:s,evidence_epoch:0};}
beforeEach(()=>{
 sendEnv={...process.env};
 process.env.PROPOSAL_WORKSPACE_ENABLED='true';
 process.env.RESEND_API_KEY='re_test';
 process.env.PROPOSAL_PUBLIC_ORIGIN='https://www.tendercrestai.com';
 sendOrig={};
 for(const key of ['rpc','project','db'])sendOrig[key]=S[key];
 sendOrig.config=S.kb.configuration;sendOrig.auth=S.kb.authenticate;
 S.kb.configuration=()=>({});
 S.kb.authenticate=async e=>{if(!e.headers.authorization)S.kb.fail(401,'Sign in');return {user:{id:'11111111-1111-4111-8111-111111111111'},token:'test'};};
 sendCalls=[];sendEmails=[];sendJobs=[];sendQueries=[];
 sendRole='manager';
 S.rpc=async(c,n,args)=>{
  sendCalls.push(n);
  if(n==='proposal_share_create')return {id:'44444444-4444-4444-8444-444444444444',recipient_name:args.p_recipient_name,recipient_email:args.p_recipient_email};
  if(n==='proposal_share_event')return {id:'55555555-5555-4555-8555-555555555555'};
  if(n==='proposal_share_open')return [{id:'44444444-4444-4444-8444-444444444444',project_id:sendProjectId,org_id:sendOrgId,recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:null,first_viewed_at:null,last_viewed_at:null,created_at:'2026-12-09T00:00:00Z'}];
  throw Error('unexpected rpc '+n);
 };
 S.project=async(c,u,x,roles)=>{if(x!==sendProjectId)S.kb.fail(403,'Denied');if(roles&&!roles.includes(sendRole))S.kb.fail(403,'Denied');return sendProject();};
 S.db=async(c,q,opts)=>{
  if(typeof q==='string')sendQueries.push(q);
  if(typeof q==='string'&&q.startsWith('pw_jobs'))return sendJobs;
  if(opts&&opts.method==='POST')return [{id:'66666666-6666-4666-8666-666666666666'}];
  if(opts&&opts.method==='PATCH')return [];
  return [];
 };
});
afterEach(()=>{
 for(const [k,v]of Object.entries(sendOrig)){if(k==='config')S.kb.configuration=v;else if(k==='auth')S.kb.authenticate=v;else S[k]=v;}
 process.env=sendEnv;
});
const sendEvent=body=>({httpMethod:'POST',headers:{authorization:'Bearer test'},body:JSON.stringify(body)});
const fakeSend=async(url,opts)=>{sendEmails.push(JSON.parse(opts.body));return {ok:true,json:async()=>({id:'resend-1'})};};
test('feature 4: send by link creates a share, records a sent event and a send row, and emails the link',async()=>{
 const r=await sendHandler.createHandler({send:fakeSend,requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'send',projectId:sendProjectId,recipients:[{name:'Pat',email:'pat@example.com',signRequired:true,signOrder:0}],subject:'Our proposal',message:'Please review.',delivery:'link',expiresAt:''}));
 assert.equal(r.statusCode,200);
 const body=JSON.parse(r.body);
 assert.equal(body.sent.length,1);
 assert.equal(body.sent[0].recipientEmail,'pat@example.com');
 assert.ok(body.sent[0].link.startsWith('https://www.tendercrestai.com/share.html?t='));
 assert.equal(body.failed.length,0);
 assert.ok(sendCalls.includes('proposal_share_create'));
 assert.ok(sendCalls.includes('proposal_share_event'));
 assert.equal(sendEmails.length,1);
 assert.equal(sendEmails[0].to[0],'pat@example.com');
 assert.equal(sendEmails[0].from,'TenderCrest AI <hello@tendercrestai.com>');
 assert.ok(sendEmails[0].text.includes('share.html?t='));
});
test('feature 4: send validates recipients, subject and message before creating anything',async()=>{
 for(const body of [
  {action:'send',projectId:sendProjectId,recipients:[{name:'Pat',email:'pat@example.com'},{name:'Pat',email:'pat@example.com'}],subject:'S',message:'M',delivery:'link',expiresAt:''},
  {action:'send',projectId:sendProjectId,recipients:[{name:'Pat',email:'not-an-email'}],subject:'S',message:'M',delivery:'link',expiresAt:''},
  {action:'send',projectId:sendProjectId,recipients:[],subject:'S',message:'M',delivery:'link',expiresAt:''},
  {action:'send',projectId:sendProjectId,recipients:[{name:'Pat',email:'pat@example.com'}],subject:'',message:'M',delivery:'link',expiresAt:''},
  {action:'send',projectId:sendProjectId,recipients:[{name:'Pat',email:'pat@example.com'}],subject:'S',message:'M',delivery:'pigeon',expiresAt:''},
 ]){
  const r=await sendHandler.createHandler({send:fakeSend,requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent(body));
  assert.equal(r.statusCode,400);
 }
 assert.equal(sendCalls.length,0);
 assert.equal(sendEmails.length,0);
});
test('feature 4: attachment delivery fails clearly when no current export exists',async()=>{
 const r=await sendHandler.createHandler({send:fakeSend,requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'send',projectId:sendProjectId,recipients:[{name:'Pat',email:'pat@example.com'}],subject:'S',message:'M',delivery:'attachment',expiresAt:''}));
 assert.equal(r.statusCode,400);
 assert.match(JSON.parse(r.body).error,/Export a draft package/);
 assert.equal(sendEmails.length,0);
});
test('feature 4: preview returns pricing totals and export availability',async()=>{
 const r=await sendHandler.createHandler({send:fakeSend,requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'preview',projectId:sendProjectId}));
 assert.equal(r.statusCode,200);
 const body=JSON.parse(r.body);
 assert.equal(body.verified,true);
 assert.equal(body.exportAvailable,false);
 assert.ok(body.pricingTotals&&'totals' in body.pricingTotals);
});
test('feature 4 fix: preview checks export availability through completed export jobs',async()=>{
 // The preview used to filter pw_files by status=eq.Completed, but
 // pw_files has no status column, so the database rejected the call
 // and the wizard stalled on Step 3 with a generic error. The preview
 // now asks pw_jobs for a completed export job of the current revision
 // and evidence epoch.
 sendJobs=[{id:'88888888-8888-4888-8888-888888888888'}];
 const r=await sendHandler.createHandler({send:fakeSend,requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'preview',projectId:sendProjectId}));
 assert.equal(r.statusCode,200);
 assert.equal(JSON.parse(r.body).exportAvailable,true);
 const query=sendQueries.find(q=>q.startsWith('pw_jobs'));
 assert.ok(query.includes('kind=eq.export'));
 assert.ok(query.includes('revision=eq.4'));
 assert.ok(query.includes('evidence_epoch=eq.0'));
 assert.ok(query.includes('status=eq.Completed'));
 assert.ok(!sendQueries.some(q=>q.startsWith('pw_files')));
});
test('feature 4 fix: attachment delivery resolves the export file from the completed export job',async()=>{
 // The export file id is the export job id, so the send path hands the
 // completed job's id to signedFile instead of a pw_files row.
 sendJobs=[{id:'88888888-8888-4888-8888-888888888888'}];
 const origSignedFile=S.signedFile;
 let signedId=null;
 S.signedFile=async(c,u,p,id)=>{signedId=id;throw Error('signed stub');};
 try{
  const r=await sendHandler.createHandler({send:fakeSend,requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'send',projectId:sendProjectId,recipients:[{name:'Pat',email:'pat@example.com'}],subject:'S',message:'M',delivery:'attachment',expiresAt:''}));
  assert.equal(r.statusCode,400);
  assert.equal(JSON.parse(r.body).error,'signed stub');
  assert.equal(signedId,'88888888-8888-4888-8888-888888888888');
 }finally{S.signedFile=origSignedFile;}
 assert.equal(sendEmails.length,0);
});
test('feature 4 fix: no pw_files query in proposal-send.js filters by status',()=>{
 const {readFileSync}=require('node:fs');
 const src=readFileSync(new URL('../netlify/functions/proposal-send.js',import.meta.url),'utf8');
 const queries=src.match(/pw_files\?[^'"]*/g)||[];
 assert.ok(queries.every(q=>!q.includes('status=eq')));
});
test('feature 4 fix: preview needs no Resend key, but send still does',async()=>{
 // The preview only computes pricing totals and export availability, so
 // gating it on RESEND_API_KEY made Step 3 to Step 4 fail with a 503
 // whenever the key was unset, even though nothing is sent yet.
 delete process.env.RESEND_API_KEY;
 let r=await sendHandler.createHandler({send:fakeSend,requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'preview',projectId:sendProjectId}));
 assert.equal(r.statusCode,200);
 r=await sendHandler.createHandler({send:fakeSend,requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'send',projectId:sendProjectId,recipients:[{name:'Pat',email:'pat@example.com'}],subject:'S',message:'M',delivery:'link',expiresAt:''}));
 assert.equal(r.statusCode,503);
 assert.match(JSON.parse(r.body).error,/Email sending is not configured/);
 assert.equal(sendEmails.length,0);
});
test('feature 4 fix: wizard validation and preview errors show inside the card and name the row',()=>{
 const {readFileSync}=require('node:fs');
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 // Errors used to go only to the #message bar at the top of the page,
 // far above the wizard on a phone, so a blocked Next looked like a
 // dead button with no error.
 assert.ok(ws.includes("wizErr.className='error'"));
 assert.ok(ws.includes("wiz.error='Recipient '+(badIndex+1)+' needs a name and a valid email.'"));
 assert.ok(ws.includes("wiz.error=e.message||'The preview could not be loaded.'"));
 assert.ok(ws.includes("wiz.error='Each recipient email may appear only once.'"));
});
test('feature 4: signing enforces order, refuses a second signature, and needs a signature request',async()=>{
 const token=share.sign('44444444-4444-4444-8444-444444444444');
 // Case 1: ordered signing, earlier signer has not signed -> 409.
 let sends=[{id:'s2',project_id:sendProjectId,sign_required:true,sign_order:1}];
 let earlier=[{share_id:'11111111-1111-4111-8111-111111111111',recipient_name:'First'}];
 let earlierSignEvents=[],priorSigns=[];
 S.db=async(c,q)=>{if(q.includes('proposal_sends?share_id'))return sends;if(q.includes('proposal_sends?project_id'))return earlier;if(q.includes('proposal_share_events'))return q.includes('share_id=in.(')?earlierSignEvents:priorSigns;return [];};
 let r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'event',token,type:'sign',signerName:'Pat'}));
 assert.equal(r.statusCode,409);
 assert.match(JSON.parse(r.body).error,/earlier signers/);
 // Case 2: earlier signer signed -> 200, and the sign event is recorded.
 earlierSignEvents=[{share_id:'11111111-1111-4111-8111-111111111111'}];
 r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'event',token,type:'sign',signerName:'Pat'}));
 assert.equal(r.statusCode,200);
 assert.equal(JSON.parse(r.body).signed,true);
 assert.ok(sendCalls.includes('proposal_share_event'));
 // Case 3: already signed -> 409.
 priorSigns=[{share_id:'44444444-4444-4444-8444-444444444444'}];
 r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'event',token,type:'sign',signerName:'Pat'}));
 assert.equal(r.statusCode,409);
 // Case 4: no signature request on the link -> 400.
 sends=[{id:'s2',project_id:sendProjectId,sign_required:false,sign_order:0}];
 priorSigns=[];
 r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'event',token,type:'sign',signerName:'Pat'}));
 assert.equal(r.statusCode,400);
});
test('feature 4: hub shows signed status from sign events',()=>{
 const hub=share.hubModel(
  [{id:'a',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:null,created_at:'2026-12-09T00:00:00Z',first_viewed_at:'2026-12-09T01:00:00Z',last_viewed_at:'2026-12-09T01:00:00Z'}],
  [{id:'e1',share_id:'a',event_type:'sent',section_id:null,seconds:null,detail:{subject:'Our proposal'},created_at:'2026-12-09T00:30:00Z'},{id:'e2',share_id:'a',event_type:'sign',section_id:null,seconds:null,detail:{name:'Pat'},created_at:'2026-12-09T02:00:00Z'}]);
 assert.equal(hub.shares[0].signed,true);
 assert.equal(hub.shares[0].signedBy,'Pat');
 assert.equal(hub.shares[0].signedAt,'2026-12-09T02:00:00Z');
 assert.ok(hub.feed.some(f=>f.kind==='sent'));
 assert.ok(hub.feed.some(f=>f.kind==='sign'));
});

// --- Feature 5: pre-send Document Checker ---

function checkerFixture(){
 const s=core.initial('Fictional','Fictional');
 s.requirements=[
  {id:'r1',text:'Provide three past performance references.',mandatory:'Yes',category:'Past Performance',evaluationWeight:null,status:'Needs Review',support:'needs review',sources:[],trace:trace('supported',true)},
  {id:'r2',text:'Provide audited financial statements.',mandatory:'Yes',category:'Financial',evaluationWeight:null,status:'Needs Review',support:'needs review',sources:[],trace:trace('missing-evidence',false)}];
 s.sections=[
  {id:'sec-a',title:'Past performance',requirementIds:['r1'],text:'You asked for proof. We delivered three similar projects on time. Figure 1 shows the results. We saved you $2M.',revision:0,status:'draft',claims:[],unverified:false},
  {id:'sec-b',title:'Financial',requirementIds:['r2'],text:'Your financial position is strong.',revision:0,status:'draft',claims:[],unverified:false}];
 s.pricing={rows:[{id:'l1'}],choiceGroups:{}};
 return s;
}
const checkerItem=(result,id)=>result.items.find(i=>i.id===id);
test('feature 5: checker grades each item GOOD or NEEDS WORK with a one-line fix',()=>{
 const result=core.checkDocument(checkerFixture(),'11111111-1111-4111-8111-111111111111');
 assert.equal(result.items.length,8);
 assert.equal(checkerItem(result,'readability').status,'GOOD');
 assert.equal(checkerItem(result,'you-we').status,'GOOD');
 assert.equal(checkerItem(result,'images').status,'GOOD');
 assert.equal(checkerItem(result,'numbers').status,'GOOD');
 assert.equal(checkerItem(result,'pricing-table').status,'GOOD');
 assert.equal(checkerItem(result,'first-person').status,'GOOD');
 assert.equal(checkerItem(result,'length').status,'GOOD');
 assert.equal(checkerItem(result,'missing-evidence').status,'NEEDS WORK');
 assert.equal(checkerItem(result,'missing-evidence').detail,'1 linked requirement(s) without accepted evidence.');
 assert.ok(checkerItem(result,'missing-evidence').fix.includes('Gaps'));
 assert.equal(result.counts.good,7);
 assert.equal(result.counts.needsWork,1);
 assert.ok(result.note.includes('never blocks'));
});
test('feature 5: long sentences, mixed first person, and no numbers or images all need work',()=>{
 const s=checkerFixture();
 s.sections[0].text='I believe that the comprehensive and fully integrated approach that we have developed over many years of continuous delivery across multiple complex federal programs will provide substantial and measurable benefits to your organization in every respect.';
 s.sections[1].text='We are strong and we have done this work for many years.';
 s.pricing={rows:[],choiceGroups:{}};
 const result=core.checkDocument(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(checkerItem(result,'readability').status,'NEEDS WORK');
 assert.ok(checkerItem(result,'readability').fix.includes('20 words'));
 assert.equal(checkerItem(result,'you-we').status,'NEEDS WORK');
 assert.equal(checkerItem(result,'images').status,'NEEDS WORK');
 assert.equal(checkerItem(result,'numbers').status,'NEEDS WORK');
 assert.equal(checkerItem(result,'pricing-table').status,'NEEDS WORK');
 assert.equal(checkerItem(result,'first-person').status,'NEEDS WORK');
 assert.ok(checkerItem(result,'first-person').fix.includes('Pick one voice'));
});
test('feature 5: a stated word limit is compared directly; a stated page limit is never guessed',()=>{
 const s=checkerFixture();
 s.requirements[0].sources=[{quote:'The proposal must be a maximum of 10 words.',documentId:'d1'}];
 let result=core.checkDocument(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(checkerItem(result,'length').status,'NEEDS WORK');
 assert.ok(checkerItem(result,'length').fix.includes('10 words'));
 s.requirements[0].sources=[{quote:'The proposal must be a maximum of 5 pages.',documentId:'d1'}];
 result=core.checkDocument(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(checkerItem(result,'length').status,'NEEDS WORK');
 assert.ok(checkerItem(result,'length').fix.includes('Render the saved proposal to measure PDF pages'));
});
test('feature 5 fix: a page limit stated as requirement text, trailing maximum, or a limit label is found',()=>{
 const s=checkerFixture();
 // The live check's case: the RFP requirement itself reads
 // "Page limit: 20 pages maximum..." and the checker used to grade
 // Length GOOD claiming the RFP states no limit.
 s.requirements[0].text='Page limit: 20 pages maximum, excluding past performance narratives (Requirement 6) and resumes';
 let result=core.checkDocument(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(checkerItem(result,'length').status,'NEEDS WORK');
 assert.ok(checkerItem(result,'length').detail.includes('20'));
 assert.ok(checkerItem(result,'length').fix.includes('Render the saved proposal to measure PDF pages'));
 // Trailing maximum without the label, and a bare limit label, match too.
 s.requirements[0].text='The response must be 15 pages maximum.';
 result=core.checkDocument(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(checkerItem(result,'length').status,'NEEDS WORK');
 assert.ok(checkerItem(result,'length').detail.includes('15'));
 s.requirements[0].text='Word limit: 10 words.';
 result=core.checkDocument(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(checkerItem(result,'length').status,'NEEDS WORK');
 assert.ok(checkerItem(result,'length').fix.includes('10 words'));
 // A bare page count with no limit wording is still not a limit.
 s.requirements[0].text='The proposal is 20 pages long and describes the work.';
 result=core.checkDocument(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(checkerItem(result,'length').status,'GOOD');
 assert.ok(checkerItem(result,'length').detail.includes('no page or word limit'));
 // A limit stated in both the requirement text and its quote is
 // graded once, not twice.
 s.requirements[0].text='Page limit: 20 pages maximum.';
 s.requirements[0].sources=[{quote:'Page limit: 20 pages maximum.',documentId:'d1'}];
 result=core.checkDocument(s,'11111111-1111-4111-8111-111111111111');
 assert.equal(checkerItem(result,'length').detail,'RFP states a page limit of 20; pages cannot be measured from draft text.');
});
test('feature 5: checkDocument saves only the latest run and never edits the draft',()=>{
 const s=checkerFixture();
 const actor='11111111-1111-4111-8111-111111111111';
 let saved=core.apply(s,'checkDocument',{},actor,{});
 assert.ok(saved.checkerResult);
 assert.equal(saved.checkerResult.counts.needsWork,1);
 assert.equal(saved.sections[0].text,'You asked for proof. We delivered three similar projects on time. Figure 1 shows the results. We saved you $2M.');
 saved.sections[1].text='The gap is fixed.';
 saved.requirements[1].trace=trace('supported',true);
 const second=core.apply(saved,'checkDocument',{},actor,{});
 assert.equal(second.checkerResult.counts.needsWork,0);
 assert.ok(second.checkerResult.at>=saved.checkerResult.at);
});

// --- Feature 6: automated follow-ups ---

const followups=require('../netlify/functions/lib/proposal-followups');
const followShareId='44444444-4444-4444-8444-444444444444';
function followRow(over={}){return {id:'77777777-7777-4777-8777-777777777777',project_id:sendProjectId,org_id:sendOrgId,share_id:followShareId,recipient_name:'Pat',recipient_email:'pat@example.com',frequency:'weekly',subject:'Following up on our proposal',body:'Hi Pat, just following up.',enabled:true,sent_count:0,last_sent_at:null,next_run_at:'2026-12-09T00:00:00Z',created_at:'2026-12-02T00:00:00Z',updated_at:'2026-12-02T00:00:00Z',...over};}
test('feature 6: due weekly follow-up sends, counts it, and schedules the next run in 7 days',async()=>{
 process.env.PROPOSAL_EMAIL_LIVE='true';
 const patches=[];let sentEmails=[];
 S.rpc=async()=> [followRow()];
 S.db=async(c,q,opts)=>{
  if(typeof q==='string'&&q.startsWith('proposal_shares'))return [{first_viewed_at:null,revoked_at:null,expires_at:null}];
  if(typeof q==='string'&&q.startsWith('proposal_share_events'))return [];
  if(opts&&opts.method==='PATCH'){patches.push(opts.body);return [{...followRow(),...opts.body}];}
  return [];
 };
 const r=await followups.run({}, {send:async(url,opts)=>{sentEmails.push(JSON.parse(opts.body));return {ok:true,json:async()=>({id:'resend-2'})};},now:new Date('2026-12-09T12:00:00Z')});
 assert.equal(r.sent,1);
 assert.equal(sentEmails.length,1);
 assert.equal(sentEmails[0].to[0],'pat@example.com');
 assert.ok(sentEmails[0].text.includes('share.html?t='));
 assert.ok(sentEmails[0].text.includes('reply to this email'));
 assert.equal(patches.length,1);
 assert.equal(patches[0].sent_count,1);
 assert.equal(patches[0].next_run_at,'2026-12-16T12:00:00.000Z');
 assert.equal(patches[0].enabled,true);
});
test('feature 6: daily follow-ups schedule the next run in 1 day; the third send disables the schedule',async()=>{
 process.env.PROPOSAL_EMAIL_LIVE='true';
 const patches=[];
 S.rpc=async()=> [followRow({frequency:'daily',sent_count:2})];
 S.db=async(c,q,opts)=>{
  if(typeof q==='string'&&q.startsWith('proposal_shares'))return [{first_viewed_at:null,revoked_at:null,expires_at:null}];
  if(typeof q==='string'&&q.startsWith('proposal_share_events'))return [];
  if(opts&&opts.method==='PATCH'){patches.push(opts.body);return [];}
  return [];
 };
 const r=await followups.run({}, {send:async()=>({ok:true,json:async()=>({id:'resend-3'})}),now:new Date('2026-12-09T12:00:00Z')});
 assert.equal(r.sent,1);
 assert.equal(patches[0].sent_count,3);
 assert.equal(patches[0].next_run_at,'2026-12-10T12:00:00.000Z');
 assert.equal(patches[0].enabled,false);
 assert.equal(followups.MAX_SENDS,3);
});
test('feature 6: no follow-up when the recipient opened or signed since the due query',async()=>{
 process.env.PROPOSAL_EMAIL_LIVE='true';
 let sentEmails=0;
 S.rpc=async()=> [followRow()];
 // Opened.
 S.db=async(c,q,opts)=>{if(typeof q==='string'&&q.startsWith('proposal_shares'))return [{first_viewed_at:'2026-12-09T11:00:00Z',revoked_at:null,expires_at:null}];return [];};
 let r=await followups.run({}, {send:async()=>{sentEmails++;return {ok:true,json:async()=>({id:'x'})};},now:new Date('2026-12-09T12:00:00Z')});
 assert.equal(r.sent,0);
 assert.equal(sentEmails,0);
 // Signed.
 S.db=async(c,q,opts)=>{if(typeof q==='string'&&q.startsWith('proposal_shares'))return [{first_viewed_at:null,revoked_at:null,expires_at:null}];if(typeof q==='string'&&q.startsWith('proposal_share_events'))return [{id:'e1'}];return [];};
 r=await followups.run({}, {send:async()=>{sentEmails++;return {ok:true,json:async()=>({id:'x'})};},now:new Date('2026-12-09T12:00:00Z')});
 assert.equal(r.sent,0);
 assert.equal(sentEmails,0);
});
test('feature 6: follow-up settings save, and re-enabling a capped schedule resets the count',async()=>{
 const token=share.sign(followShareId);
 void token;
 let current=followRow({enabled:false,sent_count:3,frequency:'weekly'});
 let patched=null;
 S.db=async(c,q,opts)=>{
  if(typeof q==='string'&&q.startsWith('proposal_followups?share_id'))return [current];
  if(typeof q==='string'&&q.startsWith('proposal_followups?project_id'))return [current];
  if(opts&&opts.method==='PATCH'){patched=opts.body;return [{...current,...opts.body}];}
  return [];
 };
 let r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'followup',projectId:sendProjectId,shareId:followShareId,frequency:'daily',subject:'Checking in',body:'Hi Pat, any news?',enabled:true}));
 assert.equal(r.statusCode,200);
 const body=JSON.parse(r.body);
 assert.equal(body.reEnabled,true);
 assert.equal(patched.sent_count,0);
 assert.equal(patched.frequency,'daily');
 assert.ok(Date.parse(patched.next_run_at)>Date.now());
 r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'followup',projectId:sendProjectId,shareId:followShareId,frequency:'monthly',subject:'S',body:'B',enabled:true}));
 assert.equal(r.statusCode,400);
 r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'followups',projectId:sendProjectId}));
 assert.equal(r.statusCode,200);
 assert.equal(JSON.parse(r.body).followups.length,1);
});
test('feature 6 fix: changing the frequency while the schedule stays on recomputes the next run',async()=>{
 // The live check's case: a weekly schedule switched to Every day
 // kept its old next-run date a week out.
 let current=followRow({enabled:true,sent_count:1,frequency:'weekly',next_run_at:'2026-12-16T12:00:00Z'});
 let patched=null;
 S.db=async(c,q,opts)=>{
  if(typeof q==='string'&&q.startsWith('proposal_followups?share_id'))return [current];
  if(typeof q==='string'&&q.startsWith('proposal_followups?project_id'))return [current];
  if(opts&&opts.method==='PATCH'){patched=opts.body;return [{...current,...opts.body}];}
  return [];
 };
 const before=Date.now();
 let r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'followup',projectId:sendProjectId,shareId:followShareId,frequency:'daily',subject:'Checking in',body:'Hi Pat, any news?',enabled:true}));
 assert.equal(r.statusCode,200);
 assert.equal(JSON.parse(r.body).reEnabled,false);
 assert.equal(patched.frequency,'daily');
 assert.ok(Date.parse(patched.next_run_at)>before);
 assert.ok(Date.parse(patched.next_run_at)<before+2*86400000);
 assert.equal(patched.sent_count,undefined);
 // Switching to Never clears the next run.
 r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'followup',projectId:sendProjectId,shareId:followShareId,frequency:'never',subject:'Checking in',body:'Hi Pat, any news?',enabled:true}));
 assert.equal(r.statusCode,200);
 assert.equal(patched.next_run_at,null);
 // Re-saving the same frequency leaves the next run alone, so an
 // unrelated edit does not reset the cadence.
 current={...current,frequency:'daily',next_run_at:'2026-12-10T12:00:00Z'};
 patched=null;
 r=await shareHandler.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(sendEvent({action:'followup',projectId:sendProjectId,shareId:followShareId,frequency:'daily',subject:'Checking in',body:'Hi Pat, any news?',enabled:true}));
 assert.equal(r.statusCode,200);
 assert.equal('next_run_at' in patched,false);
});
test('feature 6 fix: a revoked link shows no follow-up controls in the tracking hub',()=>{
 const {readFileSync}=require('node:fs');
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 // The hub used to render the frequency, subject, body and save
 // controls for a revoked link, even though the runner never sends to
 // a revoked link. The controls are hidden and the stopped state is
 // named instead.
 assert.ok(ws.includes('if(fu&&!sh.revokedAt)'));
 assert.ok(ws.includes('Follow-ups stopped: this link was revoked.'));
});
test('feature 6: maintenance run includes the follow-ups hook',()=>{
 const maintenance=require('../netlify/functions/proposal-maintenance');
 assert.equal(typeof maintenance.run,'function');
});
