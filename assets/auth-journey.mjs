import {clearStoredSessions,hasStoredSession} from './site-session.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DESTINATIONS={checkout:'/auth.html#checkout',workspace:'/workspace.html',knowledge:'/knowledge.html',compliance:'/compliance.html','rfp-upload':'/rfp-upload.html','email-draft':'/#portal'};
// Selected-plan preservation (Dec 27, 2026 audit): the plan clicked on
// pricing used to survive only in the query string of one redirect chain.
// It is now also kept in sessionStorage for this tab, and every read is
// validated against the nine checkout plan ids, so a stored or crafted
// value can never preselect anything else.
export const PLAN_IDS=['pro','growth','enterprise','grant-starter','grant-plus','grant-pro','grant-starter-annual','grant-plus-annual','grant-pro-annual'];
export const SELECTED_PLAN_KEY='tc-selected-plan';
export function validPlanId(id){return PLAN_IDS.includes(id)?id:null;}
function storedPlanId(storage){
 try{const area=storage||globalThis.sessionStorage;return validPlanId(area&&area.getItem(SELECTED_PLAN_KEY));}catch{return null;}
}
export function rememberSelectedPlan(search='',storage){
 const id=validPlanId(new URLSearchParams(search).get('plan'));
 if(id){try{(storage||globalThis.sessionStorage)?.setItem(SELECTED_PLAN_KEY,id);}catch{}}
 return id||storedPlanId(storage);
}
export function selectedPlanId(search='',storage){
 return validPlanId(new URLSearchParams(search).get('plan'))||storedPlanId(storage);
}
export function authDestination(search='',storage){
 const p=new URLSearchParams(search),next=p.get('next');if(!Object.hasOwn(DESTINATIONS,next))return null;
 if(next==='checkout'){const plan=selectedPlanId(search,storage);return '/auth.html'+(plan?'?plan='+plan:'')+'#checkout';}const project=p.get('project'),analysis=p.get('compliance');if(next==='email-draft'&&UUID.test(analysis||''))return '/?compliance='+analysis+'#portal';return DESTINATIONS[next]+(next==='workspace'&&UUID.test(project||'')?'#'+project:'');
}
export function authReturnQuery(search='',storage){
 const p=new URLSearchParams(search),next=p.get('next');
 if(!authDestination(search,storage)){
  // A signup link that carried only a plan (no next) still returns to
  // checkout after email confirmation, instead of dropping the plan.
  const plan=selectedPlanId(search,storage);
  return plan?'?next=checkout&plan='+plan:'';
 }
 const q=new URLSearchParams({next});if(next==='checkout'){const plan=selectedPlanId(search,storage);if(plan)q.set('plan',plan);}if(next==='workspace'&&UUID.test(p.get('project')||''))q.set('project',p.get('project'));if(next==='email-draft'&&UUID.test(p.get('compliance')||''))q.set('compliance',p.get('compliance'));return '?'+q;
}
// E2E audit Dec 9, finding #11: the checkout-link rewriter sends new
// visitors to /auth.html?mode=signup, but auth.html honored only
// mode=reset, so a visitor who clicked "Start trial" landed on the
// "Welcome back" login form with no plan, no trial terms and no
// next-steps copy. The first view is a pure function of the query and
// the live session so it can be regression-tested without a browser:
// mode=reset wins (a password reset must not be masked by a trial),
// then a live session goes to the account view, then mode=signup goes
// to the create-account view, otherwise login.
export function initialAuthView(search='',hasSession=false){
 const mode=new URLSearchParams(search).get('mode');
 if(mode==='reset')return 'reset';
 if(hasSession)return 'account';
 if(mode==='signup')return 'signup';
 return 'login';
}
const SIGNUP_PLANS={
 pro:{name:'Pro',price:'$299/month',allowance:'5 proposals'},
 growth:{name:'Growth',price:'$699/month',allowance:'20 proposals'},
 enterprise:{name:'Enterprise',price:'$1,299/month',allowance:'60 proposals'},
 'grant-starter':{name:'Grant Starter',price:'$19/month',allowance:'1 grant'},
 'grant-plus':{name:'Grant Plus',price:'$49/month',allowance:'5 grants'},
 'grant-pro':{name:'Grant Pro',price:'$99/month',allowance:'15 grants'},
 'grant-starter-annual':{name:'Grant Starter annual',price:'$192/year',allowance:'1 grant'},
 'grant-plus-annual':{name:'Grant Plus annual',price:'$492/year',allowance:'5 grants'},
 'grant-pro-annual':{name:'Grant Pro annual',price:'$984/year',allowance:'15 grants'},
};
export function signupPlan(search='',storage){
 const id=selectedPlanId(search,storage);
 if(!Object.hasOwn(SIGNUP_PLANS,id))return null;
 return {id,...SIGNUP_PLANS[id]};
}
export async function loadAuthConfig(fetcher=fetch){
 try{const r=await fetcher('/.netlify/functions/auth-config',{cache:'no-store',signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error();const c=await r.json();if(!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(c.url)||!/^sb_publishable_[A-Za-z0-9_.-]+$/.test(c.key||''))throw Error();const result={url:c.url,key:c.key};for(const key of ['customerCare','authenticatedCheckout','personalDeletion'])if(typeof c[key]==='boolean')result[key]=c[key];return result;}
 catch{throw Error('Account connection is temporarily unavailable. Reload this page to retry.');}
}
export function showAuthUnavailable(error){
 const box=document.getElementById('message')||document.getElementById('status-alert');
 if(box){box.textContent=error.message;box.setAttribute('role','alert');box.style.display='block';const b=document.createElement('button');b.type='button';b.textContent='Retry account connection';b.onclick=()=>location.reload();box.append(document.createElement('br'),b);}
 document.querySelectorAll('#loginForm button,#signupForm button,#forgotForm button,#resetForm button').forEach(b=>b.disabled=true);
}
// E2E audit Dec 9, proposals B1 + grants #6: the workspace treated ANY
// auth event that did not carry the signed-in user as "Account changed",
// including SIGNED_OUT — the event the Supabase client fires when a
// session ends for any reason (token refresh rejected after the refresh
// token was rotated by another tab, the session revoked server-side, a
// sign-out in another tab). No account changed in those cases; the
// session ended. And a SIGNED_OUT broadcast from one tab can reach
// another tab whose session is still alive in storage (the losing side
// of a refresh rotation removes its own session and broadcasts, while
// the winning tab keeps a valid rotated session), so the event alone
// must never gate the workspace: verify against the live session
// first. Only a live session for a different user is an account
// change. getSession is injected so tests can drive every outcome.
export async function resolveAuthChange(event, session, currentUser, getSession){
 if(!currentUser) return {kind:'ignore'};
 const incoming=session&&session.user?session.user:null;
 if(incoming&&incoming.id===currentUser.id) return {kind:'ignore'};
 let live=null;
 try{const result=await getSession();live=result&&result.data&&result.data.session?result.data.session.user:null;}catch{live=null;}
 if(live&&live.id===currentUser.id) return {kind:'ignore'};
 if(live) return {kind:'account-changed',user:live};
 if(incoming) return {kind:'account-changed',user:incoming};
 return {kind:'session-ended'};
}
// E2E audit Dec 9, logged-out #2: "Log out" did not stick — the session
// restored itself after further browsing, observed 3 times. Root cause:
// sign-out is two steps (revoke the refresh token on the server, then
// clear the stored token) with a race between them. Any other open tab
// whose Supabase client is mid-refresh when the logout lands — and the
// app's own pages call getSession() before every API call, so near
// token expiry refreshes are near-constant — can land a fresh rotated
// token pair in localStorage after the logout cleared it, and the
// client's commit guard misses the interleaving where storage was
// cleared between the refresh's session read and its snapshot read. If
// that refresh reaches the server before the logout's revocation, the
// new refresh token is valid and the session is back. A single signOut
// call trusts the race; this helper does not: it signs out (global
// scope, so the server revokes the session), sweeps every stored
// Supabase session from local and session storage, waits briefly, then
// verifies the session is actually gone — and if a token came back,
// signs out again to revoke that one too. Returns {revoked} when the
// session is gone, {restored:true} when it kept coming back.
export async function signOutCompletely(auth, storages, attempts, wait){
 const areas=Array.isArray(storages)?storages:[globalThis.localStorage,globalThis.sessionStorage];
 const tries=Number.isInteger(attempts)&&attempts>0?attempts:3;
 const pause=typeof wait==='function'?wait:(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
 let lastError=null;
 for(let attempt=0;attempt<tries;attempt++){
  try{
   const result=await auth.signOut({scope:'global'});
   if(result&&result.error)lastError=result.error;
  }catch(error){lastError=error;}
  for(const area of areas){
   try{clearStoredSessions(area);}catch{}
  }
  await pause(attempt===0?250:500);
  let stored=false;
  for(const area of areas){
   try{if(hasStoredSession(area)){stored=true;break;}}catch{}
  }
  let live=null;
  try{const result=await auth.getSession();live=result&&result.data&&result.data.session?result.data.session:null;}catch{live=null;}
  if(!stored&&!live)return {revoked:!lastError,error:lastError};
 }
 return {revoked:false,error:lastError,restored:true};
}
