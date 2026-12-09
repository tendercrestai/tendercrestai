// Automated proposal follow-ups (Feature 6, Dec 9, 2026): the hourly
// maintenance run (workspace-reminders-scheduled.js, 0 * * * * — no new
// schedule) calls run() once an hour. It sends at most one follow-up
// per proposal per day and at most 3 per proposal unless the user
// re-enables it. Only proposals sent or shared through TenderCrest
// get follow-ups: file-only exports create no share, so they never
// get one. A follow-up goes out only while the recipient has not
// opened the proposal and has not signed it; the due RPC enforces
// that, the 3-send cap, the org toggle, and the active-share check in
// SQL, and this runner re-checks the open/sign state immediately
// before sending so a recipient who opened or signed since the query
// never gets a stale nudge. Sending follows the same email gating as
// the background reminder sweep: PROPOSAL_EMAIL_LIVE must be true, or
// the recipient must be in PROPOSAL_EMAIL_TEST_RECIPIENTS. The email
// is the editable per-share subject and body, plus the share link, and
// a reply-to-stop line; the org toggle (proposal_followups_enabled,
// default on) and the per-share frequency/enable switch are the
// unsubscribe controls, mirroring grant reminders.
const S=require('./proposal-service'),share=require('./proposal-share');
const MAX_SENDS=3;
function nextRunAt(frequency,now){return new Date(now.getTime()+(frequency==='daily'?86400000:7*86400000)).toISOString();}
async function run(config,{send=fetch,now=new Date()}={}){
 let due;
 try{due=await S.rpc(config,'proposal_followups_due',{});}catch(e){if(/not found|does not exist/i.test(e.message||''))return {sent:0,skipped:'not-setup'};throw e;}
 const live=process.env.PROPOSAL_EMAIL_LIVE==='true';
 const allowed=(process.env.PROPOSAL_EMAIL_TEST_RECIPIENTS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
 const origin=process.env.PROPOSAL_PUBLIC_ORIGIN;
 let sent=0;
 for(const f of due||[]){
  if(!live&&!allowed.includes(String(f.recipient_email||'').toLowerCase()))continue;
  if(!process.env.RESEND_API_KEY||!origin||!/^https:\/\/(?:www\.tendercrestai\.com|[a-z0-9-]+\.netlify\.app)$/.test(origin))continue;
  // Re-check open/sign immediately before sending: the recipient may
  // have opened or signed since the due query ran.
  const shares=await S.db(config,'proposal_shares?id=eq.'+f.share_id+'&select=first_viewed_at,revoked_at,expires_at');
  const sh=shares&&shares[0];
  if(!sh||sh.first_viewed_at||sh.revoked_at||(sh.expires_at&&Date.parse(sh.expires_at)<=Date.now()))continue;
  const signs=await S.db(config,'proposal_share_events?share_id=eq.'+f.share_id+'&event_type=eq.sign&select=id&limit=1');
  if(signs&&signs.length)continue;
  const text=String(f.body||'')+'\n\nView the proposal: '+origin+'/share.html?t='+share.sign(f.share_id)+'\n\nTo stop receiving follow-ups about this proposal, reply to this email and ask us to stop.';
  let receipt=null;
  try{
   const r=await send('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'pw-followup-'+f.id+'-'+f.sent_count},body:JSON.stringify({from:'TenderCrest AI <hello@tendercrestai.com>',to:[f.recipient_email],subject:f.subject,text}),signal:AbortSignal.timeout(15000)});
   if(r.ok){const result=await r.json().catch(()=>null);receipt=result&&typeof result.id==='string'?result.id:null;}
  }catch{receipt=null;}
  if(!receipt)continue;
  const count=f.sent_count+1;
  await S.db(config,'proposal_followups?id=eq.'+f.id,{method:'PATCH',body:{sent_count:count,last_sent_at:now.toISOString(),next_run_at:nextRunAt(f.frequency,now),enabled:count<MAX_SENDS,updated_at:now.toISOString()}});
  sent++;
 }
 return {sent};
}
module.exports={run,nextRunAt,MAX_SENDS};
