const {randomUUID,createHash}=require('node:crypto');
const kb=require('./knowledge-base');
const core=require('./proposal-core');
const {normalize,similarPairs}=require('./compliance-ai');
const BUCKET='proposal-artifacts';
function enabled(feature){if(process.env.PROPOSAL_WORKSPACE_ENABLED!=='true'||feature&&process.env['PROPOSAL_'+feature.toUpperCase()+'_ENABLED']!=='true')kb.fail(503,'This workspace feature is not enabled.');}
// Non-throwing form of enabled(): for optional work (such as the
// import-time structure suggestion) where a disabled feature means "skip
// quietly", not "fail the request". Explicit user actions still go through
// enabled() and fail closed when the feature is off.
function isEnabled(feature){return process.env.PROPOSAL_WORKSPACE_ENABLED==='true'&&(!feature||process.env['PROPOSAL_'+feature.toUpperCase()+'_ENABLED']==='true');}
const rpc=async(config,name,args)=>{const value=await kb.rpc(config,'pw_'+name,args);return ['require','commit','enqueue'].includes(name)&&Array.isArray(value)?value[0]:value;};
const db=(config,path,options={})=>kb.database(config,path,{...options,service:true,fetcher:(url,init)=>fetch(url,{...init,headers:{...init.headers,Prefer:'return=representation'}})});
async function project(config,user,id,roles){const p=await rpc(config,'require',{p_project:kb.uuid(id),p_user:user.id,...(roles?{p_roles:roles}:{})});if(process.env.PROPOSAL_INTELLIGENCE_ENABLED==='true'&&(p.state.evidence.length||p.state.attachments.length)){const citedIds=[...new Set([...p.state.evidence.flatMap(e=>(e.citations||[]).map(c=>c.documentId)),...p.state.attachments.map(a=>a.documentId)].filter(Boolean))],documents=[];for(let i=0;i<citedIds.length;i+=200)documents.push(...await db(config,'kb_documents?org_id=eq.'+p.org_id+'&id=in.('+citedIds.slice(i,i+200).map(encodeURIComponent).join(',')+')&select=id,status,metadata'));for(const e of p.state.evidence){for(const c of e.citations||[]){const d=documents.find(d=>d.id===c.documentId);if(!d||d.status!=='Ready')e.metadataUnavailable=true;else c.metadata=d.metadata;}}for(const a of p.state.attachments){const d=documents.find(d=>d.id===a.documentId);if(!d||d.status!=='Ready'||d.metadata&&Object.keys(d.metadata).length&&(d.metadata.status!=='approved'||d.metadata.expiresAt&&d.metadata.expiresAt<new Date().toISOString().slice(0,10))){const warning='Supporting attachment needs current approved source metadata: '+a.documentId;if(!p.state.sourceWarnings.includes(warning))p.state.sourceWarnings.push(warning);p.state.finalApproval=null;}}}p.state=core.refresh(p.state,p.evidence_epoch);return p;}
async function members(config,p,user){const labels=user?await rpc(config,'people',{p_project:p.id,p_user:user.id,p_directory:false}):[];const rows=await db(config,'pw_members?project_id=eq.'+p.id+'&select=user_id,role,email_opt_in');const active=await db(config,'kb_memberships?org_id=eq.'+p.org_id+'&active=eq.true&select=user_id,role');return rows.filter(m=>active.some(a=>a.user_id===m.user_id)).map(m=>{const orgRole=active.find(a=>a.user_id===m.user_id).role;return {...m,label:labels.find(x=>x.user_id===m.user_id)?.label||m.user_id,orgRole,role:orgRole==='viewer'||m.role==='reviewer'&&!['owner','reviewer'].includes(orgRole)?'viewer':m.role};});}
async function commit(config,user,p,state,operation,details={}){const saved=await rpc(config,'commit',{p_project:p.id,p_user:user.id,p_revision:p.revision,p_epoch:p.evidence_epoch,p_state:state,p_operation:operation,p_details:details});await outdateStaleApprovals(config,saved);return saved;}
// Approval as a workflow step (Feature 9): approval is a status and a
// record, not a lock. The author can still edit while in review, but any
// saved revision after the submitted revision marks a pending approval
// "Outdated — edited after submission" until re-submitted. The hook
// runs on every state commit — including enhancement saves — because the
// approval was given on a specific revision; any later saved revision
// may have changed what was approved. Submit/decide never commit state,
// so they can never trip their own hook. Best-effort only: until the
// proposal_approvals migration is applied the table does not exist and
// the PATCH fails; the state save itself must never fail on it.
async function outdateStaleApprovals(config,saved){
 try{
  if(!saved||!saved.id||!Number.isSafeInteger(saved.revision))return;
  await db(config,'proposal_approvals?project_id=eq.'+saved.id+'&status=eq.pending&submitted_revision=lt.'+saved.revision,{method:'PATCH',body:{status:'outdated',updated_at:new Date().toISOString()}});
 }catch(e){console.error(JSON.stringify({event:'proposal_approval_outdate_failed',projectId:saved&&saved.id||null,error:e&&e.message||'unknown'}));}
}
async function storage(config,path,method='GET',bytes,mime){const r=await fetch(config.url+'/storage/v1/'+path,{method,headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey,...(mime?{'Content-Type':mime}:{})},body:bytes,signal:AbortSignal.timeout(30000)});if(!r.ok)kb.fail(r.status===409?409:503,'Private artifact storage is temporarily unavailable.');return r;}
async function putFile(config,p,{id=randomUUID(),name,mime,bytes,kind,sourceDocumentId=null,expiresAt=null}){
 if(typeof name!=='string'||!name.trim()||name.length>200||/[\\/\x00-\x1f\x7f]/.test(name)||name==='.'||name==='..')kb.fail(400,'Invalid artifact filename.');
 if(bytes.length>52428800)kb.fail(413,'Artifact exceeds 50 MiB; reduce attachments.');const path=p.org_id+'/'+p.id+'/'+id;
 const existing=await db(config,'pw_files?id=eq.'+id+'&select=*');if(existing[0]){const f=existing[0];if(f.project_id!==p.id||f.kind!==kind||f.revision!==p.revision||f.evidence_epoch!==p.evidence_epoch)kb.fail(409,'Artifact identity changed.');return f;}
 try{await storage(config,'object/'+BUCKET+'/'+path,'POST',bytes,mime);}catch(e){if(e.status!==409)throw e;await storage(config,'object/'+BUCKET,'DELETE',JSON.stringify({prefixes:[path]}),'application/json');await storage(config,'object/'+BUCKET+'/'+path,'POST',bytes,mime);}
 const row={id,project_id:p.id,org_id:p.org_id,kind,name,mime,path,size_bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),source_document_id:sourceDocumentId,revision:p.revision,evidence_epoch:p.evidence_epoch,expires_at:expiresAt};
 try{await db(config,'pw_files',{method:'POST',body:row});}catch(e){await storage(config,'object/'+BUCKET,'DELETE',JSON.stringify({prefixes:[path]}),'application/json').catch(()=>{});throw e;}return row;
}
async function signedFile(config,user,p,id){const rows=await db(config,'pw_files?id=eq.'+kb.uuid(id)+'&project_id=eq.'+p.id+'&select=*');const f=rows[0];if(!f||f.expires_at&&Date.parse(f.expires_at)<Date.now())kb.fail(404,'Artifact expired or unavailable.');if(f.kind==='export'&&(f.evidence_epoch!==p.evidence_epoch))kb.fail(409,'Evidence changed; export a newly reviewed revision.');if(f.kind==='export'){const jobs=await db(config,'pw_jobs?id=eq.'+f.id+'&project_id=eq.'+p.id+'&status=eq.Completed&select=input');if(!jobs[0])kb.fail(409,'Artifact job is not complete.');if(jobs[0].input.draft!==true&&(!p.state.finalApproval||f.revision!==p.revision||p.state.finalApproval.contentHash!==core.contentHash(p.state)))kb.fail(409,'Final approval changed; generate a current reviewed package.');}if(f.kind==='attachment'){const docs=await db(config,'kb_documents?id=eq.'+kb.uuid(f.source_document_id)+'&org_id=eq.'+p.org_id+'&status=eq.Ready&select=id');if(!docs[0])kb.fail(409,'Supporting source is no longer available.');}await project(config,user,p.id);const r=await storage(config,'object/sign/'+BUCKET+'/'+f.path,'POST',JSON.stringify({expiresIn:60}),'application/json');const signed=await r.json();const rel=signed.signedURL||signed.signedUrl;if(typeof rel!=='string'||!rel.startsWith('/object/sign/'+BUCKET+'/'+f.path+'?'))kb.fail(503,'Private download could not be authorized.');return {url:config.url+'/storage/v1'+rel,name:f.name,expiresIn:60};}
// Remove an artifact this run stored (row + stored object) when its job
// was cancelled before completing: signedFile only serves Completed jobs,
// so keeping the row leaves a saved record whose Download always 409s.
// Only the caller's own file is removed, by its id. Best-effort: a
// cleanup failure is logged, never allowed to mask the job outcome.
async function deleteFile(config,p,file){
 const path=file.path||p.org_id+'/'+p.id+'/'+file.id;
 try{await db(config,'pw_files?id=eq.'+kb.uuid(file.id),{method:'DELETE'});}catch(e){console.error(JSON.stringify({event:'proposal_file_cleanup_failed',fileId:file.id,step:'row',error:e&&e.message||'unknown'}));return;}
 try{await storage(config,'object/'+BUCKET,'DELETE',JSON.stringify({prefixes:[path]}),'application/json');}catch(e){console.error(JSON.stringify({event:'proposal_file_cleanup_failed',fileId:file.id,step:'object',error:e&&e.message||'unknown'}));}
}
// The rendered-export lookup must not depend on the latest-30 job window:
// on a project with many jobs a matching Completed export can fall out of
// the window, so readiness reports "Render the saved proposal" with a null
// page count even though a matching export exists. The workspace fetch
// pulls the latest Completed exports separately; this matches one against
// the current state (content hash + evidence epoch).
function renderedExport(jobs,state,evidenceEpoch){
 const hash=core.contentHash(state);
 return jobs.find(j=>j.status==='Completed'&&j.kind==='export'&&j.result?.contentHash===hash&&j.result?.evidenceEpoch===evidenceEpoch)?.result;
}
function workerSettings(){const x=kb.workerSettings();return {...x,url:x.url.replace('/knowledge-worker-background','/proposal-worker-background')};}
// Durable trace audit rows (pw_requirement_traces / pw_trace_links, see migration
// 20261115090000). Best-effort only: until Archit applies the migration the
// tables do not exist, PostgREST answers 404, and the call is swallowed — the
// JSONB mirror in pw_projects.state stays the source of truth and the UI keeps
// working. Never let a missing audit table fail a user-visible save.
async function recordTrace(config,p,actor,requirementId){
 try{
  if(!requirementId)return;const r=(p.state.requirements||[]).find(x=>x.id===requirementId);if(!r)return;const t=core.ensureTrace(r);
  const row={project_id:p.id,org_id:p.org_id,stable_requirement_id:r.stableId||core.stableRequirementId(r),requirement_id:r.id,coverage:t.coverage,coverage_source:t.coverageSource,explanation:t.explanation||'',reviewed_by:t.reviewedBy,reviewed_at:t.reviewedAt,reviewed_requirement_revision:t.reviewedRequirementRevision,reviewed_evidence_epoch:t.reviewedEvidenceEpoch,reviewed_response_revision:t.reviewedResponseRevision,response_approval_status:t.responseApproval.status,response_approval:t.responseApproval,history:t.history||[]};
  await db(config,'pw_requirement_traces?on_conflict=project_id,stable_requirement_id',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:row});
  await db(config,'pw_trace_links?project_id=eq.'+p.id+'&stable_requirement_id=eq.'+encodeURIComponent(row.stable_requirement_id),{method:'DELETE'});
  const links=(p.state.evidence||[]).filter(e=>e.requirementId===requirementId&&e.answerId).map(e=>({project_id:p.id,org_id:p.org_id,stable_requirement_id:row.stable_requirement_id,answer_id:e.answerId,answer_revision:e.revision,excerpt:String(e.text||'').slice(0,1000),decision:e.decision,reviewed_by:e.reviewedBy||actor}));
  if(links.length)await db(config,'pw_trace_links',{method:'POST',headers:{Prefer:'return=minimal'},body:links});
 }catch{/* Migration not applied yet: state mirror already holds the trace. */}
}async function dispatch(job){if(job.status==='Completed')return false;try{const w=workerSettings();const r=await fetch(w.url,{method:'POST',headers:{'Content-Type':'application/json','x-kb-worker-secret':w.secret},body:JSON.stringify({jobId:job.id}),signal:AbortSignal.timeout(5000)});return !r.ok;}catch{return true;}}
async function notify(config,p,actor,users,key,kind){for(const id of new Set(users.filter(Boolean))){await rpc(config,'notify',{p_project:p.id,p_actor:actor,p_user:kb.uuid(id),p_key:key,p_kind:kind});}}
function verifyAnalysis(w){
 // Import-time provenance must use the SAME comparison as creation-time
 // validation (sourceFor in compliance-ai.js): whitespace-normalized
 // containment. The stored segment text keeps the PDF's line breaks while
 // the quoted excerpt has them as spaces, so a raw includes() rejects
 // requirements that creation already validated, and the whole import
 // fails with a 409. Page and section stay strict: they are copied verbatim
 // from the segment at creation, so a mismatch means the source moved.
 for(const [index,r] of w.requirements.entries()){
  if(!Array.isArray(r.sources)||!r.sources.length)kb.fail(409,'A requirement has no source.');
  for(const source of r.sources){
   const label='Requirement '+(index+1)+' ('+String(r.requirement||r.fingerprint||'').slice(0,60)+')';
   const document=w.analysis.documents.find(d=>d.id===source.document_id),segment=document?.segments.find(s=>s.id===source.segment_id);
   if(!segment)kb.fail(409,label+': its source segment is missing from the original analysis. Review the original analysis.');
   if(!source.quote)kb.fail(409,label+': its source has no quoted text. Review the original analysis.');
   if(!normalize(segment.text).includes(normalize(source.quote)))kb.fail(409,label+': its quoted text no longer matches the source segment. Review the original analysis.');
   if(segment.page!==source.page)kb.fail(409,label+': its source page changed. Review the original analysis.');
   if(segment.section!==source.section)kb.fail(409,label+': its source section changed. Review the original analysis.');
  }
 }
}
async function workspace(config,user,p){
 const people=await members(config,p,user);const mine=people.find(x=>x.user_id===user.id);if(!mine)kb.fail(403,'Project access was removed.');
 const directory=mine.role==='manager'&&mine.orgRole==='owner'?await rpc(config,'people',{p_project:p.id,p_user:user.id,p_directory:true}):[];
 const [jobs,exportJobs,files,events,notices,approvals,assessments,proposalApprovals]=await Promise.all([
  db(config,'pw_jobs?project_id=eq.'+p.id+'&select=id,kind,revision,status,attempts,requested_by,result,error_code,created_at&order=created_at.desc&limit=30'),
  db(config,'pw_jobs?project_id=eq.'+p.id+'&kind=eq.export&status=eq.Completed&select=id,kind,revision,status,attempts,requested_by,result,error_code,created_at&order=created_at.desc&limit=5'),
  db(config,'pw_files?project_id=eq.'+p.id+'&select=id,name,kind,mime,size_bytes,revision,evidence_epoch,expires_at&order=created_at.desc&limit=100'),
  db(config,'pw_events?project_id=eq.'+p.id+'&select=*&order=id.desc&limit=100'),
  db(config,'pw_notifications?project_id=eq.'+p.id+'&user_id=eq.'+user.id+'&select=id,kind,read_at,email_state,created_at&order=created_at.desc&limit=100'),
  db(config,'pw_approvals?project_id=eq.'+p.id+'&select=id,section_id,revision,evidence_epoch,actor_id,created_at&order=created_at.desc&limit=100'),
  db(config,'pw_assessments?project_id=eq.'+p.id+'&select=id,revision,evidence_epoch,input_hash,result,created_at&order=created_at.desc&limit=20'),
  // Workflow approvals (Feature 9): best-effort like recordTrace — until
  // the proposal_approvals migration is applied the table does not exist
  // and this read fails; the workspace must still load.
  (async()=>{try{return await db(config,'proposal_approvals?project_id=eq.'+p.id+'&select=id,project_id,org_id,approver_id,submitted_by,note,status,comment,submitted_revision,created_at,decided_at,updated_at&order=created_at.desc&limit=50');}catch{return [];}})()]);
 const rendered=renderedExport([...exportJobs,...jobs],p.state,p.evidence_epoch);
 const labelOf=id=>{const m=people.find(x=>x.user_id===id);return m?(m.label||m.user_id):id;};
 const proposalApprovalSummary=require('./proposal-approval').approvalSummary(proposalApprovals,labelOf);
 return {enhancementSnapshot:process.env.PROPOSAL_INTELLIGENCE_ENABLED==='true'?{contentHash:core.contentHash(p.state),auditInputHash:require('./customer-intelligence').auditInputHash(p.state,p.evidence_epoch),evidenceEpoch:p.evidence_epoch}:null,project:p,role:mine.role,orgRole:mine.orgRole,members:people,directory,jobs,files,events,notifications:notices,approvals,assessments,proposalApprovals:proposalApprovals.map(r=>require('./proposal-approval').toApproval(r,labelOf)),proposalApprovalSummary,trace:core.traceSummary(p.state,p.evidence_epoch),unresolved:core.unresolvedItems(p.state),readiness:core.readiness(p.state,p.evidence_epoch,rendered),readinessView:core.readinessView(p.state),amendments:core.amendmentView(p.state),similarPairs:similarPairs((p.state.requirements||[]).map(r=>({id:r.id,requirement:r.text})))};
}
module.exports={kb,core,enabled,isEnabled,rpc,db,project,members,commit,outdateStaleApprovals,storage,putFile,deleteFile,signedFile,renderedExport,workerSettings,dispatch,notify,verifyAnalysis,workspace,recordTrace,BUCKET};
