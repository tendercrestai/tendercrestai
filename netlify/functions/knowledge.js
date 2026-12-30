const {randomUUID,createHash}=require('node:crypto');
const kb=require('./lib/knowledge-base');
const discovery=require('./lib/knowledge-discovery');
const websiteImportLib=require('./lib/website-import');
const dns=require('node:dns');
const L=require('./lib/grant-answers');
// Entitlement gate (Dec 27, 2026 audit #1): the Knowledge Library
// requires a plan. Listing/reading existing documents stays read
// (past_due allowed); search (embedding spend), upload/process and
// every mutation are write. Unknown actions default to write.
// invitePreview/inviteAccept are entitlement-exempt: a no-plan invitee
// must be able to preview and accept (the RPC binds the invitation to
// the verified email); general access still resolves through the
// org-owner entitlement fallback after joining.
// membership, so it is write.
const READ_ACTIONS=new Set(['organizations','list','sampleStatus','audit','source','overview','browse','find','team','invitePreview','inviteAccept']);
const EXEMPT_ACTIONS=new Set(['invitePreview','inviteAccept']);
function entitlementMode(p){if(EXEMPT_ACTIONS.has(p.action))return 'exempt';if(p.action==='library')return p.query?'write':'read';return READ_ACTIONS.has(p.action)?'read':'write';}
function createHandler(adapters={}) {
 const embed=adapters.embed||kb.embed;
 // Shared worker dispatch for the upload and website-import paths: the
 // job is already queued, so a failed dispatch only marks it pending and
 // the same job is resumed by Process / retry.
 async function dispatchWorker(settings,job){
  if(job.done)return false;
  try{const r=await fetch(settings.url,{method:'POST',headers:{'Content-Type':'application/json','x-kb-worker-secret':settings.secret},body:JSON.stringify({jobId:job.job_id}),signal:AbortSignal.timeout(5000)});return !r.ok;}catch{return true;}
 }
 return async event=>{
  try {
   kb.enabled();const p=kb.parse(event);const config=kb.configuration();const {user,token}=await kb.authenticate(event,config);await (adapters.requireEntitlement||require('./lib/entitlement').requireEntitlement)(config,user,entitlementMode(p));
   if(p.action==='organizations') {kb.exact(p,['action']);const rows=await kb.database(config,'kb_memberships?user_id=eq.'+user.id+'&active=eq.true&select=org_id,role,kb_organizations(id,name,website,grant_reminders_enabled,proposal_followups_enabled)',{token});return kb.reply(200,{organizations:rows});}
   if(p.action==='bootstrap') {kb.exact(p,['action','name','website','capabilityStatement']);const existing=await kb.database(config,'kb_memberships?user_id=eq.'+user.id+'&active=eq.true&select=org_id,role,kb_organizations(id,name)',{token});const owned=existing.find(r=>r.role==='owner'&&r.kb_organizations);if(owned){const requested=typeof p.name==='string'?p.name.trim().replace(/\s+/g,' ').toLowerCase():'';const current=String(owned.kb_organizations.name||'').trim().replace(/\s+/g,' ').toLowerCase();if(requested&&requested!==current)kb.fail(409,'You already own "'+owned.kb_organizations.name+'". One account owns one organization, so "'+p.name.trim()+'" was not created and nothing was placed in your existing organization. Select "'+owned.kb_organizations.name+'" to work there, or contact support about a separate client organization.');return kb.reply(200,{id:owned.org_id,existing:true,name:owned.kb_organizations.name});}const website=typeof p.website==='string'&&p.website.trim()?kb.text(p.website,300):null;const capability=typeof p.capabilityStatement==='string'&&p.capabilityStatement.trim()?kb.text(p.capabilityStatement,5000):null;const id=await kb.rpc(config,'kb_bootstrap',{p_user:user.id,p_name:kb.text(p.name,200),p_website:website,p_capability_statement:capability});return kb.reply(200,{id,existing:false});}
   const extra=await discovery.handle(p,{config,user,token,embed});if(extra)return extra;
   const org=kb.uuid(p.orgId);const role=await kb.membership(config,token,user,org);
   const actor={p_org:org,p_user:user.id};
   if(p.action==='list') {
    kb.exact(p,['action','orgId']);const [documents,answers]=await Promise.all([kb.database(config,'kb_documents?org_id=eq.'+org+'&select=id,file_name,status,warnings,error_code,size_bytes,created_at,is_sample&order=created_at.desc&limit=100',{token}),kb.database(config,'kb_answers?org_id=eq.'+org+'&select=id,question,answer,revision,approved_revision,approved_by,approved_at,category,review_at,in_library,is_sample,kb_answer_citations(chunk_id)&order=updated_at.desc&limit=100',{token})]);return kb.reply(200,{role,documents,answers});
   }
   // Sample library (seed-the-library, Slice 3): one click loads the
   // curated fictional evidence set (five documents covering the
   // evidence-pack kinds, plus approved sample answers citing them).
   // The load is synchronous and complete: each document's text is
   // uploaded to private storage, embedded, and inserted Ready with
   // approved answers by kb_sample_load, so the user can match, accept
   // and draft from sample content immediately. Sample answers are
   // created approved by that RPC - the only approval bypass in the
   // product, and only for this fictional demo data (see the migration
   // and lib/sample-library.js). Removal deletes the sample rows and
   // rejects sample mappings in in-flight projects (see
   // kb_sample_remove); storage objects are deleted best-effort below.
   // All three actions need the is_sample columns: until the migration
   // is applied they fail with the missing-column error, by design.
   if(p.action==='sampleStatus') {
    kb.exact(p,['action','orgId']);
    const [documents,answers]=await Promise.all([kb.database(config,'kb_documents?org_id=eq.'+org+'&is_sample=eq.true&select=id,file_name,status,created_at&order=created_at.asc&limit=100',{token}),kb.database(config,'kb_answers?org_id=eq.'+org+'&is_sample=eq.true&select=id,question,category&order=updated_at.asc&limit=100',{token})]);
    return kb.reply(200,{loaded:documents.length>0,documents,answers});
   }
   if(p.action==='sampleLoad') {
    kb.exact(p,['action','orgId']);if(!['owner','editor'].includes(role))kb.fail(403,'An organization owner or editor must load the sample library.');kb.embeddingSettings();
    const lib=require('./lib/sample-library');
    const prepared=lib.sampleDocuments().map(d=>{const bytes=Buffer.from(d.body,'utf8');const id=randomUUID();const chunks=kb.citationChunks({segments:lib.segmentsFor(d.body,d.fileName)});return {id,kind:d.kind,fileName:d.fileName,bytes,sha256:createHash('sha256').update(bytes).digest('hex'),storagePath:org+'/'+id+'/source.txt',chunks};});
    const contents=prepared.flatMap(d=>d.chunks.map(c=>c.content));
    if(!contents.length||contents.length>80)kb.fail(400,'Sample library could not be prepared.');
    const vectors=[];for(let i=0;i<contents.length;i+=16)vectors.push(...await embed(contents.slice(i,i+16)));
    let offset=0;for(const d of prepared)d.chunks=d.chunks.map(c=>({...c,embedding:vectors[offset++]}));
    const uploaded=[];
    try{
     for(const d of prepared){
      const r=await fetch(config.url+'/storage/v1/object/kb-documents/'+d.storagePath,{method:'POST',headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey,'Content-Type':'text/plain','x-upsert':'true'},body:d.bytes,signal:AbortSignal.timeout(30000)});
      if(!r.ok)kb.fail(503,'Sample library storage is temporarily unavailable.');
      uploaded.push(d.storagePath);
     }
     const result=await kb.rpc(config,'kb_sample_load',{...actor,p_documents:prepared.map(d=>({id:d.id,file_name:d.fileName,sha256:d.sha256,size:d.bytes.length,storage_path:d.storagePath,chunks:d.chunks})),p_answers:lib.sampleAnswers().map(a=>{const doc=prepared.find(d=>d.kind===a.documentKind);if(!doc)kb.fail(400,'Sample library could not be prepared.');return {question:a.question,answer:a.answer,category:a.category,document_id:doc.id,chunk_ordinals:a.chunkOrdinals};})});
     return kb.reply(200,result);
    }catch(e){
     // A failed load must not leave orphaned sample files behind.
     for(const path of uploaded){try{await fetch(config.url+'/storage/v1/object/kb-documents/'+path,{method:'DELETE',headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey},signal:AbortSignal.timeout(15000)});}catch{/* Best effort only; the rows were never created. */}}
     throw e;
    }
   }
   if(p.action==='sampleRemove') {
    kb.exact(p,['action','orgId']);if(!['owner','editor'].includes(role))kb.fail(403,'An organization owner or editor must remove the sample library.');
    const result=await kb.rpc(config,'kb_sample_remove',{...actor});
    for(const d of result&&Array.isArray(result.removedDocuments)?result.removedDocuments:[]){
     try{await fetch(config.url+'/storage/v1/object/kb-documents/'+d.storage_path,{method:'DELETE',headers:{apikey:config.serviceKey,Authorization:'Bearer '+config.serviceKey},signal:AbortSignal.timeout(15000)});}catch{/* Best effort only; the rows are already gone. */}
    }
    return kb.reply(200,result||{removedDocuments:[],removedAnswers:0,projectsUpdated:0});
   }
   // Reusable answers library (Feature 6): the org's curated approved
   // answers. With a query, only entries matching the requirement text
   // are returned, best first; without one, the whole library (at most
   // 200 entries) is returned for the My answers section. Entries are
   // org-scoped through the membership check above, so one client's
   // library never leaks into another's.
   if(p.action==='library') {
    kb.exact(p,['action','orgId','query']);let query='';if(p.query!==undefined&&p.query!==null){if(typeof p.query!=='string'||p.query.length>2000)kb.fail(400,'Invalid library search.');query=p.query.trim();}
    const rows=await kb.database(config,'kb_answers?org_id=eq.'+org+'&in_library=eq.true&select=id,question,answer,revision,approved_revision,approved_by,approved_at,category,review_at,is_sample,updated_at&order=updated_at.desc&limit=200',{token});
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
    kb.exact(p,['action','orgId','documentId','consent']);if(p.consent!==true)kb.fail(400,'Confirm consent to send extracted source text to the embedding provider.');const settings=kb.workerSettings();kb.embeddingSettings();const job=await kb.rpc(config,'kb_enqueue',{...actor,p_document:kb.uuid(p.documentId)});const dispatchPending=await dispatchWorker(settings,job);
    return kb.reply(202,{...job,dispatchPending});
   }
   // Website import (seed-the-library slice 1): fetch the org's public
   // website server-side and register each page as a TXT source through
   // the NORMAL pipeline (kb_register -> storage upload -> kb_enqueue ->
   // background worker -> Ready). Consent is required exactly as for
   // uploads, before any text is sent for indexing. Idempotency comes
   // from kb_register's (org_id, sha256) conflict rule: unchanged page
   // content returns the existing document, reported as alreadyImported
   // with no duplicate and no re-upload; changed content registers a
   // new source. The crawl throws (422/502/400) when it yields no
   // readable text, so an import never creates a silent empty source.
   if(p.action==='websiteImport') {
    kb.exact(p,['action','orgId','url','consent']);if(p.consent!==true)kb.fail(400,'Confirm consent to send extracted source text to the embedding provider.');
    if(!['owner','editor'].includes(role))kb.fail(403,'Only organization owners and editors can import sources.');
    const settings=kb.workerSettings();kb.embeddingSettings();
    const crawl=adapters.websiteCrawl||websiteImportLib.crawlWebsite;
    const result=await crawl(p.url,{fetcher:adapters.websiteFetch||fetch,lookup:adapters.websiteLookup||dns.lookup});
    const imported=[];
    for(const page of result.pages){
     const bytes=Buffer.from(page.text,'utf8');if(bytes.length<1||bytes.length>10485760)kb.fail(413,'An imported page exceeds the supported source size.');
     const document=await kb.rpc(config,'kb_register',{...actor,p_name:page.fileName,p_extension:'txt',p_mime:'text/plain',p_size:bytes.length,p_hash:createHash('sha256').update(bytes).digest('hex')});
     const alreadyImported=document.status!=='Uploaded';
     if(!alreadyImported)await kb.uploadObject(config,document.storage_path,bytes,'text/plain',adapters.storageFetch);
     const job=await kb.rpc(config,'kb_enqueue',{...actor,p_document:document.id});
     imported.push({url:page.url,fileName:document.file_name,documentId:document.id,status:document.status,alreadyImported,ready:!!job.done,dispatchPending:await dispatchWorker(settings,job)});
    }
    return kb.reply(202,{imported,skipped:result.skipped});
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
  }catch(e){return kb.reply(e.status||503,{error:e.status?e.message:'Knowledge service is temporarily unavailable.',...(['subscription_required','subscription_past_due','billing_review'].includes(e.code)?{code:e.code,billingUrl:e.billingUrl||'/pricing'}:{})});}
 };
}
exports.handler=createHandler();exports.createHandler=createHandler;exports.READ_ACTIONS=READ_ACTIONS;exports.EXEMPT_ACTIONS=EXEMPT_ACTIONS;exports.entitlementMode=entitlementMode;
