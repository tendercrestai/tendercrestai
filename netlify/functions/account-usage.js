const security=require('./lib/rfp-security'),credits=require('./lib/credits');
const reply=(statusCode,body)=>({statusCode,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},body:JSON.stringify(body)});
exports.handler=async event=>{
 if(event.httpMethod!=='GET')return {...reply(405,{error:'Method Not Allowed'}),headers:{...reply(405,{}).headers,Allow:'GET'}};
 if(Object.keys(event.queryStringParameters||{}).length)return reply(400,{error:'Unexpected request fields.'});
 try{
  const config=security.configuration(),{user}=await security.authenticate(event,config);
  const source=require('./lib/billing-source').billingSource();if(!source.pat)throw new security.RequestError(503,'Account usage is temporarily unavailable.');
  const root=source.root,headers={Authorization:'Bearer '+source.pat};
  const bound=await require('./lib/customer-care').boundCompany(config,user,root,headers);if(bound)return reply(200,await credits.summary(config,bound,root,headers));
  const email=user.email.trim().toLowerCase().replace(/\\/g,'\\\\').replace(/'/g,"\\'");
  const q=new URLSearchParams({filterByFormula:"LOWER(TRIM({Billing Email})) = '"+email+"'",maxRecords:'2'});
  const r=await fetch(root+'/'+source.company+'?'+q,{headers,signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw new security.RequestError(503,'Account usage is temporarily unavailable.');
  const data=await r.json();
  // Duplicate Companies rows: credits are keyed by row, so usage fails
  // closed with a distinct code the hub uses to suppress the trial offer
  // (a generic 503 fails open there). Workspace access tolerates
  // agreeing duplicates; see lib/entitlement.js.
  if(!Array.isArray(data.records)||data.records.length>1){const e=new security.RequestError(503,'Multiple billing accounts match this email. Please contact support so we can merge them.');e.code='billing_review';e.billingUrl='/contact.html';throw e;}
  if(!data.records.length){
   // Team member with no own plan: allowance comes from the org owner,
   // matching workspace entitlement. Only when the caller has NO own
   // Companies row; an own inactive/past-due row is never bypassed by
   // charging the owner (product decision, Dec 29 2026).
   const resolved=await require('./lib/entitlement').entitlementForUser(config,user);
   if(resolved.viaOrgOwner&&resolved.company){
    const summary=await credits.summary(config,resolved.company,root,headers);
    if(!summary.available&&summary.state==='past_due')return reply(200,{...summary,viaOrgOwner:true,message:'Your organization owner\'s payment is past due. Ask the owner to update their card in the billing portal.',billingUrl:'/contact.html'});
    return reply(200,{...summary,viaOrgOwner:true});
   }
   return reply(200,{available:false,state:'no_plan',message:'No proposal subscription is linked to your verified sign-in email. If you already subscribed using another billing email, contact support to link your account.',billingUrl:'/#pricing'});
  }
  return reply(200,await credits.summary(config,data.records[0],root,headers));
 }catch(e){return reply(e.status||503,{error:e.status?e.message:'Account usage is temporarily unavailable. Please try again.',...(e.code?{code:e.code,billingUrl:e.billingUrl||'/contact.html'}:{})});}
};
