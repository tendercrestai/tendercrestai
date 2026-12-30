import {api,node}from './free-tools.mjs';
import {askConfirm}from './in-page-confirm.mjs';
import {truncateWord, nextPageDisabled, daysLeft, formatLocalDate, grantsCountLine} from './ui-helpers.mjs';
const $=id=>document.getElementById(id);
let page=0,data=null,run=0,cursors=[0];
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
// Posted and close dates are YYYY-MM-DD calendar dates: format them as
// local dates, not UTC-midnight parses, so a Jan 1 close date never
// renders as Dec 31 in US timezones (see formatLocalDate).
function sourceDate(value){return formatLocalDate(value);}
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
function applyGrantBreakdownHrefs() {
 if (signedIn !== true) return;
 for (const a of document.querySelectorAll('.grant-breakdown')) {
  a.href = workspaceGrantUrl({id:a.dataset.notice||'',title:a.dataset.title||'',deadline:a.dataset.deadline||'',agency:a.dataset.agency||'',awardCeiling:null}) + '&nofo=1';
 }
}
void checkSignedIn().then((value) => { signedIn = value; applyGrantStartHrefs(); applyGrantBreakdownHrefs(); if(value)void loadSavedSearchOrgs(); });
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
  const original=node('a','View original grant on Grants.gov');original.href=item.url;original.target='_blank';original.rel='noopener noreferrer';const breakdown=node('a','Break into requirements');breakdown.className='button secondary grant-breakdown';breakdown.dataset.notice=item.id;breakdown.dataset.title=item.title.slice(0,200);breakdown.dataset.deadline=item.deadline||'';breakdown.dataset.agency=item.agency&&item.agency!=='Agency not supplied'?item.agency:'';
  // Signed in, the breakdown goes to the workspace with the grant
  // pre-linked and the NOFO flag, so the customer lands on the RFP tab
  // with the NOFO upload in front of them instead of a free shred of the
  // synopsis. Signed out, it stays the free shredder link.
  breakdown.href=signedIn===true?workspaceGrantUrl(item)+'&nofo=1':'/tools/shredder?provider=grants&notice='+encodeURIComponent(item.id);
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
 $('grants-previous').disabled=page===0;$('grants-next').disabled=page>=9||data?.hasMore!==true;
 $('grants-source-status').textContent=(data?.items?data.items.length+' active opportunities shown on this page'+(Number.isSafeInteger(data.total)?' of '+data.total.toLocaleString('en-US')+' matching in total':'')+' · ':'')+'Updated: '+(data?.checkedAt?new Date(data.checkedAt).toLocaleString():'not available')+(data?.cached?' · Cached response.':'')+' · '+(data?.notice||'')+' Closed grants, grants past their close date, and grants with no close date posted over a year ago are excluded from this list.';
}
async function search(){const current=++run;$('grants-status').textContent='Loading federal grant opportunities…';try{const d=await api({action:'search',keyword:$('grants-keyword').value.trim(),page,cursor:cursors[page]??page*25},'grants-opportunities');if(Number.isInteger(d.nextCursor))cursors[page+1]=d.nextCursor;if(current!==run)return;data=d;$('grants-status').textContent=grantsCountLine(d.items.length,d.total,page);render();}catch(error){if(current!==run)return;data=null;$('grants-notices').replaceChildren();$('grants-status').textContent=error.message;$('grants-source-status').textContent='No live grants data is shown. Use the official source, search federal contract opportunities, or paste a funding opportunity into the free shredder.';$('grants-previous').disabled=true;$('grants-next').disabled=true;}}
$('grants-form').onsubmit=e=>{e.preventDefault();page=0;cursors=[0];void search();};
// Enter in the keyword field submits the search directly, so keyboard
// submission works even if the form's native submit is ever intercepted.
// Guarded: a stubbed DOM without addEventListener still loads the feed.
const keywordEl=$('grants-keyword');if(keywordEl&&typeof keywordEl.addEventListener==='function')keywordEl.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();page=0;cursors=[0];void search();}});
$('grants-sort').onchange=render;$('grants-previous').onclick=()=>{page--;void search();};$('grants-next').onclick=()=>{page++;void search();};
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
 const start=node('a',label);start.className='button grant-start';start.dataset.notice=item.id;start.dataset.title=item.title.slice(0,200);start.dataset.deadline=item.deadline||'';start.dataset.agency=item.agency&&item.agency!=='Agency not supplied'?item.agency:'';if(typeof item.awardCeiling==='number')start.dataset.ceiling=String(item.awardCeiling);start.href=signedIn===true?workspaceGrantUrl(item):shred;start.onclick=e=>{e.preventDefault();start.textContent='Saving…';saveGrantProject(item).then(id=>{location.href=id?('/workspace.html#'+id):workspaceGrantUrl(item);}).catch(()=>{location.href=workspaceGrantUrl(item);});};
 return start;
}
// Saving a grant creates the project directly (Dec 9, 2026, E2E #4):
// the old "Save" was link-only navigation that prefilled the workspace
// form, so nothing was saved and the FAQ claimed otherwise. When the
// user belongs to exactly one organization where they can create
// projects, the project is created here with the opportunity linked
// (number, agency, close date, ceiling) and the browser navigates to
// the created project. With zero or several such organizations there
// is no safe default, so the caller falls back to the workspace
// prefill, where the user picks the organization. A create failure
// also falls back instead of losing the click.
let grantOrgsPromise=null;
async function grantOrgs(){
 if(!grantOrgsPromise)grantOrgsPromise=(async()=>{try{const d=await authedCall('knowledge',{action:'organizations'});return (d.organizations||[]).filter(o=>['owner','editor'].includes(o.role));}catch{return [];}})();
 return grantOrgsPromise;
}
async function saveGrantProject(item,run){
 // Returns the created project id, or null when the caller should fall
 // back to the workspace prefill (no single writable org, or the create
 // failed). `run` is an optional assistant run to attach visibly: the
 // project is created first, then the run is attached with its revision,
 // the same order the workspace uses for its own prefill flow.
 const orgs=await grantOrgs();
 if(orgs.length!==1)return null;
 const orgId=orgs[0].org_id;
 const title=(run&&run.projectName?run.projectName:item.title||'').slice(0,200);
 let id=null;
 try{
  const created=await authedCall('proposals',{action:'create',orgId,title,company:'',grant:true,grantNotice:item.id,grantAgency:item.agency&&item.agency!=='Agency not supplied'?item.agency:undefined,grantAwardCeiling:typeof item.awardCeiling==='number'?item.awardCeiling:undefined,grantDeadline:item.deadline||undefined});
  id=created&&created.id;
 }catch{return null;}
 if(!id)return null;
 if(run&&typeof run.description==='string'&&run.description.trim()&&Array.isArray(run.matches)){
  try{
   const got=await authedCall('proposals',{action:'get',projectId:id});
   const rev=got&&got.project&&got.project.revision;
   if(typeof rev==='number')await authedCall('proposals',{action:'assistantRun',orgId,projectId:id,revision:rev,description:run.description.trim(),answers:run.answers||{},matches:run.matches,projectName:title});
  }catch{/* The project exists and is linked; the run can be re-attached from the workspace, which reads it from session storage. */}
 }
 return id;
}
let assistantRun=null;
function localToday(){
 // The browser's local date, not UTC: the assistant's "Closes in N
 // days" reasons are computed server-side, and the server used the UTC
 // date, so in evening hours they could differ by one from the feed's
 // local-date countdown. The server validates this and falls back to
 // UTC when it is absent or invalid.
 const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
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
  // E2E #17: the award-details button used to remove itself after
  // expanding, so there was no collapse, and eligibility was truncated
  // at 300 characters with no way to read the rest. The details now
  // stay in the card and the button toggles them; long eligibility
  // gets its own expand/collapse control.
  const amounts=node('button','Award amounts and eligibility');amounts.type='button';amounts.className='secondary';
  const details=node('p');details.hidden=true;card.append(details);
  let awardLoaded=false,awardShown=false,eligExpanded=false,eligFull='';
  const renderAwardDetails=()=>{if(!awardLoaded)return;const ceiling=money(awardLoaded.ceiling),floor=money(awardLoaded.floor);const lines=[];if(ceiling||floor)lines.push('Award ceiling: '+(ceiling||'not stated')+' · Award floor: '+(floor||'not stated')+'.');else lines.push('No award ceiling or floor in the Grants.gov record.');if(eligFull)lines.push('Eligibility: '+(eligExpanded||eligFull.length<=300?eligFull:eligFull.slice(0,300)));details.textContent=lines.join(' ');};
  const eligToggle=node('button','Show full eligibility');eligToggle.type='button';eligToggle.className='secondary';eligToggle.hidden=true;
  eligToggle.onclick=()=>{eligExpanded=!eligExpanded;eligToggle.textContent=eligExpanded?'Show less':'Show full eligibility';renderAwardDetails();};
  amounts.onclick=async()=>{if(awardLoaded){awardShown=!awardShown;details.hidden=!awardShown;amounts.textContent=awardShown?'Hide award amounts and eligibility':'Award amounts and eligibility';return;}amounts.disabled=true;amounts.textContent='Loading award details…';try{const d=await api({action:'detail',notice:item.id},'grants-opportunities');
  // Same stash as the feed card: the detail-stated ceiling rides on the
  // match item so the Save link carries it to the workspace.
  if(typeof d.item.awardCeiling==='number'){item.awardCeiling=d.item.awardCeiling;start.dataset.ceiling=String(d.item.awardCeiling);if(signedIn===true)start.href=workspaceGrantUrl(item);}
  awardLoaded={ceiling:d.item.awardCeiling,floor:d.item.awardFloor};eligFull=typeof d.item.eligibility==='string'?d.item.eligibility:'';eligExpanded=false;eligToggle.textContent='Show full eligibility';eligToggle.hidden=eligFull.length<=300;awardShown=true;details.hidden=false;amounts.textContent='Hide award amounts and eligibility';renderAwardDetails();}catch(error){amounts.disabled=false;amounts.textContent='Award amounts and eligibility';card.querySelector('.award-error')?.remove();const err=node('p','Award details could not be loaded. Open the original grant on Grants.gov.');err.className='award-error';card.append(err);}finally{amounts.disabled=false;}};
  const actions=node('div');actions.className='actions';actions.append(original,start,amounts,eligToggle);card.append(actions);box.append(card);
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
  const d=await api({action:'assistant',description,answers,today:localToday()},'grants-opportunities');
  assistantRun={description,answers,matches:d.matches.map(m=>m.item.id),projectName:d.suggestedName,bestMatch:d.matches.length?d.matches[0].item:null};
  $('assistant-project-name').value=d.suggestedName||'';
  $('assistant-project').hidden=false;
  $('assistant-status').textContent=d.matches.length?('Found '+d.matches.length+' matching grant'+(d.matches.length===1?'':'s')+'.'):(d.message||'No matches found.');
  renderAssistantResults(d);
 }catch(error){assistantRun=null;$('assistant-status').textContent=error.message;}
 finally{button.disabled=false;}
};
$('assistant-save-project').onclick=async()=>{
 if(!assistantRun)return;
 const name=$('assistant-project-name').value.trim();
 if(!name){$('assistant-status').textContent='Enter a project name first.';return;}
 assistantRun.projectName=name;
 if(signedIn!==true){location.href='/tools/shredder';return;}
 // E2E #4: saving creates the project directly (with the best match
 // linked and the run attached) instead of only prefilling the
 // workspace form. With no match, or no single writable organization,
 // fall back to the prefill flow, which still works.
 const best=assistantRun.bestMatch;
 if(best){
  $('assistant-status').textContent='Saving this project…';
  const id=await saveGrantProject(best,assistantRun);
  if(id){try{sessionStorage.removeItem('tendercrest.grantAssistantRun');}catch{}location.href='/workspace.html#'+id;return;}
  $('assistant-status').textContent='Could not save directly. Opening the workspace to choose an organization.';
 }
 try{sessionStorage.setItem('tendercrest.grantAssistantRun',JSON.stringify(assistantRun));}catch{/* Private mode: the workspace opens without the saved run. */}
 // With a best match, the fallback prefill carries the opportunity
 // (number, deadline, agency, ceiling) instead of only the title, so the
 // project is created as a grant project with the opportunity linked.
 location.href=best?workspaceGrantUrl(best)+'&assistant=1':'/workspace.html?grant=1&title='+encodeURIComponent(name.slice(0,200))+'&assistant=1';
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
  // Alert settings (Dec 9, 2026, E2E #14): pause/resume and daily or
  // weekly frequency, per search. Pausing stops alert emails without
  // deleting the search; weekly alerts go out on the chosen weekday.
  // The controls post to proposals savedSearchSettings and reload the
  // list, so the row always shows the stored settings.
  const paused=!!s.paused,frequency=s.alert_frequency==='weekly'?'weekly':'daily',weekday=typeof s.alert_weekday==='number'?s.alert_weekday:1;
  const statusLine=node('p',paused?'Alerts paused.':(frequency==='weekly'?('Weekly alerts on '+['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][weekday]+'.'):'Daily alerts.'));
  const pauseBtn=node('button',paused?'Resume alerts':'Pause alerts');pauseBtn.type='button';pauseBtn.className='secondary';
  pauseBtn.onclick=async()=>{pauseBtn.disabled=true;try{await authedCall('proposals',{action:'savedSearchSettings',orgId:$('saved-search-org').value,searchId:s.id,paused:!paused,frequency,weekday:frequency==='weekly'?weekday:null});$('saved-search-status').textContent=paused?'Alerts resumed for "'+s.name+'".':'Alerts paused for "'+s.name+'".';await loadSavedSearches();}catch(error){$('saved-search-status').textContent=error.message;}finally{pauseBtn.disabled=false;}};
  const freqSel=node('select');for(const [value,label] of [['daily','Daily alerts'],['weekly','Weekly alerts']]){const o=node('option',label);o.value=value;if(value===frequency)o.selected=true;freqSel.append(o);}freqSel.setAttribute('aria-label','Alert frequency for '+s.name);
  const weekSel=node('select');for(let d=0;d<7;d++){const o=node('option',['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][d]);o.value=String(d);if(d===weekday)o.selected=true;weekSel.append(o);}weekSel.hidden=frequency!=='weekly';weekSel.setAttribute('aria-label','Weekday for weekly alerts for '+s.name);
  const applySettings=async()=>{const f=freqSel.value,w=Number(weekSel.value);pauseBtn.disabled=true;freqSel.disabled=true;weekSel.disabled=true;try{await authedCall('proposals',{action:'savedSearchSettings',orgId:$('saved-search-org').value,searchId:s.id,paused,frequency:f,weekday:f==='weekly'?w:null});$('saved-search-status').textContent='Alert settings saved for "'+s.name+'".';await loadSavedSearches();}catch(error){$('saved-search-status').textContent=error.message;}finally{pauseBtn.disabled=false;freqSel.disabled=false;weekSel.disabled=false;}};
  freqSel.onchange=()=>{weekSel.hidden=freqSel.value!=='weekly';void applySettings();};
  weekSel.onchange=()=>{void applySettings();};
  row.append(statusLine);
  const runBtn=node('button','Run');runBtn.type='button';runBtn.className='secondary';
  runBtn.onclick=()=>{$('grants-keyword').value=s.keyword||'';$('grants-sort').value=s.filters?.sort==='deadline'?'deadline':'posted';page=0;cursors=[0];void search();$('grants-notices').scrollIntoView();};
  const nameInput=node('input');nameInput.value=s.name;nameInput.maxLength=200;nameInput.setAttribute('aria-label','Name for '+s.name);
  const renameBtn=node('button','Save name');renameBtn.type='button';renameBtn.className='secondary';
  renameBtn.onclick=async()=>{const name=nameInput.value.trim();if(!name){$('saved-search-status').textContent='Enter a name first.';return;}try{await authedCall('proposals',{action:'savedSearchRename',orgId:$('saved-search-org').value,searchId:s.id,name});$('saved-search-status').textContent='Saved search renamed.';await loadSavedSearches();}catch(error){$('saved-search-status').textContent=error.message;}};
  const delBtn=node('button','Delete');delBtn.type='button';delBtn.className='secondary';
  delBtn.onclick=async()=>{if(!await askConfirm('Delete saved search "'+s.name+'"? Future alert emails for this search stop.'))return;try{await authedCall('proposals',{action:'savedSearchDelete',orgId:$('saved-search-org').value,searchId:s.id});$('saved-search-status').textContent='Saved search deleted.';await loadSavedSearches();}catch(error){$('saved-search-status').textContent=error.message;}};
  const actions=node('div');actions.className='actions';actions.append(runBtn,pauseBtn,freqSel,weekSel,nameInput,renameBtn,delBtn);row.append(actions);list.append(row);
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
  $('saved-search-status').textContent='Saved search "'+name+'" added. You will get one daily email when new grants match it. Pause it or switch to weekly alerts from the list below.';
 }catch(error){$('saved-search-status').textContent=error.message;}
};
