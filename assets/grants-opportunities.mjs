import {api,node}from './free-tools.mjs';
import {askConfirm}from './in-page-confirm.mjs';
import {truncateWord, nextPageDisabled, daysLeft} from './ui-helpers.mjs';
const $=id=>document.getElementById(id);
let page=0,data=null,run=0;
// Funder dossier (Feature 2): agency, award ceiling/floor and eligibility
// from the feed, plus past federal awards from USAspending. Figures are
// labelled with their source and fiscal years; an empty or failed
// USAspending lookup is shown as an honest message, never as a zero.
// No em dashes in user-facing copy.
function renderDossier(card,d){
 const panel=node('div');panel.className='dossier-panel';
 panel.append(node('h3','Funder'));
 panel.append(node('p','Agency: '+(d.agency||'Agency not supplied')));
 const ceiling=money(d.awardCeiling),floor=money(d.awardFloor);
 if(ceiling||floor)panel.append(node('p','Award ceiling: '+(ceiling||'not stated')+' · Award floor: '+(floor||'not stated')+'.'));
 else panel.append(node('p','No award ceiling or floor in the Grants.gov record.'));
 if(d.eligibility)panel.append(node('p','Eligibility: '+truncateWord(d.eligibility,300)));
 const h=d.history||{};
 if(!h.available){panel.append(node('p',h.reason||'Funder history unavailable right now. Try again later.'));}
 else{
  panel.append(node('p','Past federal awards from this agency, fiscal years '+h.fiscalYears.join(', ')+'. Source: '+(h.source||'USAspending API')+'.'));
  if(h.partial)panel.append(node('p','Totals below cover the '+h.awardsIncluded+' largest awards in this period, not every award.'));
  panel.append(node('p','Total obligations: '+(money(h.totalObligations)||'not available')+'.'));
  panel.append(node('p',typeof h.awardCount==='number'?('Awards: '+h.awardCount.toLocaleString('en-US')+'.'):'Award count is not available for this agency in this period.'));
  panel.append(node('p',typeof h.medianAward==='number'?('Median award: '+money(h.medianAward)+'.'):'Median award size is not available for this agency in this period.'));
  if(Array.isArray(h.topAwards)&&h.topAwards.length){
   panel.append(node('p','Largest awards:'));
   const list=node('ul');
   for(const a of h.topAwards)list.append(node('li',a.recipient+': '+(money(a.amount)||'amount not stated')+(a.awardId?(' (Award '+a.awardId+')'):'')));
   panel.append(list);
  }
  if(h.cached)panel.append(node('p','Cached funder history.'));
 }
 card.append(panel);
}
function sourceDate(value){const d=new Date(value||'');return Number.isNaN(d.getTime())?String(value||'Not supplied'):d.toLocaleDateString();}
// The dossier is sequential (detail up to 10 s, then USAspending rounds
// up to 20 s), so its worst case exceeds the default 25 s frontend
// timeout: the dossier path gets 45 s. One retry on a transient 429
// (admission budget) or 503 (database blip); anything else fails once.
const DOSSIER_TIMEOUT_MS=45000;
async function dossierWithRetry(notice){
 try{return await api({action:'dossier',notice},'grants-opportunities',DOSSIER_TIMEOUT_MS);}
 catch(e){
  if(e.status===429||e.status===503){await new Promise(r=>setTimeout(r,1000));return await api({action:'dossier',notice},'grants-opportunities',DOSSIER_TIMEOUT_MS);}
  throw e;
 }
}
function closeLine(item){return item.deadline?('Close date: '+sourceDate(item.deadline)+' · Verify the exact closing time on the source.'):'Close date not stated.';}
function money(value){return typeof value==='number'?('$'+value.toLocaleString('en-US')):null;}
// "Start a grant proposal" routes by session: signed in goes to a new grant
// project in the workspace (grant preselected, title filled in); signed out
// — or when the session check cannot run — goes to the free shredder with
// the grant synopsis. Nov 25 full-site review, logged-in #3: the link used
// to always point at the shredder while the click went to the workspace,
// so the href lied about the destination. The session is now resolved once
// at load; when it lands, every start link's href is rewritten to the
// workspace URL, so hover, copy and the click all agree. Until then the
// shredder href stays (and the click handler still routes correctly).
// The shared Supabase client, cached per page load. It lives up here
// (not in the Feature 5 section below) because checkSignedIn() runs at
// load time, before the later declarations evaluate; a later `let`
// would be a temporal-dead-zone error on the first call.
let supabaseClientPromise=null;
async function supabaseClient(){
 if(supabaseClientPromise)return supabaseClientPromise;
 supabaseClientPromise=(async()=>{
  const {loadAuthConfig}=await import('./auth-journey.mjs');
  const config=await loadAuthConfig();
  const {createClient}=await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/+esm');
  return createClient(config.url,config.key);
 })();
 return supabaseClientPromise;
}
let signedIn = null; // null = not yet known
// The session check is cached: the first click used to re-import
// supabase-js from the CDN plus loadAuthConfig() on every click, so it
// sat on "Opening…" for seconds while the import resolved and looked
// like the button would not click; the next click (import cached)
// worked. The check now runs once and every later click reuses the
// resolved value, or the one in-flight promise.
let signedInCheckPromise = null;
async function checkSignedIn() {
 if (signedIn !== null) return signedIn;
 if (!signedInCheckPromise) signedInCheckPromise = (async () => {
  try {
   const client = await supabaseClient();
   const {data} = await client.auth.getSession();
   return !!data?.session;
  } catch { return false; }
 })();
 return signedInCheckPromise;
}
function workspaceGrantUrl(item) {
 // The workspace link carries the close date and the funding agency, so
 // project creation can save the close date as the pipeline deadline and
 // show the agency on the My Grants board. A grant with no close date
 // passes an empty deadline and the user fills it in on the project. The
 // feed placeholder 'Agency not supplied' is not a real agency and is
 // left out instead of being stored. The award ceiling is known only
 // after the user opens the award amounts on the card: the detail fetch
 // stashes it on the feed item, and the link carries it only then. A
 // grant with no stated ceiling passes nothing, and the ceiling is never
 // guessed.
 const agency=item.agency&&item.agency!=='Agency not supplied'?item.agency:'';
 const ceiling=typeof item.awardCeiling==='number'&&Number.isFinite(item.awardCeiling)&&item.awardCeiling>=0?String(item.awardCeiling):'';
 return '/workspace.html?grant=1&notice=' + encodeURIComponent(item.id) + '&title=' + encodeURIComponent(item.title.slice(0, 200)) + '&deadline=' + encodeURIComponent(item.deadline||'') + '&agency=' + encodeURIComponent(agency) + (ceiling?'&ceiling='+encodeURIComponent(ceiling):'');
}
function applyGrantStartHrefs() {
 if (signedIn !== true) return;
 for (const a of document.querySelectorAll('.grant-start')) {
  a.href = workspaceGrantUrl({id:a.dataset.notice||'',title:a.dataset.title||'',deadline:a.dataset.deadline||'',agency:a.dataset.agency||'',awardCeiling:a.dataset.ceiling!==undefined&&a.dataset.ceiling!==''?Number(a.dataset.ceiling):null});
 }
}
void checkSignedIn().then((value) => { signedIn = value; applyGrantStartHrefs(); if(value)void loadSavedSearchOrgs(); });
async function grantDestination(item) {
 const shred = '/tools/shredder?provider=grants&notice=' + encodeURIComponent(item.id);
 if (await checkSignedIn()) return workspaceGrantUrl(item);
 return shred;
}
function render(){
 const box=$('grants-notices');box.replaceChildren();const rows=[...(data?.items||[])];
 rows.sort((a,b)=>$('grants-sort').value==='deadline'?(a.deadline||'9999').localeCompare(b.deadline||'9999'):b.posted.localeCompare(a.posted));
 if(!rows.length)box.append(node('p','No federal grant opportunities match this page and keyword. Try another keyword or page.'));
 for(const item of rows){const card=node('article');card.className='notice-card';card.append(node('p','Federal Grants · Grants.gov'),node('h2',item.title),node('p',item.agency),node('p','Opportunity number: '+item.number),node('p','Status: '+(item.status==='forecasted'?'Forecasted: announced, not yet open':'Posted: open now')),node('p','Posted: '+sourceDate(item.posted)),node('p',closeLine(item)));
  const left=daysLeft(item.deadline);
  if(left!==null)card.append(node('p',left<0?'Close date passed. Verify the current status on Grants.gov.':left===0?'Closes today.':left<=14?('Closing soon: '+left+(left===1?' day':' days')+' left.'):left+' days left.'));
  if(item.status==='forecasted')card.append(node('p','Forecasted: announced, not yet open. The full NOFO may not be published yet.'));
  card.append(node('p','Eligibility and award amounts are on the original grant page. Check them before drafting.'));
  const original=node('a','View original grant on Grants.gov');original.href=item.url;original.target='_blank';original.rel='noopener noreferrer';const breakdown=node('a','Break into requirements');breakdown.className='button secondary';breakdown.href='/tools/shredder?provider=grants&notice='+encodeURIComponent(item.id);
  const start=grantStartLink(item,'Start a grant proposal');
  const amounts=node('button','Award amounts and eligibility');amounts.type='button';amounts.className='secondary';amounts.onclick=async()=>{amounts.disabled=true;amounts.textContent='Loading award details…';try{const d=await api({action:'detail',notice:item.id},'grants-opportunities');const ceiling=money(d.item.awardCeiling),floor=money(d.item.awardFloor);
  // Stash the feed-stated ceiling on the feed item so the Start link can
  // carry it to the workspace, where project creation saves it as the
  // pipeline amount. The link href and the click route agree: both read
  // workspaceGrantUrl(item), so update the href here too.
  if(typeof d.item.awardCeiling==='number'){item.awardCeiling=d.item.awardCeiling;start.dataset.ceiling=String(d.item.awardCeiling);if(signedIn===true)start.href=workspaceGrantUrl(item);}
  const lines=[];if(ceiling||floor)lines.push('Award ceiling: '+(ceiling||'not stated')+' · Award floor: '+(floor||'not stated')+'.');else lines.push('No award ceiling or floor in the Grants.gov record.');if(d.item.eligibility)lines.push('Eligibility: '+truncateWord(d.item.eligibility,300));card.append(node('p',lines.join(' ')));amounts.remove();}catch(error){amounts.disabled=false;amounts.textContent='Award amounts and eligibility';card.querySelector('.award-error')?.remove();const err=node('p','Award details could not be loaded. Open the original grant on Grants.gov.');err.className='award-error';card.append(err);}};
  const funder=node('button','Funder');funder.type='button';funder.className='secondary';funder.onclick=async()=>{funder.disabled=true;funder.textContent='Loading funder history…';try{const d=await dossierWithRetry(item.id);renderDossier(card,d);funder.remove();}catch(error){
  // The dossier endpoint itself failed (detail, admission, cache or a
  // timeout): fall back to a detail call so agency, ceiling, floor and
  // eligibility still render with history marked unavailable. Only a
  // failed detail too shows the error.
  try{const det=await api({action:'detail',notice:item.id},'grants-opportunities',DOSSIER_TIMEOUT_MS);renderDossier(card,{agency:det.item.agency,awardCeiling:det.item.awardCeiling,awardFloor:det.item.awardFloor,eligibility:det.item.eligibility,history:{available:false,reason:'Funder history unavailable right now. Try again later.'}});funder.remove();}catch(detailError){ funder.disabled=false;funder.textContent='Funder';card.querySelector('.dossier-error')?.remove();const err=node('p','Funder history could not be loaded'+(detailError&&detailError.message?' ('+detailError.message+')':'')+'. Open the original grant on Grants.gov.');err.className='dossier-error';card.append(err);}}};
  const actions=node('div');actions.className='actions';actions.append(original,breakdown,start,amounts,funder);card.append(actions);box.append(card);}
 $('grants-previous').disabled=page===0;$('grants-next').disabled=nextPageDisabled(page,data?.total,data?.items?.length);
 $('grants-source-status').textContent=(data?.items?data.items.length+' active opportunities on this page · ':'')+'Updated: '+(data?.checkedAt?new Date(data.checkedAt).toLocaleString():'not available')+(data?.cached?' · Cached response.':'')+' · '+(data?.notice||'')+' Closed grants, grants past their close date, and grants with no close date posted over a year ago are excluded from this list.';
}
async function search(){const current=++run;$('grants-status').textContent='Loading federal grant opportunities…';try{const d=await api({action:'search',keyword:$('grants-keyword').value.trim(),page},'grants-opportunities');if(current!==run)return;data=d;$('grants-status').textContent=d.items.length+' federal grant opportunities on page '+(page+1);render();}catch(error){if(current!==run)return;data=null;$('grants-notices').replaceChildren();$('grants-status').textContent=error.message;$('grants-source-status').textContent='No live grants data is shown. Use the official source, search federal contract opportunities, or paste a funding opportunity into the free shredder.';$('grants-previous').disabled=true;$('grants-next').disabled=true;}}
$('grants-form').onsubmit=e=>{e.preventDefault();page=0;void search();};$('grants-sort').onchange=render;$('grants-previous').onclick=()=>{page--;void search();};$('grants-next').onclick=()=>{page++;void search();};
// A keyword in the URL (?keyword=...) starts the search: the homepage hero
// search box links here with a GET form.
const initialKeyword=new URLSearchParams(location.search).get('keyword');if(initialKeyword)$('grants-keyword').value=initialKeyword.slice(0,100);
void search();

// --- Plain-language prospecting assistant (Feature 1) ---
// Step 1 is the free-text description; step 2 is four optional questions.
// Matches come from the server-side assistant action, ranked with a cited
// reason per match. Saving a match reuses the same Start-a-grant-proposal
// link as the feed, so signed-out users land on the shredder as today and
// a saved match starts at Considering on the My Grants board.
function grantStartLink(item,label){
 const shred='/tools/shredder?provider=grants&notice='+encodeURIComponent(item.id);
 const start=node('a',label);start.className='button grant-start';start.dataset.notice=item.id;start.dataset.title=item.title.slice(0,200);start.dataset.deadline=item.deadline||'';start.dataset.agency=item.agency&&item.agency!=='Agency not supplied'?item.agency:'';if(typeof item.awardCeiling==='number')start.dataset.ceiling=String(item.awardCeiling);start.href=signedIn===true?workspaceGrantUrl(item):shred;start.onclick=e=>{e.preventDefault();start.textContent='Opening…';grantDestination(item).then(url=>{location.href=url;}).catch(()=>{location.href=shred;});};
 return start;
}
let assistantRun=null;
function assistantAnswers(){
 const geo=$('assistant-geography').value||null;
 const place=$('assistant-place').value.trim()||null;
 return {fundingUse:$('assistant-funding-use').value||null,orgType:$('assistant-org-type').value||null,size:$('assistant-size').value||null,geography:geo?{kind:geo,place:geo==='nationwide'?null:place}:null};
}
function renderAssistantResults(d){
 const box=$('assistant-results');box.replaceChildren();
 if(!d.matches.length){box.append(node('p',d.message||'No grants in the live feed matched. Try broader wording or skip more questions.'));return;}
 box.append(node('p',d.matches.length+' matching grant'+(d.matches.length===1?'':'s')+', best match first. Verify the deadline, eligibility and attachments on the original grant before you apply.'));
 for(const match of d.matches){
  const item=match.item,card=node('article');card.className='notice-card';
  card.append(node('p','Federal Grants · Grants.gov'),node('h2',item.title),node('p',item.agency),node('p','Opportunity number: '+item.number),node('p','Status: '+(item.status==='forecasted'?'Forecasted: announced, not yet open':'Posted: open now')),node('p','Posted: '+sourceDate(item.posted)),node('p',closeLine(item)));
  const left=daysLeft(item.deadline);
  if(left!==null)card.append(node('p',left<0?'Close date passed. Verify the current status on Grants.gov.':left===0?'Closes today.':left<=14?('Closing soon: '+left+(left===1?' day':' days')+' left.'):left+' days left.'));
  card.append(node('p','Why we matched this grant to you:'));
  const reasons=node('ul');for(const reason of match.reasons)reasons.append(node('li',reason));card.append(reasons);
  const original=node('a','View original grant on Grants.gov');original.href=item.url;original.target='_blank';original.rel='noopener noreferrer';
  const start=grantStartLink(item,'Save to My Grants');
  const amounts=node('button','Award amounts and eligibility');amounts.type='button';amounts.className='secondary';amounts.onclick=async()=>{amounts.disabled=true;amounts.textContent='Loading award details…';try{const d=await api({action:'detail',notice:item.id},'grants-opportunities');const ceiling=money(d.item.awardCeiling),floor=money(d.item.awardFloor);
  // Same stash as the feed card: the detail-stated ceiling rides on the
  // match item so the Save link carries it to the workspace.
  if(typeof d.item.awardCeiling==='number'){item.awardCeiling=d.item.awardCeiling;start.dataset.ceiling=String(d.item.awardCeiling);if(signedIn===true)start.href=workspaceGrantUrl(item);}
  const lines=[];if(ceiling||floor)lines.push('Award ceiling: '+(ceiling||'not stated')+' · Award floor: '+(floor||'not stated')+'.');else lines.push('No award ceiling or floor in the Grants.gov record.');if(d.item.eligibility)lines.push('Eligibility: '+truncateWord(d.item.eligibility,300));card.append(node('p',lines.join(' ')));amounts.remove();}catch(error){amounts.disabled=false;amounts.textContent='Award amounts and eligibility';card.querySelector('.award-error')?.remove();const err=node('p','Award details could not be loaded. Open the original grant on Grants.gov.');err.className='award-error';card.append(err);}};
  const actions=node('div');actions.className='actions';actions.append(original,start,amounts);card.append(actions);box.append(card);
 }
}
$('assistant-description').oninput=()=>{$('assistant-count').textContent=$('assistant-description').value.length+' of 2,000 characters';};
$('assistant-form').onsubmit=async e=>{
 e.preventDefault();
 const description=$('assistant-description').value.trim();
 if(!description){$('assistant-status').textContent='Describe your program first.';return;}
 const button=e.target.querySelector('button[type=submit]');button.disabled=true;$('assistant-status').textContent='Finding matching grants…';$('assistant-results').replaceChildren();$('assistant-project').hidden=true;
 try{
  const answers=assistantAnswers();
  const d=await api({action:'assistant',description,answers},'grants-opportunities');
  assistantRun={description,answers,matches:d.matches.map(m=>m.item.id),projectName:d.suggestedName};
  $('assistant-project-name').value=d.suggestedName||'';
  $('assistant-project').hidden=false;
  $('assistant-status').textContent=d.matches.length?('Found '+d.matches.length+' matching grant'+(d.matches.length===1?'':'s')+'.'):(d.message||'No matches found.');
  renderAssistantResults(d);
 }catch(error){assistantRun=null;$('assistant-status').textContent=error.message;}
 finally{button.disabled=false;}
};
$('assistant-save-project').onclick=()=>{
 if(!assistantRun)return;
 const name=$('assistant-project-name').value.trim();
 if(!name){$('assistant-status').textContent='Enter a project name first.';return;}
 assistantRun.projectName=name;
 if(signedIn!==true){location.href='/tools/shredder';return;}
 try{sessionStorage.setItem('tendercrest.grantAssistantRun',JSON.stringify(assistantRun));}catch{/* Private mode: the workspace opens without the saved run. */}
 location.href='/workspace.html?grant=1&title='+encodeURIComponent(name.slice(0,200))+'&assistant=1';
};

// --- Saved searches and daily alerts (Feature 5) ---
// Save stores the current keyword plus the page filters (sort order and
// geography). Geography is saved but never filters, because the feed
// carries no state or county per grant. The daily alert email comes
// from the scheduled runner, never from this page; Run here just runs
// the search on the feed. Saving, renaming and deleting need a sign-in:
// the proposals actions check the session token, and the organization
// list comes from the knowledge function the same way.
async function authedCall(name,body){
 const client=await supabaseClient();
 const {data}=await client.auth.getSession();
 const token=data?.session?.access_token;
 if(!token)throw Error('Sign in to save searches.');
 // A hung function used to leave "Saving this search…" on screen
 // indefinitely: bound the call like customerFetch, which defaults to
 // a 90 s timeout, so a stalled save resolves to a visible error in
 // #saved-search-status instead of hanging.
 const r=await fetch('/.netlify/functions/'+name,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});
 let d;try{d=await r.json();}catch{throw Error('The service did not respond. Try again.');}
 if(!r.ok)throw Error(d.error||'Request failed.');
 return d;
}
function savedSearchFilters(){
 const geo=$('saved-search-geography').value||null;
 const place=$('saved-search-place').value.trim()||null;
 return {sort:$('grants-sort').value||'posted',geography:geo?{kind:geo,place:geo==='nationwide'?null:place}:null};
}
function savedSearchLabel(s){
 const parts=[];
 if(s.keyword)parts.push('Keyword: '+s.keyword);else parts.push('All grants');
 parts.push(s.filters?.sort==='deadline'?'Close date first':'Newest posted first');
 const geo=s.filters?.geography;
 if(geo)parts.push(geo.kind==='nationwide'?'Nationwide':(geo.kind==='state'?'State: ':'County: ')+(geo.place||''));
 return parts.join(' · ');
}
function renderSavedSearches(searches){
 const list=$('saved-search-list');list.replaceChildren();
 if(!searches.length){list.append(node('p','No saved searches for this organization yet.'));return;}
 for(const s of searches){
  const row=node('div');row.className='notice-card';
  row.append(node('h3',s.name),node('p',savedSearchLabel(s)),node('p','Saved '+new Date(s.created_at).toLocaleDateString()+(s.last_run_at?' · Last checked '+new Date(s.last_run_at).toLocaleDateString():'')));
  const runBtn=node('button','Run');runBtn.type='button';runBtn.className='secondary';
  runBtn.onclick=()=>{$('grants-keyword').value=s.keyword||'';$('grants-sort').value=s.filters?.sort==='deadline'?'deadline':'posted';page=0;void search();$('grants-notices').scrollIntoView();};
  const nameInput=node('input');nameInput.value=s.name;nameInput.maxLength=200;nameInput.setAttribute('aria-label','Name for '+s.name);
  const renameBtn=node('button','Save name');renameBtn.type='button';renameBtn.className='secondary';
  renameBtn.onclick=async()=>{const name=nameInput.value.trim();if(!name){$('saved-search-status').textContent='Enter a name first.';return;}try{await authedCall('proposals',{action:'savedSearchRename',orgId:$('saved-search-org').value,searchId:s.id,name});$('saved-search-status').textContent='Saved search renamed.';await loadSavedSearches();}catch(error){$('saved-search-status').textContent=error.message;}};
  const delBtn=node('button','Delete');delBtn.type='button';delBtn.className='secondary';
  delBtn.onclick=async()=>{if(!await askConfirm('Delete saved search "'+s.name+'"? Future alert emails for this search stop.'))return;try{await authedCall('proposals',{action:'savedSearchDelete',orgId:$('saved-search-org').value,searchId:s.id});$('saved-search-status').textContent='Saved search deleted.';await loadSavedSearches();}catch(error){$('saved-search-status').textContent=error.message;}};
  const actions=node('div');actions.className='actions';actions.append(runBtn,nameInput,renameBtn,delBtn);row.append(actions);list.append(row);
 }
}
async function loadSavedSearches(){
 const list=$('saved-search-list');if(!list)return;
 const orgId=$('saved-search-org').value;
 if(!orgId){list.replaceChildren();return;}
 try{const d=await authedCall('proposals',{action:'savedSearchList',orgId});renderSavedSearches(d.searches||[]);}
 catch(error){$('saved-search-status').textContent=error.message;}
}
async function loadSavedSearchOrgs(){
 try{
  const d=await authedCall('knowledge',{action:'organizations'});
  const orgs=d.organizations||[];
  const sel=$('saved-search-org');sel.replaceChildren();
  for(const o of orgs)sel.append(new Option(o.kb_organizations.name,o.org_id));
  if(orgs.length)void loadSavedSearches();
  else $('saved-search-status').textContent='Create an organization in Knowledge base first to save searches.';
 }catch(error){$('saved-search-status').textContent=error.message;}
}
$('saved-search-org').onchange=()=>{void loadSavedSearches();};
$('saved-search-save').onclick=async()=>{
 const keyword=$('grants-keyword').value.trim();
 const name=$('saved-search-name').value.trim()||keyword||'All grants';
 const orgId=$('saved-search-org').value;
 if(!orgId){$('saved-search-status').textContent='Sign in and choose an organization first.';return;}
 $('saved-search-status').textContent='Saving this search…';
 try{
  await authedCall('proposals',{action:'savedSearchCreate',orgId,name,keyword,filters:savedSearchFilters()});
  $('saved-search-name').value='';
  await loadSavedSearches();
  // The success text is set after the list reload: a failed reload used
  // to overwrite it with the list error, so a saved search looked like
  // nothing happened.
  $('saved-search-status').textContent='Saved search "'+name+'" added. You will get one daily email when new grants match it.';
 }catch(error){$('saved-search-status').textContent=error.message;}
};
