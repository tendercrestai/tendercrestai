// Guided send wizard (Feature 4, Dec 9, 2026): send a proposal to named
// recipients by email, either as a share link or with the latest completed
// draft-package PDF attached. Every send is recorded twice: once in
// proposal_sends (recipient, delivery, subject, signature request and
// order, email state) and once in the tracking hub as a 'sent' share
// event, so a sent proposal shows in the hub with its recipient list and
// timestamp. The sender is the workspace user: authenticate() rejects
// an unverified email (401), so Send is never silently allowed from an
// unverified sender, and the wizard disables Send with the reason on
// the button. Attachment delivery needs a completed export of the
// current revision and evidence epoch; if none exists the send fails
// with "export a draft package first" instead of attaching a stale
// file. This is an explicit user action, so it sends whenever the
// Resend key is set; it does not wait on PROPOSAL_EMAIL_LIVE, which
// gates only the background reminder sweep. Resend is the existing
// provider (from TenderCrest AI <hello@tendercrestai.com>).
const S=require('./lib/proposal-service'),kb=S.kb,share=require('./lib/proposal-share'),core=require('./lib/proposal-core'),{unzipSync}=require('fflate'),{createHash}=require('node:crypto');
const MAX_RECIPIENTS=20,MAX_SUBJECT=200,MAX_MESSAGE=10000;
const EMAIL=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function fail(code,msg){const e=new Error(msg);e.statusCode=code;throw e;}
function normalizeRecipients(list){
 if(!Array.isArray(list)||!list.length||list.length>MAX_RECIPIENTS)fail(400,'Recipients is a list of 1 to '+MAX_RECIPIENTS+' people.');
 const seen=new Set();
 return list.map((r,i)=>{
  if(!r||typeof r!=='object')fail(400,'Recipient '+(i+1)+' is missing.');
  const name=typeof r.name==='string'?r.name.trim():'';
  const email=typeof r.email==='string'?r.email.trim().toLowerCase():'';
  if(name.length<1||name.length>200)fail(400,'Recipient '+(i+1)+' name is 1 to 200 characters.');
  if(!EMAIL.test(email)||email.length>254)fail(400,'Recipient '+(i+1)+' email is not valid.');
  if(seen.has(email))fail(400,'Recipient '+(i+1)+' email is listed twice.');
  seen.add(email);
  const order=Number.isFinite(+r.signOrder)?Math.max(0,Math.floor(+r.signOrder)):0;
  return {name,email,signRequired:r.signRequired===true,signOrder:order};
 });
}
async function exportPdf(config,user,p){
 // Latest completed export of the current revision and evidence epoch.
 // Availability is checked through pw_jobs, not pw_files: pw_files has
 // no status column, so filtering it by status=eq.Completed made the
 // database reject the call and the wizard stall with a generic error.
 // The export file id is the export job id: the worker stores the
 // package under the job id, and signedFile verifies the job is complete.
 const jobs=await S.db(config,'pw_jobs?project_id=eq.'+p.id+'&kind=eq.export&revision=eq.'+p.revision+'&evidence_epoch=eq.'+p.evidence_epoch+'&status=eq.Completed&select=id&order=created_at.desc&limit=1');
 if(!jobs.length)fail(400,'Export a draft package of the current revision first (Exports tab), then send with an attachment.');
 let signed;try{signed=await S.signedFile(config,user,p,jobs[0].id);}catch(e){fail(400,e&&e.message?e.message:'That export is not available for sending.');}
 const res=await fetch(signed.url,{signal:AbortSignal.timeout(30000)});
 if(!res.ok)fail(502,'The export file could not be downloaded.');
 let entries;try{entries=unzipSync(new Uint8Array(await res.arrayBuffer()));}catch{fail(502,'The export file is not a readable package.');}
 const pdf=entries['proposal.pdf'];
 if(!pdf)fail(400,'The export package has no PDF to attach. Export a draft package again, then send.');
 return Buffer.from(pdf).toString('base64');
}
// Deterministic idempotency: a retry of the same send (same project,
// recipient, subject, body and delivery) reuses the same Resend key, so
// the provider deduplicates instead of emailing twice. A genuinely new
// message changes the hash and sends normally.
function sendKey(projectId,to,subject,text,delivery){return 'pw-send-'+createHash('sha256').update([projectId,to,subject,text,delivery].join('\n')).digest('hex');}
async function sendEmail(send,to,subject,text,attachment,idempotencyKey){
 const payload={from:'TenderCrest AI <hello@tendercrestai.com>',to:[to],subject,text};
 if(attachment)payload.attachments=[{filename:'proposal.pdf',content:attachment,content_type:'application/pdf'}];
 const r=await send('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':idempotencyKey},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
 if(!r.ok)return null;
 const result=await r.json().catch(()=>null);
 return result&&typeof result.id==='string'?result.id:null;
}
// Send abuse limits (Dec 27, 2026 audit #3): per-instance buckets in
// the lib/rate-limit.js pattern, keyed by user and organization and
// weighted by recipient count, so 20-recipient calls cannot loop
// unbounded from the hello@ domain. Defense in depth, not a hard
// global limit: a cold start wipes buckets; a DB-backed limiter is
// the follow-up if abuse becomes real.
const SEND_LIMITS={userLimit:200,orgLimit:400,windowMs:3600000};
const sendBuckets=new Map();
function admitSend(userId,orgId,count,limits=SEND_LIMITS,now=Date.now()){
 const entries=[['user:'+userId,limits.userLimit],['org:'+orgId,limits.orgLimit]].map(([key,limit])=>{
  let bucket=sendBuckets.get(key);
  if(!bucket||now-bucket.start>=limits.windowMs)bucket={start:now,count:0};
  return [key,limit,bucket];
 });
 if(entries.some(([,limit,bucket])=>bucket.count+count>limit))fail(429,'Send limit reached for this hour. Wait before sending more proposal email.');
 for(const [key,,bucket] of entries){bucket.count+=count;sendBuckets.set(key,bucket);}
 if(sendBuckets.size>10000)for(const [k,b] of sendBuckets)if(now-b.start>=limits.windowMs)sendBuckets.delete(k);
}
function resetSendRateLimit(){sendBuckets.clear();}
// Final sign-off state, mirroring the final-export check in
// proposals.js: approval counts only for the exact current content.
function finalApproved(proj){return Boolean(proj.state&&proj.state.finalApproval&&proj.state.finalApproval.contentHash===core.contentHash(proj.state));}
function createHandler(adapters={}){const send=adapters.send||fetch;return async event=>{
 try{
  const config=kb.configuration(),p=kb.parse(event);
  const {user}=await kb.authenticate(event,config);
  if(p.action!=='preview'&&p.action!=='send')return kb.reply(400,'Unknown send action.');
  S.enabled();
  // Entitlement gate (audit #1): preview reads existing work, send is
  // write, so past_due/none accounts cannot email proposals.
  await (adapters.requireEntitlement||require('./lib/entitlement').requireEntitlement)(config,user,p.action==='send'?'write':'read');
  kb.exact(p,['action','projectId',...(p.action==='send'?['recipients','subject','message','delivery','expiresAt']:[])]);
  const proj=await S.project(config,{id:user.id},p.projectId,['manager','author']);
  if(p.action==='preview'){
   const totals=core.pricingTotals(core.pricingState(proj.state),null);
   const jobs=await S.db(config,'pw_jobs?project_id=eq.'+p.projectId+'&kind=eq.export&revision=eq.'+proj.revision+'&evidence_epoch=eq.'+proj.evidence_epoch+'&status=eq.Completed&select=id&limit=1');
   const sampleBlockers=core.sampleBlockers(proj.state);
   return kb.reply(200,{pricingTotals:totals,exportAvailable:jobs.length>0,verified:true,sampleBlocked:sampleBlockers.length>0,sampleBlockers,finalApproved:finalApproved(proj)});
  }
  // Preview sends nothing, so it never needs the email provider key:
  // gating it on RESEND_API_KEY made Step 3 to Step 4 fail with a 503
  // whenever the key was unset, even though the preview is only pricing
  // totals and export availability. Only the send branch needs the key.
  // Sample hard block (seed-the-library, Slice 3): fictional demo
  // evidence can draft but can never be emailed to a buyer as a real
  // proposal. Checked before the provider key so the refusal names
  // the sample content instead of hiding behind configuration. The
  // wizard shows the same block client-side; this is the server
  // enforcement, and no acknowledgement overrides it.
  const sampleMessage=core.sampleBlockerMessage(proj.state);
  if(sampleMessage)fail(409,sampleMessage);
  if(!process.env.RESEND_API_KEY)return kb.reply(503,{error:'Email sending is not configured.'});
  const recipients=normalizeRecipients(p.recipients);
  const subject=typeof p.subject==='string'?p.subject.trim():'';
  const message=typeof p.message==='string'?p.message.trim():'';
  if(subject.length<1||subject.length>MAX_SUBJECT)fail(400,'Subject is 1 to 200 characters.');
  if(message.length<1||message.length>MAX_MESSAGE)fail(400,'Message is 1 to 10000 characters.');
  if(p.delivery!=='link'&&p.delivery!=='attachment')fail(400,'Delivery is a share link or a PDF attachment.');
  const origin=process.env.PROPOSAL_PUBLIC_ORIGIN;
  if(p.delivery==='link'&&(!origin||!/^https:\/\/(?:www\.tendercrestai\.com|[a-z0-9-]+\.netlify\.app)$/.test(origin)))fail(503,'The public site address is not configured, so a share link cannot be sent.');
  // Expiry follows the share-create rules: a future date within one
  // year, or blank for the 30-day default (audit #11).
  const expiresAt=share.resolveExpiresAt(p.expiresAt);
  // Final-approval gate (audit #3): only a signed-off proposal may be
  // emailed to buyers; drafts stay in the workspace/share preview.
  if(!finalApproved(proj))fail(409,'Obtain final sign-off for the current proposal content before sending it to recipients.');
  admitSend(user.id,proj.org_id,recipients.length,adapters.rateLimit||SEND_LIMITS);
  let attachment=null;
  if(p.delivery==='attachment')attachment=await exportPdf(config,user,proj);
  const sent=[],failed=[];
  for(const r of recipients){
   try{
    const row=await S.rpc(config,'proposal_share_create',{p_org:proj.org_id,p_user:user.id,p_project:p.projectId,p_recipient_name:r.name,p_recipient_email:r.email,p_expires_at:expiresAt});
    const shareId=row.id,token=share.sign(shareId);
    const sendRow=await S.db(config,'proposal_sends',{method:'POST',body:{project_id:p.projectId,org_id:proj.org_id,share_id:shareId,recipient_name:r.name,recipient_email:r.email,delivery:p.delivery,subject,sign_required:r.signRequired,sign_order:r.signOrder,email_state:'Pending',created_by:user.id}});
    const id=Array.isArray(sendRow)?sendRow[0]&&sendRow[0].id:sendRow&&sendRow.id;
    const text=message+(p.delivery==='link'?'\n\nView the proposal: '+origin+'/share.html?t='+token:'\n\nThe proposal is attached as a PDF.');
    const deliveryId=await sendEmail(send,r.email,subject,text,attachment,sendKey(p.projectId,r.email,subject,message,p.delivery));
    if(id)await S.db(config,'proposal_sends?id=eq.'+id,{method:'PATCH',body:{email_state:deliveryId?'Sent':'Failed',delivery_id:deliveryId}});
    if(!deliveryId){failed.push({recipientEmail:r.email,error:'The email provider did not accept the message.'});continue;}
    // Record 'sent' only after the provider accepted the email: recording
    // it before the send claimed delivery for messages that never left.
    try{await S.rpc(config,'proposal_share_event',{p_id:shareId,p_type:'sent',p_detail:{subject,delivery:p.delivery}});}catch{/* Email already accepted; recording failure must not report a duplicate-inviting failure. */}
    sent.push({recipientEmail:r.email,shareId,link:p.delivery==='link'?origin+'/share.html?t='+token:undefined,signRequired:r.signRequired});
   }catch(e){failed.push({recipientEmail:r.email,error:e&&e.message?e.message:'Send failed.'});}
  }
  return kb.reply(200,{sent,failed});
 }catch(e){const s=e.status||e.statusCode||500;return kb.reply(s,{error:s<500?(e.message||'Send failed.'):'Send failed. Please retry.',...(['subscription_required','subscription_past_due','billing_review'].includes(e.code)?{code:e.code,billingUrl:e.billingUrl||'/pricing'}:{})});}
};}
exports.handler=createHandler();
exports.createHandler=createHandler;
exports.normalizeRecipients=normalizeRecipients;
exports.sendKey=sendKey;
exports.admitSend=admitSend;
exports.resetSendRateLimit=resetSendRateLimit;
exports.SEND_LIMITS=SEND_LIMITS;
exports.finalApproved=finalApproved;
