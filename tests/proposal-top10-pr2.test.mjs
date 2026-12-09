import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const share=require('../netlify/functions/lib/proposal-share');
const core=require('../netlify/functions/lib/proposal-core');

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
