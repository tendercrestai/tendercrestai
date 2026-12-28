import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const require=createRequire(import.meta.url);
process.env.ANALYTICS_SIGNING_SECRET='test-signing-secret-that-is-long-enough-123456';
process.env.FREE_TOOLS_ENABLED='true';
const core=require('../netlify/functions/lib/proposal-core.js');
const S=require('../netlify/functions/lib/proposal-service');
const {createHandler:proposalsHandler}=require('../netlify/functions/proposals');
const A=require('../netlify/functions/lib/grant-alerts');
const G=require('../netlify/functions/lib/grants-opportunities');

// E2E audit Dec 9, 2026 (logged-in grants / KB / account), slice E.
// Each test below fails on the pre-fix code and passes after the fix.

// --- Finding #2: a stage-only change must not die on a stale task --------
// The Pipeline card saves the whole pipeline object (stage + deadline +
// tasks) on every edit, so one task carrying a pre-Feature-4 type used to
// 400 the entire save, including a stage-only change: the select kept
// showing the new stage while the server still held the old one, and the
// error surfaced only in the distant status line. The read path already
// normalizes unknown types to General; the write path must do the same.
test('#2 pipeline save normalizes a legacy task type instead of rejecting the stage change',()=>{
 const s=core.initial('Grant X','Org',true);
 const next=core.apply(s,'pipeline',{status:'LOI Submitted',deadline:null,tasks:[{title:'Prepare LOI draft',type:'Compliance',done:false}]},'user-1');
 assert.equal(next.pipeline.status,'LOI Submitted');
 assert.deepEqual(next.pipeline.tasks,[{title:'Prepare LOI draft',done:false,due:null,type:'General'}]);
});

// --- Finding #16: tasks gain due date, assignee and per-task reminder ---
// The due date already existed in the model but had no add-task input;
// assignee and reminderDays are new. A reminder counts days before the
// task due date; it fires only when a due date is set.
const ASSIGNEE='11111111-1111-4111-8111-111111111111';
test('#16 pipeline tasks store assignee and reminder days',()=>{
 const s=core.initial('Grant X','Org',true);
 const next=core.apply(s,'pipeline',{status:'LOI In Progress',deadline:null,tasks:[{title:'Prepare LOI draft',type:'LOI',done:false,due:'2026-12-20',assignee:ASSIGNEE,reminderDays:3}]},'user-1');
 assert.deepEqual(next.pipeline.tasks,[{title:'Prepare LOI draft',done:false,due:'2026-12-20',type:'LOI',assignee:ASSIGNEE,reminderDays:3}]);
 // The read path passes the new fields through, and the next-task
 // summary carries them, so the board can show who owns the next task.
 const summary=core.pipelineSummary(next);
 assert.equal(summary.nextTask.assignee,ASSIGNEE);
 assert.equal(summary.nextTask.reminderDays,3);
 // Tasks without the new fields read back exactly as before.
 const plain=core.apply(s,'pipeline',{status:'Considering',deadline:null,tasks:[{title:'Plain task'}]},'user-1');
 assert.deepEqual(plain.pipeline.tasks,[{title:'Plain task',done:false,due:null,type:'General'}]);
});
test('#16 pipeline tasks reject a bad assignee or reminder',()=>{
 const s=core.initial('Grant X','Org',true);
 for(const bad of [{title:'T',assignee:'not-a-uuid'},{title:'T',assignee:42},{title:'T',reminderDays:-1},{title:'T',reminderDays:31},{title:'T',reminderDays:1.5},{title:'T',reminderDays:'3'}])
  assert.throws(()=>core.apply(s,'pipeline',{status:'Considering',deadline:null,tasks:[bad]},'user-1'),e=>e.status===400);
});

// --- Finding #18: unknown bid factors name a next action each ----------
// The assessment used to stamp every unknown factor with the same
// placeholder reason, so "Should we bid?" showed five identical
// "Unknown" rows with nothing actionable. Each factor now names its own
// next step: link the approved answer that proves it, or record a human
// input with a reason.
test('#18 unknown bid factors carry a distinct next action each',()=>{
 const s=core.initial('Grant X','Org',true);
 const result=core.assessment(s,0);
 assert.equal(result.factors.length,5);
 const reasons=result.factors.map(f=>f.reason);
 assert.equal(new Set(reasons).size,5);
 for(const f of result.factors){
  assert.equal(f.value,'unknown');
  assert.ok(!/Insufficient information; verify company evidence/.test(f.reason));
  assert.ok(/approved answer|human input/.test(f.reason),f.key+': '+f.reason);
 }
});

// --- Findings #3/#5: grant creation is atomic, not create-then-link ----
// The workspace used to create the project and then link the opportunity
// with three sequential post-create saves, so the Overview first rendered
// unlinked ("No close date stated", ceiling "not stated") and any failed
// link save left a half-linked project. The create action now accepts
// the grant fields and stores them with the project in one call.
const UID='11111111-1111-4111-8111-111111111111';
const ORG='22222222-2222-4222-8222-222222222222';
function proposalsHarness(){
 const env={...process.env};
 for(const n of ['WORKSPACE','EVIDENCE','BUILDER','COLLABORATION','BID'])process.env['PROPOSAL_'+n+'_ENABLED']='true';
 const original={config:S.kb.configuration,auth:S.kb.authenticate,rpc:S.rpc,project:S.project,members:S.members,db:S.db,workspace:S.workspace,commit:S.commit};
 S.kb.configuration=()=>({});S.kb.authenticate=async()=>({user:{id:UID},token:'test'});
 let created=null;
 S.rpc=async(c,n,args)=>{if(n==='create')created=args;return UID;};
 const p={id:UID,org_id:ORG,created_by:UID,revision:4,evidence_epoch:0,state:core.initial('Grant X','Org',true)};
 S.project=async()=>structuredClone(p);
 S.members=async()=>[{user_id:UID,role:'manager',orgRole:'owner'}];
 S.db=async()=>[];S.workspace=async(c,u,v)=>({project:v});
 S.commit=async(c,u,old,state,op)=>{p.state=state;p.revision=old.revision+1;return {...old,state,revision:old.revision+1};};
 return {env,original,created:()=>created,restore(){for(const [k,v] of Object.entries(original)){if(k==='config')S.kb.configuration=v;else if(k==='auth')S.kb.authenticate=v;else S[k]=v;}process.env=env;}};
}
const pevent=body=>({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify(body)});
test('#3/#5 create stores the linked opportunity, ceiling and deadline atomically',async()=>{
 const h=proposalsHarness();
 try{
  const r=await proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(pevent({action:'create',orgId:ORG,title:'Fair Housing Initiatives Program - Education and Outreach Initiative',company:'Bid Lab Demo',grant:true,grantNotice:'362880',grantAgency:'Department of Housing and Urban Development',grantAwardCeiling:2500000,grantDeadline:'2027-01-01'}));
  assert.equal(r.statusCode,200, r.body);
  const state=h.created().p_state;
  assert.equal(state.title,'Fair Housing Initiatives Program - Education and Outreach Initiative');
  assert.equal(state.grantNotice,'362880');
  assert.equal(state.grantAgency,'Department of Housing and Urban Development');
  assert.equal(state.grantAwardCeiling,2500000);
  assert.equal(state.pipeline.deadline,'2027-01-01');
  assert.equal(state.pipeline.status,'Considering');
 }finally{h.restore();}
});
test('#3/#5 create rejects a bad grant notice, ceiling or deadline',async()=>{
 const h=proposalsHarness();
 try{
  for(const bad of [{grantNotice:'abc'},{grantNotice:'1234567890123'},{grantAwardCeiling:-1},{grantAwardCeiling:'2500000'},{grantDeadline:'01/01/2027'},{grantDeadline:'2027-02-30'}]){
   const r=await proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(pevent({action:'create',orgId:ORG,title:'Grant X',company:'Org',grant:true,...bad}));
   assert.equal(r.statusCode,400,JSON.stringify(bad)+' -> '+r.body);
  }
 }finally{h.restore();}
});

// --- Finding #15: linking a notice stores its ceiling -------------------
// The board amount reads the stored ceiling while the dossier reads the
// live one, so a project linked to a notice but never given a ceiling
// showed "Amount: not stated" next to a $2,500,000 dossier. Linking a
// notice now fills a missing ceiling from the Grants.gov detail record,
// best effort: a failed lookup never blocks the save.
test('#15 settings save linking a notice fills a missing ceiling from the detail record',async()=>{
 const h=proposalsHarness();
 try{
  const detail={item:{awardCeiling:2500000}};
  const run=body=>proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */,grantDetail:async()=>detail})(pevent({projectId:UID,revision:4,evidenceEpoch:0,...body}));
  const r=await run({action:'settings',title:'Grant X',company:'Org',accent:'#1d4ed8',grantNotice:'362880'});
  assert.equal(r.statusCode,200,r.body);
  const saved=JSON.parse(r.body).project.state;
  assert.equal(saved.grantNotice,'362880');
  assert.equal(saved.grantAwardCeiling,2500000);
  // A settings save that mentions no grant field must not clobber the
  // stored notice or ceiling (finding #5: an Overview save must not
  // clobber feed metadata).
  const r2=await run({action:'settings',title:'Grant X renamed',company:'Org',accent:'#1d4ed8',revision:5,evidenceEpoch:0});
  assert.equal(r2.statusCode,200,r2.body);
  const saved2=JSON.parse(r2.body).project.state;
  assert.equal(saved2.grantNotice,'362880');
  assert.equal(saved2.grantAwardCeiling,2500000);
 }finally{h.restore();}
});

// --- Finding #14: pause and frequency per saved search ------------------
test('#14 saved search settings validate pause and frequency',()=>{
 assert.deepEqual(A.normalizeSavedSearchSettings({paused:false,frequency:'daily',weekday:null}),{paused:false,frequency:'daily',weekday:null});
 assert.deepEqual(A.normalizeSavedSearchSettings({paused:true,frequency:'weekly',weekday:1}),{paused:true,frequency:'weekly',weekday:1});
 for(const bad of [{paused:'no'},{frequency:'hourly'},{frequency:'weekly',weekday:null},{frequency:'weekly',weekday:7},{frequency:'daily',weekday:1},{weekday:1.5}])
  assert.throws(()=>A.normalizeSavedSearchSettings(bad),e=>e.status===400);
});
test('#14 savedSearchSettings handler stores pause and frequency through the settings RPC',async()=>{
 const h=proposalsHarness();
 try{
  let settingsArgs=null;
  const originalRpc=S.rpc;
  S.rpc=async(c,n,args)=>{if(n==='grant_saved_search_settings'){settingsArgs=args;return [{id:'33333333-3333-4333-8333-333333333333',paused:true,frequency:'weekly',weekday:1}];}return originalRpc(c,n,args);};
  const r=await proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(pevent({action:'savedSearchSettings',orgId:ORG,searchId:'33333333-3333-4333-8333-333333333333',paused:true,frequency:'weekly',weekday:1}));
  assert.equal(r.statusCode,200,r.body);
  assert.equal(settingsArgs.p_paused,true);
  assert.equal(settingsArgs.p_frequency,'weekly');
  assert.equal(settingsArgs.p_weekday,1);
  assert.equal(JSON.parse(r.body).search.paused,true);
  const bad=await proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(pevent({action:'savedSearchSettings',orgId:ORG,searchId:'33333333-3333-4333-8333-333333333333',paused:false,frequency:'hourly',weekday:null}));
  assert.equal(bad.statusCode,400);
 }finally{h.restore();}
});
test('#14 alert runner skips paused searches and weekly searches off their weekday',async()=>{
 const savedEnv={...process.env};
 Object.assign(process.env,{FREE_TOOLS_ENABLED:'true',RESEND_API_KEY:'test-resend-key',PROPOSAL_PUBLIC_ORIGIN:'https://www.tendercrestai.com'});
 try{
 const search=(id,over={})=>({id,org_id:ORG,user_id:UID,name:'housing',keyword:'housing',filters:{sort:'posted',geography:null},created_at:'2026-12-07T00:00:00.000Z',last_run_at:null,last_seen_notice_ids:[],paused:false,frequency:'daily',alert_weekday:null,...over});
 const monday=new Date('2026-12-07T12:00:00.000Z'); // a Monday
 let searched=0;
 const deps={now:monday,db:async()=>[],rpc:async()=> 'owner@example.invalid',searchFn:async()=>{searched++;return {items:[{number:'1',title:'Grant',agency:'HUD',url:'https://example.invalid'}]};},send:async()=>new Response(JSON.stringify({id:'msg-1'}),{status:200})};
 // Paused: never searched, never sent.
 let out=await A.run({}, {...deps,db:async(c,path)=>path.startsWith('grant_saved_searches')?[search('s1',{paused:true})]:[]});
 assert.equal(out.skipped,1);assert.equal(searched,0);assert.equal(out.sent,0);
 // Weekly on its weekday: searched and sent.
 out=await A.run({}, {...deps,db:async(c,path)=>path.startsWith('grant_saved_searches')?[search('s2',{frequency:'weekly',alert_weekday:1})]:[]});
 assert.equal(searched,1);assert.equal(out.sent,1);
 // Weekly off its weekday: skipped without searching.
 searched=0;
 out=await A.run({}, {...deps,db:async(c,path)=>path.startsWith('grant_saved_searches')?[search('s3',{frequency:'weekly',alert_weekday:3})]:[]});
 assert.equal(out.skipped,1);assert.equal(searched,0);assert.equal(out.sent,0);
 }finally{process.env=savedEnv;}
});

// --- Finding #8: dossier runs detail and history concurrently -----------
// The dossier used to fetch the Grants.gov detail first and only then
// the USAspending history, so a cold dossier paid both latencies in
// series (about 60 seconds observed). When the caller already knows the
// agency (feed card or board project), history starts with detail.
test('#8 dossier with a known agency starts funder history before detail resolves',async()=>{
 const kb=require('../netlify/functions/lib/knowledge-base'),F=require('../netlify/functions/lib/free-tools');
 const saved={fetch:global.fetch,rpc:kb.rpc,db:F.db};
 const marks={detailStart:0,detailEnd:0,usaspendingStart:0};
 F.db=async()=>[];
 kb.rpc=async()=>null;
 global.fetch=async(url,o)=>{
  if(url===G.DETAIL_URL){marks.detailStart=Date.now();await new Promise(r=>setTimeout(r,300));marks.detailEnd=Date.now();return new Response(JSON.stringify({errorcode:0,data:{id:362880,opportunityNumber:'OFH-2600-DC-021A',opportunityTitle:'Fair Housing Initiatives Program - Education and Outreach Initiative',owningAgencyCode:'HUD',docType:'synopsis',synopsis:{agencyName:'Department of Housing and Urban Development',postingDateStr:'2026-11-01-00-00-00',responseDate:'01/01/2027',awardCeiling:'$2,500,000',awardFloor:'$175,000',applicantEligibilityDesc:'Nonprofits.'}}}));}
  if(String(url).startsWith('https://api.usaspending.gov')){if(!marks.usaspendingStart)marks.usaspendingStart=Date.now();return new Response(JSON.stringify({page_metadata:{hasNext:false},results:[{'Award ID':'1','Recipient Name':'City Org','Award Amount':1000}]}));}
  throw Error('Unexpected URL '+url);
 };
 try{
  const out=await G.dossier({}, {headers:{'x-nf-client-connection-ip':'192.0.2.1'}}, '362880', new Date('2026-12-09T12:00:00.000Z'), 'Department of Housing and Urban Development');
  assert.equal(out.agency,'Department of Housing and Urban Development');
  assert.equal(out.awardCeiling,2500000);
  assert.equal(out.history.available,true);
  assert.ok(marks.usaspendingStart>0 && marks.usaspendingStart<marks.detailEnd,'USAspending started at '+marks.usaspendingStart+', detail ended at '+marks.detailEnd);
 }finally{global.fetch=saved.fetch;kb.rpc=saved.rpc;F.db=saved.db;}
});

// --- Finding #20: the assistant names the project after the match ------
// The assistant used to name the project after the first eight words of
// the user's description ("We run a housing program for low income"),
// truncated mid-phrase. With matches, the project is named after the
// best match's opportunity title; the description-derived name is only
// the fallback when nothing matched.
test('#20 assistant with matches suggests the best match title as the project name',async()=>{
 const kb=require('../netlify/functions/lib/knowledge-base'),F=require('../netlify/functions/lib/free-tools');
 const saved={fetch:global.fetch,rpc:kb.rpc,db:F.db};
 const state={cache:{}};
 F.db=async(c,path)=>{const m=path.match(/key=eq\.([^&]+)/);return m&&state.cache[m[1]]?[{body:state.cache[m[1]]}]:[];};
 kb.rpc=async(c,name,p)=>{if(name==='ft_admit')return null;if(name==='ft_cache_put'){state.cache[p.p_key]=p.p_body;return null;}throw Error('Unexpected RPC '+name);};
 global.fetch=async(url,o)=>{const body=JSON.parse(o.body);
  if(url===G.SEARCH_URL)return new Response(JSON.stringify({errorcode:0,data:{hitCount:1,oppHits:[{id:1234567,number:'TEST-26-001',title:'Youth housing shelter program',agencyName:'Housing Department',openDate:'11/01/2026',closeDate:'12/15/2099',oppStatus:'posted'}]}}));
  if(url===G.DETAIL_URL)return new Response(JSON.stringify({errorcode:0,data:{id:1234567,opportunityNumber:'TEST-26-001',opportunityTitle:'Youth housing shelter program',owningAgencyCode:'HD',docType:'synopsis',synopsis:{agencyName:'Housing Department',postingDateStr:'2026-11-01-00-00-00',responseDate:'12/15/2099',awardCeiling:'$200,000',awardFloor:'$50,000',applicantEligibilityDesc:'Eligible applicants: nonprofits.'}}}));
  throw Error('Unexpected URL '+url);};
 try{
  const out=await G.assistant({}, {headers:{'x-nf-client-connection-ip':'192.0.2.1'}}, {description:'We run a housing program for low income families and need shelter funding',answers:{}});
  assert.equal(out.matches.length,1);
  assert.equal(out.suggestedName,'Youth housing shelter program');
 }finally{global.fetch=saved.fetch;kb.rpc=saved.rpc;F.db=saved.db;}
});
test('#20 assistant with no matches still falls back to the description name',()=>{
 assert.equal(G.suggestProjectName('We run a housing program for low income families'),'We run a housing program for low income');
});

// --- Client surfaces (source assertions; the harness has no DOM) --------
test('#4 feed and assistant saves create the project directly instead of only prefilling a form',()=>{
 const src=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');
 // A direct-create helper posts the create action with the grant fields
 // and navigates to the created project id.
 assert.ok(src.includes("action:'create'"),'no direct create call in grants-opportunities.mjs');
 assert.ok(src.includes('grantNotice'), 'direct create does not carry the opportunity number');
 assert.ok(src.includes('/workspace.html#'),'direct create does not navigate to the created project');
 // The prefill URL stays only as the fallback when no single org exists.
 assert.ok(src.includes('workspaceGrantUrl(item)'));
});
test('#17 assistant award details toggle instead of disappearing, and long eligibility expands',()=>{
 const src=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');
 const fn=src.match(/function renderAssistantResults\(d\)\{[\s\S]*?\n\}/)[0];
 assert.ok(!fn.includes('amounts.remove()'),'assistant amounts button still removes itself after expanding');
 assert.ok(fn.includes('Hide award amounts'),'assistant amounts button has no collapse label');
 assert.ok(fn.includes('Show full eligibility'),'assistant eligibility has no expand control');
});
test('#14 saved searches offer pause and frequency controls',()=>{
 const src=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');
 assert.ok(src.includes('savedSearchSettings'),'no savedSearchSettings call in grants-opportunities.mjs');
 assert.ok(src.includes("Pause"),'no pause control for saved searches');
 assert.ok(src.includes('weekly'),'no weekly frequency option for saved searches');
});
test('#19 knowledge base loads the team list on open, and offers a repair for dead citations',()=>{
 const src=readFileSync(new URL('../assets/knowledge.mjs',import.meta.url),'utf8');
 assert.ok(src.includes('loadTeam()'),'refresh never loads the team list');
 assert.ok(src.includes('answerRepair'),'no dead-citation repair call in knowledge.mjs');
 assert.ok(src.includes('Remove unavailable citations'),'no repair button for answers with an unavailable source');
});
test('#9 kb_answer_repair drops citations only for dead sources, never for live ones (closer fix)',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261209080000_kb_answer_repair.sql',import.meta.url),'utf8');
 assert.ok(sql.includes("d.status in ('Archived','Failed')"),'repair must drop citations only for Archived/Failed documents');
 assert.ok(!sql.includes("d.status <> 'Ready'"),'repair must not treat Uploaded/Pending/Processing documents as dead');
});
test('#14 My Account has a notification preferences section',()=>{
 const src=readFileSync(new URL('../auth.html',import.meta.url),'utf8');
 assert.ok(src.includes('id="notificationPrefs"'),'no notification preferences section in auth.html');
 assert.ok(src.includes('grantReminders'),'notification preferences do not wire the grant alert toggle');
 assert.ok(src.includes('proposalFollowups'),'notification preferences do not wire the proposal follow-up toggle');
});
test('#4 the feed FAQ states the truth about saving',()=>{
 const src=readFileSync(new URL('../grants-opportunities.html',import.meta.url),'utf8');
 assert.ok(!src.includes('it opens a new grant project in the workspace with the title filled in'),'FAQ still claims saving only opens a prefilled project');
 assert.ok(src.includes('creates a new grant project'),'FAQ does not state that saving creates the project');
});
