// TenderCrest AI contact intake. Secrets belong in Netlify environment variables.
const crypto = require("crypto");
const kb=require("./lib/knowledge-base");
const {isDeployPreviewHost,requestHost}=require("./lib/preview-host");
const json=(statusCode,body)=>({statusCode,headers:{"Content-Type":"application/json","Cache-Control":"no-store"},body:JSON.stringify(body)});
const clean=(v,max)=>typeof v==="string"?v.trim().slice(0,max):"";
const esc=s=>s.replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const buckets=new Map();
const LIMIT=4, WINDOW=15*60*1000;
function limited(key){
 const now=Date.now();if(buckets.size>1500){for(const [k,v] of buckets){if(v.reset<=now)buckets.delete(k)}}
 const b=buckets.get(key);if(!b||b.reset<=now){buckets.set(key,{count:1,reset:now+WINDOW});return false}
 b.count++;return b.count>LIMIT;
}
async function resend(apiKey,payload){
 const response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+apiKey,"Content-Type":"application/json"},body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new Error("Resend "+response.status);
 const accepted=await response.json();if(typeof accepted?.id!=="string"||!accepted.id.trim())throw new Error("Delivery acceptance unavailable");
}
// Daily DB-backed admission for the contact form (kind 'contact', see
// supabase/migrations/20261114190000_ft_admit_contact_kind.sql): 20 messages
// per IP per UTC day, 100 per day globally. The 15-minute in-memory throttle
// stays as burst control. Returns true when admitted, false when the daily
// cap is hit: a hit cap fails closed (429, no email sent). Any other
// failure (migration not applied yet, Supabase unreachable, service key
// unset) fails open to the in-memory limit plus Turnstile only, so a
// database outage does not lose genuine inquiries; that trade-off is
// deliberate for a contact form, but it must never be silent: the failure
// status is logged (Dec 27, 2026 audit: the 'contact' kind was missing
// from the ft_admit allowlist for weeks and this fallback hid it). A 400
// here means the allowlist regression is back; apply
// 20261227180000_contact_ft_admit.sql. The missing-service-key case stays
// silent because that only means this deployment has no database
// admission configured.
const CONTACT_DAILY_LIMIT=20, CONTACT_DAILY_GLOBAL=100;
async function dbAdmit(ipHash){
 let config;try{config=kb.configuration();}catch(e){return true;}
 try{
  await kb.rpc(config,"ft_admit",{p_ip:ipHash,p_kind:"contact",p_limit:CONTACT_DAILY_LIMIT,p_global:CONTACT_DAILY_GLOBAL});
  return true;
 }catch(e){
  if(e&&e.status===429)return false;
  console.error("Contact database admission unavailable (status "+(e&&e.status||"unknown")+"); using in-memory limit only.");
  return true;
 }
}
async function saveLead(data){
 const token=process.env.AIRTABLE_PAT;
 if(!token)return false;
 const base="appsaqdp3UZdhB2VH",table="tblI6dID4rlSUn8CF";
 const fields={"Contact Name":data.name,"Email":data.email,"Company":data.company,"Message":data.message,"Status":"New","Source":"Website Contact Form","Submitted At":new Date().toISOString(),"Follow-up Due":new Date(Date.now()+24*60*60*1000).toISOString()};
 const response=await fetch("https://api.airtable.com/v0/"+base+"/"+table,{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({records:[{fields}]}),signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new Error("Airtable "+response.status);
 return true;
}
async function verifyTurnstile(token,ip){
 const secret=process.env.TURNSTILE_SECRET_KEY;
 // Fail closed: a missing secret must never silently disable the check.
 // Deploy-preview hosts skip verification separately in the handler, so
 // this only affects production hosts, where the secret is configured.
 if(!secret)return false;
 if(typeof token!=="string"||!token||token.length>2048)return false;
 const body=new URLSearchParams({secret,response:token});
 if(ip&&ip!=="unknown")body.set("remoteip",ip);
 try{
  const response=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body,signal:AbortSignal.timeout(8000)});
  if(!response.ok)return false;
  const result=await response.json();
  return result.success===true && (!result.hostname||["www.tendercrestai.com","tendercrestai.com"].includes(result.hostname));
 }catch(e){console.error("Turnstile verification unavailable");return false}
}
exports.handler=async(event)=>{
 if(event.httpMethod!=="POST")return json(405,{error:"Method not allowed"});
 if(!process.env.RESEND_API_KEY)return json(503,{error:"Contact email service is not configured yet."});
 const origin=event.headers?.origin||event.headers?.Origin;
 // A preview form posts from its preview host, so the same exact
 // deploy-preview rule admits its origin; every other origin must match
 // the production allowlist exactly.
 let originHost="";try{if(origin)originHost=new URL(origin).hostname}catch{}
 if(origin && !["https://www.tendercrestai.com","https://tendercrestai.com"].includes(origin) && !isDeployPreviewHost(originHost))return json(403,{error:"Invalid origin"});
 let data;try{if((event.body||"").length>12000)return json(413,{error:"Message too large"});data=JSON.parse(event.body||"{}")}catch{return json(400,{error:"Invalid request"})}
 if(!data||typeof data!=="object"||Array.isArray(data)||event.isBase64Encoded)return json(400,{error:"Invalid request"});
 if(data.website||data["bot-field"])return json(200,{ok:true});
 const name=clean(data.name,120),email=clean(data.email,254),company=clean(data.company,160),message=clean(data.message,5000);
 if(/[\x00-\x1f\x7f]/.test(name+email+company))return json(400,{error:"Please enter valid contact details."});
 if(!name||!message||message.length<2||!/^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/.test(email))return json(400,{error:"Please enter a valid name, email and message."});
 // Per-IP and per-email abuse throttles. Best effort in-memory only: instances may reset or scale out.
 const ip=(event.headers?.["x-nf-client-connection-ip"]||event.headers?.["client-ip"]||event.headers?.["x-forwarded-for"]||"unknown").split(",")[0].trim();
 const hash=v=>crypto.createHash("sha256").update(v).digest("hex").slice(0,24);
 if(limited("ip:"+hash(ip))||limited("email:"+hash(email.toLowerCase())))return json(429,{error:"Too many messages. Please try again in 15 minutes."});
 // Turnstile cannot run on deploy previews (the Cloudflare site key
 // allowlist holds only production hostnames and rejects wildcards), so
 // verification is skipped only when the request host is an exact
 // deploy-preview hostname for this site. Production hosts verify as before.
 if(!isDeployPreviewHost(requestHost(event)) && !(await verifyTurnstile(data["cf-turnstile-response"],ip)))return json(403,{error:"Security verification failed. Please refresh the page and try again."});
 // Daily DB-backed cap, on top of the 15-minute in-memory throttle above.
 if(!(await dbAdmit(hash(ip))))return json(429,{error:"Too many messages. Please try again tomorrow."});
 const html='<h2>New TenderCrest AI inquiry</h2><p><b>Name:</b> '+esc(name)+'</p><p><b>Email:</b> '+esc(email)+'</p><p><b>Company:</b> '+esc(company||"Not provided")+'</p><p><b>Message:</b></p><p style="white-space:pre-wrap">'+esc(message)+'</p>';
 try{
  await resend(process.env.RESEND_API_KEY,{from:"TenderCrest AI Website <contact@tendercrestai.com>",to:["hello@tendercrestai.com"],reply_to:email,subject:"Website inquiry from "+name,html});
 }catch(e){console.error("Contact notification failed");return json(502,{error:"Unable to deliver message. Please email hello@tendercrestai.com."})}
 try{await saveLead({name,email,company,message})}catch(e){console.error("Lead storage failed")}
 // Acknowledgment is best-effort; failure must not cause duplicate customer submissions.
 try{await resend(process.env.RESEND_API_KEY,{from:"TenderCrest AI <contact@tendercrestai.com>",to:[email],reply_to:"hello@tendercrestai.com",subject:"We received your TenderCrest AI inquiry",html:"<p>Hi "+esc(name)+",</p><p>Thanks for contacting TenderCrest AI. We've received your message and will review it shortly.</p><p>Best,<br>TenderCrest AI Team</p><p><small>This is an automatic acknowledgment. If you did not contact us, you can disregard this message.</small></p>"})}catch(e){console.error("Acknowledgment failed")}
 return json(200,{ok:true});
};
