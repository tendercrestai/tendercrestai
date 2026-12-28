const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const S=require('../netlify/functions/lib/proposal-service'),{createHandler}=require('../netlify/functions/proposals');
const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
let original,env,calls,role,orgRole,p;
const event=body=>({httpMethod:'POST',headers:{authorization:'Bearer test'},body:JSON.stringify(body)});
beforeEach(()=>{env={...process.env};for(const n of ['WORKSPACE','EVIDENCE','BUILDER','COLLABORATION','BID'])process.env['PROPOSAL_'+n+'_ENABLED']='true';original={};for(const key of ['rpc','project','members','db','workspace','commit','notify','dispatch'])original[key]=S[key];original.config=S.kb.configuration;original.auth=S.kb.authenticate;S.kb.configuration=()=>({});S.kb.authenticate=async e=>{if(!e.headers.authorization)S.kb.fail(401,'Sign in');return {user:{id},token:'test'};};calls=[];role='manager';orgRole='owner';p={id,org_id:other,created_by:id,revision:4,evidence_epoch:0,state:S.core.initial('Fictional','Fictional')};S.rpc=async(c,n,args)=>{calls.push(n);return id;};S.project=async(c,u,x,roles)=>{if(x!==id)S.kb.fail(403,'Denied');if(roles&&!roles.includes(role))S.kb.fail(403,'Denied');return structuredClone(p);};S.members=async()=>[{user_id:id,role,orgRole}];S.db=async()=>[];S.workspace=async(c,u,v)=>({project:v});S.commit=async(c,u,old,state,op)=>{calls.push(op);return {...old,state,revision:old.revision+1};};S.notify=async()=>{};S.dispatch=async()=>false;});
afterEach(()=>{for(const [k,v]of Object.entries(original)){if(k==='config')S.kb.configuration=v;else if(k==='auth')S.kb.authenticate=v;else S[k]=v;}process.env=env;});
const run=body=>createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub: these tests cover handler logic, gating is covered in entitlement-gating.test.js */})(event({projectId:id,...body}));
test('global feature switch fails before authentication or database work',async()=>{process.env.PROPOSAL_WORKSPACE_ENABLED='false';const r=await run({action:'get'});assert.equal(r.statusCode,503);assert.deepEqual(calls,[]);});
test('anonymous access is denied before any privileged RPC',async()=>{const e=event({action:'list'});e.headers={};const r=await createHandler({requireEntitlement:async()=>({state:'active'})})(e);assert.equal(r.statusCode,401);assert.deepEqual(calls,[]);});
test('cross-tenant project id never reaches workspace or export queries',async()=>{let read=false;S.workspace=async()=>{read=true;};const r=await createHandler({requireEntitlement:async()=>({state:'active'})})(event({action:'get',projectId:other}));assert.equal(r.statusCode,403);assert.equal(read,false);});
test('viewer can read but cannot mutate section text or export final documents',async()=>{role='viewer';assert.equal((await run({action:'get'})).statusCode,200);for(const action of ['saveSection','export','finalApprove','member'])assert.equal((await run({action,revision:4,evidenceEpoch:0})).statusCode,403);});
test('viewer notification preferences do not require write access',async()=>{role='viewer';const r=await run({action:'preferences',email:false});assert.equal(r.statusCode,200);assert.ok(calls.includes('preferences'));});
test('unexpected client fields cannot inject snapshot state',async()=>{const r=await run({action:'get',state:{finalApproval:{}}});assert.equal(r.statusCode,400);});
test('project CAS rejects a stale revision before applying content',async()=>{const r=await run({action:'saveSection',revision:3,evidenceEpoch:0,sectionId:other,sectionRevision:0,text:'Overwrite'});assert.equal(r.statusCode,409);assert.ok(!calls.includes('section.saved'));});
test('author cannot replace or regenerate a section assigned to another author',async()=>{role='author';orgRole='editor';p.state.sections=[{id:other,authorId:other}];for(const action of ['saveSection','generate','acceptDraft','requestReview']){const r=await run({action,revision:4,evidenceEpoch:0,sectionId:other});assert.equal(r.statusCode,403);}});
test('draft acceptance needs explicit confirmation and a non-stale completed job',async()=>{let r=await run({action:'acceptDraft',revision:4,evidenceEpoch:0,sectionId:other,jobId:other,confirmReplace:false});assert.equal(r.statusCode,400);r=await run({action:'acceptDraft',revision:4,evidenceEpoch:0,sectionId:other,jobId:other,confirmReplace:true});assert.equal(r.statusCode,409);});
test('final sign-off requires a reviewer and an independently resolved checklist',async()=>{role='author';orgRole='editor';let r=await run({action:'finalApprove',revision:4,evidenceEpoch:0,reason:'No'});assert.equal(r.statusCode,403);role='manager';orgRole='owner';S.workspace=async()=>({readiness:{ready:false}});r=await run({action:'finalApprove',revision:4,evidenceEpoch:0,reason:'No'});assert.equal(r.statusCode,409);});
test('public config contains only public settings and boolean feature flags',async()=>{process.env.SUPABASE_URL='https://test.supabase.co';process.env.SUPABASE_PUBLISHABLE_KEY='public';process.env.KB_WORKER_SECRET='PRIVATE_NEVER_SERIALIZE';const r=await require('../netlify/functions/proposal-config').handler({httpMethod:'GET'});const v=JSON.parse(r.body);assert.deepEqual(Object.keys(v).sort(),['enabled','features','key','url']);assert.ok(!r.body.includes('PRIVATE'));assert.equal(Object.values(v.features).every(x=>typeof x==='boolean'),true);});

test('project search paginates through the caller JWT instead of privileged global rows',async()=>{const originalDatabase=S.kb.database;try{let path,options;S.kb.database=async(c,p,o)=>{path=p;options=o;return Array.from({length:51},(_,i)=>({id:String(i),title:'Fictional'}));};const response=await createHandler({requireEntitlement:async()=>({state:'active'})})(event({action:'list',page:1,query:'Fictional'}));assert.equal(response.statusCode,200);const result=JSON.parse(response.body);assert.equal(result.projects.length,50);assert.equal(result.hasMore,true);assert.ok(path.includes('offset=50'));assert.equal(options.token,'test');assert.notEqual(options.service,true);
 // Nov 25 full-site review, logged-in #2: the title search is a PostgREST
 // ilike filter — the dot is the operator separator, the value is
 // *Fictional* (SQL ILIKE '%Fictional%'). The filter must be in the path
 // or the search silently returns every project.
 assert.ok(path.includes('title=ilike.*Fictional*'),path);}finally{S.kb.database=originalDatabase;}});
test('saved record browsing is project-scoped and notifications remain current-user only',async()=>{role='viewer';let path;S.db=async(c,p)=>{path=decodeURIComponent(p);return [];};const response=await run({action:'browse',kind:'notifications',page:2});assert.equal(response.statusCode,200);assert.ok(path.includes('project_id=eq.'+id));assert.ok(path.includes('user_id=eq.'+id));assert.ok(path.includes('offset=100'));assert.equal((await run({action:'browse',kind:'cc_billing_bindings',page:0})).statusCode,400);});

test('reviewer mergeDuplicate commits as evidence.reviewed with keeper and duplicate ids',async()=>{
  p.state.requirements=[{id:'req-keeper',text:'Joint venture partners must submit a joint venture agreement.',mandatory:'Yes',category:'Eligibility',status:'Needs Review',support:'needs review',sources:[]},{id:'req-dup',text:'Joint venture partners must submit a joint venture agreement today.',mandatory:'Yes',category:'Eligibility',status:'Needs Review',support:'needs review',sources:[]}];
  p.state.sections=[{id:other,title:'Joint venture',requirementIds:['req-dup'],text:'',revision:0,status:'draft',claims:[],unverified:true}];
  const r=await run({action:'mergeDuplicate',revision:4,evidenceEpoch:0,keeperId:'req-keeper',duplicateId:'req-dup',reason:'Same obligation.'});
  assert.equal(r.statusCode,200);
  assert.ok(calls.includes('evidence.reviewed'));
  const saved=JSON.parse(r.body).project.state;
  assert.equal(saved.requirements.find(x=>x.id==='req-dup').duplicateOf,saved.requirements.find(x=>x.id==='req-keeper').stableId);
  assert.equal(saved.sections[0].requirementIds[0],'req-keeper');
});
test('viewer cannot merge duplicates',async()=>{
  role='viewer';
  const r=await run({action:'mergeDuplicate',revision:4,evidenceEpoch:0,keeperId:'req-keeper',duplicateId:'req-dup',reason:'Same.'});
  assert.equal(r.statusCode,403);
});

test('draft preview reads the job evidence epoch, so a fresh preview is not flagged stale',async()=>{
 let path;S.db=async(c,p)=>{path=decodeURIComponent(p);return [{id, kind:'draft', revision:4, evidence_epoch:0, status:'Completed', attempts:1, result:{sectionId:other, text:'Fictional preview'}, error_code:null}];};
 const response=await run({action:'job',jobId:id});
 assert.equal(response.statusCode,200);
 assert.ok(path.includes('evidence_epoch'));
 const job=JSON.parse(response.body).job;
 assert.equal(job.evidence_epoch,0);
 assert.equal(job.revision,4);
});
test('grant projects are created with the marker and listed with a Grant flag',async()=>{
 let created;const originalRpc=S.rpc;S.rpc=async(c,n,args)=>{if(n==='create')created=args;return id;};
 const r=await createHandler({requireEntitlement:async()=>({state:'active'})})(event({action:'create',orgId:other,title:'Grant X',company:'Org',grant:true}));
 assert.equal(r.statusCode,200);assert.equal(created.p_state.grant,true);assert.deepEqual(created.p_state.budget,{rows:[],narrative:''});
 S.rpc=originalRpc;
 const originalDatabase=S.kb.database;try{S.kb.database=async()=>[{id:'x',title:'Grant X',state:{grant:true}}];const list=await createHandler({requireEntitlement:async()=>({state:'active'})})(event({action:'list'}));const v=JSON.parse(list.body);assert.equal(v.projects[0].grant,true);assert.ok(!('state' in v.projects[0]));}finally{S.kb.database=originalDatabase;}
});
test('budget action validates rows and the settings action toggles the grant marker',async()=>{
 let r=await run({action:'budget',revision:4,evidenceEpoch:0,rows:[{item:'Staff time',amount:1200,note:'Lead writer'}],narrative:'Direct costs only.'});
 assert.equal(r.statusCode,200);const saved=JSON.parse(r.body).project.state;assert.equal(saved.budget.rows.length,1);assert.equal(saved.budget.rows[0].amount,1200);assert.equal(saved.budget.narrative,'Direct costs only.');
 r=await run({action:'budget',revision:4,evidenceEpoch:0,rows:[{item:'Bad',amount:-1}],narrative:''});
 assert.equal(r.statusCode,400);
 r=await run({action:'settings',revision:4,evidenceEpoch:0,title:'Grant X',company:'Org',accent:'#1d4ed8',grant:true});
 assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).project.state.grant,true);
});

test('settings saves a Grants.gov notice number and clears it with null',async()=>{
 let r=await run({action:'settings',revision:4,evidenceEpoch:0,title:'Grant X',company:'Org',accent:'#1d4ed8',grant:true,grantNotice:'123456'});
 assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).project.state.grantNotice,'123456');
 r=await run({action:'settings',revision:4,evidenceEpoch:0,title:'Grant X',company:'Org',accent:'#1d4ed8',grantNotice:null});
 assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).project.state.grantNotice,null);
 r=await run({action:'settings',revision:4,evidenceEpoch:0,title:'Grant X',company:'Org',accent:'#1d4ed8',grantNotice:'abc'});
 assert.equal(r.statusCode,400);
});
test('settings saves a funding agency for a grant project and clears it with null',async()=>{
 let r=await run({action:'settings',revision:4,evidenceEpoch:0,title:'Grant X',company:'Org',accent:'#1d4ed8',grant:true,grantAgency:'Fictional Agency Name'});
 assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).project.state.grantAgency,'Fictional Agency Name');
 r=await run({action:'settings',revision:4,evidenceEpoch:0,title:'Grant X',company:'Org',accent:'#1d4ed8',grantAgency:null});
 assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).project.state.grantAgency,null);
});
test('pipeline action commits as pipeline.updated and validates the stage',async()=>{
 p.state.grant=true;
 let r=await run({action:'pipeline',revision:4,evidenceEpoch:0,status:'Application In Progress',deadline:'2026-12-15',tasks:[{title:'Confirm eligibility',done:true},{title:'Get budget signed off',done:false}]});
 assert.equal(r.statusCode,200);assert.equal(calls.filter(c=>c==='pipeline.updated').length,1);
 const saved=JSON.parse(r.body).project.state;
 assert.equal(saved.pipeline.status,'Application In Progress');assert.equal(saved.pipeline.deadline,'2026-12-15');assert.equal(saved.pipeline.tasks.length,2);assert.equal(saved.pipeline.tasks[0].done,true);
 r=await run({action:'pipeline',revision:4,evidenceEpoch:0,status:'Done',deadline:null,tasks:[]});
 assert.equal(r.statusCode,400);assert.equal(calls.filter(c=>c==='pipeline.updated').length,1);
 r=await run({action:'pipeline',revision:4,evidenceEpoch:0,status:'Drafting',deadline:null,tasks:[]});
 assert.equal(r.statusCode,400);assert.equal(calls.filter(c=>c==='pipeline.updated').length,1);
 r=await run({action:'pipeline',revision:4,evidenceEpoch:0,status:'In review',deadline:null,tasks:[]});
 assert.equal(r.statusCode,400);assert.equal(calls.filter(c=>c==='pipeline.updated').length,1);
});
test('saved job records and single job lookup return requested_by',async()=>{
 let path;S.db=async(c,p)=>{path=decodeURIComponent(p);return [{id,kind:'draft',revision:4,status:'Failed',attempts:3,requested_by:id,result:null,error_code:'x',created_at:'2026-12-05T00:00:00.000Z'}];};
 let response=await run({action:'browse',kind:'jobs',page:0});
 assert.equal(response.statusCode,200);assert.ok(path.includes('requested_by'),path);
 assert.equal(JSON.parse(response.body).items[0].requested_by,id);
 response=await run({action:'job',jobId:id});
 assert.equal(response.statusCode,200);assert.ok(path.includes('requested_by'),path);
 assert.equal(JSON.parse(response.body).job.requested_by,id);
});
test('retryJob refuses a job with no attempts remaining',async()=>{
 S.db=async()=>[{id,kind:'draft',revision:4,evidence_epoch:0,status:'Failed',attempts:3,requested_by:id,result:null,error_code:'x'}];
 const r=await run({action:'retryJob',revision:4,evidenceEpoch:0,jobId:id});
 assert.equal(r.statusCode,409);
 assert.equal(JSON.parse(r.body).error,'No attempts remaining (3 of 3). Generate a new job instead.');
});
test('retryJob with attempts remaining returns the job for dispatch',async()=>{
 S.db=async()=>[{id,kind:'draft',revision:4,evidence_epoch:0,status:'Failed',attempts:2,requested_by:id,result:null,error_code:'x'}];
 const r=await run({action:'retryJob',revision:4,evidenceEpoch:0,jobId:id});
 assert.equal(r.statusCode,202);assert.equal(JSON.parse(r.body).job.attempts,2);assert.equal(JSON.parse(r.body).dispatchPending,false);
});
