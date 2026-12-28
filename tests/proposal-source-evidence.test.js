const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const C=require('../netlify/functions/lib/proposal-core');
const {matchEvidenceOutcome,matchEvidenceMessage,evidenceSupportValue}=require('../assets/ui-helpers.mjs');
const S=require('../netlify/functions/lib/proposal-service'),{createHandler}=require('../netlify/functions/proposals');

const U='11111111-1111-4111-8111-111111111111',R='22222222-2222-4222-8222-222222222222';
const CHUNK1='33333333-3333-4333-8333-333333333333',CHUNK2='44444444-4444-4333-8444-444444444444';
const DOC1='55555555-5555-4555-8555-555555555555',DOC2='66666666-6666-4555-8666-666666666666';
const answer=(over={})=>({answerId:U,question:'What cloud experience?',text:'Migrated 38 legacy applications to the cloud.',revision:2,citations:[{id:CHUNK1,documentId:DOC1,fileName:'past-performance.pdf',page:2,section:'Past performance',quote:'Migrated 38 legacy applications to the cloud.',sha256:'a'.repeat(64)}],...over});
const passage=(over={})=>({chunkId:CHUNK1,documentId:DOC1,fileName:'past-performance.pdf',page:2,section:'Past performance',content:'Migrated 38 legacy applications to the cloud for the Department of Energy.',sha256:'a'.repeat(64),...over});
const passage2=(over={})=>({chunkId:CHUNK2,documentId:DOC2,fileName:'capability-statement.pdf',page:1,section:'Overview',content:'Employee count: 40. Founded 2016.',sha256:'b'.repeat(64),...over});

test('sourceEvidence builds a labeled unapproved passage, never an approved answer',()=>{
 const e=C.sourceEvidence(passage());
 assert.equal(e.kind,'source');
 assert.equal(e.answerId,null);
 assert.equal(e.revision,null);
 assert.equal(e.chunkId,CHUNK1);
 assert.equal(e.question,'Unapproved source passage: past-performance.pdf');
 assert.equal(e.text,'Migrated 38 legacy applications to the cloud for the Department of Energy.');
 assert.equal(e.citations.length,1);
 assert.equal(e.citations[0].id,CHUNK1);
 assert.equal(e.citations[0].documentId,DOC1);
 assert.equal(e.citations[0].fileName,'past-performance.pdf');
 assert.equal(e.citations[0].quote,'Migrated 38 legacy applications to the cloud for the Department of Energy.');
 assert.equal(C.evidenceLabel(e),'Unapproved source passage (past-performance.pdf)');
 assert.equal(C.evidenceLabel(answer()),U+' rev 2');
});

test('candidateFlags detects expiry and contradictions across source passages without the null-identity collision',()=>{
 const a=C.sourceEvidence(passage({content:'Employee count: 42. Certificate valid until 2025-09-30.'}));
 const b=C.sourceEvidence(passage2({content:'Employee count: 40.'}));
 const flagged=C.candidateFlags(a,[a,b],'2026-12-03');
 assert.equal(flagged.expired,true);
 assert.equal(flagged.conflicts.length,1);
 assert.equal(flagged.conflicts[0].key,'employee count');
 assert.equal(flagged.conflicts[0].chunkId,CHUNK2);
 assert.equal(flagged.conflicts[0].answerId,null);
 // An approved answer contradicting a passage is flagged in both directions.
 const ans=answer({text:'Employee count: 42.'});
 assert.equal(C.candidateFlags(ans,[ans,C.sourceEvidence(passage2({content:'Employee count: 40.'}))]).conflicts.length,1);
 assert.equal(C.candidateFlags(C.sourceEvidence(passage2({content:'Employee count: 40.'})),[ans,C.sourceEvidence(passage2({content:'Employee count: 40.'}))]).conflicts.length,1);
});

test('mergeSuggestedEvidence keeps two distinct source passages and never re-suggests an accepted one',()=>{
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 const a=C.candidateFlags(answer(),[answer()]);
 const p1=C.candidateFlags(C.sourceEvidence(passage()),[C.sourceEvidence(passage())]);
 const p2=C.candidateFlags(C.sourceEvidence(passage2()),[C.sourceEvidence(passage2())]);
 assert.equal(C.mergeSuggestedEvidence(s,'r1',[a,p1,p2]),0);
 assert.equal(s.evidence.length,3);
 assert.equal(s.evidence.filter(e=>e.kind==='source').length,2);
 // Accept the first passage, then rematch: it is kept once, not duplicated.
 s.evidence.find(e=>e.kind==='source'&&e.chunkId===CHUNK1).decision='accepted';
 assert.equal(C.mergeSuggestedEvidence(s,'r1',[a,p1,p2]),1);
 assert.equal(s.evidence.length,3);
 assert.equal(s.evidence.filter(e=>e.kind==='source'&&e.chunkId===CHUNK1).length,1);
 assert.equal(s.evidence.find(e=>e.kind==='source'&&e.chunkId===CHUNK1).decision,'accepted');
});

test('accepted source evidence drafts from the passage and stays linked to it by chunk id',()=>{
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 s.sections=[{id:'s1',title:'1. Migrate legacy applications.',requirementIds:['r1'],text:'',revision:0,status:'draft',claims:[],unverified:true}];
 const p=C.candidateFlags(C.sourceEvidence(passage()),[C.sourceEvidence(passage())]);
 s.evidence.push({...p,id:'e1',requirementId:'r1',decision:'accepted',stale:false});
 const draft=C.draftSection(s,'s1');
 assert.ok(draft.text.includes('Migrated 38 legacy applications'));
 assert.equal(draft.claims[0].chunkId,CHUNK1);
 assert.equal(draft.claims[0].answerId,null);
 // Store the accepted draft on the section, as acceptDraft would.
 s.sections[0].claims=draft.claims;s.sections[0].text=draft.text;
 assert.ok(!C.readiness(s,0,null).blockers.some(b=>b.startsWith('Generated claim references evidence')));
 // Rejecting the passage breaks the claim link: readiness flags it.
 const n=C.apply(s,'reviewEvidence',{evidenceId:'e1',decision:'rejected',support:'missing evidence',reason:'Passage is about another program.'},U,{reviewer:true});
 assert.ok(C.readiness(n,0,null).blockers.some(b=>b.startsWith('Generated claim references evidence')));
});

test('trace summary labels source passages instead of printing null rev null',()=>{
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 const p=C.candidateFlags(C.sourceEvidence(passage()),[C.sourceEvidence(passage())]);
 s.evidence.push({...p,id:'e1',requirementId:'r1',decision:'suggested',stale:false});
 const row=C.traceSummary(s,0)[0].evidence[0];
 assert.equal(row.kind,'source');
 assert.equal(row.chunkId,CHUNK1);
 assert.equal(row.label,'Unapproved source passage (past-performance.pdf)');
});

test('matchEvidenceOutcome counts approved and source suggestions separately',()=>{
 const state={evidence:[
  {requirementId:'r1',decision:'suggested',kind:'source',chunkId:CHUNK1},
  {requirementId:'r1',decision:'suggested',answerId:U,revision:2},
  {requirementId:'r1',decision:'accepted',answerId:U,revision:1},
  {requirementId:'r2',decision:'suggested',kind:'source',chunkId:CHUNK2},
 ]};
 assert.deepEqual(matchEvidenceOutcome(state,'r1'),{suggested:2,approvedSuggested:1,sourceSuggested:1,found:true});
 assert.deepEqual(matchEvidenceOutcome(state,'r2'),{suggested:1,approvedSuggested:0,sourceSuggested:1,found:true});
 assert.deepEqual(matchEvidenceOutcome(state,'r3'),{suggested:0,approvedSuggested:0,sourceSuggested:0,found:false});
});

test('matchEvidenceMessage says what is actually missing instead of telling the user to add documents',()=>{
 const both={suggested:3,approvedSuggested:1,sourceSuggested:2,found:true};
 assert.equal(matchEvidenceMessage(both,'REQ-1',false),'Found 3 evidence suggestions for REQ-1: 1 approved answer and 2 unapproved source passages quoted from Knowledge Library documents. Review them on the Evidence tab.');
 const approved={suggested:1,approvedSuggested:1,sourceSuggested:0,found:true};
 assert.equal(matchEvidenceMessage(approved,'REQ-1',false),'Found 1 approved answer for REQ-1. Review them on the Evidence tab.');
 const sources={suggested:2,approvedSuggested:0,sourceSuggested:2,found:true};
 assert.equal(matchEvidenceMessage(sources,'REQ-1',false),'Found 2 unapproved source passages quoted from Knowledge Library documents for REQ-1. Accept only what the document actually supports. Review them on the Evidence tab.');
 assert.equal(matchEvidenceMessage(sources,'REQ-1',true),'Found 2 unapproved source passages quoted from Knowledge Library documents for REQ-1. Accept only what the document actually supports. Review them below.');
 const none={suggested:0,approvedSuggested:0,sourceSuggested:0,found:false};
 assert.equal(matchEvidenceMessage(none,'REQ-1',false),'No approved answer matches REQ-1, and no passage in the Knowledge Library documents matches it either. If the requirement is covered by a document already in the library, approve an answer from it first, then match again.');
 assert.ok(!matchEvidenceMessage(none,'REQ-1',false).includes('Add source documents'));
 // A failed passage lookup must never read as "no passage matches".
 assert.equal(matchEvidenceMessage(none,'REQ-1',false,true),'No approved answer matches REQ-1. The Knowledge Library passage lookup failed, so source passages could not be checked. Try matching again.');
 assert.ok(!matchEvidenceMessage(none,'REQ-1',false,true).includes('no passage in the Knowledge Library documents matches it either'));
 assert.equal(matchEvidenceMessage(approved,'REQ-1',false,true),'Found 1 approved answer for REQ-1. Review them on the Evidence tab. The Knowledge Library passage lookup failed, so source passages could not be checked. Try matching again.');
});

// Evidence review Support (Dec 4 live check, minor (b)): the form for a
// mapping starts from that mapping's own recorded support. After any accept
// the requirement aggregate becomes "supported", so a form initialized from
// the aggregate shows every rejected mapping as "supported" until the next
// full load — the value is borrowed, not recorded.
test('evidenceSupportValue prefers the mapping\'s own recorded support over the requirement aggregate',()=>{
 // The exact live scenario: a rejected passage recorded "missing evidence"
 // while the requirement aggregate is "supported" after another accept.
 assert.equal(evidenceSupportValue({support:'missing evidence'},{support:'supported'}),'missing evidence');
 assert.equal(evidenceSupportValue({support:'supported'},{support:'missing evidence'}),'supported');
 assert.equal(evidenceSupportValue({support:'partially supported'},{support:'supported'}),'partially supported');
});

test('evidenceSupportValue falls back to the requirement aggregate only when the mapping has no recorded support',()=>{
 // A fresh suggestion, or an acceptance from before per-mapping support
 // existed, carries no support of its own.
 assert.equal(evidenceSupportValue({},{support:'needs review'}),'needs review');
 assert.equal(evidenceSupportValue({support:undefined},{support:'supported'}),'supported');
 assert.equal(evidenceSupportValue({support:''},{support:'missing evidence'}),'missing evidence');
 assert.equal(evidenceSupportValue(null,{support:'supported'}),'supported');
 assert.equal(evidenceSupportValue(undefined,undefined),undefined);
});

// --- proposals handler: matchEvidence ---
const id=U,other=R;
let original,env,calls,rpcArgs,p,candidates,passages,sourceThrows;
const event=body=>({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
beforeEach(()=>{env={...process.env};for(const n of ['WORKSPACE','EVIDENCE','BUILDER','COLLABORATION','BID'])process.env['PROPOSAL_'+n+'_ENABLED']='true';original={};for(const key of ['rpc','project','members','db','workspace','commit','notify','dispatch'])original[key]=S[key];original.config=S.kb.configuration;original.auth=S.kb.authenticate;S.kb.configuration=()=>({});S.kb.authenticate=async e=>{if(!e.headers.authorization)S.kb.fail(401,'Sign in');return {user:{id},token:'test'};};calls=[];rpcArgs=[];candidates=[answer()];passages=[passage(),passage2()];sourceThrows=false;p={id,org_id:other,created_by:id,revision:4,evidence_epoch:0,state:S.core.initial('Fictional','Fictional')};p.state.requirements=[{id:'req-1',text:'Migrate at least 30 legacy applications to a secure cloud environment.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];S.rpc=async(c,n,args)=>{calls.push(n);rpcArgs.push({n,args});if(n==='candidates')return candidates;if(n==='source_candidates'){if(sourceThrows)throw Object.assign(new Error('function does not exist'),{status:42883});return passages;}return id;};S.project=async(c,u,x,roles)=>{if(x!==id)S.kb.fail(403,'Denied');return structuredClone(p);};S.members=async()=>[{user_id:id,role:'manager',orgRole:'owner'}];S.db=async()=>[];S.workspace=async(c,u,v)=>({project:v});S.commit=async(c,u,old,state,op)=>{calls.push(op);return {...old,state,revision:old.revision+1};};S.notify=async()=>{};S.dispatch=async()=>false;});
afterEach(()=>{for(const [k,v]of Object.entries(original)){if(k==='config')S.kb.configuration=v;else if(k==='auth')S.kb.authenticate=v;else S[k]=v;}process.env=env;});
const run=body=>createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub: these tests cover handler logic, gating is covered in entitlement-gating.test.js */})(event({projectId:id,...body}));

test('matchEvidence suggests the approved answer and the unapproved passages together',async()=>{
 const r=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r.statusCode,200);
 assert.ok(calls.includes('candidates'));
 assert.ok(calls.includes('source_candidates'));
 const saved=JSON.parse(r.body).project.state;
 assert.equal(saved.evidence.length,2);
 assert.equal(saved.evidence.filter(e=>e.decision==='suggested').length,2);
 const src=saved.evidence.find(e=>e.kind==='source'&&e.chunkId===CHUNK2);
 assert.ok(src);
 assert.equal(src.question,'Unapproved source passage: capability-statement.pdf');
 assert.equal(saved.requirements[0].support,'needs review');
 // Suggestions are not support: with nothing accepted the coverage stays
 // missing-evidence (ai-suggested), even though suggestions exist. Dec 4
 // live check, Gap 3: the old code reported partially-supported here.
 assert.equal(saved.requirements[0].trace.coverage,'missing-evidence');
 assert.equal(saved.requirements[0].trace.coverageSource,'ai-suggested');
});

test('matchEvidence drops a passage already cited by the matched approved answer',async()=>{
 passages=[passage()];
 const r=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r.statusCode,200);
 const saved=JSON.parse(r.body).project.state;
 assert.equal(saved.evidence.length,1);
 assert.equal(saved.evidence[0].answerId,U);
});

test('matchEvidence degrades to approved answers when the source lookup fails',async()=>{
 sourceThrows=true;
 const r=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r.statusCode,200);
 assert.equal(JSON.parse(r.body).sourceLookupFailed,true);
 const saved=JSON.parse(r.body).project.state;
 assert.equal(saved.evidence.length,1);
 assert.equal(saved.evidence[0].answerId,U);
});

test('matchEvidence reports a failed source lookup even when nothing else matches',async()=>{
 sourceThrows=true;candidates=[];
 const r=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r.statusCode,200);
 assert.equal(JSON.parse(r.body).sourceLookupFailed,true);
 const saved=JSON.parse(r.body).project.state;
 assert.equal(saved.evidence.length,0);
 assert.equal(saved.requirements[0].support,'missing evidence');
});

test('matchEvidence relies on the default relevance filter instead of passing one',async()=>{
 const r=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r.statusCode,200);
 assert.equal('p_min_fraction' in rpcArgs.find(x=>x.n==='candidates').args,false);
 assert.equal('p_min_fraction' in rpcArgs.find(x=>x.n==='source_candidates').args,false);
});

test('linkEvidence passes p_min_fraction 0 so explicit linking is unfiltered',async()=>{
 const r=await run({action:'linkEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1',answerId:U});
 assert.equal(r.statusCode,200);
 assert.equal(rpcArgs.find(x=>x.n==='candidates').args.p_min_fraction,0);
});

test('reviewEvidence recomputes coverage from all current mappings, not the last action',()=>{
 // Live REQ-2DA2D35F4B6E: the acceptance was recorded BEFORE rejections on the
 // same requirement, and the label stuck at the rejections' value.
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 s.evidence=[
  {id:'e1',requirementId:'r1',decision:'suggested',answerId:U,revision:2,question:'What cloud experience?',text:'Migrated 38 legacy applications to the cloud.',citations:[],stale:false},
  {id:'e2',requirementId:'r1',decision:'suggested',kind:'source',chunkId:CHUNK2,answerId:null,revision:null,question:'Unapproved source passage: capability-statement.pdf',text:'Employee count: 40. Founded 2016.',citations:[],stale:false},
 ];
 const accepted=C.apply(s,'reviewEvidence',{evidenceId:'e1',decision:'accepted',support:'supported',reason:'Cloud answer covers it.'},U,{reviewer:true});
 assert.equal(accepted.requirements[0].support,'supported');
 assert.equal(accepted.requirements[0].trace.coverage,'supported');
 // Rejecting the other mapping last must not zero out the accepted one.
 const after=C.apply(accepted,'reviewEvidence',{evidenceId:'e2',decision:'rejected',support:'missing evidence',reason:'Passage is about headcount, not migration.'},U,{reviewer:true});
 assert.equal(after.requirements[0].support,'supported');
 assert.equal(after.requirements[0].trace.coverage,'supported');
 assert.equal(after.requirements[0].trace.coverageSource,'human-confirmed');
});

test('rejecting the last accepted mapping drops coverage to missing-evidence',()=>{
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 s.evidence=[{id:'e1',requirementId:'r1',decision:'suggested',answerId:U,revision:2,question:'What cloud experience?',text:'Migrated 38 legacy applications to the cloud.',citations:[],stale:false}];
 const accepted=C.apply(s,'reviewEvidence',{evidenceId:'e1',decision:'accepted',support:'supported',reason:'Cloud answer covers it.'},U,{reviewer:true});
 assert.equal(accepted.requirements[0].trace.coverage,'supported');
 const after=C.apply(accepted,'reviewEvidence',{evidenceId:'e1',decision:'rejected',support:'missing evidence',reason:'Wrong program after all.'},U,{reviewer:true});
 assert.equal(after.requirements[0].support,'missing evidence');
 assert.equal(after.requirements[0].trace.coverage,'missing-evidence');
});

test('a legacy accepted mapping without per-mapping support counts as partial',()=>{
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'supported',sources:[]}];
 s.evidence=[
  {id:'e1',requirementId:'r1',decision:'accepted',answerId:U,revision:2,question:'What cloud experience?',text:'Migrated 38 legacy applications to the cloud.',citations:[],stale:false},
  {id:'e2',requirementId:'r1',decision:'suggested',kind:'source',chunkId:CHUNK2,answerId:null,revision:null,question:'Unapproved source passage: capability-statement.pdf',text:'Employee count: 40. Founded 2016.',citations:[],stale:false},
 ];
 // e1 was accepted before per-mapping support was recorded, so its support is
 // unknown: the aggregate counts it as partial, never as full support and
 // never as missing while it is still accepted.
 const after=C.apply(s,'reviewEvidence',{evidenceId:'e2',decision:'rejected',support:'missing evidence',reason:'Passage is off-topic.'},U,{reviewer:true});
 assert.equal(after.requirements[0].support,'partially supported');
 assert.equal(after.requirements[0].trace.coverage,'partially-supported');
});

test('coverage follows the best surviving accepted mapping',()=>{
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 s.evidence=[
  {id:'e1',requirementId:'r1',decision:'suggested',answerId:U,revision:2,question:'What cloud experience?',text:'Migrated 38 legacy applications to the cloud.',citations:[],stale:false},
  {id:'e2',requirementId:'r1',decision:'suggested',kind:'source',chunkId:CHUNK2,answerId:null,revision:null,question:'Unapproved source passage: capability-statement.pdf',text:'Employee count: 40. Founded 2016.',citations:[],stale:false},
 ];
 let state=C.apply(s,'reviewEvidence',{evidenceId:'e1',decision:'accepted',support:'supported',reason:'Cloud answer covers it.'},U,{reviewer:true});
 state=C.apply(state,'reviewEvidence',{evidenceId:'e2',decision:'accepted',support:'partially supported',reason:'Passage adds headcount context.'},U,{reviewer:true});
 assert.equal(state.requirements[0].trace.coverage,'supported');
 state=C.apply(state,'reviewEvidence',{evidenceId:'e1',decision:'rejected',support:'missing evidence',reason:'Cloud answer was for another program.'},U,{reviewer:true});
 assert.equal(state.requirements[0].support,'partially supported');
 assert.equal(state.requirements[0].trace.coverage,'partially-supported');
});

test('matchEvidence with no answer and no passage records missing evidence honestly',async()=>{
 candidates=[];passages=[];
 const r=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r.statusCode,200);
 const saved=JSON.parse(r.body).project.state;
 assert.equal(saved.evidence.length,0);
 assert.equal(saved.requirements[0].support,'missing evidence');
 assert.equal(saved.requirements[0].trace.coverage,'missing-evidence');
});

test('linkEvidence still only links approved answers, never a source passage',async()=>{
 const r=await run({action:'linkEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1',answerId:CHUNK1});
 assert.equal(r.statusCode,404);
});

// --- Dec 4 live check, Gap 3: coverage after accept-then-reject ---
test('rejecting the last accepted mapping returns to missing-evidence even with undecided suggestions remaining',()=>{
 // Live REQ-6105A787F46B: baseline missing-evidence (human-confirmed) with
 // 3 undecided suggested passages. Accepting the first passage made it
 // supported; rejecting that same passage left it partially-supported
 // instead of the missing-evidence baseline, even though the undecided
 // set was identical. The old aggregate counted undecided suggestions
 // as partial support.
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 s.evidence=[
  {id:'e1',requirementId:'r1',decision:'suggested',answerId:U,revision:2,question:'What cloud experience?',text:'Migrated 38 legacy applications to the cloud.',citations:[],stale:false},
  {id:'e2',requirementId:'r1',decision:'suggested',kind:'source',chunkId:CHUNK2,answerId:null,revision:null,question:'Unapproved source passage: capability-statement.pdf',text:'Employee count: 40. Founded 2016.',citations:[],stale:false},
  {id:'e3',requirementId:'r1',decision:'suggested',kind:'source',chunkId:CHUNK1,answerId:null,revision:null,question:'Unapproved source passage: past-performance.pdf',text:'Migrated 38 legacy applications.',citations:[],stale:false},
 ];
 const accepted=C.apply(s,'reviewEvidence',{evidenceId:'e1',decision:'accepted',support:'supported',reason:'Cloud answer covers it.'},U,{reviewer:true});
 assert.equal(accepted.requirements[0].support,'supported');
 assert.equal(accepted.requirements[0].trace.coverage,'supported');
 const after=C.apply(accepted,'reviewEvidence',{evidenceId:'e1',decision:'rejected',support:'missing evidence',reason:'Wrong program after all.'},U,{reviewer:true});
 assert.equal(after.requirements[0].support,'missing evidence');
 assert.equal(after.requirements[0].trace.coverage,'missing-evidence');
 assert.equal(after.requirements[0].trace.coverageSource,'human-confirmed');
});

test('suggestCoverage counts only accepted mappings: undecided suggestions are missing evidence',()=>{
 assert.equal(C.suggestCoverage([]),'missing-evidence');
 assert.equal(C.suggestCoverage([{decision:'suggested'}]),'missing-evidence');
 assert.equal(C.suggestCoverage([{decision:'suggested'},{decision:'suggested',kind:'source'}]),'missing-evidence');
 assert.equal(C.suggestCoverage([{decision:'rejected'}]),'missing-evidence');
 assert.equal(C.suggestCoverage([{decision:'accepted'}]),'partially-supported');
 assert.equal(C.suggestCoverage([{decision:'accepted',stale:true}]),'missing-evidence');
 assert.equal(C.suggestCoverage([{decision:'suggested'},{decision:'accepted'}]),'partially-supported');
});

test('rematching never re-suggests a rejected passage and keeps the rejection',()=>{
 const s=C.initial('Fictional','Fictional');
 s.requirements=[{id:'r1',text:'Migrate legacy applications.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 const a=C.candidateFlags(answer(),[answer()]);
 const p1=C.candidateFlags(C.sourceEvidence(passage()),[C.sourceEvidence(passage())]);
 const p2=C.candidateFlags(C.sourceEvidence(passage2()),[C.sourceEvidence(passage2())]);
 assert.equal(C.mergeSuggestedEvidence(s,'r1',[a,p1,p2]),0);
 assert.equal(s.evidence.length,3);
 // Reject the first passage, then rematch with the same ranked list: the
 // old merge dropped every non-accepted mapping, so the rejection was
 // forgotten and the same passage came back as a fresh suggestion.
 s.evidence.find(e=>e.kind==='source'&&e.chunkId===CHUNK1).decision='rejected';
 assert.equal(C.mergeSuggestedEvidence(s,'r1',[a,p1,p2]),0);
 assert.equal(s.evidence.filter(e=>e.kind==='source'&&e.chunkId===CHUNK1).length,1);
 assert.equal(s.evidence.find(e=>e.kind==='source'&&e.chunkId===CHUNK1).decision,'rejected');
 // The undecided suggestions were replaced with fresh ids; the answer and
 // the other passage are still suggested once each.
 assert.equal(s.evidence.filter(e=>e.decision==='suggested').length,2);
 assert.equal(s.evidence.filter(e=>e.answerId===U).length,1);
 assert.equal(s.evidence.filter(e=>e.kind==='source'&&e.chunkId===CHUNK2).length,1);
});

test('expired treats draft metadata as usable and archived/expired metadata as expired',()=>{
 // Gap 1, SQL side: the metadata gate in pw_candidates changed the same
 // way, so a suggested answer is never refused as expired at acceptance
 // for merely having draft metadata.
 const meta=status=>({citations:[{id:CHUNK1,metadata:{type:'biography',status,reviewedAt:null,expiresAt:null,tags:[],owner:null}}]});
 assert.equal(C.expired(meta('draft')),false);
 assert.equal(C.expired(meta('approved')),false);
 assert.equal(C.expired(meta('archived')),true);
 assert.equal(C.expired(meta('expired')),true);
 assert.equal(C.expired({citations:[{id:CHUNK1,metadata:{}}]}),false);
 assert.equal(C.expired({citations:[{id:CHUNK1,metadata:{type:'biography',status:'approved',reviewedAt:'2026-01-01',expiresAt:'2027-01-01',tags:[],owner:null}}]}),false);
});

// --- Dec 4 live check, Gap 2: procedural requirements get no suggestions ---
test('matchEvidence skips procedural requirements without calling the matchers or committing',async()=>{
 p.state.requirements=[{id:'req-1',text:'Submit the proposal by 5:00 PM Eastern on the deadline date.',mandatory:'Yes',category:'Submission',status:'Needs Review',support:'needs review',sources:[]}];
 const r=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r.statusCode,200);
 assert.ok(!calls.includes('candidates'));
 assert.ok(!calls.includes('source_candidates'));
 assert.ok(!calls.includes('evidence.suggested'));
 assert.equal(JSON.parse(r.body).procedural,true);
 assert.equal(JSON.parse(r.body).sourceLookupFailed,false);
 const saved=JSON.parse(r.body).project.state;
 assert.equal(saved.evidence.length,0);
 // No state change at all: the human compliance decision is untouched and
 // no revision is consumed by a match that cannot return evidence.
 assert.equal(saved.requirements[0].support,'needs review');
 assert.equal(saved.requirements[0].status,'Needs Review');
});

test('matchEvidence still matches a Submission requirement that names a certification',async()=>{
 // procedural() exempts requirements whose text mentions certifications,
 // licences, experience, insurance, revenue, employees, eligibility,
 // accreditation or clearance: those are substantive, not mechanics.
 p.state.requirements=[{id:'req-1',text:'Submit proof of current ISO 27001 certification with the proposal.',mandatory:'Yes',category:'Submission',status:'Needs Review',support:'needs review',sources:[]}];
 const r=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r.statusCode,200);
 assert.ok(calls.includes('candidates'));
 assert.equal(JSON.parse(r.body).procedural,undefined);
});

test('matchEvidenceMessage explains a procedural requirement instead of implying missing evidence',()=>{
 const none={suggested:0,approvedSuggested:0,sourceSuggested:0,found:false};
 assert.equal(matchEvidenceMessage(none,'REQ-1',false,false,true),'No evidence suggestions apply to REQ-1: it is a submission instruction, not a claim to support. Describe how the instruction is met in the response instead.');
 assert.ok(!matchEvidenceMessage(none,'REQ-1',false,false,true).includes('No approved answer matches'));
});

// --- Dec 4 live check, Gap 1: a line-wrap fragment classified procedural --
// Live REQ-E554D57FC070: the stored text "Each resume must show" is a
// line-wrap fragment of "Each resume must show relevant experience, years
// in role or discipline, and prior federal work where applicable." (proven
// by SHA-256 fingerprint). The fragment names no substantive content, so
// procedural() classified it procedural and matchEvidence skipped it before
// pw_candidates ever ran — the PR #129 Gap 1 citation fix never got a
// chance. Two halves of one fix: (1) "show" and "personnel" exempt content
// directives and key-personnel substance from procedural(); (2) the answer
// lookup runs on the complete source sentence restored from the stored RFP
// analysis, because the fragment shares no vocabulary with its evidence —
// pw_candidates returns 0 answers for the fragment and both key-personnel
// answers (4/12 matched terms) for the full sentence, proven against a
// local PostgreSQL 16. "resum" is deliberately NOT exempted: the page
// limit mentions resumes only as an exclusion, and exempting it would
// un-skip the page limit and bring back the Gap 2 junk passages.
const ANALYSIS_ID='77777777-7777-4777-8777-777777777777';
const FULL_SENTENCE='Each resume must show relevant experience, years in role or discipline, and prior federal work where applicable.';
const FRAGMENT='Each resume must show';
const fixtureAnalysis={documents:[{id:'doc-1',name:'kb-test-sample-rfp.pdf',segments:[{id:'seg-7',text:'Requirement 7 - Key personnel resumes. Provide resumes for the key personnel who will staff this work, at a minimum: Program Manager, Cybersecurity Lead, and Data Analytics Lead. '+FULL_SENTENCE+' Resumes are excluded from the 20-page limit (see Section 6).',page:2,section:'3. Requirements'}]}]};
const fragmentRequirement={id:'req-1',text:FRAGMENT,mandatory:'Yes',category:'Submission',status:'Needs Review',support:'needs review',sources:[{segment_id:'seg-7',document:'kb-test-sample-rfp.pdf',page:2,section:'3. Requirements',quote:FRAGMENT}]};
const runWithAdapters=(body,adapters)=>createHandler({requireEntitlement:async()=>({state:'active'}),...(adapters||{})})(event({projectId:id,...body}));
const complianceOk=()=>async()=>({statusCode:200,body:JSON.stringify({analysis:fixtureAnalysis})});

test('procedural() exempts content directives and key-personnel substance but keeps true mechanics procedural',()=>{
 assert.equal(C.procedural({category:'Submission',text:FRAGMENT}),false);
 assert.equal(C.procedural({category:'Submission',text:'Provide resumes for the key personnel who will staff this work, at a minimum: Program Manager, Cybersecurity Lead, and Data Analytics Lead.'}),false);
 assert.equal(C.procedural({category:'Submission',text:'Show past performance on at least two federal IT modernization contracts, each valued at over $1 million, completed or performed within the last 5 years.'}),false);
 // The live deadline and page-limit fragments still skip: neither contains
 // "show" or "personnel", and "resumes" in the page limit is an exclusion.
 assert.equal(C.procedural({category:'Submission',text:'Deadline: Proposals are due 30 calendar days after the issuance date of this solicitation, by 5:00 p.m.'}),true);
 assert.equal(C.procedural({category:'Submission',text:'Page limit: 20 pages maximum, excluding past performance narratives (Requirement 6) and resumes'}),true);
 assert.equal(C.procedural({category:'Submission',text:'Electronic submission is required'}),true);
 assert.equal(C.procedural({category:'Technical',text:'Migrate at least 30 applications'}),false);
});

test('restoreRequirementSentence restores the complete source sentence for a line-wrap fragment',()=>{
 assert.equal(C.restoreRequirementSentence(fragmentRequirement,fixtureAnalysis),FULL_SENTENCE);
 // No analysis, no matching segment, or a complete text all return the
 // stored text unchanged, so matching proceeds exactly as before.
 assert.equal(C.restoreRequirementSentence(fragmentRequirement,null),FRAGMENT);
 assert.equal(C.restoreRequirementSentence(fragmentRequirement,{documents:[]}),FRAGMENT);
 assert.equal(C.restoreRequirementSentence({text:FULL_SENTENCE,sources:[]},fixtureAnalysis),FULL_SENTENCE);
 // The segment_id preference is not required: a requirement without
 // sources still restores from any segment that contains its text.
 assert.equal(C.restoreRequirementSentence({text:FRAGMENT,sources:[]},fixtureAnalysis),FULL_SENTENCE);
});

test('matchEvidence matches answers on the restored sentence and passages on the stored fragment',async()=>{
 p.state.requirements=[fragmentRequirement];
 p.state.analysis={id:ANALYSIS_ID};
 const r=await runWithAdapters({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'},{compliance:complianceOk()});
 assert.equal(r.statusCode,200);
 assert.equal(JSON.parse(r.body).procedural,undefined);
 assert.equal(rpcArgs.find(x=>x.n==='candidates').args.p_query,FULL_SENTENCE);
 assert.equal(rpcArgs.find(x=>x.n==='source_candidates').args.p_query,FRAGMENT);
 const saved=JSON.parse(r.body).project.state;
 assert.ok(saved.evidence.some(e=>e.answerId===U));
 assert.ok(saved.evidence.some(e=>e.kind==='source'));
});

test('matchEvidence falls back to the stored text when the analysis cannot be fetched',async()=>{
 p.state.requirements=[fragmentRequirement];
 p.state.analysis={id:ANALYSIS_ID};
 const r=await runWithAdapters({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'},{compliance:async()=>({statusCode:500,body:'{}'})});
 assert.equal(r.statusCode,200);
 assert.equal(rpcArgs.find(x=>x.n==='candidates').args.p_query,FRAGMENT);
 assert.ok(JSON.parse(r.body).project.state.evidence.some(e=>e.answerId===U));
 // And with no analysis at all the stored text is used, as before.
 p.state.requirements=[fragmentRequirement];
 delete p.state.analysis;
 const r2=await run({action:'matchEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1'});
 assert.equal(r2.statusCode,200);
 assert.equal(rpcArgs.find(x=>x.n==='candidates').args.p_query,FRAGMENT);
});

test('linkEvidence uses the restored sentence so a fragment requirement can link its answer',async()=>{
 p.state.requirements=[fragmentRequirement];
 p.state.analysis={id:ANALYSIS_ID};
 const r=await runWithAdapters({action:'linkEvidence',revision:4,evidenceEpoch:0,requirementId:'req-1',answerId:U},{compliance:complianceOk()});
 assert.equal(r.statusCode,200);
 assert.equal(rpcArgs.find(x=>x.n==='candidates').args.p_query,FULL_SENTENCE);
 assert.equal(rpcArgs.find(x=>x.n==='candidates').args.p_min_fraction,0);
});
