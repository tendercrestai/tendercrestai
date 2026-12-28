const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const kb=require('../netlify/functions/lib/knowledge-base');
const {createHandler}=require('../netlify/functions/knowledge');
const worker=require('../netlify/functions/knowledge-worker-background');
const USER='11111111-1111-4111-8111-111111111111',ORG='22222222-2222-4222-8222-222222222222',DOC='33333333-3333-4333-8333-333333333333',JOB='44444444-4444-4444-8444-444444444444';
const vec=(x=1)=>[x,...Array(1535).fill(0)];const bytes=Buffer.from('Section 1 Security\nThe vendor maintains a reviewed security policy.');
const document={id:DOC,org_id:ORG,file_name:'source.txt',extension:'txt',mime_type:'text/plain',size_bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),storage_path:ORG+'/'+DOC+'/source.txt'};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
let env,originalFetch,calls,settings;
const event=(body,headers={authorization:'Bearer verified-customer'})=>({httpMethod:'POST',headers,body:JSON.stringify(body)});
const run=(body,adapters)=>createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub: these tests cover handler logic, gating is covered in entitlement-gating.test.js */,...(adapters||{})})(event(body));
beforeEach(()=>{env={...process.env};originalFetch=global.fetch;calls=[];settings={};Object.assign(process.env,{KB_ENABLED:'true',SUPABASE_URL:'https://kb-test.invalid',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',SUPABASE_SERVICE_ROLE_KEY:'server-only',KB_WORKER_SECRET:'x'.repeat(48),KB_EMBEDDING_API_KEY:'private-embedding-key',KB_EMBEDDING_MODEL:'text-embedding-3-small',DEPLOY_PRIME_URL:'https://kb-demo.netlify.app'});
 global.fetch=async(url,options={})=>{calls.push({url,options});const u=new URL(url);const body=options.body?JSON.parse(options.body):null;
 if(u.pathname==='/auth/v1/user')return settings.invalidAuth?json({},401):json({id:USER,email:'fixture@example.invalid',email_confirmed_at:'2026-01-01'});
 if(u.pathname==='/rest/v1/kb_memberships')return json(settings.foreign?[]:settings.existingOrg?[{org_id:ORG,role:'owner',kb_organizations:{id:ORG,name:'First Org'}}]:settings.memberOrg?[{org_id:ORG,role:'editor',kb_organizations:{id:ORG,name:'First Org'}}]:[{role:'editor'}]);
 if(u.pathname.startsWith('/rest/v1/rpc/')){
  const name=u.pathname.split('/').pop();if(settings.staleApproval&&name==='kb_approve_answer')return json({code:'PT409'},409);if(settings.rateDenied&&name==='kb_search_admit')return json({code:'P0001'},400);
  if(settings.deniedApproval&&name==='kb_approve_answer')return json({code:'42501'},403);
  if(name==='kb_register')return json(document);if(name==='kb_enqueue')return json({job_id:JOB,done:false});if(name==='kb_answer_repair')return json({removed:1,remaining:1});if(name==='kb_claim_job')return json(settings.noClaim?null:document);if(name==='kb_finish_job'){if(settings.finishError)return json({code:'22023',message:'Invalid extraction'},400);return json(!settings.staleFinish);}if(name==='kb_fail_job')return json(true);if(name==='kb_search')return json({chunks:[],answers:[]});return json(null);
 }
 if(u.pathname==='/rest/v1/kb_documents')return json([{id:DOC,file_name:'source.txt',storage_path:ORG+'/'+DOC+'/source.txt',warnings:[]}]);
 if(u.pathname==='/rest/v1/kb_chunks'){const total=settings.totalChunks??3;if(u.searchParams.get('select')==='id')return json(Array.from({length:total},(_,i)=>({id:'chunk-'+i})));return json(Array.from({length:Math.min(total,80)},(_,i)=>({id:'chunk-'+i,content:'excerpt '+i,page:1,section:null,segment_id:null,start_offset:0})));}
 if(u.pathname.startsWith('/storage/'))return new Response(settings.tamper?Buffer.from('tampered'):bytes,{headers:{'Content-Type':'text/plain'}});
 if(u.hostname==='kb-demo.netlify.app'){if(settings.dispatchFailure)throw Error('simulated delivery loss');return json({},202);}
 throw Error('Unexpected test network request: '+u.hostname+u.pathname);
 };
});
afterEach(()=>{global.fetch=originalFetch;process.env=env;});
const rpcCalls=()=>calls.filter(c=>c.url.includes('/rpc/'));

test('feature flag and real verified session are required before data/provider work',async()=>{process.env.KB_ENABLED='false';assert.equal((await run({action:'search',orgId:ORG,query:'policy'})).statusCode,503);assert.equal(calls.length,0);process.env.KB_ENABLED='true';settings.invalidAuth=true;assert.equal((await run({action:'search',orgId:ORG,query:'policy'})).statusCode,401);assert.equal(rpcCalls().length,0);});
test('organization denial prevents service-role and embedding calls',async()=>{settings.foreign=true;let embedded=false;const r=await run({action:'search',orgId:ORG,query:'policy'},{embed:async()=>{embedded=true;return [vec()];}});assert.equal(r.statusCode,403);assert.equal(embedded,false);assert.equal(rpcCalls().length,0);});
test('metadata registration supplies verified actor, never client owner/path',async()=>{const payload={action:'register',orgId:ORG,name:'source.txt',extension:'txt',mime:'text/plain',size:bytes.length,sha256:document.sha256};assert.equal((await run({...payload,userId:'attacker'})).statusCode,400);assert.equal(rpcCalls().length,0);assert.equal((await run(payload)).statusCode,200);const sent=JSON.parse(rpcCalls()[0].options.body);assert.equal(sent.p_user,USER);assert.equal(sent.p_org,ORG);assert.ok(!Object.hasOwn(sent,'storage_path'));for(const changed of [{name:'../x.txt'},{size:10485761},{sha256:'invalid'},{mime:'text/html'}])assert.equal((await run({...payload,...changed})).statusCode,400);});
test('search budget admission precedes paid embedding and uses verified org/actor',async()=>{settings.rateDenied=true;let embedded=false;const r=await run({action:'search',orgId:ORG,query:'policy'},{embed:async()=>{embedded=true;return [vec()];}});assert.equal(r.statusCode,429);assert.equal(embedded,false);settings.rateDenied=false;assert.equal((await run({action:'search',orgId:ORG,query:'policy'},{embed:async()=>[vec()]})).statusCode,200);const search=rpcCalls().find(c=>c.url.endsWith('kb_search'));const body=JSON.parse(search.options.body);assert.equal(body.p_org,ORG);assert.equal(body.p_user,USER);assert.equal(body.p_embedding.length,1536);assert.equal((await run({action:'search',orgId:ORG,query:'x',embedding:vec()})).statusCode,400);});
test('processing requires consent and preserves queue after ambiguous dispatch',async()=>{assert.equal((await run({action:'process',orgId:ORG,documentId:DOC,consent:false})).statusCode,400);assert.equal(rpcCalls().length,0);settings.dispatchFailure=true;const r=await run({action:'process',orgId:ORG,documentId:DOC,consent:true});assert.equal(r.statusCode,202);assert.equal(JSON.parse(r.body).dispatchPending,true);assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_enqueue')));});
test('unsupported deployments cannot send worker secrets to arbitrary hosts',async()=>{process.env.DEPLOY_PRIME_URL='https://attacker.invalid';assert.equal((await run({action:'process',orgId:ORG,documentId:DOC,consent:true})).statusCode,503);assert.equal(rpcCalls().length,0);});
test('review privileges and optimistic conflicts are enforced by authoritative RPC',async()=>{settings.deniedApproval=true;assert.equal((await run({action:'approve',orgId:ORG,id:JOB,revision:0})).statusCode,403);assert.equal((await run({action:'saveAnswer',orgId:ORG,id:null,revision:0,question:'Q',answer:'A',chunkIds:[]})).statusCode,400);assert.equal((await run({action:'saveAnswer',orgId:ORG,id:null,revision:0,question:'Q',answer:'A',chunkIds:[DOC,DOC]})).statusCode,400);});
test('dead-citation repair drops only the unavailable citations and reports the counts',async()=>{
 // E2E #9 (Dec 9, 2026): an answer with an unavailable source cannot be
 // approved, and the editor re-saves the dead citation id, so the re-cite
 // path itself was blocked. Repair is the way out.
 const r=await run({action:'answerRepair',orgId:ORG,id:JOB});
 assert.equal(r.statusCode,200,r.body);
 assert.deepEqual(JSON.parse(r.body),{removed:1,remaining:1});
 const call=rpcCalls().find(c=>c.url.endsWith('kb_answer_repair'));
 assert.equal(JSON.parse(call.options.body).p_id,JOB);
 assert.equal((await run({action:'answerRepair',orgId:ORG,id:JOB,revision:0})).statusCode,400);
});
test('malformed, oversized and base64 inputs fail before any session lookup',async()=>{for(const e of [{httpMethod:'GET',body:'{}'},{httpMethod:'POST',body:'['},{httpMethod:'POST',body:'x'.repeat(40001)},{httpMethod:'POST',body:'{}',isBase64Encoded:true}]){const r=await createHandler({requireEntitlement:async()=>({state:'active'})})(e);assert.ok([400,405,413].includes(r.statusCode));}assert.equal(calls.length,0);});
test('background worker rejects forged invocation before database or provider work',async()=>{const r=await worker.createHandler()({httpMethod:'POST',headers:{'x-kb-worker-secret':'bad'},body:JSON.stringify({jobId:JOB})});assert.equal(r.statusCode,401);assert.equal(calls.length,0);});
test('duplicate background claim makes no additional embedding request',async()=>{settings.noClaim=true;let embeds=0;const r=await worker.createHandler({embed:async()=>{embeds++;return [vec()];}})(event({jobId:JOB},{'x-kb-worker-secret':'x'.repeat(48)}));assert.equal(r.statusCode,200);assert.equal(embeds,0);assert.equal(calls.filter(c=>c.url.includes('/storage/')).length,0);});
test('worker verifies original hash before extraction or embeddings',async()=>{settings.tamper=true;let embeds=0;const r=await worker.createHandler({embed:async()=>{embeds++;return [vec()];}})(event({jobId:JOB},{'x-kb-worker-secret':'x'.repeat(48)}));assert.equal(r.statusCode,400);assert.equal(embeds,0);assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_fail_job')));});
test('worker preserves citation bytes and does not report stale save as success',async()=>{settings.staleFinish=true;const r=await worker.createHandler({embed:async inputs=>inputs.map(()=>vec())})(event({jobId:JOB},{'x-kb-worker-secret':'x'.repeat(48)}));assert.equal(r.statusCode,409);const finish=rpcCalls().find(c=>c.url.endsWith('kb_finish_job'));const body=JSON.parse(finish.options.body);assert.ok(body.p_chunks.every(c=>bytes.toString().includes(c.content)&&c.embedding.length===1536));});
test('citation chunking preserves Unicode and source boundaries; never silently truncates',()=>{const text='😀 security evidence. '.repeat(100);const chunks=kb.citationChunks({segments:[{id:DOC+':0',text,page:3,section:'Security'}]});assert.ok(chunks.length>1);for(const c of chunks){assert.ok(text.includes(c.content));assert.equal(c.page,3);assert.equal(c.section,'Security');assert.ok(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(c.content));}assert.throws(()=>kb.citationChunks({segments:[{id:'s',text:'x'.repeat(120000),page:null,section:null}]}),/80 citation chunks/);});
test('embedding adapter validates dimensions, index alignment, finite nonzero vectors',async()=>{const request=[];const vectors=await kb.embed(['a','b'],async(url,opts)=>{request.push({url,opts});return json({data:[{index:1,embedding:vec(2)},{index:0,embedding:vec(1)}]});});assert.equal(vectors[0][0],1);assert.equal(vectors[1][0],2);assert.equal(request[0].url,'https://api.openai.com/v1/embeddings');assert.equal(JSON.parse(request[0].opts.body).model,'text-embedding-3-small');for(const data of [[{index:0,embedding:vec()}],[{index:0,embedding:[1]},{index:1,embedding:vec()}],[{index:0,embedding:vec()},{index:0,embedding:vec()}]])await assert.rejects(kb.embed(['a','b'],async()=>json({data})),/Invalid embedding/);assert.throws(()=>kb.vector(Array(1536).fill(0)),/Invalid/);assert.throws(()=>kb.vector([Infinity,...Array(1535).fill(0)]),/Invalid/);});
test('public KB config never serializes private worker/provider/service keys',async()=>{const {handler}=require('../netlify/functions/knowledge-config');const r=await handler({httpMethod:'GET'});assert.equal(r.statusCode,200);assert.deepEqual(Object.keys(JSON.parse(r.body)).sort(),['enabled','key','url']);for(const secret of ['server-only','private-embedding-key','x'.repeat(48)])assert.ok(!r.body.includes(secret));});

test('KB requires explicit database configuration rather than legacy production defaults',async()=>{delete process.env.SUPABASE_URL;assert.equal((await run({action:'organizations'})).statusCode,503);assert.equal(calls.length,0);process.env.SUPABASE_URL='http://unsafe.invalid';assert.throws(()=>kb.configuration(),/invalid/);});
test('explicit server worker origin supports isolated aliases without trusting client URLs',()=>{process.env.KB_WORKER_ORIGIN='https://pr6--kb-fixture.netlify.app';assert.equal(kb.workerSettings().url,'https://pr6--kb-fixture.netlify.app/.netlify/functions/knowledge-worker-background');for(const url of ['http://kb-fixture.netlify.app','https://attacker.invalid','https://kb-fixture.netlify.app/untrusted']){process.env.KB_WORKER_ORIGIN=url;assert.throws(()=>kb.workerSettings(),/invalid/);}});

test('business revision conflicts return 409 without retrying provider or database calls',async()=>{settings.staleApproval=true;const r=await run({action:'approve',orgId:ORG,id:JOB,revision:0});assert.equal(r.statusCode,409);assert.equal(rpcCalls().length,1);});

test('embedding retries transient 429/5xx with backoff and keeps the three-attempt budget',async()=>{
 let calls=0;
 const flaky=async()=>{calls++;if(calls===1)return json({error:{message:'rate limited'}},429);return json({data:[{index:0,embedding:vec()}]});};
 const vectors=await kb.embed(['fictional evidence'],flaky,{retryDelays:[0,0]});
 assert.equal(vectors[0][0],1);assert.equal(calls,2);
 let failed=0;
 await assert.rejects(kb.embed(['fictional evidence'],async()=>{failed++;return json({error:{message:'boom'}},500);},{retryDelays:[0,0]}),e=>e.status===502);
 assert.equal(failed,3);
 let denied=0;
 await assert.rejects(kb.embed(['fictional evidence'],async()=>{denied++;return json({},401);},{retryDelays:[0,0]}),e=>e.status===503);
 assert.equal(denied,1);
 let timeouts=0;
 await assert.rejects(kb.embed(['fictional evidence'],async()=>{timeouts++;throw Error('network');},{retryDelays:[0,0]}),e=>e.status===502);
 assert.equal(timeouts,3);
});

test('provider access and quota errors are actionable without exposing upstream secrets',async()=>{for(const [upstream,status,message] of [[401,503,/access is denied/],[403,503,/access is denied/],[429,429,/quota or rate limit/],[500,502,/temporarily unavailable/]]){await assert.rejects(kb.embed(['fictional evidence'],async()=>json({error:{message:'sk-upstream-private document text'}},upstream)),e=>{assert.equal(e.status,status);assert.match(e.message,message);if([401,403].includes(upstream))assert.ok(e.message.includes('provider HTTP '+upstream));assert.ok(!e.message.includes('sk-upstream-private'));assert.ok(!e.message.includes('document text'));return true;});}});
test('citation chunking accepts a raised cap for long knowledge documents',()=>{
  const text='x'.repeat(120000);
  assert.throws(()=>kb.citationChunks({segments:[{id:'s',text,page:null,section:null}]}),/80 citation chunks/);
  const chunks=kb.citationChunks({segments:[{id:'s',text,page:null,section:null}]},{maxChunks:500});
  assert.ok(chunks.length>80&&chunks.length<=500);
  for(const c of chunks)assert.ok(text.includes(c.content));
});
test('worker extracts knowledge documents with the raised limits',async()=>{
  let seenOptions;
  const extract=async(source,options)=>{seenOptions=options;return {id:DOC,name:'source.txt',format:'txt',warnings:[],segments:[{id:DOC+':0',page:null,section:null,text:bytes.toString()}]}};
  const r=await worker.createHandler({extractDocument:extract,embed:async inputs=>inputs.map(()=>vec())})(event({jobId:JOB},{'x-kb-worker-secret':'x'.repeat(48)}));
  assert.equal(r.statusCode,200);
  assert.deepEqual(seenOptions,{maxText:worker.KB_MAX_TEXT});
  assert.equal(worker.KB_MAX_TEXT,700000);assert.equal(worker.KB_MAX_CHUNKS,500);
  assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_finish_job')));
});

test('worker failure log separates a denied embedding key from quota and outage',async()=>{
 // Nov 18, 2026: every knowledge document failed with the bare code
 // embedding_failed, and the job record and the logs could not say whether
 // the provider denied the key, the quota was exhausted, or the provider
 // was down. The worker must log the provider failure class.
 const errors=[];const originalError=console.error;console.error=(...args)=>{errors.push(args.join(' '));};
 const logged=()=>errors.map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(entry=>entry&&entry.event==='knowledge_job_failed');
 try{
  for(const [status,reason] of [[503,'provider_denied'],[429,'provider_quota'],[502,'provider_unavailable']]){
   errors.length=0;
   const failure=Object.assign(new Error('Embedding provider failure.'),{status});
   const r=await worker.createHandler({embed:async()=>{throw failure;}})(event({jobId:JOB},{'x-kb-worker-secret':'x'.repeat(48)}));
   assert.equal(r.statusCode,status);
   assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_fail_job')&&JSON.parse(c.options.body).p_error==='embedding_failed'));
   assert.deepEqual(logged(),{event:'knowledge_job_failed',jobId:JOB,error:'embedding_failed',providerStatus:status,reason});
  }
 }finally{console.error=originalError;}
});

test('embedding settings reject a provider key that cannot be sent in a header',()=>{
 // Nov 18, 2026: every knowledge document failed with embedding_failed in
 // ~1.26s and no request ever reached OpenAI. The stored provider key
 // carried a character Node's fetch refuses in a header value (a BOM, a
 // zero-width space, NUL/DEL, a stray CR/LF), invisible in any visual
 // check of the stored value. Settings must reject such a value outright
 // instead of letting the retry loop burn ~1.25s and blame the provider.
 for(const bad of ['private\u200Bembedding-key','\u200Bprivate-embedding-key','private-embedding-key\0','private-embedding-key\u007F','private\nembedding-key','private\rembedding-key','private\uFEFFembedding-key']){
  process.env.KB_EMBEDDING_API_KEY=bad;
  assert.throws(()=>kb.embeddingSettings(),/not configured/);
 }
 // Surrounding whitespace (including a pasted BOM at either edge) is
 // trimmed, so a key that is only dirty at the edges still works.
 for(const dirty of ['  private-embedding-key  ','\uFEFFprivate-embedding-key','private-embedding-key\uFEFF','\nprivate-embedding-key\n']){
  process.env.KB_EMBEDDING_API_KEY=dirty;
  assert.equal(kb.embeddingSettings().key,'private-embedding-key');
 }
 process.env.KB_EMBEDDING_API_KEY='private-embedding-key';
 assert.equal(kb.embeddingSettings().key,'private-embedding-key');
});

test('worker failure log names a pre-network embedding throw instead of blaming the provider',async()=>{
 const errors=[];const originalError=console.error;console.error=(...args)=>{errors.push(args.join(' '));};
 const logged=()=>errors.map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(entry=>entry&&entry.event==='knowledge_job_failed');
 try{
  // The fetch throws synchronously (as Node's fetch does on an unsendable
  // header value), before any provider request leaves: the log must carry
  // the throw's name and the transport reason, not a provider 502.
  const throwing=async()=>{throw Object.assign(new Error('fetch failed'),{name:'TypeError'});};
  const r=await worker.createHandler({embed:inputs=>kb.embed(inputs,throwing,{retryDelays:[0,0]})})(event({jobId:JOB},{'x-kb-worker-secret':'x'.repeat(48)}));
  assert.equal(r.statusCode,502);
  assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_fail_job')&&JSON.parse(c.options.body).p_error==='embedding_failed'));
  assert.deepEqual(logged(),{event:'knowledge_job_failed',jobId:JOB,error:'embedding_failed',transportError:'TypeError',reason:'embedding_transport'});
 }finally{console.error=originalError;}
});

test('worker records a misconfigured embedding key as a failed job with its reason',async()=>{
 process.env.KB_EMBEDDING_API_KEY='private\uFEFFembedding-key';
 const errors=[];const originalError=console.error;console.error=(...args)=>{errors.push(args.join(' '));};
 const logged=()=>errors.map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(entry=>entry&&entry.event==='knowledge_job_failed');
 try{
  const r=await worker.createHandler()(event({jobId:JOB},{'x-kb-worker-secret':'x'.repeat(48)}));
  assert.equal(r.statusCode,503);
  assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_fail_job')&&JSON.parse(c.options.body).p_error==='embedding_failed'));
  assert.deepEqual(logged(),{event:'knowledge_job_failed',jobId:JOB,error:'embedding_failed',reason:'embedding_not_configured'});
 }finally{console.error=originalError;}
});

test('verify-source returns the total excerpt count when only the first 80 are shown',async()=>{
 settings.totalChunks=120;
 const r=await run({action:'source',orgId:ORG,documentId:DOC});
 assert.equal(r.statusCode,200);
 const body=JSON.parse(r.body);
 assert.equal(body.chunks.length,80);
 assert.equal(body.totalChunks,120);
 settings.totalChunks=3;
 const small=await run({action:'source',orgId:ORG,documentId:DOC});
 assert.equal(small.statusCode,200);
 const smallBody=JSON.parse(small.body);
 assert.equal(smallBody.chunks.length,3);
 assert.equal(smallBody.totalChunks,3);
});
test('bootstrap blocks a different new name instead of silently placing work in the existing organization',async()=>{settings.existingOrg=true;const r=await run({action:'bootstrap',name:'Second Org'});assert.equal(r.statusCode,409);assert.match(JSON.parse(r.body).error,/First Org/);assert.match(JSON.parse(r.body).error,/not created/);assert.equal(rpcCalls().filter(c=>c.url.endsWith('kb_bootstrap')).length,0);const same=await run({action:'bootstrap',name:'First Org'});assert.equal(same.statusCode,200);const body=JSON.parse(same.body);assert.equal(body.existing,true);assert.equal(body.id,ORG);assert.equal(body.name,'First Org');});
test('bootstrap creates an organization when the account owns none',async()=>{settings.foreign=true;const r=await run({action:'bootstrap',name:'New Org'});assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).existing,false);assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_bootstrap')));});
test('bootstrap creates an organization when the account is only a member of another organization',async()=>{settings.memberOrg=true;const r=await run({action:'bootstrap',name:'New Org'});assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).existing,false);assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_bootstrap')));});
test('worker records a finish-step failure as save_failed, not embedding_failed',async()=>{settings.finishError=true;const errors=[];const originalError=console.error;console.error=(...args)=>{errors.push(args.join(' '));};const logged=()=>errors.map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(entry=>entry&&entry.event==='knowledge_job_failed');try{const r=await worker.createHandler({embed:async inputs=>inputs.map(()=>vec())})(event({jobId:JOB},{'x-kb-worker-secret':'x'.repeat(48)}));assert.equal(r.statusCode,400);assert.ok(rpcCalls().some(c=>c.url.endsWith('kb_fail_job')&&JSON.parse(c.options.body).p_error==='save_failed'));assert.equal(logged().error,'save_failed');}finally{console.error=originalError;}});

test('missing database function or table is named as a setup failure, not a generic outage',async()=>{
 const config={url:'https://kb-test.invalid',key:'publishable',serviceKey:'server-only'};
 const missing=async()=>json({code:'PGRST202',message:'Could not find the function public.pw_grant_saved_search_create'},404);
 await assert.rejects(kb.database(config,'rpc/pw_grant_saved_search_create',{method:'POST',body:{},service:true,fetcher:missing}),e=>{assert.equal(e.status,503);assert.match(e.message,/missing on this deployment/);assert.match(e.message,/database migration/);return true;});
 const missingTable=async()=>json({code:'PGRST205',message:'Could not find the table public.grant_saved_searches'},404);
 await assert.rejects(kb.database(config,'grant_saved_searches?select=*',{fetcher:missingTable}),e=>{assert.equal(e.status,503);assert.match(e.message,/missing on this deployment/);return true;});
 // Any other unmapped error still maps to the generic outage message.
 const generic=async()=>json({code:'XX000',message:'boom'},500);
 await assert.rejects(kb.database(config,'rpc/other',{method:'POST',body:{},service:true,fetcher:generic}),e=>{assert.equal(e.status,503);assert.equal(e.message,'Knowledge data is temporarily unavailable.');return true;});
});

test('a query naming a missing column is named as a database failure, not a generic outage',async()=>{
 // The live check's case: the send preview filtered pw_files by a
 // status column that does not exist, and the wizard showed only the
 // generic "Knowledge data is temporarily unavailable" notice.
 const config={url:'https://kb-test.invalid',key:'publishable',serviceKey:'server-only'};
 const missingColumn=async()=>json({code:'42703',message:'column pw_files.status does not exist'},400);
 await assert.rejects(kb.database(config,'pw_files?status=eq.Completed&select=id',{fetcher:missingColumn}),e=>{assert.equal(e.status,503);assert.match(e.message,/referenced column does not exist/);return true;});
});
