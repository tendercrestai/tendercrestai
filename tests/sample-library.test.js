const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const lib=require('../netlify/functions/lib/sample-library');
const core=require('../netlify/functions/lib/proposal-core');
const kb=require('../netlify/functions/lib/knowledge-base');

// --- Curated fictional content -------------------------------------------
test('sample library covers the five evidence-pack kinds with fresh fictional content',()=>{
 const docs=lib.sampleDocuments();
 assert.deepEqual(docs.map(d=>d.kind).sort(),['capability','compliance','past-performance','rate-card','team-bios']);
 assert.equal(new Set(docs.map(d=>d.fileName)).size,5);
 for(const d of docs){
  assert.ok(d.fileName.includes('SAMPLE'),'title must contain SAMPLE: '+d.fileName);
  assert.ok(d.body.includes('SAMPLE'),'body must contain SAMPLE: '+d.fileName);
  assert.ok(d.body.includes(lib.SAMPLE_COMPANY));
  assert.ok(d.body.includes('[SAMPLE'),'body must carry the [SAMPLE] banner: '+d.fileName);
  assert.ok(!/TenderCrest|Bid Lab|Bid Banana/.test(d.body),'sample content must not name the real product or test fixtures');
  assert.ok(d.body.length>500&&d.body.length<4000,'sized for one to two citation chunks: '+d.fileName);
 }
 const answers=lib.sampleAnswers();
 assert.equal(answers.length,5);
 for(const a of answers){
  assert.ok(a.question.includes('SAMPLE')&&a.answer.includes('SAMPLE'));
  assert.ok(a.answer.includes(lib.SAMPLE_COMPANY));
  assert.ok(['Mission','Programs','Budget','Team','Outcomes','Compliance','Other'].includes(a.category));
  assert.ok(docs.some(d=>d.kind===a.documentKind),'answer must cite one of the five documents');
  assert.deepEqual(a.chunkOrdinals,[0]);
 }
 // The fictional client is the same fictional borough the existing
 // sample proposal uses (Fictional Harbor Borough) - one consistent
 // demo universe, not a second fictional company. The company itself
 // is distinct from every real or test company.
 assert.equal(lib.SAMPLE_COMPANY,'Fictional Aldergrove Advisory');
});

test('sample documents chunk into one embedding batch',()=>{
 const all=[];
 for(const d of lib.sampleDocuments()){
  const segments=lib.segmentsFor(d.body,d.fileName);
  assert.ok(segments.length>=1&&segments.length<=2);
  for(const s of segments)assert.ok(s.text.length<=1400);
  const chunks=kb.citationChunks({segments});
  assert.ok(chunks.length>=1&&chunks.length<=2);
  for(const c of chunks){assert.ok(c.content.length<=1500);assert.ok(d.body.includes(c.content));}
  all.push(...chunks);
 }
 assert.ok(all.length>=5&&all.length<=10,'one embed() batch of at most 16 inputs, got '+all.length);
});

test('free-text sample detection fires on the marker, not on the bare word sample',()=>{
 assert.equal(lib.containsSampleContent(lib.sampleAnswers()[0].answer),true);
 assert.equal(lib.containsSampleContent('Our rates follow Fictional Aldergrove Advisory.'),true);
 assert.equal(lib.containsSampleContent('We have twelve years of experience and can provide a sample on request.'),false);
 assert.equal(lib.containsSampleContent('Verified credentials from past work.'),false);
 assert.equal(lib.containsSampleContent(''),false);
 assert.equal(lib.containsSampleContent(null),false);
});

// --- Submission block (pure) ----------------------------------------------
const sampleMapping=(over={})=>({id:'m1',requirementId:'req-1',answerId:'a1',revision:0,question:'SAMPLE - What services?',text:'SAMPLE text',decision:'accepted',stale:false,sample:true,citations:[],...over});
const realMapping=(over={})=>({id:'m2',requirementId:'req-1',answerId:'a2',revision:0,question:'Real capability',text:'Real text',decision:'accepted',stale:false,sample:false,citations:[],...over});
const stateWith=(evidence,sections=[])=>({evidence,sections,requirements:[],title:'T',company:{name:'C'}});

test('sampleBlockers fires only on accepted sample mappings and sample-drafted sections',()=>{
 assert.deepEqual(lib.sampleBlockers(stateWith([])),[]);
 assert.deepEqual(lib.sampleBlockers(stateWith([sampleMapping({decision:'suggested'})])),[]);
 assert.deepEqual(lib.sampleBlockers(stateWith([sampleMapping({decision:'rejected'})])),[]);
 assert.deepEqual(lib.sampleBlockers(stateWith([realMapping()])),[]);
 assert.equal(lib.sampleBlockers(stateWith([sampleMapping()])).length,1);
 // A stale accepted mapping still blocks: the drafted text is still
 // sample-derived even though the mapping is no longer live.
 assert.equal(lib.sampleBlockers(stateWith([sampleMapping({stale:true})])).length,1);
 assert.equal(lib.sampleBlockers(stateWith([],[{id:'s1',title:'Executive summary',sampleDerived:true}])).length,1);
 assert.equal(lib.sampleBlockers(stateWith([realMapping()],[{id:'s1',title:'Executive summary',sampleDerived:false}])).length,0);
 const msg=lib.sampleBlockerMessage(stateWith([sampleMapping()]));
 assert.match(msg,/SAMPLE/);assert.match(msg,/cannot be submitted/);assert.match(msg,/Remove the sample library/);
 assert.equal(lib.sampleBlockerMessage(stateWith([realMapping()])),null);
 // proposal-core re-exports the same block: the server gates read it.
 assert.equal(core.sampleBlockers,lib.sampleBlockers);
 assert.equal(core.sampleBlockerMessage,lib.sampleBlockerMessage);
 assert.equal(core.isSampleMapping(sampleMapping()),true);
 assert.equal(core.isSampleMapping(realMapping()),false);
});

test('evidence labels and candidate flags carry the sample marker',()=>{
 assert.match(core.evidenceLabel(sampleMapping()),/\[SAMPLE\]/);
 assert.doesNotMatch(core.evidenceLabel(realMapping()),/\[SAMPLE\]/);
 const passage=core.sourceEvidence({chunkId:'c1',documentId:'d1',fileName:'SAMPLE - Rate Card.txt',content:'Delivery Lead $185',isSample:true});
 assert.equal(passage.sample,true);
 assert.match(passage.question,/Sample source passage/);
 assert.equal(core.sourceEvidence({chunkId:'c2',fileName:'real.txt',content:'x'}).sample,false);
 const flagged=core.candidateFlags({answerId:'a1',question:'SAMPLE - Q',text:'SAMPLE A',revision:0,isSample:true,citations:[]},[]);
 assert.equal(flagged.sample,true);
 assert.equal(core.candidateFlags({answerId:'a2',question:'Q',text:'A',revision:0,sample:false,citations:[]},[]).sample,false);
});

test('mergeSuggestedEvidence keeps the sample flag on suggested passages',()=>{
 const s=core.initial('T','C');
 s.requirements=[{id:'req-1',text:'The supplier shall provide a service desk.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[],trace:core.defaultTrace()}];
 s.requirements[0].stableId=core.stableRequirementId(s.requirements[0]);
 const ranked=[core.sourceEvidence({chunkId:'c1',documentId:'d1',fileName:'SAMPLE - Rate Card.txt',content:'Delivery Lead $185',isSample:true})];
 core.mergeSuggestedEvidence(s,'req-1',ranked);
 assert.equal(s.evidence.length,1);
 assert.equal(s.evidence[0].sample,true);
 assert.equal(s.evidence[0].decision,'suggested');
});

test('linkEvidence preserves sample and acceptDraft stamps (and clears) sampleDerived',()=>{
 const base=core.initial('T','C');
 base.requirements=[{id:'req-1',text:'The supplier shall provide a service desk.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[],trace:core.defaultTrace()}];
 base.requirements[0].stableId=core.stableRequirementId(base.requirements[0]);
 base.sections=[{id:'sec-1',title:'Solution',requirementIds:['req-1'],text:'',revision:0,status:'draft',claims:[],unverified:true}];
 let s=core.apply(base,'linkEvidence',{requirementId:'req-1',evidence:{answerId:'a1',revision:0,question:'SAMPLE - Q',text:'SAMPLE A',sample:true,citations:[]}},'u1',{reviewer:true,members:[],evidenceEpoch:0});
 assert.equal(s.evidence[0].sample,true);
 s=core.apply(s,'reviewEvidence',{evidenceId:s.evidence[0].id,decision:'accepted',support:'supported',reason:'Matches the requirement.'},'u1',{reviewer:true,members:[],evidenceEpoch:0});
 assert.equal(s.evidence[0].decision,'accepted');
 s=core.apply(s,'acceptDraft',{sectionId:'sec-1',preview:{text:'Drafted from sample evidence.',claims:[],gaps:[],baseRevision:0}},'u1',{reviewer:true,members:[],evidenceEpoch:0});
 assert.equal(s.sections[0].sampleDerived,true);
 assert.equal(core.sampleBlockers(s).length,2,'accepted mapping plus stamped section');
 // Regenerating from real evidence clears the stamp: the mapping is
 // replaced by a real one first, then the draft is accepted again.
 const real=core.apply(s,'linkEvidence',{requirementId:'req-1',evidence:{answerId:'a2',revision:0,question:'Real Q',text:'Real A',sample:false,citations:[]}},'u1',{reviewer:true,members:[],evidenceEpoch:0});
 const acceptedReal=core.apply(real,'reviewEvidence',{evidenceId:real.evidence.find(e=>e.answerId==='a2').id,decision:'accepted',support:'supported',reason:'Real evidence.'},'u1',{reviewer:true,members:[],evidenceEpoch:0});
 const rejectedSample=core.apply(acceptedReal,'reviewEvidence',{evidenceId:acceptedReal.evidence.find(e=>e.answerId==='a1').id,decision:'rejected',support:'missing evidence',reason:'Sample removed.'},'u1',{reviewer:true,members:[],evidenceEpoch:0});
 const cleared=core.apply(rejectedSample,'acceptDraft',{sectionId:'sec-1',preview:{text:'Drafted from real evidence.',claims:[],gaps:[],baseRevision:1}},'u1',{reviewer:true,members:[],evidenceEpoch:0});
 assert.equal(cleared.sections[0].sampleDerived,false);
 assert.deepEqual(core.sampleBlockers(cleared),[]);
});

test('export model labels sample sections and the readiness report names them',async()=>{
 const exp=require('../netlify/functions/lib/proposal-export');
 const s=core.initial('T','C');
 s.requirements=[{id:'req-1',text:'The supplier shall provide a service desk.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[],trace:core.defaultTrace()}];
 s.requirements[0].stableId=core.stableRequirementId(s.requirements[0]);
 s.evidence=[sampleMapping()];
 s.sections=[{id:'sec-1',title:'Solution',requirementIds:['req-1'],text:'Drafted from sample.',revision:0,status:'draft',claims:[],unverified:false,sampleDerived:true}];
 const project={id:'p1',revision:1,evidence_epoch:0,state:s};
 const m=exp.model(project,true);
 assert.equal(m.sampleDerived,true);
 assert.equal(m.sections[0].sample,true);
 assert.match(exp.readinessReportText(project),/SAMPLE CONTENT/);
 assert.match(exp.readinessReportText(project),/cannot be submitted/);
 const view=exp.complianceView(project);
 assert.match(view.requirements[0].evidence,/\[SAMPLE/);
 assert.equal(view.requirements[0].traceEvidence[0].sample,true);
 await assert.rejects(()=>exp.packageFiles(project,{draft:false}),/Final export blocked:.*SAMPLE/);
});

// --- Server gates (handler level) -----------------------------------------
const S=require('../netlify/functions/lib/proposal-service');
const {createHandler:proposalsHandler}=require('../netlify/functions/proposals');
const {createHandler:sendHandler}=require('../netlify/functions/proposal-send');
const {createHandler:knowledgeHandler}=require('../netlify/functions/knowledge');
const {handler:submitHandler}=require('../netlify/functions/submit-proposal');

const PID='11111111-1111-4111-8111-111111111111',ORG='22222222-2222-4222-8222-222222222222';
const vec=(x=1)=>[x,...Array(1535).fill(0)];
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});

let env,originalFetch,originalS,role,orgRole,p,calls;
const pevent=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
const prun=body=>proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub: these tests cover handler logic, gating is covered in entitlement-gating.test.js */})(pevent({projectId:PID,...body}));

function sampleProjectState(){
 const s=core.initial('Fictional','Fictional');
 s.requirements=[{id:'req-1',text:'The supplier shall provide a service desk.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[],trace:core.defaultTrace()}];
 s.requirements[0].stableId=core.stableRequirementId(s.requirements[0]);
 s.evidence=[{id:'m1',requirementId:'req-1',answerId:'a1',revision:0,question:'SAMPLE - What services?',text:'SAMPLE A',decision:'accepted',stale:false,sample:true}];
 s.sections=[{id:'sec-1',title:'Solution',requirementIds:['req-1'],text:'Drafted from sample.',revision:0,status:'draft',claims:[],unverified:false,sampleDerived:true}];
 return s;
}

beforeEach(()=>{
 env={...process.env};
 for(const n of ['WORKSPACE','EVIDENCE','BUILDER','COLLABORATION','BID'])process.env['PROPOSAL_'+n+'_ENABLED']='true';
 process.env.PROPOSAL_WORKSPACE_ENABLED='true';
 originalS={};for(const key of ['rpc','project','members','db','workspace','commit','notify','dispatch'])originalS[key]=S[key];
 originalS.config=S.kb.configuration;originalS.auth=S.kb.authenticate;
 S.kb.configuration=()=>({});S.kb.authenticate=async e=>{if(!e.headers.authorization)S.kb.fail(401,'Sign in');return {user:{id:PID},token:'test'};};
 calls=[];role='manager';orgRole='owner';
 p={id:PID,org_id:ORG,created_by:PID,revision:4,evidence_epoch:0,state:sampleProjectState()};
 S.rpc=async(c,n,args)=>{calls.push(n);return PID;};
 S.project=async(c,u,x,roles)=>{if(x!==PID)S.kb.fail(403,'Denied');if(roles&&!roles.includes(role))S.kb.fail(403,'Denied');return structuredClone(p);};
 S.members=async()=>[{user_id:PID,role,orgRole}];
 S.db=async()=>[];S.workspace=async(c,u,v)=>({project:v,readiness:{ready:true}});
 S.commit=async(c,u,old,state,op)=>{calls.push(op);return {...old,state,revision:old.revision+1};};
 S.notify=async()=>{};
 S.dispatch=async()=>false;
});

afterEach(()=>{
 for(const [k,v]of Object.entries(originalS)){if(k==='config')S.kb.configuration=v;else if(k==='auth')S.kb.authenticate=v;else S[k]=v;}
 process.env=env;
 if(originalFetch){global.fetch=originalFetch;originalFetch=null;}
});

test('final sign-off refuses sample content before the readiness checklist',async()=>{
 let r=await prun({action:'finalApprove',revision:4,evidenceEpoch:0,reason:'Looks good.'});
 assert.equal(r.statusCode,409);
 assert.match(JSON.parse(r.body).error,/SAMPLE/);
 assert.match(JSON.parse(r.body).error,/cannot be submitted/);
 assert.ok(!calls.includes('project.approved'));
 // A sample-drafted section alone (mapping rejected) still blocks.
 p.state.evidence[0].decision='rejected';
 r=await prun({action:'finalApprove',revision:4,evidenceEpoch:0,reason:'Looks good.'});
 assert.equal(r.statusCode,409);
 assert.match(JSON.parse(r.body).error,/SAMPLE/);
 // Real content with a resolved checklist signs off.
 p.state.evidence[0].sample=false;p.state.evidence[0].decision='accepted';p.state.evidence[0].question='Real Q';p.state.evidence[0].text='Real A';
 p.state.sections[0].sampleDerived=false;
 r=await prun({action:'finalApprove',revision:4,evidenceEpoch:0,reason:'Looks good.'});
 assert.equal(r.statusCode,200,r.body);
 assert.ok(calls.includes('project.approved'));
});

test('final export refuses sample content; draft export is unaffected',async()=>{
 let r=await prun({action:'export',revision:4,evidenceEpoch:0,draft:false,requestKey:'33333333-3333-4333-8333-333333333333'});
 assert.equal(r.statusCode,409);
 assert.match(JSON.parse(r.body).error,/SAMPLE/);
 assert.ok(!calls.includes('enqueue'));
 r=await prun({action:'export',revision:4,evidenceEpoch:0,draft:true,requestKey:'33333333-3333-4333-8333-333333333333'});
 assert.equal(r.statusCode,202,r.body);
});

test('insertLibraryAnswer stamps sample on the mapping',async()=>{
 const ANS1='55555555-5555-4555-8555-555555555555',ANS2='66666666-6666-4666-8666-666666666666';
 const row={id:ANS1,question:'SAMPLE - What services?',answer:'SAMPLE A',revision:0,approved_revision:0,is_sample:true,kb_answer_citations:[]};
 S.db=async(c,path)=>{if(path.includes('kb_answers'))return [row];return [];};
 const r=await prun({action:'insertLibraryAnswer',revision:4,evidenceEpoch:0,requirementId:'req-1',answerId:ANS1});
 assert.equal(r.statusCode,200,r.body);
 const saved=JSON.parse(r.body).project.state;
 const inserted=saved.evidence.find(e=>e.answerId===ANS1&&e.requirementId==='req-1');
 assert.ok(inserted);
 assert.equal(inserted.sample,true);
 assert.equal(inserted.decision,'suggested');
 // A real library answer inserts without the flag.
 row.is_sample=false;row.question='Real Q';row.answer='Real A';row.id=ANS2;
 const r2=await prun({action:'insertLibraryAnswer',revision:4,evidenceEpoch:0,requirementId:'req-1',answerId:ANS2});
 assert.equal(r2.statusCode,200,r2.body);
 const saved2=JSON.parse(r2.body).project.state;
 assert.equal(saved2.evidence.find(e=>e.answerId===ANS2).sample,false);
});

test('send wizard preview reports the sample block and send refuses it',async()=>{
 process.env.RESEND_API_KEY='test-only';
 const run=body=>sendHandler({requireEntitlement:async()=>({state:'active'})})({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify({projectId:PID,...body})});
 let r=await run({action:'preview'});
 assert.equal(r.statusCode,200,r.body);
 const preview=JSON.parse(r.body);
 assert.equal(preview.sampleBlocked,true);
 assert.equal(preview.sampleBlockers.length,2);
 r=await run({action:'send',recipients:[{name:'Buyer',email:'buyer@example.com'}],subject:'Proposal',message:'Please review.',delivery:'link',expiresAt:''});
 assert.equal(r.statusCode,409);
 assert.match(JSON.parse(r.body).error,/SAMPLE/);
 // Clean content reaches recipient validation instead of the block.
 p.state.evidence[0].sample=false;p.state.sections[0].sampleDerived=false;
 r=await run({action:'send',recipients:[],subject:'Proposal',message:'Please review.',delivery:'link',expiresAt:''});
 assert.equal(r.statusCode,400,r.body);
 assert.doesNotMatch(JSON.parse(r.body).error,/SAMPLE/);
});

test('bare share-link creation refuses sample-derived drafts',async()=>{
 process.env.ANALYTICS_SIGNING_SECRET='x'.repeat(32);
 const {createHandler:shareHandler}=require('../netlify/functions/proposal-share');
 const run=body=>shareHandler({requireEntitlement:async()=>({state:'active'})})({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify({projectId:PID,...body})});
 S.rpc=async(c,n,args)=>{calls.push(n);if(n==='proposal_share_create')return {id:'55555555-5555-4555-8555-555555555555',recipient_name:'Buyer',recipient_email:'buyer@example.com',expires_at:null,created_at:'2026-12-10T00:00:00Z'};return PID;};
 let r=await run({action:'create',recipientName:'Buyer',recipientEmail:'buyer@example.com'});
 assert.equal(r.statusCode,409);
 assert.match(JSON.parse(r.body).error,/SAMPLE/);
 // Clean content reaches the create RPC instead of the block.
 p.state.evidence[0].sample=false;p.state.sections[0].sampleDerived=false;
 r=await run({action:'create',recipientName:'Buyer',recipientEmail:'buyer@example.com'});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(JSON.parse(r.body).share.recipientName,'Buyer');
});

test('emailed-draft submission refuses qualifications pasted from the sample library',async()=>{
 process.env.SUPABASE_URL='https://test.supabase.co';
 process.env.SUPABASE_PUBLISHABLE_KEY='public';
 process.env.SUPABASE_SERVICE_ROLE_KEY='test-service';
 process.env.AIRTABLE_PAT='test-only';
 originalFetch=global.fetch;
 global.fetch=async(url,options={})=>{
  const u=new URL(url);
  if(u.pathname==='/auth/v1/user')return json({id:PID,email:'owner@example.com',email_confirmed_at:'2026-01-01'});
  return json({},503);
 };
 const base={proposalName:'Sample RFP',submitterEmail:'owner@example.com',organizationName:'Example',proposalSector:'Commercial / Enterprise RFP',rfpText:'Deliver a reviewed proposal.'};
 const run=payload=>submitHandler({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(payload)});
 let r=await run({...base,qualifications:'Our team: '+lib.sampleAnswers()[2].answer});
 assert.equal(r.statusCode,400);
 assert.match(JSON.parse(r.body).error,/sample \(fictional demo\)/i);
 // Clean qualifications pass the guard (the stubbed claim then fails,
 // which only proves the guard did not fire).
 r=await run({...base,qualifications:'Verified credentials from past work.',submissionId:'44444444-4444-4444-8444-444444444444'});
 assert.notEqual(r.statusCode,400);
 assert.doesNotMatch(r.body,/sample \(fictional demo\)/i);
});

// --- Knowledge handler: sample load / remove / status ----------------------
test('knowledge sampleLoad uploads, embeds and inserts the five documents and five answers',async()=>{
 S.kb.configuration=originalS.config;S.kb.authenticate=originalS.auth;
 Object.assign(process.env,{KB_ENABLED:'true',SUPABASE_URL:'https://kb-test.invalid',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',SUPABASE_SERVICE_ROLE_KEY:'server-only',KB_WORKER_SECRET:'x'.repeat(48),KB_EMBEDDING_API_KEY:'private-embedding-key',KB_EMBEDDING_MODEL:'text-embedding-3-small',DEPLOY_PRIME_URL:'https://kb-demo.netlify.app'});
 originalFetch=global.fetch;
 const seen={rpc:[],storage:[],selects:[]};
 global.fetch=async(url,options={})=>{
  const u=new URL(url);
  if(u.pathname==='/auth/v1/user')return json({id:PID,email:'fixture@example.invalid',email_confirmed_at:'2026-01-01'});
  if(u.pathname==='/rest/v1/kb_memberships')return json([{org_id:ORG,role:'owner'}]);
  if(u.pathname.startsWith('/rest/v1/rpc/')){
   const name=u.pathname.split('/').pop();const body=options.body?JSON.parse(options.body):null;seen.rpc.push({name,body});
   if(name==='kb_sample_load')return json({loaded:true,documents:body.p_documents.map(d=>({id:d.id,file_name:d.file_name})),answers:body.p_answers.map(a=>({id:'ans',question:a.question}))});
   return json(null);
  }
  if(u.pathname.startsWith('/storage/v1/object/')){seen.storage.push({url,method:options.method});return new Response('{}',{status:200,headers:{'Content-Type':'application/json'}});}
  if(u.pathname.startsWith('/rest/v1/kb_documents')||u.pathname.startsWith('/rest/v1/kb_answers')){seen.selects.push(u.pathname+u.search);return json([]);}
  throw Error('Unexpected test network request: '+u.hostname+u.pathname);
 };
 const r=await knowledgeHandler({requireEntitlement:async()=>({state:'active'}),embed:async inputs=>inputs.map(()=>vec())})({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify({action:'sampleLoad',orgId:ORG})});
 assert.equal(r.statusCode,200,r.body);
 const load=seen.rpc.find(x=>x.name==='kb_sample_load');
 assert.ok(load,'kb_sample_load was called');
 assert.equal(load.body.p_documents.length,5);
 assert.equal(load.body.p_answers.length,5);
 for(const d of load.body.p_documents){
  assert.ok(d.file_name.includes('SAMPLE'));
  assert.equal(d.storage_path,ORG+'/'+d.id+'/source.txt');
  assert.ok(/^[a-f0-9]{64}$/.test(d.sha256));
  assert.ok(d.chunks.length>=1&&d.chunks.length<=2);
  for(const c of d.chunks)assert.equal(c.embedding.length,1536);
 }
 assert.equal(seen.storage.filter(s=>s.method==='POST').length,5);
 for(const a of load.body.p_answers){
  assert.ok(a.question.includes('SAMPLE'));
  assert.ok(load.body.p_documents.some(d=>d.id===a.document_id));
  assert.deepEqual(a.chunk_ordinals,[0]);
 }
 assert.equal(JSON.parse(r.body).loaded,true);
});

test('knowledge sampleLoad requires an owner/editor and sampleRemove deletes storage too',async()=>{
 S.kb.configuration=originalS.config;S.kb.authenticate=originalS.auth;
 Object.assign(process.env,{KB_ENABLED:'true',SUPABASE_URL:'https://kb-test.invalid',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',SUPABASE_SERVICE_ROLE_KEY:'server-only',KB_WORKER_SECRET:'x'.repeat(48),KB_EMBEDDING_API_KEY:'private-embedding-key',KB_EMBEDDING_MODEL:'text-embedding-3-small',DEPLOY_PRIME_URL:'https://kb-demo.netlify.app'});
 originalFetch=global.fetch;
 let roleName='viewer';const deletes=[];
 global.fetch=async(url,options={})=>{
  const u=new URL(url);
  if(u.pathname==='/auth/v1/user')return json({id:PID,email:'fixture@example.invalid',email_confirmed_at:'2026-01-01'});
  if(u.pathname==='/rest/v1/kb_memberships')return json([{org_id:ORG,role:roleName}]);
  if(u.pathname.startsWith('/rest/v1/rpc/')){
   const name=u.pathname.split('/').pop();
   if(name==='kb_sample_remove')return json({removedDocuments:[{id:'d1',file_name:'SAMPLE - x.txt',storage_path:ORG+'/d1/source.txt'}],removedAnswers:5,projectsUpdated:1});
   return json(null);
  }
  if(u.pathname.startsWith('/storage/v1/object/')){if(options.method==='DELETE')deletes.push(url);return new Response('{}',{status:200,headers:{'Content-Type':'application/json'}});}
  throw Error('Unexpected test network request: '+u.hostname+u.pathname);
 };
 const run=(body,adapters)=>knowledgeHandler({requireEntitlement:async()=>({state:'active'}),...(adapters||{})})({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
 let r=await run({action:'sampleLoad',orgId:ORG},{embed:async inputs=>inputs.map(()=>vec())});
 assert.equal(r.statusCode,403,'viewers cannot load the sample library');
 roleName='owner';
 r=await run({action:'sampleRemove',orgId:ORG});
 assert.equal(r.statusCode,200,r.body);
 assert.equal(JSON.parse(r.body).removedAnswers,5);
 assert.equal(JSON.parse(r.body).projectsUpdated,1);
 assert.equal(deletes.length,1);
 assert.ok(deletes[0].includes(ORG+'/d1/source.txt'));
});

test('knowledge list and library selects carry the sample flag',async()=>{
 S.kb.configuration=originalS.config;S.kb.authenticate=originalS.auth;
 Object.assign(process.env,{KB_ENABLED:'true',SUPABASE_URL:'https://kb-test.invalid',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',SUPABASE_SERVICE_ROLE_KEY:'server-only',KB_WORKER_SECRET:'x'.repeat(48),KB_EMBEDDING_API_KEY:'private-embedding-key',KB_EMBEDDING_MODEL:'text-embedding-3-small',DEPLOY_PRIME_URL:'https://kb-demo.netlify.app'});
 originalFetch=global.fetch;
 const selects=[];
 global.fetch=async(url,options={})=>{
  const u=new URL(url);
  if(u.pathname==='/auth/v1/user')return json({id:PID,email:'fixture@example.invalid',email_confirmed_at:'2026-01-01'});
  if(u.pathname==='/rest/v1/kb_memberships')return json([{org_id:ORG,role:'owner'}]);
  if(u.pathname.startsWith('/rest/v1/')){selects.push(u.pathname+u.search);return json([]);}
  throw Error('Unexpected test network request: '+u.hostname+u.pathname);
 };
 const run=body=>knowledgeHandler({requireEntitlement:async()=>({state:'active'})})({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
 let r=await run({action:'list',orgId:ORG});
 assert.equal(r.statusCode,200,r.body);
 assert.ok(selects.some(s=>s.includes('kb_documents')&&s.includes('is_sample')));
 assert.ok(selects.some(s=>s.includes('kb_answers')&&s.includes('is_sample')));
 r=await run({action:'sampleStatus',orgId:ORG});
 assert.equal(r.statusCode,200,r.body);
 assert.deepEqual(JSON.parse(r.body),{loaded:false,documents:[],answers:[]});
});
