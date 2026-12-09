// Public shared-proposal view (Feature 1, Dec 9, 2026). No sign-in, no
// workspace code, no analytics tag, no tracking pixel: the only
// requests this page makes are the view fetch (which records one open
// for this recipient) and dwell reports (Feature 10). The token comes
// from the URL hash (?t=<token> or #t=<token>); it is never written to
// localStorage or sent anywhere except the proposal-share function.
const params=new URLSearchParams(location.search);
const token=params.get('t')||(location.hash.startsWith('#t=')?location.hash.slice(3):'');
const status=document.getElementById('status'),sectionsEl=document.getElementById('sections');
function showError(text){status.innerHTML='';const d=document.createElement('div');d.className='error';d.textContent=text;status.append(d);}
function money(n){return '$'+Number(n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}
async function post(body){const r=await fetch('/.netlify/functions/proposal-share',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const v=await r.json().catch(()=>({}));if(!r.ok)throw Error(v.error||('Request failed ('+r.status+').'));return v;}
let dwellTimers=new Map(),dwellPending=new Map(),observer=null;
function flushDwell(beacon){for(const [sectionId,seconds] of dwellPending){if(seconds<=0)continue;dwellPending.set(sectionId,0);const body=JSON.stringify({action:'event',token,type:'dwell',sectionId,seconds:Math.min(3600,Math.round(seconds))});if(beacon&&navigator.sendBeacon)navigator.sendBeacon('/.netlify/functions/proposal-share',new Blob([body],{type:'application/json'}));else post({action:'event',token,type:'dwell',sectionId,seconds:Math.min(3600,Math.round(seconds))}).catch(()=>{});}}
function watchDwell(){if(!('IntersectionObserver' in window))return;observer=new IntersectionObserver(entries=>{for(const e of entries){const id=e.target.dataset.sectionId;if(e.isIntersecting){dwellTimers.set(id,Date.now());}else if(dwellTimers.has(id)){const spent=(Date.now()-dwellTimers.get(id))/1000;dwellTimers.delete(id);dwellPending.set(id,(dwellPending.get(id)||0)+spent);}}},{threshold:0.5});for(const el of sectionsEl.querySelectorAll('[data-section-id]'))observer.observe(el);setInterval(()=>flushDwell(false),30000);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'){for(const [id,start] of dwellTimers){dwellPending.set(id,(dwellPending.get(id)||0)+(Date.now()-start)/1000);dwellTimers.clear();}flushDwell(true);}});window.addEventListener('pagehide',()=>{for(const [id,start] of dwellTimers){dwellPending.set(id,(dwellPending.get(id)||0)+(Date.now()-start)/1000);dwellTimers.clear();}flushDwell(true);});}
async function init(){if(!token){showError('This share link is missing its token. Ask the sender for a fresh link.');return;}
 let view;try{view=(await post({action:'view',token})).view;}catch(e){showError(e.message||'This proposal could not be loaded.');return;}
 document.getElementById('title').textContent=view.title;
 document.getElementById('company').textContent='Prepared by '+view.company+(view.revision?' · Revision '+view.revision:'');
 document.getElementById('recipient').textContent='Shared with '+view.recipientName;
 document.getElementById('expiry').textContent=view.expiresAt?'This link expires '+new Date(view.expiresAt).toLocaleString():'This link has no expiry date.';
 if(!view.sections.length){status.innerHTML='';const d=document.createElement('div');d.className='notice';d.textContent='This proposal has no drafted sections yet. The sender will share a fuller version when it is ready.';status.append(d);return;}
 status.innerHTML='';const note=document.createElement('div');note.className='notice';note.textContent=view.sectionsShared+' of '+view.sectionsTotal+' sections are shared in this read-only view.';status.append(note);
 for(const sec of view.sections){const el=document.createElement('section');el.dataset.sectionId=sec.id;const h=document.createElement('h2');h.textContent=sec.title;el.append(h);for(const para of sec.text.split(/\n\s*\n/)){const p=document.createElement('p');p.textContent=para;el.append(p);}sectionsEl.append(el);}
 watchDwell();}
init();
