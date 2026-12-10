import {customerFetch,withTimeout} from './customer-request.mjs';
import {identifyUsage} from './analytics.mjs';
import {validateFile} from './rfp-document.mjs';
import {PACK_KINDS,PACK_OVERRIDE_NONE,buildPackState} from './evidence-pack.mjs';
import {createActionQueue,formatActivityDate,shortId,sourceLineText,knowledgeDocumentStatusText,formatFileSize} from './ui-helpers.mjs';
import {SAMPLE_BADGE} from './sample-library.mjs';
import {askConfirm} from './in-page-confirm.mjs';
const $=id=>document.getElementById(id);
const node=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
const PAGE_SIZE=25,INVITE_KEY='tendercrest.kb.pendingInvite';
let supabase,user,org,role,orgWebsite,epoch=0,timer,source,working=false,overview,searched=false,pendingInvite;
const citations=new Set();
const pages={documents:0,answers:0,activity:0,team:0};
// Guided evidence pack (seed-the-library, slice 2): the Ready documents
// fetched for the pack on each refresh, plus the user's manual
// corrections. Overrides live only in this browser (localStorage, per
// organization); the pack state itself is re-derived from KB data on
// every load, never stored.
let packDocs=[],packOverrides={};
let filters={documents:{},answers:{},activity:{},team:{}},searchState=null;
function message(text,error=false){$('message').textContent=text;$('message').className=error?'error':'';}
function selected(){$('citation-count').textContent=citations.size+' citations selected';}
function resetAnswer(){$('answer-form').reset();$('answer-revision').value='0';citations.clear();selected();for(const input of $('hits').querySelectorAll('input'))input.checked=false;}
const browseIds={documents:['documents','document-pages'],answers:['answers','answer-pages'],activity:['events','activity-pages']};
function setBrowseHidden(kind,hidden){for(const id of browseIds[kind])$(id).hidden=hidden;}
function clearSearch(){for(const id of ['hits','matches','search-documents','search-answers','search-activity','search-pages','search-status'])$(id).replaceChildren();$('approved-matches-title').hidden=true;for(const kind of Object.keys(browseIds))setBrowseHidden(kind,false);$('clear-search').hidden=true;searchState=null;}
function clearOrg(){
 clearTimeout(timer);epoch++;org=null;role=null;orgWebsite=null;source=null;overview=null;searched=false;citations.clear();selected();$('org-workspace').hidden=true;$('stored-website').hidden=true;$('stored-website-url').textContent='';
 packDocs=[];packOverrides={};renderPack();
 for(const id of ['documents','answers','events','source-content','members','invitations','document-pages','answer-pages','activity-pages','team-pages'])$(id).replaceChildren();
 clearSearch();for(const key of Object.keys(pages))pages[key]=0;filters={documents:{},answers:{},activity:{},team:{}};
 for(const id of ['upload-form','website-import-form','search-form','document-filter-form','answer-filter-form','activity-filter-form','team-filter-form','invite-form'])$(id).reset();
 $('sample-status').textContent='';$('sample-remove').disabled=true;
 $('invite-link').value='';$('invite-result').hidden=true;resetAnswer();$('source-dialog').close();guide();
}
function signedOut(){void identifyUsage(null);clearOrg();user=null;$('workspace').hidden=true;$('login').hidden=false;$('organizations').replaceChildren();message('Sign in to access your private organization library.');}
async function session(){
 const {data,error}=await withTimeout(supabase.auth.getSession(),15000,'Sign-in check timed out. Reload to retry.');if(error||!data.session||data.session.user.id!==user?.id){signedOut();throw Error('Sign in again.');}
 const verified=await withTimeout(supabase.auth.getUser(),15000,'Session verification timed out. Reload to retry.');if(verified.error||verified.data.user?.id!==user.id){signedOut();throw Error('Session verification failed. Sign in again.');}void identifyUsage(data.session.access_token);return data.session;
}
async function api(payload){
 const current=epoch,s=await session();const response=await customerFetch('/.netlify/functions/knowledge',{method:'POST',headers:{Authorization:'Bearer '+s.access_token,'Content-Type':'application/json'},body:JSON.stringify(payload)});let result;try{result=await response.json();}catch{throw Error('The service did not return usable data. Reload the page to retry.');}
 if(current!==epoch)throw Error('Account or organization changed.');if(response.status===401)signedOut();if(!response.ok)throw Error(result.error||'Knowledge request failed.');return result;
}
function button(text,fn,secondary=false){const b=node('button',text);b.type='button';if(secondary)b.className='secondary';b.onclick=()=>perform(fn);return b;}
// One action at a time; a click that lands while another action runs is
// queued (latest wins) instead of dropped, and a slow action reports
// "Working…" after 800ms unless it already reported its own progress.
const performQueue=createActionQueue({isBusy:()=>working,setBusy:v=>{working=v;$('workspace').setAttribute('aria-busy',String(v));$('organizations').disabled=v;},notify:t=>message(t),readMessage:()=>$('message').textContent});
async function perform(fn){await performQueue.run(async()=>{try{await fn();}catch(e){message(e.message,true);}});}
function requireOrg(){if(!org)throw Error('Choose or create an organization first.');return org;}
function canAudit(){return ['owner','reviewer'].includes(role);}
function updateRole(value){
 if(role&&role!==value){$('events').replaceChildren();$('search-activity').replaceChildren();$('members').replaceChildren();$('invitations').replaceChildren();$('invite-link').value='';$('invite-result').hidden=true;}
 role=value;$('role').textContent='Your role: '+role;$('upload-form').hidden=!['owner','editor'].includes(role);$('website-import-form').hidden=!['owner','editor'].includes(role);$('import-stored-website').disabled=!['owner','editor'].includes(role);$('sample-load').disabled=!['owner','editor'].includes(role);$('answer-form').hidden=role==='viewer';
 for(const id of ['audit-section','activity-link','activity-filter-label'])$(id).hidden=!canAudit();$('activity-scope').hidden=!canAudit();$('activity-scope').disabled=!canAudit();
 for(const id of ['team-section','team-link'])$(id).hidden=role!=='owner';if(!canAudit()&&$('search-scope').value==='activity')$('search-scope').value='all';
 $('role-help').textContent={owner:'You can upload, search, write and approve answers, inspect activity, and manage team access.',editor:'You can upload and edit answers. Ask an owner or reviewer to approve a saved draft.',reviewer:'You can search, edit and approve answers, and inspect activity. Ask an owner or editor to upload new evidence.',viewer:'You can read and search shared sources and answers. Ask the owner if you need editing access.'}[role]||'';
 guide();searchMode();
}
function guide(){
 const ready=overview?.ready||0,answers=overview?.answers||0,approved=overview?.approved||0;
 $('guide-summary').textContent=!org?'Create an organization above, or accept an invitation, to unlock the library.':ready===0?'Start with one source. Once it is ready, find a quotation and save a cited answer.':`${ready} ready source${ready===1?'':'s'} · ${answers} answer${answers===1?'':'s'} · ${approved} approved. Use the sections below to keep building your library.`;
 const steps=[['step-organization',!!org],['step-upload',ready>0],['step-search',searched],['step-approve',role==='editor'||role==='viewer'?answers>0:approved>0]];
 for(const [id,done] of steps)$(id).classList.toggle('complete',done);
 $('step-upload').querySelector('a').textContent=['reviewer','viewer'].includes(role)?'2. Review shared sources':'2. Upload and index a source';
 $('step-approve').querySelector('a').textContent=role==='viewer'?'4. Read shared answers':role==='editor'?'4. Save a draft for review':'4. Save and approve an answer';
}
// Links inside #getting-started (including the pack's "upload it" links,
// which are rendered later) must not navigate before an organization is
// chosen; the guard explains and focuses the organization field instead.
function guardGuideLink(a){a.onclick=e=>{if(!org&&a.getAttribute('href')!=='#organization-section'){e.preventDefault();message('Create or choose an organization first.');$('org-name').focus();}};}
function packOverrideKey(){return 'tendercrest.kb.packOverrides.v1.'+org;}
function loadPackOverrides(){
 packOverrides={};if(!org)return;
 try{const parsed=JSON.parse(localStorage.getItem(packOverrideKey())||'null');if(parsed&&typeof parsed==='object')for(const [id,value] of Object.entries(parsed))if(typeof value==='string')packOverrides[id]=value;}catch{/* Private mode: corrections last for this page only. */}
}
function savePackOverrides(){try{localStorage.setItem(packOverrideKey(),JSON.stringify(packOverrides));}catch{/* Private mode: corrections last for this page only. */}}
function packCanOverride(){return ['owner','editor'].includes(role);}
// "Mark this document as…" — the manual correction for a misclassified
// source. Auto-detect clears the correction; "Not part of the pack"
// excludes the document. The change re-renders the checklist from the
// same derived sources, so the correction is visible immediately.
function packOverrideControl(docId){
 const wrap=node('span');wrap.className='pack-override';
 const label=node('label','Mark this document as: '),select=node('select');
 const auto=node('option','Auto-detect');auto.value='';select.append(auto);
 for(const kind of PACK_KINDS){const option=node('option',kind.label);option.value=kind.id;select.append(option);}
 const none=node('option','Not part of the pack');none.value=PACK_OVERRIDE_NONE;select.append(none);
 select.value=packOverrides[docId]||'';
 select.onchange=()=>{const value=select.value;if(value)packOverrides[docId]=value;else delete packOverrides[docId];savePackOverrides();renderPack();};
 label.append(select);wrap.append(label);return wrap;
}
function renderPack(){
 const list=$('pack-list');if(!list)return;
 if(!org){
  $('pack-summary').textContent='Create an organization above, or accept an invitation, to see which of the five are already in your library.';
  $('pack-next').hidden=true;list.replaceChildren();$('pack-unknown').hidden=true;return;
 }
 const state=buildPackState(packDocs.map(d=>({id:d.id,fileName:d.file_name,status:d.status,text:d.packSample})),packOverrides);
 $('pack-summary').textContent=state.complete?'Evidence pack complete: all five documents are in your library.':state.presentCount+' of '+state.total+' evidence-pack documents are in your library.';
 const nextEl=$('pack-next');nextEl.replaceChildren();
 if(state.complete){nextEl.append(node('strong','Evidence pack complete. '),document.createTextNode('All five documents are Ready in your library.'));}
 else{
  const kind=PACK_KINDS.find(k=>k.id===state.next);
  nextEl.append(node('strong','Next: upload your '+kind.label.toLowerCase()+'. '));
  const a=node('a','Go to the upload form');a.href='#documents-section';guardGuideLink(a);nextEl.append(a);
 }
 nextEl.hidden=false;
 list.replaceChildren();
 for(const kind of PACK_KINDS){
  const docs=state.byKind[kind.id],li=node('li');
  if(docs.length)li.className='covered';
  li.append(node('strong',kind.label+(docs.length?' — covered':' — missing')),node('p',kind.example));
  if(docs.length){
   for(const doc of docs){
    li.append(node('p','Covered by '+doc.fileName+(doc.basis==='override'?' (marked by you)':doc.basis==='content'?' (matched from its text)':' (matched from its filename)')+'.'));
    if(packCanOverride())li.append(packOverrideControl(doc.id));
   }
  }else{
   const a=node('a','Upload it');a.href='#documents-section';guardGuideLink(a);li.append(a);
  }
  list.append(li);
 }
 const unknownBox=$('pack-unknown');
 if(packCanOverride()&&state.unknown.length){
  unknownBox.hidden=false;
  $('pack-unknown-summary').textContent='Unclassified Ready sources ('+state.unknown.length+') — mark one as part of the pack';
  const ul=$('pack-unknown-list');ul.replaceChildren();
  for(const doc of state.unknown){const li=node('li',doc.fileName+' ');li.append(packOverrideControl(doc.id));ul.append(li);}
 }else unknownBox.hidden=true;
}
// Derives the pack from the org's Ready sources on every refresh: the
// Ready document list (up to 200, newest first) plus one excerpts page
// for short content samples — the lowest-ordinal chunk per document, at
// most 2,000 characters. Documents beyond the first excerpts page, or
// without a sampled chunk, still classify from filename; that is the
// deterministic fallback, and the override covers the rest. A failure
// here never breaks the library itself: the pack shows the error inline
// and the documents, search, and answers keep working.
async function updatePack(){
 if(!org){packDocs=[];renderPack();return;}
 try{
  const docs=[];
  for(let page=0;page<4;page++){
   const result=await api({action:'browse',orgId:org,kind:'documents',status:'Ready',page,pageSize:50});
   docs.push(...result.items);
   if(!result.hasMore)break;
  }
  const samples=new Map();
  const excerpts=await api({action:'browse',orgId:org,kind:'excerpts',page:0,pageSize:50});
  for(const chunk of excerpts.items||[]){
   if(!chunk||typeof chunk.document_id!=='string'||typeof chunk.content!=='string')continue;
   const prev=samples.get(chunk.document_id);
   if(!prev||(Number.isInteger(chunk.ordinal)&&chunk.ordinal<prev.ordinal))samples.set(chunk.document_id,{ordinal:chunk.ordinal,content:chunk.content});
  }
  packDocs=docs.map(d=>({...d,packSample:samples.has(d.id)?samples.get(d.id).content.slice(0,2000):undefined}));
  renderPack();
 }catch(e){
  $('pack-summary').textContent='Could not check the evidence pack: '+e.message;
  $('pack-next').hidden=true;$('pack-list').replaceChildren();$('pack-unknown').hidden=true;
 }
}
async function organizations(selectedOrg){
 const data=await api({action:'organizations'});$('organizations').replaceChildren(node('option','Choose an organization'));$('organizations').firstChild.value='';
 for(const item of data.organizations){const option=node('option',item.kb_organizations.name);option.value=item.org_id;option.dataset.role=item.role;option.dataset.website=item.kb_organizations.website||'';$('organizations').append(option);}
 const selection=selectedOrg&&data.organizations.some(o=>o.org_id===selectedOrg)?selectedOrg:data.organizations.length===1?data.organizations[0].org_id:'';
 if(selection){$('organizations').value=selection;await choose();}else guide();
}
async function choose(){const value=$('organizations').value,selectedRole=$('organizations').selectedOptions[0]?.dataset.role;clearOrg();if(!value)return;org=value;orgWebsite=$('organizations').selectedOptions[0]?.dataset.website||null;loadPackOverrides();
 if(orgWebsite){$('stored-website-url').textContent=orgWebsite;$('stored-website').hidden=false;$('website-url').value=orgWebsite;}
 $('org-workspace').hidden=false;updateRole(selectedRole);await refresh();}
// Website import (seed-the-library slice 1): the server fetches the public
// pages and registers each as a TXT source through the normal pipeline, so
// imported pages appear below as Uploaded/Processing and then Ready, and
// are usable as evidence only through the normal approve flow. Re-importing
// the same URL reports the unchanged pages as already imported instead of
// duplicating them.
async function importWebsite(url){
 if(!url)throw Error('Enter a company website URL first.');
 if(!$('website-consent').checked)throw Error('Tick the consent box in the website import form, then import.');
 const result=await api({action:'websiteImport',orgId:requireOrg(),url,consent:true});
 const fresh=result.imported.filter(i=>!i.alreadyImported).length,existing=result.imported.length-fresh;
 message(`Website import queued: ${fresh} new page${fresh===1?'':'s'}, ${existing} already imported${result.skipped.length?`, ${result.skipped.length} page${result.skipped.length===1?'':'s'} skipped`:''}. Sources will appear as Ready when indexing finishes.`);
 await refresh();
}
function citationLabel(c){const line=sourceLineText(c);return (c.file_name||'Source')+(line?' · '+line:'');}
async function viewSource(id){const data=await api({action:'source',orgId:requireOrg(),documentId:id});source=data.document;$('source-content').replaceChildren();if(Number.isInteger(data.totalChunks)&&data.chunks.length<data.totalChunks)$('source-content').append(node('p',`Showing ${data.chunks.length} of ${data.totalChunks} excerpts`));for(const chunk of data.chunks)$('source-content').append(node('p',citationLabel({...chunk,file_name:source.file_name})),node('blockquote',chunk.content));for(const warning of source.warnings||[])$('source-content').append(node('p','Warning: '+warning));$('source-dialog').showModal();}
function paginate(id,data,load,label='results'){
 const container=$(id);container.replaceChildren();const previous=button('Previous',()=>load(data.page-1),true),next=button('Next',()=>load(data.page+1),true);previous.disabled=data.page===0;next.disabled=!data.hasMore;
 container.append(previous,node('span',`Page ${data.page+1}${Number.isInteger(data.total)?` · ${data.total} ${label}`:''}`),next);
}
function empty(container,text){container.append(node(container.tagName==='UL'?'li':'p',text));container.lastChild.className='empty';}
function renderDocuments(items,container){
 container.replaceChildren();if(!items.length){empty(container,'No documents match. Adjust the filters or upload your first source.');return;}
 for(const d of items){const size=formatFileSize(d.size_bytes);const li=node('li');li.append(node('span',d.file_name+(size?' ('+size+')':'')+' — '+knowledgeDocumentStatusText(d)));
  // Sample library (Slice 3): sample sources carry a badge everywhere
  // they appear, so fictional demo content is never mistaken for real
  // company evidence. The flag comes from the is_sample column.
  if(d.is_sample){const badge=node('span',SAMPLE_BADGE);badge.className='badge sample';li.append(badge,node('span',' Fictional demo data — never submittable as real evidence.'));}
  for(const w of d.warnings||[])li.append(node('p','Review warning: '+w));
  // Dec 9, 2026 mobile workspace audit #4: the action buttons used to
  // sit inline right after the status text with no gap, abutting (and
  // appearing to cover) its final character. They live in their own
  // wrapping row now (.doc-actions), so they can never touch the text.
  const actions=node('div');actions.className='doc-actions';
  if(d.status==='Ready')actions.append(button('Verify source',()=>viewSource(d.id)));
  if(['Uploaded','Processing','Failed'].includes(d.status)&&['owner','editor'].includes(role))actions.append(button('Process / retry',async()=>{if(!$('consent').checked)throw Error('Tick the consent box in the upload form above, then use Process / retry.');await process(d.id);await refresh();}));
  if(d.status!=='Archived'&&['owner','editor'].includes(role))actions.append(button('Archive',async()=>{if(!await askConfirm('Archive this source and revoke dependent approvals?'))return;await api({action:'archive',orgId:org,documentId:d.id});clearSearch();resetAnswer();await refresh();},true));
  if(actions.children.length)li.append(actions);
  container.append(li);
 }
}
function editAnswer(a){$('answer-id').value=a.id;$('answer-revision').value=String(a.revision);$('answer-question').value=a.question;$('answer-text').value=a.answer;citations.clear();for(const c of a.kb_answer_citations||[])citations.add(c.chunk_id);selected();for(const input of $('hits').querySelectorAll('input'))input.checked=citations.has(input.dataset.chunk);$('answer-section').scrollIntoView();$('answer-question').focus();}
function renderAnswers(items,container){
 container.replaceChildren();if(!items.length){empty(container,'No answers match. Search for source quotations to create a cited draft.');return;}
 for(const a of items){const approved=a.approved_revision===a.revision;const li=node('li');li.append(node('strong',a.question+' — '));const badge=node('span',(approved?'Approved':'Draft')+' revision '+a.revision);badge.className='badge'+(approved?'':' draft');li.append(badge,node('p',a.answer));
  if(a.is_sample){const sampleBadge=node('span',SAMPLE_BADGE);sampleBadge.className='badge sample';li.append(sampleBadge,node('p','Fictional demo data — never submittable as real evidence.'));}
  if(a.sources_ready===false){li.append(node('p','A cited source is unavailable. This answer cannot be approved until its citations are updated. Remove the unavailable citations, or use Edit draft to replace them with a quotation from a ready source.'));if(role!=='viewer')li.append(button('Remove unavailable citations',async()=>{const r=await api({action:'answerRepair',orgId:org,id:a.id});clearSearch();await refresh();message(r.remaining>0?('Removed '+r.removed+' unavailable citation'+(r.removed===1?'':'s')+'. '+r.remaining+' remain; the answer can now be approved.'):'Removed '+r.removed+' unavailable citation'+(r.removed===1?'':'s')+'. No citations remain, so re-cite the answer from a ready source before approving it.');},true));}
  if(role!=='viewer')li.append(button('Edit draft',()=>editAnswer(a),true));
  // Reusable answers library (Feature 6): save an approved answer to
  // My answers with its current category and review date. The promote
  // call keeps both when they are null, so this click never resets a
  // category set on the workspace.
  if(approved&&role!=='viewer')li.append(button('Save to My answers',async()=>{await api({action:'libraryPromote',orgId:org,answerId:a.id,category:null,reviewAt:null});message('Saved to My answers. Manage it on the proposal workspace.');},true));
  if(canAudit()&&!approved&&a.sources_ready!==false)li.append(button('Approve saved revision',async()=>{await api({action:'approve',orgId:org,id:a.id,revision:a.revision});clearSearch();await refresh();}));
  container.append(li);
 }
}
function renderEvents(items,container){container.replaceChildren();if(!items.length){empty(container,'No activity matches these filters.');return;}for(const e of items)container.append(node('li',formatActivityDate(e.created_at)+' — '+e.action+(e.revision!=null?' · revision '+e.revision:'')+(e.actor_id?' · actor '+shortId(e.actor_id):'')+(e.target_id?' · target '+shortId(e.target_id):'')));}
function renderHits(items){$('hits').replaceChildren();if(!items.length){empty($('hits'),'No ready source quotations match this search. Answers are searched separately, so a matching answer can still be listed.');return;}for(const c of items){const box=node('div');box.className='hit';const label=node('label'),input=node('input');input.type='checkbox';input.dataset.chunk=c.id;input.checked=citations.has(c.id);input.disabled=role==='viewer';input.onchange=()=>{if(input.checked&&citations.size>=10){input.checked=false;message('Select no more than ten citations.',true);return;}input.checked?citations.add(c.id):citations.delete(c.id);selected();};label.append(input,node('span',citationLabel(c)));box.append(label,node('blockquote',c.content));if(c.isSample){const badge=node('span',SAMPLE_BADGE);badge.className='badge sample';box.append(badge,node('span',' Fictional demo data.'));}box.append(button('Verify original',()=>viewSource(c.document_id),true));$('hits').append(box);}}
function renderMatches(items){$('matches').replaceChildren();$('approved-matches-title').hidden=false;for(const a of items){const item=node('article');item.append(node('h4',a.question),node('p',a.answer),node('p','Human-approved revision '+a.revision));if(a.isSample){const badge=node('span',SAMPLE_BADGE);badge.className='badge sample';item.append(badge,node('p','Fictional demo data — never submittable as real evidence.'));}for(const c of a.citations||[])item.append(node('p',citationLabel(c)),node('blockquote',c.quote));$('matches').append(item);}if(!items.length)empty($('matches'),'No approved answer matches these sources. Drafts are excluded here.');}
async function browse(kind,page=pages[kind]){
 const result=await api({action:'browse',orgId:requireOrg(),kind,page,pageSize:PAGE_SIZE,...filters[kind]});
 if(page>0&&!result.items.length){pages[kind]=Math.max(0,Math.ceil(result.total/PAGE_SIZE)-1);return browse(kind,pages[kind]);}
 pages[kind]=result.page;const target={documents:'documents',answers:'answers',activity:'events'}[kind];({documents:renderDocuments,answers:renderAnswers,activity:renderEvents}[kind])(result.items,$(target));
 paginate({documents:'document-pages',answers:'answer-pages',activity:'activity-pages'}[kind],result,p=>browse(kind,p),kind==='activity'?'events':kind);return result;
}
async function refresh(){
 clearTimeout(timer);overview=await api({action:'overview',orgId:requireOrg()});updateRole(overview.role);
 // E2E #19: the Members list stayed empty until "Search team" was
 // clicked, because nothing loaded it on open. Owners see it on open;
 // a later refresh skips the reload while the list is already shown.
 if(role==='owner'&&!$('members').children.length)void loadTeam();
 const [documents]=await Promise.all([browse('documents'),browse('answers')]);guide();await updatePack();await sampleStatus();
 // The queued banner promises the source "will appear as Ready"; once every
 // document has reached a terminal state and one has Failed, that promise is
 // false and the banner must not keep standing next to the Failed row.
 if(overview.processing===0&&documents.items.some(d=>d.status==='Failed')&&$('message').textContent.startsWith('Background job queued'))message('');
 if(overview.processing>0)timer=setTimeout(()=>perform(refresh),7000);
}
async function sampleStatus(){
 // A missing is_sample column (migration not applied yet) fails here
 // and is swallowed: the section simply stays blank until the
 // migration lands, and refresh() keeps working.
 try{
  const data=await api({action:'sampleStatus',orgId:requireOrg()});
  $('sample-status').textContent=data.loaded?('Sample library loaded: '+data.documents.length+' sample source'+(data.documents.length===1?'':'s')+' · '+data.answers.length+' sample answer'+(data.answers.length===1?'':'s')+'. Sample content is labeled everywhere and can never be submitted as a real proposal.'):'No sample library loaded. Load one to try a full draft with fictional demo data.';
  $('sample-remove').disabled=!data.loaded||!['owner','editor'].includes(role);
 }catch{$('sample-status').textContent='';$('sample-remove').disabled=true;}
}
async function process(documentId){const result=await api({action:'process',orgId:requireOrg(),documentId,consent:true});message(result.done?'Source is already indexed.':result.dispatchPending?'Job saved; dispatch unconfirmed. Use Process / retry to resume the same job.':'Background job queued. Your source will appear as Ready when indexing finishes.');}
function searchMode(){
 const scope=$('search-scope').value,semantic=scope==='semantic';$('query').required=semantic;
 $('search-help').textContent=semantic?'AI search sends your question to the embedding provider. It searches only ready sources; linked approved answers are shown separately.':'Text search stays in your library and does not call the embedding provider. Leave the query empty to browse.';
 $('search-document-status').disabled=semantic||['answers','activity'].includes(scope);$('search-answer-status').disabled=semantic||['documents','excerpts','activity'].includes(scope);
 $('search-file-type').disabled=['answers','activity'].includes(scope);$('search-activity-action').disabled=semantic||!['all','activity'].includes(scope)||!canAudit();
}
function searchOptions(){return {scope:$('search-scope').value,query:$('query').value.trim(),documentStatus:$('search-document-status').value,fileType:$('search-file-type').value,answerStatus:$('search-answer-status').value,activityAction:$('search-activity-action').value.trim(),from:$('search-from').value,to:$('search-to').value};}
async function runSearch(page=0){
 if(!searchState)return;for(const kind of Object.keys(browseIds))setBrowseHidden(kind,false);const args={...searchState,page,pageSize:PAGE_SIZE,orgId:requireOrg()};const semantic=args.scope==='semantic';
 const result=await api(semantic?{action:'semantic',orgId:org,query:args.query,fileType:args.fileType,from:args.from,to:args.to,page,pageSize:25}:{action:'find',...args});
 for(const id of ['search-documents','search-answers','search-activity','hits','matches'])$(id).replaceChildren();$('approved-matches-title').hidden=true;
 if(semantic){renderHits(result.chunks);renderMatches(result.answers);if(result.chunks.length)setBrowseHidden('documents',true);if(result.answers.length)setBrowseHidden('answers',true);$('search-status').textContent=`${result.total} matching ready excerpts. AI search never returns drafts as approved answers.`;}
 else{
  const names={documents:'Document filenames',answers:'Answer text — drafts are labeled',activity:'Audit activity'};
  for(const kind of ['documents','answers','activity'])if(result.groups[kind]){const container=$('search-'+kind),group=result.groups[kind],list=node('ul');container.append(node('h3',names[kind]+` (${group.total})`),list);({documents:renderDocuments,answers:renderAnswers,activity:renderEvents}[kind])(group.items,list);if(group.total>0)setBrowseHidden(kind,true);}
  if(result.groups.excerpts)renderHits(result.groups.excerpts.items);
  $('search-status').textContent=Object.values(result.groups).some(g=>g.total>0)?'Matches are grouped by type. Each page shows up to 25 per group.':'No matches. Try fewer words, different filters, or AI search for meaning.';
 }
 $('clear-search').hidden=false;searched=true;guide();paginate('search-pages',result,p=>runSearch(p),'excerpts');
}
async function loadTeam(page=pages.team){
 $('members').replaceChildren();empty($('members'),'Loading team…');$('invitations').replaceChildren();empty($('invitations'),'Loading invitations…');
 let result;try{result=await api({action:'team',orgId:requireOrg(),query:filters.team.query||'',page,pageSize:PAGE_SIZE});}catch(e){$('members').replaceChildren();empty($('members'),'Could not load team: '+e.message);$('invitations').replaceChildren();empty($('invitations'),'Could not load team: '+e.message);return;}
 pages.team=result.page;$('members').replaceChildren();$('invitations').replaceChildren();
 if(!result.members.length)empty($('members'),'No matching members.');
 for(const m of result.members){const li=node('li',`${m.email} — ${m.role} — ${m.active?'Active':'Inactive'}`);
  if(m.role==='owner')li.append(node('p','Owner access is protected.'));
  else{
   const controls=node('div');controls.className='member-controls';const label=node('label','Role'),select=node('select');
   for(const value of ['viewer','editor','reviewer']){const option=node('option',value);option.value=value;select.append(option);}select.value=m.role;label.append(select);
   const activeLabel=node('label'),active=node('input');active.type='checkbox';active.checked=m.active;activeLabel.className='check';activeLabel.append(active,document.createTextNode('Active access'));
   controls.append(label,activeLabel,button('Save member',async()=>{if(m.active&&!active.checked&&!await askConfirm('Deactivate '+m.email+'? Future organization access will stop.'))return;await api({action:'memberUpdate',orgId:org,userId:m.user_id,role:select.value,active:active.checked});await loadTeam();message('Membership updated. Changes apply to future requests immediately.');}));li.append(controls);
  }
  $('members').append(li);
 }
 if(!result.invitations.length)empty($('invitations'),'No matching invitations.');
 for(const i of result.invitations){const li=node('li',`${i.email} — ${i.role} — ${i.state} — expires ${new Date(i.expires_at).toLocaleString()}`);if(i.state==='Pending')li.append(button('Revoke invitation',async()=>{await api({action:'inviteRevoke',orgId:org,id:i.id});$('invite-link').value='';$('invite-result').hidden=true;await loadTeam();message('Invitation revoked. Its link can no longer be accepted.');},true));$('invitations').append(li);}
 paginate('team-pages',result,p=>loadTeam(p),'members');
}
function clearInviteFragment(){if(new URLSearchParams(location.hash.slice(1)).has('invite'))history.replaceState(null,'',location.pathname+location.search);}
function rememberInvitation(){
 const fragment=new URLSearchParams(location.hash.slice(1)),token=fragment.get('invite');
 // Validate before touching the address bar: an invalid link must stay
 // visible so it can be re-checked or re-shared, and a failed preview must
 // not strand the user without the link either. The fragment is cleared
 // only after a successful preview or acceptance (see below).
 if(token){if(!/^[a-f0-9]{64}$/.test(token)){message('Invalid invitation link.',true);return;}pendingInvite=token;try{sessionStorage.setItem(INVITE_KEY,JSON.stringify({token,time:Date.now()}));}catch{/* Reopen the link after signing in if browser storage is unavailable. */}}
 if(!pendingInvite)try{const stored=JSON.parse(sessionStorage.getItem(INVITE_KEY)||'null');if(stored&&/^[a-f0-9]{64}$/.test(stored.token)&&Date.now()-stored.time<7*86400000)pendingInvite=stored.token;else sessionStorage.removeItem(INVITE_KEY);}catch{/* No invitation stored. */}
}
function forgetInvitation(){pendingInvite=null;try{sessionStorage.removeItem(INVITE_KEY);}catch{/* Storage is optional. */}$('invitation-section').hidden=true;}
async function previewInvitation(){
 if(!pendingInvite)return;
 $('invitation-section').hidden=false;$('accept-invitation').disabled=true;
 try{const invitation=await api({action:'invitePreview',token:pendingInvite});$('invitation-details').textContent=invitation.accepted?`You already belong to ${invitation.name}.`:`Join ${invitation.name} as ${invitation.role}. This invitation is bound to your verified email.`;$('accept-invitation').disabled=false;clearInviteFragment();}
 catch(e){$('invitation-details').textContent=e.message;message('Could not open invitation. You can sign out to switch email accounts, or ask the owner for a new link.',true);}
}
$('organizations').onchange=()=>perform(choose);
$('org-form').onsubmit=e=>{e.preventDefault();perform(async()=>{const result=await api({action:'bootstrap',name:$('org-name').value});await organizations(result.id);message(result.existing?('You already own "'+result.name+'". One account owns one organization. To join another, ask its owner for an invitation.'):'Organization ready. Upload a source to begin.');});};
for(const a of $('getting-started').querySelectorAll('a'))guardGuideLink(a);
$('upload-form').onsubmit=e=>{e.preventDefault();perform(async()=>{
 const organization=requireOrg(),file=$('file').files[0];if(!file||!$('consent').checked)throw Error('Select a file and confirm processing consent.');const {extension,mime}=validateFile(file),current=epoch;
 const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());if(current!==epoch)throw Error('Organization changed.');const sha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
 const {document}=await api({action:'register',orgId:organization,name:file.name,extension,mime,size:file.size,sha256});
 if(document.status==='Uploaded'){await session();const uploaded=await supabase.storage.from('kb-documents').upload(document.storage_path,file,{contentType:mime,upsert:false});if(current!==epoch)throw Error('Organization changed.');if(uploaded.error&&!['409','Duplicate'].includes(String(uploaded.error.statusCode))&&uploaded.error.error!=='Duplicate')throw Error('Upload failed. Retry the same file; metadata will be reused.');}
 pages.documents=0;filters.documents={};$('document-filter-form').reset();await process(document.id);await refresh();
});};
$('website-import-form').onsubmit=e=>{e.preventDefault();perform(async()=>{await importWebsite($('website-url').value.trim());});};
$('import-stored-website').onclick=()=>perform(async()=>{await importWebsite(orgWebsite);});
$('refresh').onclick=()=>perform(refresh);
$('sample-load').onclick=()=>perform(async()=>{const r=await api({action:'sampleLoad',orgId:requireOrg()});clearSearch();await refresh();message(r.existing?'Sample library was already loaded.':('Sample library loaded: '+r.documents.length+' sample sources and '+r.answers.length+' sample answers. Every item is labeled SAMPLE and can be drafted, never submitted.'));});
$('sample-remove').onclick=()=>perform(async()=>{if(!await askConfirm('Remove the sample library? All sample sources and answers are deleted, their evidence mappings are rejected in your projects, and sample-drafted sections go back for regeneration. Your real sources and answers are untouched.'))return;const r=await api({action:'sampleRemove',orgId:requireOrg()});clearSearch();resetAnswer();await refresh();message('Sample library removed: '+r.removedDocuments.length+' sample source'+(r.removedDocuments.length===1?'':'s')+' and '+r.removedAnswers+' sample answer'+(r.removedAnswers===1?'':'s')+' deleted'+(r.projectsUpdated?' · '+r.projectsUpdated+' project'+(r.projectsUpdated===1?'':'s')+' updated':'')+'.');});
$('document-filter-form').onsubmit=e=>{e.preventDefault();perform(async()=>{pages.documents=0;filters.documents={query:$('document-query').value,status:$('document-status').value,fileType:$('document-type').value};await browse('documents');});};
$('answer-filter-form').onsubmit=e=>{e.preventDefault();perform(async()=>{pages.answers=0;filters.answers={query:$('answer-query').value,status:$('answer-status').value};await browse('answers');});};
$('activity-filter-form').onsubmit=e=>{e.preventDefault();perform(async()=>{pages.activity=0;filters.activity={query:$('activity-query').value,from:$('activity-from').value,to:$('activity-to').value};await browse('activity');});};
$('search-scope').onchange=searchMode;
$('reset-search-filters').onclick=()=>{for(const id of ['search-document-status','search-file-type','search-answer-status','search-activity-action','search-from','search-to'])$(id).value='';};
$('search-form').onsubmit=e=>{e.preventDefault();perform(async()=>{searchState=searchOptions();await runSearch(0);});};
$('clear-search').onclick=()=>{clearSearch();searched=false;guide();};
$('clear-citations').onclick=()=>{citations.clear();selected();for(const input of $('hits').querySelectorAll('input'))input.checked=false;};
$('new-answer').onclick=resetAnswer;
$('answer-form').onsubmit=e=>{e.preventDefault();perform(async()=>{if(!citations.size)throw Error('Select at least one citation first.');await api({action:'saveAnswer',orgId:requireOrg(),id:$('answer-id').value||null,revision:Number($('answer-revision').value),question:$('answer-question').value,answer:$('answer-text').value,chunkIds:[...citations]});resetAnswer();clearSearch();pages.answers=0;filters.answers={};$('answer-filter-form').reset();await refresh();message('Draft saved. Any previous approval was cleared.');});};
$('team-link').onclick=()=>perform(()=>loadTeam());
$('team-filter-form').onsubmit=e=>{e.preventDefault();perform(async()=>{pages.team=0;filters.team={query:$('team-query').value};await loadTeam();});};
$('invite-form').onsubmit=e=>{e.preventDefault();perform(async()=>{const result=await api({action:'inviteCreate',orgId:requireOrg(),email:$('invite-email').value,role:$('invite-role').value});$('invite-link').value=new URL('/knowledge.html#invite='+result.token,location.origin).href;$('invite-expiry').textContent='Expires '+new Date(result.expires_at).toLocaleString()+'. Share privately with the invited person.';$('invite-result').hidden=false;await loadTeam();message('Invitation link created. No email has been sent.');});};
$('copy-invite').onclick=()=>perform(async()=>{if(!$('invite-link').value)return;try{await navigator.clipboard.writeText($('invite-link').value);message('Invitation link copied.');}catch{$('invite-link').focus();$('invite-link').select();message('Select and copy the invitation link from the field above.');}});
$('accept-invitation').onclick=()=>perform(async()=>{if(!pendingInvite)return;const result=await api({action:'inviteAccept',token:pendingInvite});forgetInvitation();clearInviteFragment();await organizations(result.org_id);message('Invitation accepted. Your organization access is ready.');});
$('dismiss-invitation').onclick=forgetInvitation;
$('close-source').onclick=()=>$('source-dialog').close();
$('download').onclick=()=>perform(async()=>{if(!source)throw Error('Open a source first.');const current=epoch,doc=source;await session();const {data,error}=await supabase.storage.from('kb-documents').download(doc.storage_path);if(current!==epoch)throw Error('Organization changed.');if(error)throw Error('Private original is unavailable.');const url=URL.createObjectURL(data),a=node('a');a.href=url;a.download=doc.file_name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);});
rememberInvitation();
(async()=>{let slow;try{
 const response=await fetch('/.netlify/functions/knowledge-config',{signal:AbortSignal.timeout(15000)});let config;try{config=await response.json();}catch{throw Error('The service did not return usable data. Reload the page to retry.');}if(!response.ok||!config.enabled)throw Error('Knowledge base is not enabled for this deployment.');
 const {createClient}=await withTimeout(import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/+esm'),20000,'The sign-in service could not load. Check your connection and reload.');supabase=createClient(config.url,config.key);supabase.auth.onAuthStateChange((event,s)=>{if(event==='SIGNED_OUT'||(user&&s?.user.id!==user.id))signedOut();});
 const {data}=await withTimeout(supabase.auth.getSession(),15000,'Sign-in check timed out. Reload to retry.');if(!data.session){signedOut();return;}const verified=await withTimeout(supabase.auth.getUser(),15000,'Session verification timed out. Reload to retry.');if(verified.error)throw Error('Sign in again.');user=verified.data.user;$('workspace').hidden=false;$('login').hidden=true;
 slow=setTimeout(()=>message('Still loading your library. If this does not resolve, reload the page.'),15000);await organizations();await perform(previewInvitation);clearTimeout(slow);if(!pendingInvite)message('Choose a section below or follow the getting-started checklist.');
}catch(e){clearTimeout(slow);message(e.message,true);}})();
