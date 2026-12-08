import {api,node}from './free-tools.mjs';
import {truncateWord, nextPageDisabled, daysLeft} from './ui-helpers.mjs';
const $=id=>document.getElementById(id);
let page=0,data=null,run=0;
function sourceDate(value){const d=new Date(value||'');return Number.isNaN(d.getTime())?String(value||'Not supplied'):d.toLocaleDateString();}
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
let signedIn = null; // null = not yet known
async function checkSignedIn() {
 try {
  const {loadAuthConfig} = await import('./auth-journey.mjs');
  const config = await loadAuthConfig();
  const {createClient} = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/+esm');
  const client = createClient(config.url, config.key);
  const {data} = await client.auth.getSession();
  return !!data?.session;
 } catch { return false; }
}
function workspaceGrantUrl(item) {
 // The workspace link carries the close date and the funding agency, so
 // project creation can save the close date as the pipeline deadline and
 // show the agency on the My Grants board. A grant with no close date
 // passes an empty deadline and the user fills it in on the project. The
 // feed placeholder 'Agency not supplied' is not a real agency and is
 // left out instead of being stored.
 const agency=item.agency&&item.agency!=='Agency not supplied'?item.agency:'';
 return '/workspace.html?grant=1&notice=' + encodeURIComponent(item.id) + '&title=' + encodeURIComponent(item.title.slice(0, 200)) + '&deadline=' + encodeURIComponent(item.deadline||'') + '&agency=' + encodeURIComponent(agency);
}
function applyGrantStartHrefs() {
 if (signedIn !== true) return;
 for (const a of document.querySelectorAll('.grant-start')) {
  a.href = '/workspace.html?grant=1&notice=' + encodeURIComponent(a.dataset.notice || '') + '&title=' + encodeURIComponent(a.dataset.title || '') + '&deadline=' + encodeURIComponent(a.dataset.deadline || '') + '&agency=' + encodeURIComponent(a.dataset.agency || '');
 }
}
void checkSignedIn().then((value) => { signedIn = value; applyGrantStartHrefs(); });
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
  const original=node('a','View original grant on Grants.gov');original.href=item.url;original.target='_blank';original.rel='noopener noreferrer';const shred=node('a','Shred this');shred.className='button secondary';shred.href='/tools/shredder?provider=grants&notice='+encodeURIComponent(item.id);
  const start=node('a','Start a grant proposal');start.className='button grant-start';start.dataset.notice=item.id;start.dataset.title=item.title.slice(0,200);start.dataset.deadline=item.deadline||'';start.dataset.agency=item.agency&&item.agency!=='Agency not supplied'?item.agency:'';start.href=signedIn===true?workspaceGrantUrl(item):shred.href;start.onclick=e=>{e.preventDefault();start.textContent='Opening…';grantDestination(item).then(url=>{location.href=url;}).catch(()=>{location.href=shred.href;});};
  const amounts=node('button','Award amounts and eligibility');amounts.type='button';amounts.className='secondary';amounts.onclick=async()=>{amounts.disabled=true;amounts.textContent='Loading award details…';try{const d=await api({action:'detail',notice:item.id},'grants-opportunities');const ceiling=money(d.item.awardCeiling),floor=money(d.item.awardFloor);const lines=[];if(ceiling||floor)lines.push('Award ceiling: '+(ceiling||'not stated')+' · Award floor: '+(floor||'not stated')+'.');else lines.push('No award ceiling or floor in the Grants.gov record.');if(d.item.eligibility)lines.push('Eligibility: '+truncateWord(d.item.eligibility,300));card.append(node('p',lines.join(' ')));amounts.remove();}catch(error){amounts.disabled=false;amounts.textContent='Award amounts and eligibility';card.querySelector('.award-error')?.remove();const err=node('p','Award details could not be loaded. Open the original grant on Grants.gov.');err.className='award-error';card.append(err);}};
  const actions=node('div');actions.className='actions';actions.append(original,shred,start,amounts);card.append(actions);box.append(card);}
 $('grants-previous').disabled=page===0;$('grants-next').disabled=nextPageDisabled(page,data?.total,data?.items?.length);
 $('grants-source-status').textContent=(data?.items?data.items.length+' active opportunities on this page · ':'')+'Updated: '+(data?.checkedAt?new Date(data.checkedAt).toLocaleString():'not available')+(data?.cached?' · Cached response.':'')+' · '+(data?.notice||'')+' Closed grants, grants past their close date, and grants with no close date posted over a year ago are excluded from this list.';
}
async function search(){const current=++run;$('grants-status').textContent='Loading federal grant opportunities…';try{const d=await api({action:'search',keyword:$('grants-keyword').value.trim(),page},'grants-opportunities');if(current!==run)return;data=d;$('grants-status').textContent=d.items.length+' federal grant opportunities on page '+(page+1);render();}catch(error){if(current!==run)return;data=null;$('grants-notices').replaceChildren();$('grants-status').textContent=error.message;$('grants-source-status').textContent='No live grants data is shown. Use the official source, search federal contract opportunities, or paste a funding opportunity into the free shredder.';$('grants-previous').disabled=true;$('grants-next').disabled=true;}}
$('grants-form').onsubmit=e=>{e.preventDefault();page=0;void search();};$('grants-sort').onchange=render;$('grants-previous').onclick=()=>{page--;void search();};$('grants-next').onclick=()=>{page++;void search();};
// A keyword in the URL (?keyword=...) starts the search: the homepage hero
// search box links here with a GET form.
const initialKeyword=new URLSearchParams(location.search).get('keyword');if(initialKeyword)$('grants-keyword').value=initialKeyword.slice(0,100);
void search();
