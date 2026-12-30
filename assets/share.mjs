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
async function post(body){const r=await fetch('/.netlify/functions/proposal-share',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const v=await r.json().catch(()=>({}));if(!r.ok){const e=Error(v.error||('Request failed ('+r.status+').'));e.status=r.status;throw e;}return v;}
let dwellTimers=new Map(),dwellPending=new Map(),observer=null;
function flushDwell(beacon){for(const [sectionId,seconds] of dwellPending){if(seconds<=0)continue;dwellPending.set(sectionId,0);const body=JSON.stringify({action:'event',token,type:'dwell',sectionId,seconds:Math.min(3600,Math.round(seconds))});if(beacon&&navigator.sendBeacon)navigator.sendBeacon('/.netlify/functions/proposal-share',new Blob([body],{type:'application/json'}));else post({action:'event',token,type:'dwell',sectionId,seconds:Math.min(3600,Math.round(seconds))}).catch(()=>{});}}
function watchDwell(){if(!('IntersectionObserver' in window))return;observer=new IntersectionObserver(entries=>{for(const e of entries){const id=e.target.dataset.sectionId;if(e.isIntersecting){dwellTimers.set(id,Date.now());}else if(dwellTimers.has(id)){const spent=(Date.now()-dwellTimers.get(id))/1000;dwellTimers.delete(id);dwellPending.set(id,(dwellPending.get(id)||0)+spent);}}},{threshold:0.5});for(const el of sectionsEl.querySelectorAll('[data-section-id]'))observer.observe(el);setInterval(()=>flushDwell(false),30000);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'){for(const [id,start] of dwellTimers){dwellPending.set(id,(dwellPending.get(id)||0)+(Date.now()-start)/1000);dwellTimers.clear();}flushDwell(true);}});window.addEventListener('pagehide',()=>{for(const [id,start] of dwellTimers){dwellPending.set(id,(dwellPending.get(id)||0)+(Date.now()-start)/1000);dwellTimers.clear();}flushDwell(true);});}
async function init(){if(!token){showError('This share link is missing its token. Ask the sender for a fresh link.');return;}
 let view;try{view=(await post({action:'view',token})).view;}catch(e){
  // Diagnostic only: the status distinguishes the two ways a link can
  // read as invalid — 401 means the token itself failed verification,
  // 404 means the token verified but the share row was not found — so
  // the next live check can name the cause without reading server logs.
  // Nothing about validation, signing or lookup changes here.
  showError((e.message||'This proposal could not be loaded.')+(e.status?' (HTTP '+e.status+')':''));return;}
 document.getElementById('title').textContent=view.title;
 document.getElementById('company').textContent='Prepared by '+view.company+(view.revision?' · Revision '+view.revision:'');
 document.getElementById('recipient').textContent='Shared with '+view.recipientName;
 document.getElementById('expiry').textContent=view.expiresAt?'This link expires '+new Date(view.expiresAt).toLocaleString():'This link has no expiry date.';
 if(!view.sections.length){status.innerHTML='';const d=document.createElement('div');d.className='notice';d.textContent='This proposal has no drafted sections yet. The sender will share a fuller version when it is ready.';status.append(d);return;}
 status.innerHTML='';const note=document.createElement('div');note.className='notice';note.textContent=view.sectionsShared+' of '+view.sectionsTotal+' sections are shared in this read-only view.';status.append(note);
 for(const sec of view.sections){const el=document.createElement('section');el.dataset.sectionId=sec.id;const h=document.createElement('h2');h.textContent=sec.title;el.append(h);for(const para of sec.text.split(/\n\s*\n/)){const p=document.createElement('p');p.textContent=para;el.append(p);}sectionsEl.append(el);}
 renderPricing(view);
 renderSignature(view);
 watchDwell();}
function renderSignature(view){
 const sig=view.signature;
 if(!sig||!sig.required)return;
 const wrap=document.createElement('section');wrap.id='signature';
 const h=document.createElement('h2');h.textContent='Signature';wrap.append(h);
 if(sig.waitingFor&&sig.waitingFor.length){const p=document.createElement('p');p.textContent='Waiting for '+sig.waitingFor.join(', ')+' to sign before you.';wrap.append(p);}
 else if(sig.signed){const p=document.createElement('p');p.textContent='Signed by '+sig.signedBy+' on '+new Date(sig.signedAt).toLocaleString()+'.';wrap.append(p);}
 else{
  const p=document.createElement('p');p.textContent='The sender asked you to sign this proposal. Type your name and sign below.';wrap.append(p);
  const input=document.createElement('input');input.type='text';input.placeholder='Your full name';input.setAttribute('aria-label','Your full name');input.autocomplete='name';input.maxLength=200;wrap.append(input);
  const btn=document.createElement('button');btn.textContent='Sign proposal';
  btn.onclick=async()=>{const name=input.value.trim();if(!name){showError('Type your name before signing.');return;}btn.disabled=true;try{await post({action:'event',token,type:'sign',signerName:name});wrap.innerHTML='';const ok=document.createElement('p');ok.textContent='Signed by '+name+' on '+new Date().toLocaleString()+'.';wrap.append(ok);}catch(e){showError(e.message);btn.disabled=false;}};
  wrap.append(btn);
 }
 sectionsEl.append(wrap);
}
function renderPricing(view){
 if(!view.pricing||!view.pricing.rows.length||!view.pricingTotals)return;
 const wrap=document.createElement('section');wrap.id='pricing';
 const h=document.createElement('h2');h.textContent='Pricing';wrap.append(h);
 const note=document.createElement('p');note.textContent='Choose the options that fit, and set quantities where asked. Totals are calculated by the sender\'s system from your choices, never in this page alone.';wrap.append(note);
 const totalsEl=document.createElement('p');totalsEl.id='pricing-totals';
 const selections={};
 function currentTotals(){return view.pricingTotals;}
 function drawTotals(totals){const parts=Object.entries(totals.totals).filter(([,v])=>v>0).map(([k,v])=>'Total ('+k+'): '+money(v));totalsEl.textContent=parts.length?parts.join(' · '):'No priced items selected yet.';}
 const table=document.createElement('table');table.style.width='100%';table.style.borderCollapse='collapse';
 const head=document.createElement('tr');for(const t of ['Description','Billing','Quantity','Unit','Line total']){const th=document.createElement('th');th.textContent=t;th.style.textAlign='left';th.style.borderBottom='1px solid #e2e8f0';th.style.padding='6px';head.append(th);}table.append(head);
 const lineCells={};
 for(const line of view.pricingTotals.lines){
  const row=view.pricing.rows.find(r=>r.id===line.rowId);if(!row)continue;
  const tr=document.createElement('tr');
  const desc=document.createElement('td');desc.style.padding='6px';desc.style.borderBottom='1px solid #f1f5f9';desc.textContent=row.description;tr.append(desc);
  const bill=document.createElement('td');bill.style.padding='6px';bill.style.borderBottom='1px solid #f1f5f9';bill.textContent=row.billing;tr.append(bill);
  const qty=document.createElement('td');qty.style.padding='6px';qty.style.borderBottom='1px solid #f1f5f9';
  if(row.quantityMode==='client'){const input=document.createElement('input');input.type='number';input.min=row.quantityMin??0;if(row.quantityMax!==null&&row.quantityMax!==undefined)input.max=row.quantityMax;input.value=line.quantity;input.style.width='70px';input.setAttribute('aria-label','Quantity for '+row.description);input.onchange=()=>{const q=Number(input.value);if(!Number.isFinite(q)||q<0)return;selections[row.id]={...(selections[row.id]||{}),quantity:q};sendSelections();};qty.append(input);}
  else qty.textContent=String(row.quantity);
  tr.append(qty);
  const unit=document.createElement('td');unit.style.padding='6px';unit.style.borderBottom='1px solid #f1f5f9';unit.textContent=row.amountType==='percent'?row.amount+'%':money(row.amount)+(row.discount?' (−'+row.discount+'%)':'');tr.append(unit);
  const total=document.createElement('td');total.style.padding='6px';total.style.borderBottom='1px solid #f1f5f9';total.textContent=money(line.lineTotal);tr.append(total);
  lineCells[row.id]=total;
  if(row.optional||row.choiceGroup){
   const toggle=document.createElement('input');toggle.type=row.choiceGroup?'radio':'checkbox';toggle.name=row.choiceGroup?'choice-'+row.choiceGroup:'opt-'+row.id;toggle.checked=line.included;toggle.setAttribute('aria-label',(row.choiceGroup?'Choose ':'Include ')+row.description);
   toggle.onchange=()=>{if(row.choiceGroup){for(const other of view.pricing.rows.filter(r=>r.choiceGroup===row.choiceGroup))selections[other.id]={...(selections[other.id]||{}),selected:other.id===row.id};}else selections[row.id]={...(selections[row.id]||{}),selected:toggle.checked};sendSelections();};
   const cell=document.createElement('td');cell.style.padding='6px';cell.style.borderBottom='1px solid #f1f5f9';cell.append(toggle);tr.append(cell);
  }
  table.append(tr);
 }
 wrap.append(table,totalsEl);
 const saveNote=document.createElement('p');saveNote.id='pricing-save-note';saveNote.style.color='#475569';saveNote.style.fontSize='14px';wrap.append(saveNote);
 sectionsEl.append(wrap);
 drawTotals(view.pricingTotals);
 let saveTimer=null;
 async function sendSelections(){
  clearTimeout(saveTimer);
  saveNote.textContent='Saving your choices…';
  saveTimer=setTimeout(async()=>{
   try{const r=await post({action:'event',token,type:'select',selections});for(const line of r.totals.lines){if(lineCells[line.rowId])lineCells[line.rowId].textContent=money(line.lineTotal);}drawTotals(r.totals);saveNote.textContent='Choices saved. Totals above are from the sender\'s system.';}
   catch(e){saveNote.textContent='Could not save your choices: '+e.message;}
  },500);
 }
}
init();
