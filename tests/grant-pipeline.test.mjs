import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {daysLeft,pipelineCountdown} from '../assets/ui-helpers.mjs';
const require=createRequire(import.meta.url);
const core=require('../netlify/functions/lib/proposal-core.js');
const S=require('../netlify/functions/lib/proposal-service');
const {createHandler}=require('../netlify/functions/proposals');

// My Grants board (Dec 7, 2026): pipeline state lives inside the project
// state JSON as state.pipeline {status, deadline, tasks}. The list endpoint
// returns a computed summary per grant project so the board loads in one
// call, and the Pipeline card saves the whole object through the pipeline
// action. In code the feature is pipeline; on screen it is My Grants.

test('new grant projects start at Considering with no deadline and no tasks',()=>{
 assert.deepEqual(core.initial('Grant X','Org',true).pipeline,{status:'Considering',deadline:null,tasks:[]});
 assert.equal(core.initial('RFP','Org').pipeline,null);
 assert.equal(core.initial('RFP','Org',false).pipeline,null);
});

test('pipeline save accepts each of the six stages',()=>{
 for(const status of core.PIPELINE_STATUSES){
  const next=core.apply(core.initial('Grant X','Org',true),'pipeline',{status,deadline:null,tasks:[]},'user-1');
  assert.equal(next.pipeline.status,status);
  assert.equal(next.pipeline.deadline,null);
  assert.deepEqual(next.pipeline.tasks,[]);
 }
 assert.deepEqual(core.PIPELINE_STATUSES,['Considering','Drafting','In review','Submitted','Awarded','Not awarded']);
});

test('pipeline save rejects an unknown stage',()=>{
 const s=core.initial('Grant X','Org',true);
 assert.throws(()=>core.apply(s,'pipeline',{status:'Done',deadline:null,tasks:[]},'user-1'),e=>e.status===400);
 assert.throws(()=>core.apply(s,'pipeline',{deadline:null,tasks:[]},'user-1'),e=>e.status===400);
});

test('pipeline save validates the deadline and the task list',()=>{
 const s=core.initial('Grant X','Org',true);
 // A real date is stored; an empty or missing deadline stays empty.
 assert.equal(core.apply(s,'pipeline',{status:'Drafting',deadline:'2026-12-15',tasks:[]},'u').pipeline.deadline,'2026-12-15');
 assert.equal(core.apply(s,'pipeline',{status:'Drafting',deadline:'',tasks:[]},'u').pipeline.deadline,null);
 assert.equal(core.apply(s,'pipeline',{status:'Drafting',tasks:[]},'u').pipeline.deadline,null);
 for(const bad of ['2026-02-30','12/15/2026','not a date'])assert.throws(()=>core.apply(s,'pipeline',{status:'Drafting',deadline:bad,tasks:[]},'u'),e=>e.status===400);
 // Tasks: at most 50, titles capped at 200, done defaults to false, task
 // due dates use the same strict date check as the deadline.
 const many=Array.from({length:51},(_,i)=>({title:'Task '+(i+1)}));
 assert.throws(()=>core.apply(s,'pipeline',{status:'Drafting',deadline:null,tasks:many},'u'),e=>e.status===400);
 assert.throws(()=>core.apply(s,'pipeline',{status:'Drafting',deadline:null,tasks:'no'},'u'),e=>e.status===400);
 assert.throws(()=>core.apply(s,'pipeline',{status:'Drafting',deadline:null,tasks:[{title:'x'.repeat(201)}]},'u'),e=>e.status===400);
 assert.throws(()=>core.apply(s,'pipeline',{status:'Drafting',deadline:null,tasks:[{title:'  '}]},'u'),e=>e.status===400);
 assert.throws(()=>core.apply(s,'pipeline',{status:'Drafting',deadline:null,tasks:[{title:'Ok',due:'2026-13-01'}]},'u'),e=>e.status===400);
 const kept=core.apply(s,'pipeline',{status:'Drafting',deadline:null,tasks:[{title:'Confirm eligibility',done:true},{title:'Get budget signed off',due:'2026-12-01'}]},'u').pipeline.tasks;
 assert.deepEqual(kept,[{title:'Confirm eligibility',done:true,due:null},{title:'Get budget signed off',done:false,due:'2026-12-01'}]);
});

test('turning a project into a grant starts its pipeline and records the funding agency',()=>{
 const next=core.apply(core.initial('RFP','Org'),'settings',{title:'RFP',company:'Org',accent:'#1d4ed8',grant:true,grantNotice:'123456',grantAgency:'Fictional Agency Name'},'u');
 assert.deepEqual(next.pipeline,{status:'Considering',deadline:null,tasks:[]});
 assert.equal(next.grantNotice,'123456');
 assert.equal(next.grantAgency,'Fictional Agency Name');
 assert.equal(core.apply(next,'settings',{title:'RFP',company:'Org',accent:'#1d4ed8',grantAgency:null},'u').grantAgency,null);
});

test('pipeline summary counts done tasks and defaults missing state',()=>{
 assert.deepEqual(core.pipelineSummary(core.initial('Grant X','Org',true)),{status:'Considering',deadline:null,done:0,total:0});
 assert.deepEqual(core.pipelineSummary(core.initial('RFP','Org')),{status:'Considering',deadline:null,done:0,total:0});
 const s=core.initial('Grant X','Org',true);
 s.pipeline={status:'In review',deadline:'2026-12-15',tasks:[{title:'A',done:true},{title:'B',done:false},{title:'C',done:true}]};
 assert.deepEqual(core.pipelineSummary(s),{status:'In review',deadline:'2026-12-15',done:2,total:3});
 // A damaged pipeline object never breaks the board: unknown stage and
 // non-list tasks fall back, and an unreadable deadline is passed through
 // for the client countdown to state as no close date.
 assert.deepEqual(core.pipelineSummary({pipeline:{status:'Done',deadline:'junk',tasks:'no'}}),{status:'Considering',deadline:'junk',done:0,total:0});
});

function isoDaysFromToday(n){const d=new Date();d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
test('countdown wording counts whole days from today',()=>{
 assert.equal(daysLeft(isoDaysFromToday(12)),12);
 assert.equal(daysLeft(isoDaysFromToday(0)),0);
 assert.equal(daysLeft(isoDaysFromToday(-1)),-1);
 assert.equal(daysLeft(null),null);
 assert.equal(daysLeft('not a date'),null);
 assert.equal(pipelineCountdown(isoDaysFromToday(12)),'12 days left');
 assert.equal(pipelineCountdown(isoDaysFromToday(15)),'15 days left');
 assert.equal(pipelineCountdown(isoDaysFromToday(8)),'8 days left');
 assert.equal(pipelineCountdown(isoDaysFromToday(7)),'Closing soon: 7 days left');
 assert.equal(pipelineCountdown(isoDaysFromToday(3)),'Closing soon: 3 days left');
 assert.equal(pipelineCountdown(isoDaysFromToday(1)),'Closing soon: 1 day left');
 assert.equal(pipelineCountdown(isoDaysFromToday(0)),'Closes today');
 assert.equal(pipelineCountdown(isoDaysFromToday(-2)),'Close date passed');
 assert.equal(pipelineCountdown(null),'No close date stated');
 assert.equal(pipelineCountdown(''),'No close date stated');
 assert.equal(pipelineCountdown('not a date'),'No close date stated');
});

test('list returns a pipeline summary for grant projects only',async()=>{
 const env={...process.env};
 for(const n of ['WORKSPACE','EVIDENCE','BUILDER','COLLABORATION','BID'])process.env['PROPOSAL_'+n+'_ENABLED']='true';
 const originalConfig=S.kb.configuration,originalAuth=S.kb.authenticate,originalDatabase=S.kb.database,originalRpc=S.rpc;
 S.kb.configuration=()=>({});S.kb.authenticate=async()=>({user:{id:'11111111-1111-4111-8111-111111111111'},token:'test'});S.rpc=async()=>{};
 const id='11111111-1111-4111-8111-111111111111';
 const grantState=core.initial('Grant X','Org',true);
 grantState.grantNotice='123456';grantState.grantAgency='Fictional Agency Name';
 grantState.pipeline={status:'Drafting',deadline:'2026-12-15',tasks:[{title:'A',done:true},{title:'B',done:false}]};
 grantState.decision={value:'pursue',reason:'Fit',actor:id,assessmentHash:'x',createdAt:new Date().toISOString()};
 grantState.assessment={fitScore:82};
 S.kb.database=async()=>[
  {id:'a0000000-0000-4000-8000-000000000001',org_id:id,title:'Grant X',revision:1,evidence_epoch:0,created_by:id,updated_at:'2026-12-07T00:00:00.000Z',state:grantState},
  {id:'a0000000-0000-4000-8000-000000000002',org_id:id,title:'RFP Y',revision:1,evidence_epoch:0,created_by:id,updated_at:'2026-12-07T00:00:00.000Z',state:core.initial('RFP Y','Org')},
 ];
 try{
  const r=await createHandler()({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'list'})});
  assert.equal(r.statusCode,200);
  const v=JSON.parse(r.body);
  assert.equal(v.projects.length,2);
  const [grant,rfp]=v.projects;
  assert.equal(grant.grant,true);
  assert.deepEqual(grant.pipeline,{status:'Drafting',deadline:'2026-12-15',done:1,total:2});
  assert.equal(grant.grantNotice,'123456');
  assert.equal(grant.agency,'Fictional Agency Name');
  assert.equal(grant.bidDecision,'pursue');
  assert.equal(grant.fitScore,82);
  assert.ok(!('state' in grant));
  assert.equal(rfp.grant,false);
  assert.ok(!('pipeline' in rfp));
  assert.ok(!('grantNotice' in rfp));
  assert.ok(!('bidDecision' in rfp));
  assert.ok(!('fitScore' in rfp));
 }finally{S.kb.configuration=originalConfig;S.kb.authenticate=originalAuth;S.kb.database=originalDatabase;S.rpc=originalRpc;process.env=env;}
});

test('migration adds pipeline.updated to the pw_commit allowlist and nothing else',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261207000000_pw_commit_pipeline_updated.sql',import.meta.url),'utf8');
 const prior=readFileSync(new URL('../supabase/migrations/20261204040000_pw_commit_source_evidence.sql',import.meta.url),'utf8');
 const allowlist=s=>s.match(/if p_operation not in \(([^)]*)\)/)[1];
 assert.ok(allowlist(sql).includes("'pipeline.updated'"));
 assert.equal(allowlist(sql),allowlist(prior)+",'pipeline.updated'");
 const body=s=>s.split('\n').filter(l=>!l.startsWith('--')).join('\n');
 assert.equal(body(sql).replace(allowlist(sql),allowlist(prior)),body(prior));
});

test('feed workspace link passes the close date and the agency',()=>{
 const src=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');
 const fn=src.match(/function workspaceGrantUrl\(item\) \{[\s\S]*?\n\}/)[0];
 assert.ok(fn.includes("'&deadline='"));
 assert.ok(fn.includes("'&agency='"));
 assert.ok(fn.includes("item.deadline||''"));
});

test('workspace creation saves the feed close date into the pipeline',()=>{
 const src=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 assert.ok(src.includes("mutate('pipeline',{status:'Considering',deadline,tasks:[]})"));
 assert.ok(src.includes("grants-stage-filter"));
 assert.ok(src.includes('loadGrantsBoard'));
 assert.ok(src.includes("card(parent,'Pipeline')"));
});
