const kb=require('./lib/knowledge-base');
const discovery=require('./lib/knowledge-discovery');
const L=require('./lib/grant-answers');
function createHandler(adapters={}) {
 const embed=adapters.embed||kb.embed;
 return async event=>{
  try {
   kb.enabled();const p=kb.parse(event);const config=kb.configuration();const {user,token}=await kb.authenticate(event,config);
   if(p.action==='organizations') {kb.exact(p,['action']);const rows=await kb.database(config,'kb_memberships?user_id=eq.'+user.id+'&active=eq.true&select=org_id,role,kb_organizations(id,name,grant_reminders_enabled,proposal_followups_enabled)',{token});return kb.reply(200,{organizations:rows});}
   if(p.action==='bootstrap') {kb.exact(p,['action','name','website','capabilityStatement']);const existing=await kb.database(config,'kb_memberships?user_id=eq.'+user.id+'&active=eq.true&select=org_id,role,kb_organizations(id,name)',{token});const owned=existing.find(r=>r.role==='owner'&&r.kb_organizations);if(owned)return kb.reply(200,{id:owned.org_id,existing:true,name:owned.kb_organizations.name});const website=typeof p.website==='string'&&p.website.trim()?kb.text(p.website,300):null;const capability=typeof p.capabilityStatement==='string'&&p.capabilityStatement.trim()?kb.text(p.capabilityStatement,5000):null;const id=await kb.rpc(config,'kb_bootstrap',{p_user:user.id,p_name:kb.text(p.name,200),p_website:website,p_capability_statement:capability});return kb.reply(200,{id,existing:false});}
   const extra=await discovery.handle(p,{config,user,token,embed});if(extra)return extra;
   const org=kb.uuid(p.orgId);const role=await kb.membership(config,token,user,org);
   const actor={p_org:org,p_user:user.id};
   if(p.action==='list') {
    kb.exact(p,['action','orgId']);const [documents,answers]=await Promise.all([kb.database(config,'kb_documents?org_id=eq.'+org+'&select=id,file_name,status,warnings,error_code,size_bytes,created_at&order=created_at.desc&limit=100',{token}),kb.database(config,'kb_answers?org_id=eq.'+org+'&select=id,question,answer,revision,approved_revision,approved_by,approved_at,category,review_at,in_library,kb_answer_citations(chunk_id)&order=updated_at.desc&limit=100',{token})]);return kb.reply(200,{role,documents,answers});
   }
   // Reusable answers library (Feature 6): the org's curated approved
   // answers. With a query, only entries matching the requirement text
   // are returned, best first; without one, the whole library (at most
   // 200 entries) is returned for the My answers section. Entries are
   // org-scoped through the membership check above, so one client's
   // library never leaks into another's.
   if(p.action==='library') {
    kb.exact(p,['action','orgId','query']);let query='';if(p.query!==undefined&&p.query!==null){if(typeof p.query!=='string'||p.query.length>2000)kb.fail(400,'Invalid library search.');query=p.query.trim();}
    const rows=await kb.database(config,'kb_answers?org_id=eq.'+org+'&in_library=eq.true&select=id,question,answer,revision,approved_revision,approved_by,approved_at,category,review_at,updated_at&order=updated_at.desc&limit=200',{token});
    const entries=rows.map(L.toLibraryEntry);
    return kb.reply(200,{entries:query?L.matchLibraryAnswers(query,entries):entries});
   }
   if(p.action==='librarySave') {
    kb.exact(p,['action','orgId','id','revision','question','answer','category','reviewAt']);if(p.id!==null&&p.id!==undefined)kb.uuid(p.id);if(!Number.isSafeInteger(p.revision)||p.revision<0)kb.fail(400,'Invalid answer revision.');
    const entry=L.normalizeLibraryEntry({question:p.question,answer:p.answer,category:p.category,reviewAt:p.reviewAt});
    return kb.reply(200,{answer:await kb.rpc(config,'kb_library_save',{...actor,p_id:p.id||null,p_revision:p.revision,p_question:entry.question,p_answer:entry.answer,p_category:entry.category,p_review_at:entry.reviewAt})});
   }
   if(p.action==='libraryPromote') {
    kb.exact(p,['action','orgId','answerId','category','reviewAt']);
    // A null category or review date keeps the current value (see
    // kb_library_promote): a bare "Save to my answers" click never
    // resets a category set elsewhere.
    return kb.reply(200,{answer:await kb.rpc(config,'kb_library_promote',{...actor,p_answer_id:kb.uuid(p.answerId),p_category:p.category===undefined||p.category===null?null:L.normalizeLibraryCategory(p.category),p_review_at:L.normalizeReviewDate(p.reviewAt)})});
   }
   if(p.action==='libraryRemove') {
    kb.exact(p,['action','orgId','answerId']);
    await kb.rpc(config,'kb_library_remove',{...actor,p_answer_id:kb.uuid(p.answerId)});return kb.reply(200,{removed:true});
   }
   if(p.action==='audit') {kb.exact(p,['action','orgId']);return kb.reply(200,{events:await kb.database(config,'kb_audit_events?org_id=eq.'+org+'&select=action,target_id,revision,created_at,actor_id&order=created_at.desc&limit=100',{token})});}
   if(p.action==='register') {
    kb.exact(p,['action','orgId','name','extension','mime','size','sha256']);const name=kb.text(p.name,200);if(/[\\/\x00-\x1f\x7f]/.test(name)||!Object.hasOwn(kb.MIME,p.extension)||p.mime!==kb.MIME[p.extension]||!Number.isInteger(p.size)||p.size<1||p.size>10485760||typeof p.sha256!=='string'||!/^[a-f0-9]{64}$/.test(p.sha256))kb.fail(400,'Invalid source metadata.');
    return kb.reply(200,{document:await kb.rpc(config,'kb_register',{...actor,p_name:name,p_extension:p.extension,p_mime:p.mime,p_size:p.size,p_hash:p.sha256})});
   }
   if(p.action==='process') {
    kb.exact(p,['action','orgId','documentId','consent']);if(p.consent!==true)kb.fail(400,'Confirm consent to send extracted source text to the embedding provider.');const settings=kb.workerSettings();kb.embeddingSettings();const job=await kb.rpc(config,'kb_enqueue',{...actor,p_document:kb.uuid(p.documentId)});let dispatchPending=false;
    if(!job.done){try{const r=await fetch(settings.url,{method:'POST',headers:{'Content-Type':'application/json','x-kb-worker-secret':settings.secret},body:JSON.stringify({jobId:job.job_id}),signal:AbortSignal.timeout(5000)});dispatchPending=!r.ok;}catch{dispatchPending=true;}}
    return kb.reply(202,{...job,dispatchPending});
   }
   if(p.action==='source') {
    kb.exact(p,['action','orgId','documentId']);const id=kb.uuid(p.documentId);const docs=await kb.database(config,'kb_documents?id=eq.'+id+'&org_id=eq.'+org+'&status=eq.Ready&select=id,file_name,storage_path,warnings',{token});if(!docs[0])kb.fail(404,'Source not found.');const [chunks,total]=await Promise.all([kb.database(config,'kb_chunks?document_id=eq.'+id+'&org_id=eq.'+org+'&select=id,content,page,section,segment_id,start_offset&order=ordinal&limit=80',{token}),kb.database(config,'kb_chunks?document_id=eq.'+id+'&org_id=eq.'+org+'&select=id&limit=1000',{token})]);return kb.reply(200,{document:docs[0],chunks,totalChunks:total.length});
   }
   if(p.action==='search') {
    kb.exact(p,['action','orgId','query']);const query=kb.text(p.query,2000);kb.embeddingSettings();await kb.rpc(config,'kb_search_admit',actor);const [embedding]=await embed([query]);return kb.reply(200,await kb.rpc(config,'kb_search',{...actor,p_embedding:embedding}));
   }
   if(p.action==='saveAnswer') {
    kb.exact(p,['action','orgId','id','revision','question','answer','chunkIds']);if(p.id!==null&&p.id!==undefined)kb.uuid(p.id);if(!Number.isSafeInteger(p.revision)||p.revision<0||!Array.isArray(p.chunkIds)||p.chunkIds.length<1||p.chunkIds.length>10||new Set(p.chunkIds).size!==p.chunkIds.length)kb.fail(400,'Invalid answer revision or citations.');p.chunkIds.forEach(kb.uuid);
    return kb.reply(200,{answer:await kb.rpc(config,'kb_save_answer',{...actor,p_id:p.id||null,p_revision:p.revision,p_question:kb.text(p.question,1000),p_answer:kb.text(p.answer,12000),p_chunks:p.chunkIds})});
   }
   if(p.action==='approve') {
    kb.exact(p,['action','orgId','id','revision']);if(!Number.isSafeInteger(p.revision)||p.revision<0)kb.fail(400,'Invalid revision.');return kb.reply(200,{answer:await kb.rpc(config,'kb_approve_answer',{...actor,p_id:kb.uuid(p.id),p_revision:p.revision})});
   }
   // Dead-citation repair (Dec 9, 2026, E2E #9): an answer whose cited
   // source is unavailable (archived document, deleted chunk) cannot be
   // approved, and the draft editor silently re-saves the dead citation
   // id because its checkbox never renders for a non-Ready source — so
   // the re-cite path itself was blocked. Repair drops only the dead
   // citations; live ones stay, and approval unblocks when any remain.
   // When none remain, the answer must be re-cited from scratch.
   if(p.action==='answerRepair') {
    kb.exact(p,['action','orgId','id']);const result=await kb.rpc(config,'kb_answer_repair',{...actor,p_id:kb.uuid(p.id)});return kb.reply(200,{removed:result&&typeof result.removed==='number'?result.removed:0,remaining:result&&typeof result.remaining==='number'?result.remaining:0});
   }
   if(p.action==='archive') {kb.exact(p,['action','orgId','documentId']);await kb.rpc(config,'kb_archive',{...actor,p_document:kb.uuid(p.documentId)});return kb.reply(200,{archived:true});}
   kb.fail(400,'Unknown knowledge action.');
  }catch(e){return kb.reply(e.status||503,{error:e.status?e.message:'Knowledge service is temporarily unavailable.'});}
 };
}
exports.handler=createHandler();exports.createHandler=createHandler;
