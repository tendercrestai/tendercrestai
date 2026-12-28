const crypto=require('node:crypto'),kb=require('./knowledge-base'),doc=require('./compliance-document'),ai=require('./compliance-ai');
const enabled=()=>process.env.FREE_TOOLS_ENABLED==='true';
// Opportunity feeds can be enabled independently of the free shredder
// (Dec 27, 2026): OPPORTUNITY_FEEDS_ENABLED=true turns feeds on without
// FREE_TOOLS_ENABLED; existing deployments with free tools on keep feeds.
const feedsEnabled=()=>(module.exports.enabled||enabled)()||process.env.OPPORTUNITY_FEEDS_ENABLED==='true';
const db=(c,p,o={})=>kb.database(c,p,{...o,service:true,fetcher:(url,options)=>fetch(url,{...options,headers:{...options.headers,Prefer:'return=representation'}})});
function mac(value){const s=process.env.ANALYTICS_SIGNING_SECRET;if(!s||s.length<32)kb.fail(503,'Free tools are temporarily unavailable.');return crypto.createHmac('sha256',s).update('free-tools:'+value).digest('hex');}
function ip(event){const v=event.headers?.['x-nf-client-connection-ip'];if(typeof v!=='string'||!/^[a-fA-F0-9:.]{1,100}$/.test(v))kb.fail(400,'Request could not be admitted.');return mac(new Date().toISOString().slice(0,10)+':'+v);}
function sign(id){return id+'.'+mac('job:'+id);}
function verify(t){if(typeof t!=='string'||t.length>150)kb.fail(401,'Result link is invalid.');const [id,sig,...extra]=t.split('.');if(!kb.UUID.test(id)||extra.length||!sig||!/^[a-f0-9]{64}$/.test(sig)||!crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(mac('job:'+id))))kb.fail(401,'Result link is invalid.');return id;}
async function job(config,token){const id=verify(token),rows=await db(config,'ft_jobs?id=eq.'+id+'&expires_at=gt.'+encodeURIComponent(new Date().toISOString()));if(!rows[0])kb.fail(404,'This result expired. Start a new shred.');return rows[0];}
async function dispatch(id){try{const {url,secret}=kb.workerSettings();const target=new URL('/.netlify/functions/free-tools-worker-background',url);const r=await fetch(target,{method:'POST',headers:{'Content-Type':'application/json','x-kb-worker-secret':secret},body:JSON.stringify({id}),signal:AbortSignal.timeout(5000)});return r.status===202;}catch{return false;}}
function view(j){return {token:sign(j.id),status:j.status,processed:j.processed,total:j.chunks.length,title:j.title,source:j.source,warnings:j.warnings,error:j.error,requirements:j.status==='Completed'?j.requirements.map((r,i)=>({number:i+1,requirement:r.requirement,mandatory:r.mandatory,category:r.category,sources:r.sources})):[],gapPreview:j.status==='Completed'?j.requirements.slice(0,5).map(r=>({requirement:r.requirement,flag:r.recommendation,status:'Needs human review; response and evidence not supplied'})):[],gapCount:j.status==='Completed'?j.requirements.length:0};}
// Admit-before-parse helpers (Dec 27, 2026 audit): the free shredder used
// to extract/chunk the uploaded document before checking the daily quota,
// so an over-quota anonymous request still burned parser CPU. Admission now
// happens first; when a later step fails and no job was created, the
// admission is released (ft_release, migration 20261227180000) so a failed
// upload or a database error does not burn the visitor's quota. Release is
// best-effort: before that migration is applied it fails quietly and the
// quota stays consumed, exactly as it did before.
async function releaseAdmission(config,ipHash,kind='shred'){
 try{await kb.rpc(config,'ft_release',{p_ip:ipHash,p_kind:kind});}catch{/* best effort, see above */}
}
// Read-only quota pre-check for paths whose authoritative admission happens
// inside a later RPC (ft_bidcheck_start admits 'shred' itself, so admitting
// here too would double-count). Reading ft_rates consumes nothing; it only
// rejects an already-exhausted budget before any document parsing. The RPC
// remains the authoritative check under concurrency.
async function assertShredQuotaAvailable(config,ipHash){
 // Best-effort pre-check only: authoritative admission is inside
 // ft_bidcheck_start, so a read failure must not mask input validation
 // or block a valid request.
 try{
 const day=new Date().toISOString().slice(0,10);
 const [mine,shared]=await Promise.all([
  db(config,'ft_rates?day=eq.'+day+'&kind=eq.shred&key=eq.'+encodeURIComponent(ipHash)+'&select=n'),
  db(config,'ft_rates?day=eq.'+day+'&kind=eq.shred&key=eq.global&select=n')]);
 if(((mine[0]&&mine[0].n)||0)>=5||((shared[0]&&shared[0].n)||0)>=25)kb.fail(429,'Free tool limit reached. Try again after the UTC daily reset or explore a trial.');
 }catch(e){if(e&&e.status===429)throw e;}
}
async function prepare(p){const id=crypto.randomUUID();let bytes,extension,name;
 if(p.file){kb.exact(p.file,['name','extension','data']);extension=p.file.extension;if(!['pdf','docx'].includes(extension)||typeof p.file.data!=='string'||p.file.data.length>2800000||!/^[A-Za-z0-9+/]*={0,2}$/.test(p.file.data)||typeof p.file.name!=='string'||p.file.name.length>200)kb.fail(413,'Upload a PDF or DOCX up to 2 MB.');bytes=Buffer.from(p.file.data,'base64');if(bytes.length>2*1024*1024)kb.fail(413,'Upload a PDF or DOCX up to 2 MB.');name=p.file.name;if(name.split('.').pop().toLowerCase()!==extension)kb.fail(400,'Document extension mismatch.');
 }else{if(typeof p.text!=='string'||p.text.trim().length<40||p.text.length>doc.MAX_TEXT)kb.fail(413,'Paste 40 to '+doc.MAX_TEXT.toLocaleString('en-US')+' characters. This tool reuses the existing parser limit.');bytes=Buffer.from(p.text);extension='txt';name=p.title||'Pasted solicitation';}
 if(!bytes.length)kb.fail(400,'The input is empty.');const document=await doc.extractDocument({bytes,extension,metadata:{id,file_name:name,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}});return {documents:[document],chunks:doc.chunkDocuments([document]),warnings:document.warnings};
}
const VALIDATION_MESSAGE = 'AI output failed source validation. Retry this chunk or review the source manually.';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Transient provider failures (rate limits, 5xx, timeouts) are worth one or two
// quick retries inside the per-chunk 3-attempt budget; source-validation failures
// keep exactly one retry, as before. Anything else fails the chunk immediately.
// providerStatus is the real HTTP status seen by the fetcher wrapper: analyzeChunk
// collapses every non-OK provider response to RequestError 502, so the status
// alone cannot tell a 429 from a validation 502 (the validation message can).
function isTransientProviderError(error, providerStatus) {
  if (error && error.message === VALIDATION_MESSAGE) return false;
  if (providerStatus === 429 || (Number.isInteger(providerStatus) && providerStatus >= 500)) return true;
  if (!error) return false;
  if (error.name === 'TimeoutError') return true;
  if (error.status === 429 || (Number.isInteger(error.status) && error.status >= 500)) return true;
  return /timeout|timed out|ECONNRESET|EAI_AGAIN|socket hang up|network/i.test(error.message || '');
}
// A job may be re-dispatched while work remains: Pending, lease-expired
// Processing, or Failed with chunks left (the ft_claim migration bounds Failed
// re-claims to the 3-claim budget; without it, re-dispatch of a Failed job is a
// harmless no-op because ft_claim ignores Failed jobs).
function resumable(j) {
  return !!j && (j.status === 'Pending' || j.status === 'Failed' ||
    (j.status === 'Processing' && Date.parse(j.lease_until) < Date.now()));
}
// Save a completed free shred to the workspace (Dec 10, 2026): free
// shredder jobs live in ft_jobs (anonymous, keyed by IP hash + signed
// token) while the workspace "Saved analysis" list reads
// rfp_compliance_analyses, so a free shred never appeared there and the
// feed's "Break into requirements" was a dead end. Saving copies the job
// into the paid tables, org-owned by the caller, with the engine_version
// marker free-shred-v1. No migration: the copy is a normal user-owned
// analysis row, so the existing list action returns it. No AI cost on
// save: the rows are copied, not re-extracted.
const FREE_SHRED_ENGINE_VERSION = 'free-shred-v1';
function workspaceCopyFingerprint(jobId) {
  return crypto.createHash('sha256').update('free-shred:' + jobId).digest('hex');
}
function buildWorkspaceCopy(job, userId) {
  if (!job || job.status !== 'Completed') kb.fail(409, 'Complete the shred first.');
  if (!Array.isArray(job.chunks) || !job.chunks.length || job.chunks.length > 32) kb.fail(400, 'This shred has no stored chunks to save.');
  const fingerprint = workspaceCopyFingerprint(job.id);
  const analysis = { id: crypto.randomUUID(), user_id: userId, fingerprint, engine_version: FREE_SHRED_ENGINE_VERSION,
    status: 'Completed', documents: job.documents || [], chunks: job.chunks, facts: [], warnings: job.warnings || [],
    cursor: job.chunks.length, attempts: 0 };
  const requirements = [], skipped = [], seen = new Set();
  for (const r of Array.isArray(job.requirements) ? job.requirements : []) {
    const requirement = typeof r.requirement === 'string' ? r.requirement.trim() : '';
    const category = ai.CATEGORIES.includes(r.category) ? r.category : null;
    const mandatory = ['Yes', 'No', 'Unclear'].includes(r.mandatory) ? r.mandatory : null;
    const sources = Array.isArray(r.sources) ? r.sources.filter(s => s && typeof s.quote === 'string' && s.quote.trim()) : [];
    const fp = requirement ? ai.fingerprint(requirement) : null;
    if (!requirement || requirement.length > 3000 || !category || !mandatory || !sources.length || seen.has(fp)) { skipped.push(requirement || '(empty)'); continue; }
    seen.add(fp);
    requirements.push({ analysis_id: analysis.id, user_id: userId, fingerprint: fp,
      original_requirement: requirement, requirement, category, mandatory,
      evaluation_weight: category === 'Evaluation' && typeof r.evaluation_weight === 'string' ? r.evaluation_weight : null,
      sources, uncertain: r.uncertain === true, duplicate_count: 0,
      recommendation: typeof r.recommendation === 'string' ? r.recommendation : 'Provide source-backed company evidence and have a reviewer assess this requirement.' });
  }
  return { analysis, requirements, skipped };
}
async function saveToWorkspace(config, job, user, write) {
  const copy = buildWorkspaceCopy(job, user.id);
  const writer = write || db;
  const where = 'rfp_compliance_analyses?user_id=eq.' + user.id + '&fingerprint=eq.' + copy.analysis.fingerprint + '&select=id';
  // Idempotent on the (user_id, fingerprint) unique key: a second save of
  // the same job returns the existing analysis instead of a duplicate.
  const existing = await writer(config, where);
  if (Array.isArray(existing) && existing[0] && existing[0].id) return { analysisId: existing[0].id, requirements: 0, skipped: copy.skipped.length };
  let rows;
  try { rows = await writer(config, 'rfp_compliance_analyses?select=id', { method: 'POST', body: copy.analysis }); }
  catch (e) {
    if (e && (e.status === 409 || /duplicate|conflict/i.test(e.message || ''))) {
      const again = await writer(config, where);
      if (Array.isArray(again) && again[0] && again[0].id) return { analysisId: again[0].id, requirements: 0, skipped: copy.skipped.length };
    }
    throw e;
  }
  const analysisId = rows && rows[0] && rows[0].id;
  if (!analysisId) kb.fail(502, 'The analysis could not be saved. Try again later.');
  if (copy.requirements.length) await writer(config, 'rfp_compliance_requirements?select=id', { method: 'POST', body: copy.requirements });
  return { analysisId, requirements: copy.requirements.length, skipped: copy.skipped.length };
}
async function processJob(config,id){let j=await kb.rpc(config,'ft_claim',{p_id:kb.uuid(id)});if(!j)return;let providerStatus=null,outputSummary='';try{
 for(let n=0;n<3&&j.processed<j.chunks.length;n++){
  let result;for(let attempt=0;attempt<3;attempt++){providerStatus=null;await kb.rpc(config,'ft_admit',{p_ip:j.ip_hash,p_kind:'ai',p_limit:16,p_global:24});try{result=await ai.analyzeChunk(j.chunks[j.processed],j.documents,async(...args)=>{const response=await fetch(...args);providerStatus=response.status;if(response.ok){try{const choice=(await response.clone().json()).choices?.[0];let parsed;try{parsed=JSON.parse(choice?.message?.content);}catch{}outputSummary=' Finish '+String(choice?.finish_reason||'unknown').replace(/[^a-z_]/g,'').slice(0,20)+', requirements '+(Array.isArray(parsed?.requirements)?parsed.requirements.length:'unreadable')+', facts '+(Array.isArray(parsed?.facts)?parsed.facts.length:'unreadable')+'.';}catch{}}return response;},
  // A shred started from a Grants.gov notice uses the NOFO-tuned prompt:
  // the job row carries the provider that supplied the notice. The
  // free-text source stays as the fallback for jobs created before the
  // provider column exists, and for pasted text with no notice loaded.
  {grant:j.provider==='grants'||(typeof j.source==='string'&&/grants\.gov/i.test(j.source))});break;}catch(error){const validation=error.message===VALIDATION_MESSAGE;const retryable=validation?attempt===0:isTransientProviderError(error,providerStatus);if(attempt===2||!retryable)throw error;await sleep(250*Math.pow(2,attempt));}}j.requirements=ai.deduplicate([...j.requirements,...result.requirements]);j.processed++;
  await db(config,'ft_jobs?id=eq.'+id,{method:'PATCH',body:{requirements:j.requirements,processed:j.processed}});
 }
 const complete=j.processed===j.chunks.length;await db(config,'ft_jobs?id=eq.'+id,{method:'PATCH',body:{status:complete?'Completed':'Pending',lease_until:null,...(complete?{error:null}:{})}});if(!complete)await dispatch(id);
 }catch(e){const reason=providerStatus&&providerStatus!==200?' AI provider HTTP '+providerStatus+'.':e.message===VALIDATION_MESSAGE?' Source validation did not pass.'+outputSummary:e.name==='TimeoutError'?' The AI request timed out.':e.status===503?' AI or database configuration is unavailable.':'';await db(config,'ft_jobs?id=eq.'+id,{method:'PATCH',body:{status:'Failed',lease_until:null,error:'Analysis could not finish.'+reason+' No compliance result is implied. Try later or use the source manually.'}});}}
async function mail(config,j,lead,report=null){if(!process.env.RESEND_API_KEY)return {customer:'Unavailable',admin:'Unavailable'};
 const states={customer:lead.customer_state,admin:lead.admin_state};
 if((states.customer==='Accepted'&&states.admin==='Accepted')||(process.env.CUSTOMER_CARE_TEST_MODE==='true'&&lead.email!=='hello@tendercrestai.com'))return states;
 if(!report){const B=require('./bid-check');let row;try{row=await B.find(config,j.id);}catch{return states;}if(row)return B.send(config,j,lead,row);}

 const {csv}=await import('../../../assets/compliance-export.mjs');const workspace={analysis:{id:j.id,status:'Completed',processed:j.processed,total_chunks:j.chunks.length,warnings:j.warnings,facts:[]},requirements:j.requirements.map((r,i)=>({...r,id:String(i+1),original_requirement:r.requirement,duplicate_count:r.duplicate_count||0}))};
 const attachment=report?{filename:report.filename,content:Buffer.from(report.document).toString('base64')}:{filename:'compliance-matrix.csv',content:Buffer.from(csv(workspace)).toString('base64')};const results={customer:lead.customer_state,admin:lead.admin_state};
 for(const kind of ['customer','admin']){if(results[kind]==='Accepted')continue;
  if(process.env.CUSTOMER_CARE_TEST_MODE==='true'&&lead.email!=='hello@tendercrestai.com')continue;
  const payload=kind==='customer'?{to:[lead.email],subject:'Your TenderCrest AI compliance matrix',text:'Your requested matrix is attached. '+j.requirements.length+' extracted requirements. Every row needs human review: no proposal response or company evidence was supplied. Check the original solicitation and all attachments. This is not a compliance certification.',attachments:[attachment]}:{to:['hello@tendercrestai.com'],subject:/grants\.gov/i.test(j.source||'')?'New free grant shredder lead':'New free RFP shredder lead',text:'Email: '+lead.email+'\nSolicitation: '+lead.title+'\nSource: '+lead.source+'\nRequested: '+lead.created_at+'\nMarketing opt-in: '+(lead.marketing_opt_in?'Yes':'No')+'\nPublic teardown interest: '+(lead.teardown_opt_in?'Yes':'No')+'\nThis request is for a matrix, not a paid subscription.'};
  if(report){payload.subject=kind==='customer'?report.customerSubject:report.adminSubject;if(kind==='customer')payload.text=report.customerText;else payload.text=payload.text.replace('This request is for a matrix, not a paid subscription.','This request is for a bid-check breakdown, not a paid subscription.')+report.adminExtra;}
  if(process.env.CUSTOMER_CARE_TEST_MODE==='true')payload.subject='[FICTIONAL PREVIEW TEST] '+payload.subject;
  try{const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':(report?report.prefix:'free-matrix')+'-'+kind+'-'+j.id},body:JSON.stringify({from:'TenderCrest AI <hello@tendercrestai.com>',reply_to:'hello@tendercrestai.com',...payload}),signal:AbortSignal.timeout(10000)});if(r.ok){const receipt=await r.json();if(receipt.id){results[kind]='Accepted';await db(config,'ft_leads?id=eq.'+j.id,{method:'PATCH',body:{[kind+'_state']:'Accepted'}});}}else console.error('Free-tools mail failed',JSON.stringify({jobId:j.id,kind,status:r.status}));}catch(error){console.error('Free-tools mail failed',JSON.stringify({jobId:j.id,kind,status:'fetch_error',error:error&&error.name?error.name:'Error'}));/* Persisted lead can retry with stable provider idempotency. */}
 }
 return results;
}
module.exports={enabled,feedsEnabled,db,mac,ip,sign,verify,job,dispatch,view,prepare,processJob,mail,resumable,isTransientProviderError,buildWorkspaceCopy,saveToWorkspace,releaseAdmission,assertShredQuotaAvailable,FREE_SHRED_ENGINE_VERSION};
