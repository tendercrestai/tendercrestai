const kb=require('./lib/knowledge-base'),F=require('./lib/free-tools'),B=require('./lib/bid-check'),crypto=require('node:crypto');
exports.handler=async event=>{let action='shred';try{const p=kb.parse(event,2900000);action=p.action||'shred';if(!F.enabled())kb.fail(503,'Free tools are not available on this deployment yet.');const c=kb.configuration();
 if(p.action==='event'){kb.exact(p,['action','name','consent','id']);if(p.consent!==true||!['shred_started','shred_completed','shred_email_gate','shred_matrix_download','bidcheck_completed'].includes(p.name))kb.fail(400,'Usage consent is required.');kb.uuid(p.id);await kb.rpc(c,'ft_admit',{p_ip:F.ip(event),p_kind:'event',p_limit:50,p_global:1000});await F.db(c,'ft_events',{method:'POST',body:{id:p.id,name:p.name}});return kb.reply(200,{saved:true});}
 if(p.action==='quota'){kb.exact(p,['action']);
  // Advance warning for the shared free-tool budget: the shredder and the
  // bid checker share one 'shred' bucket (5 uses per IP per UTC day, 25
  // shared across all users). Reading today's ft_rates row consumes no
  // admission; the client shows the remaining count before the user starts
  // so the 429 never arrives as a surprise. No migration: ft_rates already
  // stores (day, kind, key, n) and F.ip returns the same key ft_admit uses.
  const day=new Date().toISOString().slice(0,10);
  const [mine,shared]=await Promise.all([
   F.db(c,'ft_rates?day=eq.'+day+'&kind=eq.shred&key=eq.'+encodeURIComponent(F.ip(event))+'&select=n'),
   F.db(c,'ft_rates?day=eq.'+day+'&kind=eq.shred&key=eq.global&select=n')]);
  const used=(mine[0]&&mine[0].n)||0,sharedUsed=(shared[0]&&shared[0].n)||0,limit=5,sharedLimit=25;
  return kb.reply(200,{used,limit,remaining:Math.max(0,Math.min(limit-used,sharedLimit-sharedUsed)),resetsAt:'midnight UTC'});}
 if(p.action==='bid-start'){
  kb.exact(p,['action','text','file','title','source','processingConsent','answers']);
  if(p.processingConsent!==true)kb.fail(400,'Confirm source processing first.');
  if(typeof p.title!=='string'||!p.title.trim()||p.title.length>200||typeof p.source!=='string'||p.source.length>500)kb.fail(400,'Use a short title/source.');
  const answers=B.answers(p.answers);
  // Reject an exhausted shred budget before parsing the upload; the
  // authoritative admission still happens inside ft_bidcheck_start.
  await F.assertShredQuotaAvailable(c,F.ip(event));
  const prepared=await F.prepare(p),id=crypto.randomUUID();
  await kb.rpc(c,'ft_bidcheck_start',{p_id:id,p_ip:F.ip(event),p_title:p.title.trim(),p_source:p.source,...Object.fromEntries(Object.entries(prepared).map(([key,value])=>['p_'+key,value])),p_answers:answers});
  return kb.reply(202,{token:F.sign(id),status:'Pending',dispatched:await F.dispatch(id)});
 }
 if(p.action==='bid-status'){
  kb.exact(p,['action','token','resume']);const j=await F.job(c,p.token),row=await B.find(c,j.id);if(!row)kb.fail(404,'Bid check not found.');
  if(p.resume===true&&F.resumable(j))await F.dispatch(j.id);
  return kb.reply(200,{...F.view(j),bidcheck:await B.result(c,j,row)});
 }
 if(p.action==='bid-report'){
  kb.exact(p,['action','token','email','website','marketing']);
  if(p.website||typeof p.email!=='string'||p.email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(p.email))kb.fail(400,'Enter a valid email address.');
  const j=await F.job(c,p.token);if(j.status!=='Completed')kb.fail(409,'Complete the bid check first.');
  const row=await B.find(c,j.id),verdict=await B.result(c,j,row),document=await B.report(j,verdict);
  const lead=await kb.rpc(c,'ft_lead',{p_id:j.id,p_email:p.email.trim().toLowerCase(),p_marketing:p.marketing===true}),delivery=await B.send(c,j,lead,row);
  return kb.reply(200,{leadStored:true,delivery,document,notice:delivery.customer==='Accepted'?'Email accepted for sending; this is not delivery confirmation.':'Email is not confirmed. Your full breakdown is available here; retry this same request later.',adminNotice:delivery.admin==='Accepted'?'Owner notification accepted.':'Owner notification is pending; no notification is claimed.'});
 }
 if(p.action==='start'){
  kb.exact(p,['action','text','file','title','source','processingConsent','provider']);
  if(p.processingConsent!==true)kb.fail(400,'Confirm source processing first.');
  if(typeof p.title!=='string'||p.title.length>200||typeof p.source!=='string'||p.source.length>500)kb.fail(400,'Use a short title/source.');
  const provider=typeof p.provider==='string'&&['sam','nyc','grants','los-angeles','delaware','montgomery-county','dc','webs'].includes(p.provider)?p.provider:null;
  // Admit before parsing (Dec 27, 2026 audit): an over-quota request is
  // rejected without extracting the uploaded document. If parsing or the
  // job insert then fails, release the admission so the failure does not
  // burn the visitor's daily quota.
  const ipHash=F.ip(event);
  await kb.rpc(c,'ft_admit',{p_ip:ipHash,p_kind:'shred',p_limit:5,p_global:25});
  let id,jobRow;
  try{
   const prepared=await F.prepare(p);
   id=crypto.randomUUID();jobRow={id,ip_hash:ipHash,title:p.title||'Solicitation',source:p.source,...prepared};
   if(provider){try{await F.db(c,'ft_jobs',{method:'POST',body:{...jobRow,provider}});}catch(e){await F.db(c,'ft_jobs',{method:'POST',body:jobRow});}}
   else await F.db(c,'ft_jobs',{method:'POST',body:jobRow});
  }catch(e){await F.releaseAdmission(c,ipHash,'shred');throw e;}
  const dispatched=await F.dispatch(id);return kb.reply(202,{token:F.sign(id),status:'Pending',dispatched});
 }
 if(p.action==='status'){kb.exact(p,['action','token','resume']);const j=await F.job(c,p.token);if(p.resume===true&&F.resumable(j))await F.dispatch(j.id);return kb.reply(200,F.view(j));}
 if(p.action==='save'){kb.exact(p,['action','token']);
  // Save a completed free shred to the caller's workspace, so it appears
  // in the workspace "Saved analysis" list. Sign-in is required: the
  // copy is org-owned by the caller. No AI cost and no re-extraction.
  let user;try{({user}=await require('./lib/rfp-security').authenticate(event,c));}catch{kb.fail(401,'Sign in to save this shred to your workspace.');}
  const j=await F.job(c,p.token);
  const saved=await F.saveToWorkspace(c,j,user);
  return kb.reply(200,{saved:true,...saved});}
 if(p.action==='matrix'){
  // Ungated export (Archit, Dec 12, 2026): the full compliance matrix
  // CSV/XLSX downloads with no email. Email is optional and only stores a
  // lead + sends a copy/notification when supplied. Token, completed-job
  // and bid-check checks are unchanged; no new document storage.
  kb.exact(p,['action','token','email','website','marketing','teardown']);
  if(p.teardown!==undefined&&typeof p.teardown!=='boolean')kb.fail(400,'Choose whether to request a teardown.');
  const email=typeof p.email==='string'?p.email.trim().toLowerCase():'';
  if(p.website||(email&&(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email))))kb.fail(400,'Enter a valid email address, or leave it blank to just download.');
  const j=await F.job(c,p.token);if(j.status!=='Completed')kb.fail(409,'Complete the shred first.');
  if(await B.find(c,j.id))kb.fail(400,'Use the bid-check breakdown form for this result.');
  const {csv,xlsx}=await import('../../assets/compliance-export.mjs');
  const workspace={analysis:{id:j.id,status:'Completed',processed:j.processed||0,total_chunks:j.total||j.processed||0,warnings:j.warnings||[],facts:[]},requirements:j.requirements.map((r,i)=>({...r,id:String(i+1),original_requirement:r.requirement,duplicate_count:r.duplicate_count||0}))};
  const matrix=csv(workspace),matrixXlsx=Buffer.from(xlsx(workspace)).toString('base64');
  if(!email)return kb.reply(200,{leadStored:false,delivery:null,matrix,matrixXlsx,notice:'Your full compliance matrix is ready to download. No email was stored.',adminNotice:''});
  const lead=await kb.rpc(c,'ft_lead',{p_id:j.id,p_email:email,p_marketing:p.marketing===true,p_teardown:p.teardown===true});
  const delivery=await F.mail(c,j,lead);
  return kb.reply(200,{leadStored:true,delivery,matrix,matrixXlsx,notice:delivery.customer==='Accepted'?'Email accepted for sending; this is not delivery confirmation. Your matrix is also ready to download here.':'Email is not confirmed. Your full matrix is available to download here.',adminNotice:delivery.admin==='Accepted'?'Owner notification accepted.':'Owner notification is pending; no notification is claimed.'});
 }
 kb.fail(400,'Unknown tool action.');}catch(e){return kb.reply(e.status||503,{error:e.status===429?(String(action).startsWith('bid')?'Free bid-check daily capacity reached. You can check up to five bids per IP per UTC day, subject to shared pilot limits. Try after the daily reset or explore a trial.':'Free tool daily capacity reached. You can shred up to five times per IP per UTC day, subject to shared pilot limits. Try after the daily reset or explore a trial.'):e.status?e.message:'The free tool is temporarily unavailable. No result is implied.'});}};
