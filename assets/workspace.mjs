import {customerFetch,withTimeout} from './customer-request.mjs';
import {resolveAuthChange} from './auth-journey.mjs';
import {identifyUsage} from './analytics.mjs';
import {enhancementUI} from './customer-workspace.mjs';
import {uploadRfp} from './private-rfp-upload.mjs';
import {filterReadinessItems,readinessStatusLabels,readinessKindLabels,requiredForms} from './readiness-model.mjs';
import {createActionQueue,truncate,isNeedsInputOnly,draftNoTextMessage,partitionJobs,dedupeDraftJobs,matchEvidenceOutcome,matchEvidenceMessage,evidenceSupportValue,matchOutcomeSurvivesTabChange,suggestedEvidenceSummary,sendReadinessGate,projectLinkedAnalyses,savedAnalysisLabel,autoSizeTextarea,countText,formatFileSize,formatWarningReview,checklistCountsLine,formatActivityDate,shortId,sourceLineText,searchListItems,paginateList,pageRangeText,groupEvidenceGaps,sectionGroupSummary,readableBlocker,blockerSearchText,blockerBreakdownLine,memberLabel,sourceNeedsReview,sourceReviewNote,requirementSourceNeedsReview,mergeablePairs,pipelineCountdown,nextPipelineTask,PIPELINE_TASK_TYPES,pipelineTaskType,buildGrantsCsv,ANSWER_CATEGORIES,answerCategory,shredRerunMessage,boardProgressLine} from './ui-helpers.mjs';
import {sampleBlockers,sampleBlockerMessage,SAMPLE_NOTE} from './sample-library.mjs';
import {amendmentKindLabels,amendmentChangeTypeLabels,amendmentChangeStatusLabels,amendmentCounts} from './amendment-model.mjs';
import {askConfirm} from './in-page-confirm.mjs';
const $=id=>document.getElementById(id),node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
// Section titles are truncated requirement text, so 162 of them blur together.
// Carry the first linked requirement code in picker labels, and let the
// Studio filter match the full linked requirement text and codes, not
// just the truncated title.
const sectionOptionLabel=(x,st)=>{const first=(x.requirementIds||[]).map(id=>st.requirements.find(r=>r.id===id)).find(r=>r&&r.stableId);return (first?first.stableId+' · ':'')+x.title;};
const sectionSearchText=(x,st)=>[x.title,x.status,...(x.requirementIds||[]).map(id=>{const r=st.requirements.find(r=>r.id===id);return r?[r.stableId||r.id,r.text].join(' '):'';})].join(' ');
let projectQuery='',orgFilter='',myOrgs=[];
let reqListQuery='',reqListStatus='',reqListPage=0,evListQuery='',evListCoverage='',evListPage=0,revListQuery='',revListStatus='',revListPage=0,checklistQuery='',checklistPage=0,readinessPage=0,shredQuery='',shredPage=0;
let readinessFilters={mandatory:'',owner:'',category:'',status:''};
let client,user,view,tab='Overview',busy=false,dirty=false,saveTimer,previewJob,analysis,pause=false,accountEpoch=0,sessionEndReason=null,featureFlags={},prefillAnalysisId=null,settingsOpen=false;
let lastRenderedTab=null,lastMatchOutcome=null,lastOpenedId=null;
// Dec 10, 2026 (E2E follow-up item 3): analysis ids whose "share this
// snapshot" prompt the user dismissed with "Not now" on this page
// session. The analysis stays in Saved analyses and the prompt returns
// when the analysis is loaded again after a reload.
let dismissedSharePrompts=new Set();
// Dec 9, 2026 fix: the send wizard creates share links server-side but
// sits above the tracking hub, which only re-rendered on tab load or
// from its own form/revoke/follow-up handlers — so a wizard-created link
// did not appear until reload. tracking() publishes its re-render here;
// the wizard calls it after a send that created links.
let refreshTrackingHub=null;
// Dec 9, 2026 (PR2, UX #5): seven fixed tabs in workflow order. The
// old 15-tab list (with names that changed with feature flags) is gone:
// Readiness + Compliance and Quality fold into Review; Bid assessment +
// Bid Intelligence fold into Review as the go/no-go card; Exports +
// Tracking fold into Send & Track; Amendments is a section inside RFP;
// Reference guidance and Source metadata live inside Evidence; Settings
// and Billing is a project menu item, not a tab. Tab names never change
// with flags anymore; flags only gate content inside a tab.
const tabs=['Overview','RFP','Requirements','Evidence','Draft','Review','Send & Track'];
// Change 9 (Dec 9, 2026): plain-language subtitles, one per project tab,
// shown under the tab row for the tab in view.
const TAB_SUBTITLES={Overview:'Your project’s status, next step, and settings at a glance.',RFP:'Upload your solicitation and see what it asks for. Amendments live here too.',Requirements:'Each requirement, checked against your evidence.',Evidence:'Your company facts, checked against each requirement. Reference guidance and document details live here.',Draft:'Write and preview each section of your proposal.',Review:'Team review, approvals, readiness, and should-we-bid: everything that blocks sign-off.', 'Send & Track':'Send the proposal, share links, follow opens, and download export packages.'};
// My Grants board (Dec 7, 2026; ten stages from Dec 8, 2026): the
// pipeline stages, one per grant. The board and the Pipeline card read
// the same normalized shape the server returns in the list summary, so a
// grant saved before this feature (or with a damaged pipeline object)
// still renders as Considering with no close date and no tasks, never as
// an error. Old stages map on read, mirroring proposal-core.js:
// Drafting reads as Application In Progress, Submitted as Application
// Submitted, Awarded as Awarded-Active, Not awarded as Declined, and the
// legacy display alias In review keeps showing "In review" until the user
// re-stages it. The stage select offers only the ten.
const PIPELINE_STATUSES=['Considering','Planned','LOI In Progress','LOI Submitted','Application In Progress','Application Submitted','Declined','Abandoned','Awarded-Active','Awarded-Closed'];
const PIPELINE_STAGE_MAP={Considering:'Considering',Drafting:'Application In Progress',Submitted:'Application Submitted',Awarded:'Awarded-Active','Not awarded':'Declined'};
const PIPELINE_LEGACY_DISPLAY_STATUSES=['In review'];
function pipelineStage(stored){if(PIPELINE_STATUSES.includes(stored))return stored;if(PIPELINE_LEGACY_DISPLAY_STATUSES.includes(stored))return stored;if(Object.hasOwn(PIPELINE_STAGE_MAP,stored))return PIPELINE_STAGE_MAP[stored];return 'Considering';}
function pipelineState(s){const p=s&&s.pipeline&&typeof s.pipeline==='object'&&!Array.isArray(s.pipeline)?s.pipeline:{};return {status:pipelineStage(p.status),deadline:typeof p.deadline==='string'&&p.deadline?p.deadline:null,tasks:Array.isArray(p.tasks)?p.tasks.filter(t=>t&&typeof t==='object').map(t=>({title:String(t.title||''),done:t.done===true,due:typeof t.due==='string'&&t.due?t.due:null,type:pipelineTaskType(t.type),...pipelineTaskExtras(t)})):[]};}
// Pipeline task extra fields (Dec 9, 2026, E2E #16, phase 2): the server
// stores assignee and reminderDays on a task, but this client normalizer
// used to keep only title/done/due/type, so every Pipeline card save
// stripped them. They are kept here, with the same lenient read rules as
// the server: a member user id (UUID) or null, and an integer 0-30.
function pipelineTaskExtras(t){const out={};if(t.assignee!==undefined&&t.assignee!==null&&t.assignee!=='')out.assignee=typeof t.assignee==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t.assignee)?t.assignee:null;if(t.reminderDays!==undefined&&t.reminderDays!==null&&t.reminderDays!==''){const n=Number(t.reminderDays);if(Number.isSafeInteger(n)&&n>=0&&n<=30)out.reminderDays=n;}return out;}function pipelineDoneCount(tasks){return tasks.filter(t=>t.done).length;}
function formatCloseDate(deadline){return new Date(deadline+'T00:00:00').toLocaleDateString();}
function message(t,error=false){$('message').textContent=t;$('message').className=error?'error':'';}
// Plain-language reasons for the short error codes the worker stores on a
// failed job (pw_jobs.error_code). The code itself is shown beside the reason
// so a failure can be traced back to the server log.
const JOB_ERROR_LABELS={draft_timeout:'the AI provider took too long to respond',draft_provider_unavailable:'the AI provider returned an error',draft_output_invalid:'the AI output failed validation',draft_config_unavailable:'the AI provider is not configured',draft_input_too_large:'the section exceeds the AI input capacity',draft_no_evidence:'No approved, current evidence for this section yet. Approve evidence for its requirements, then generate a new preview.',draft_budget_reached:'the workspace AI budget for today is reached',revision_changed:'the proposal changed while the job was queued',access_revoked:'project access was removed',draft_failed:'the AI preview failed',export_failed:'the export failed',job_failed:'the job failed'};
const jobErrorLabel=code=>JOB_ERROR_LABELS[code]||'the job failed';
const jobErrorText=j=>j.error_code?'Failure: '+jobErrorLabel(j.error_code)+' ('+j.error_code+').':null;
const jobFailureMessage=(status,code,attempts)=>'Job '+status+(code?': '+jobErrorLabel(code).replace(/\.$/,'')+' ('+code+')':'')+'. Saved content is unchanged.'+(status==='Cancelled'?'':attempts>=3?' No attempts remaining (3 of 3). Generate a new job instead.':' Retry is available below.');
// The data-sharing consent is per submit, but the form is rebuilt on every
// render; remember the tick for this page session so a re-render between
// ticking the box and submitting does not silently untick it.
let aiConsent=false;
async function session(){const {data,error}=await withTimeout(client.auth.getSession(),15000,'Sign-in check timed out. Reload to retry.');if(error||!data.session||data.session.user.id!==user?.id)throw Error('Sign in again. Unsaved text remains in this page.');const verified=await withTimeout(client.auth.getUser(),15000,'Session verification timed out. Reload to retry.');if(verified.error||verified.data.user?.id!==user.id)throw Error('Session verification failed. Sign in again.');void identifyUsage(data.session.access_token);return data.session;}
async function call(name,body){const epoch=accountEpoch,s=await session(),r=await customerFetch('/.netlify/functions/'+name,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+s.access_token},body:JSON.stringify(body)});let result;try{result=await r.json();}catch{throw Error('The service did not respond. Your unsaved text remains here. Retry Save now.');}if(epoch!==accountEpoch)throw Error(sessionEndReason==='account-changed'?'Account changed. Reload the workspace.':'Your session ended. Reload the workspace and sign in again.');if(!r.ok){const e=Error(result.error||'Request failed.');e.status=r.status;throw e;}return result;}
const api=body=>call('proposals',body),knowledge=body=>call('knowledge',body),compliance=body=>call('compliance',body);
async function mutate(action,payload={}){const p=view.project;const result=await api({action,projectId:p.id,revision:p.revision,evidenceEpoch:p.evidence_epoch,...payload});if(result.project)view=result;return result;}
function button(t,fn,secondary=false){const b=node('button',t);b.type='button';if(secondary)b.className='secondary';b.onclick=()=>run(fn);return b;}
// One action at a time; a click that lands while another action runs is
// queued (latest wins) instead of dropped, and a slow action reports
// "Working…" after 800ms unless it already reported its own progress.
// The autosave holds the same busy flag directly, so the queue reads it
// through isBusy and the autosave drains through the queue when it ends.
const actionQueue=createActionQueue({isBusy:()=>busy,setBusy:v=>{busy=v;$('app').setAttribute('aria-busy',String(v));},notify:t=>message(t),readMessage:()=>$('message').textContent});
async function run(fn){if(dirty)throwSafe('Wait for the section to save, or copy your unsaved text before reloading.');else await actionQueue.run(async()=>{try{await fn();}catch(e){message(e.message,true);}});}
function throwSafe(t){message(t,true);}
function field(parent,label,type='text',value=''){const l=node('label',label);const input=node(type==='textarea'?'textarea':'input');if(type!=='textarea')input.type=type;input.value=value??'';l.append(input);parent.append(l);return input;}
function select(parent,label,values,value){const l=node('label',label),s=node('select');for(const item of values){const [id,name]=Array.isArray(item)?item:[item,item];s.append(new Option(name,id));}s.value=value??'';l.append(s);parent.append(l);return s;}
function card(parent,title){const c=node('article');c.append(node('h3',title));parent.append(c);return c;}
// Paged lists (sweep findings #7 and #8): the pager sits under the list
// container; Previous/Next move one page and redraw only that container.
function appendPager(container,page,onPage,redraw){container.append(node('p',pageRangeText(page)));if(page.totalPages<=1)return;if(page.page>0)container.append(button('Previous page',()=>{onPage(page.page-1);redraw();},true));if(page.page<page.totalPages-1)container.append(button('Next page',()=>{onPage(page.page+1);redraw();},true));}
function form(parent,title,fn){const f=node('form');if(title)f.append(node('h3',title));f.onsubmit=e=>{e.preventDefault();run(()=>fn(f));};parent.append(f);return f;}
function submit(f,t){const b=node('button',t);b.type='submit';f.append(b);return b;}
function sources(parent,values,requirementText){
  for(const c of values||[]){
    const d=node('details');
    // A missing section or page is omitted, never labelled unavailable: a
    // .txt source has no PDF page, and a section without a page is still a
    // section. (Nov 25 full-site review, logged-in #12.)
    const line=sourceLineText(c);
    d.append(node('summary',(c.fileName||c.file_name||c.document||c.document_name||'Source')+(line?' · '+line:'')),node('small','Source passage'+(c.sha256?' · source SHA-256 '+c.sha256:'')),node('blockquote',c.quote));
    // A citation is flagged, never silently trusted: when the requirement
    // text is known, a fragment section label, a fragment quote, or a quote
    // that shares no distinctive wording with the requirement gets a visible
    // note so a person can check the original document. Evidence citations
    // have no requirement text and are not flagged here.
    if(requirementText!==undefined){const reason=sourceNeedsReview(c,requirementText);if(reason)d.append(node('p',sourceReviewNote(reason)));}
    parent.append(d);
  }
}
const canWrite=()=>view&&view.role!=='viewer';const canReview=()=>view&&['manager','reviewer'].includes(view.role)&&['owner','reviewer'].includes(view.orgRole);
// Retry is server-gated to the member who requested the job: retryJob
// filters requested_by to the caller and 409s for anyone else, so the
// button is only shown to that member. Jobs fetched before the server
// returns requested_by carry no value to gate on and keep the button.
const isOwnJob=j=>j.requested_by===undefined||j.requested_by===user?.id;
const enhancement=enhancementUI({node,card,field,form,select,submit,button,api,mutate,render,message,sources,getView:()=>view,canWrite,canReview,navigate:area=>{tab=({'RFP':'RFP','Knowledge Library':'Evidence'}[area]||area);render();},reload:()=>open(view.project.id),deleteProject,showProjects,isProjectCreator:()=>view.project.created_by===user?.id});
function render(){if(tab!==lastRenderedTab){lastRenderedTab=tab;message('');checklistQuery='';checklistPage=0;readinessPage=0;
 // Nov 25 full-site review, logged-in #1: render() used to clear the match
 // outcome on every tab change — including the switch TO the Evidence tab
 // that the match itself triggered, so the tab never opened and the matched
 // requirement was never highlighted. The outcome survives exactly that
 // one switch; any other tab change clears it as before.
 if(!matchOutcomeSurvivesTabChange(tab))lastMatchOutcome=null;}const p=view.project,s=p.state;$('project').hidden=false;$('title').textContent=s.title;$('identity').textContent=`Revision ${p.revision} · your role: ${view.role}`+(s.sample?' · Sample proposal (fictional data)':'');$('tabs').replaceChildren();for(const name of tabs){const b=node('button',name);b.type='button';b.className='secondary';b.onclick=()=>{if(dirty){throwSafe('Wait for the section to save, or copy your unsaved text before reloading.');return;}settingsOpen=false;tab=name;render();};if(name===tab&&!settingsOpen)b.setAttribute('aria-current','page');$('tabs').append(b);}
 // Dec 9, 2026 mobile workspace audit #6: below 650px the tab bar is a
 // single-row horizontally scrollable strip (workspace.css). Keep the
 // active tab visible in the strip without ever scrolling the page:
 // only the strip's own scrollLeft moves, and only when the active tab
 // is outside the visible part of the strip.
 const tabStrip=$('tabs'),activeTab=tabStrip.querySelector('[aria-current="page"]');
 if(activeTab){const stripRect=tabStrip.getBoundingClientRect(),tabRect=activeTab.getBoundingClientRect();if(tabRect.left<stripRect.left)tabStrip.scrollLeft-=stripRect.left-tabRect.left;else if(tabRect.right>stripRect.right)tabStrip.scrollLeft+=tabRect.right-stripRect.right;}if($('tab-subtitle'))$('tab-subtitle').textContent=settingsOpen?'Project settings: plan, billing, and outcome.':(TAB_SUBTITLES[tab]||'');const panel=$('panel');panel.replaceChildren();if(settingsOpen){const back=button('Back to '+tab,()=>{settingsOpen=false;render();},true);panel.append(back);enhancement.settings(panel,s);return;}({Overview:overview,RFP:rfp,Requirements:requirements,Evidence:evidence,Draft:draftTab,Review:reviewTab,'Send & Track':sendTrackTab}[tab])(panel,s);}
// Start-a-proposal organization controls (Dec 9, 2026, UX first slice,
// change 2): the Organization select is shown when the caller can create
// in at least one organization; otherwise the form stays visible with a
// "Create your organization" field instead, so a brand-new customer is
// never sent to another page to start. The hidden control is disabled so
// it is never validated or submitted. The organization filter gains any
// organization created inline, so a second create works without reload.
function renderOrgControls(selectedId){
 const creatable=myOrgs.filter(o=>['owner','editor'].includes(o.role));
 const orgSelect=$('organization'),orgLabel=orgSelect.closest('label'),newLabel=$('new-organization-label'),newInput=$('new-organization'),webLabel=$('new-organization-website-label'),webInput=$('new-organization-website'),capLabel=$('new-organization-capability-label'),capInput=$('new-organization-capability');
 orgSelect.replaceChildren();
 for(const o of creatable)orgSelect.append(new Option(o.kb_organizations.name,o.org_id));
 if(selectedId)orgSelect.value=selectedId;
 const inline=!creatable.length;
 orgLabel.hidden=inline;orgSelect.disabled=inline;orgSelect.required=!inline;
 newLabel.hidden=!inline;newInput.disabled=!inline;newInput.required=inline;
 // PR2 UX #8 (Dec 9, 2026): website and capability statement are part
 // of the same inline org creation; they hide with the name field when
 // the caller already has an organization to create in.
 webLabel.hidden=!inline;webInput.disabled=!inline;
 capLabel.hidden=!inline;capInput.disabled=!inline;
 if(!inline){newInput.value='';webInput.value='';capInput.value='';}
 const filter=$('org-filter');
 for(const o of myOrgs){if(![...filter.options].some(x=>x.value===o.org_id))filter.append(new Option(o.kb_organizations.name,o.org_id));}
}
async function projects(page=0){const data=await api({action:'list',page,query:projectQuery,...(orgFilter?{orgId:orgFilter}:{})});$('projects').replaceChildren();const proposalProjects=data.projects.filter(p=>!p.grant);if($('project-empty'))$('project-empty').hidden=proposalProjects.length>0||data.hasMore;for(const p of proposalProjects){const c=card($('projects'),p.title);const orgName=myOrgs.find(o=>o.org_id===p.org_id);if(orgName)c.append(node('p','Organization: '+orgName.kb_organizations.name));const isOpen=lastOpenedId===p.id;if(isOpen)c.append(node('p','Currently open'));c.append(node('p','Updated '+new Date(p.updated_at).toLocaleString()),button(isOpen?'Reopen project':'Open project',()=>open(p.id)));}if(page)$('projects').append(button('Previous projects',()=>projects(page-1),true));if(data.hasMore)$('projects').append(button('More projects',()=>projects(page+1),true));if($('message').textContent==='Searching projects…')message(proposalProjects.length?proposalProjects.length+' project'+(proposalProjects.length===1?'':'s')+' shown.':data.hasMore?'No proposal projects on this page.':'No projects match.');return data;}
// My Grants board: grant projects only, closest close date first, no
// close date last. The board reads every list page (up to 500 projects,
// the same cap the duplicate-title check uses) so a grant is never hidden
// by list paging, and it respects the organization filter. The stage
// filter re-renders from the loaded grants without another fetch.
// Contract (RFP) projects never appear here.
let boardGrants=[],boardStage='',boardFiltered=[],boardProgress=new Map();
const BOARD_PROGRESS_LIMIT=25;
// Concurrent board loads share one in-flight request, keyed by the
// organization filter so a filter change still starts a fresh load.
// showProjects refreshes the board and awaits it in the same pass, so
// without this the board would load twice per return to the dashboard.
let boardLoad=null;
async function loadGrantsBoard(){if(boardLoad&&boardLoad.filter===orgFilter)return boardLoad.promise;const promise=loadGrantsBoardInner().finally(()=>{if(boardLoad&&boardLoad.promise===promise)boardLoad=null;});boardLoad={filter:orgFilter,promise};return promise;}
async function loadGrantsBoardInner(){try{const grants=[];let page=0,more=true;while(more&&page<10){const data=await api({action:'list',page,...(orgFilter?{orgId:orgFilter}:{})});grants.push(...data.projects.filter(p=>p.grant));more=data.hasMore;page++;}boardGrants=grants;
 // Board progress (Dec 10, 2026): the pipeline-task count stays 0 until
 // the user manually adds pipeline tasks, so a project with accepted
 // evidence and a drafted section still read "0 of 0 done". The readiness
 // summary moves with that work, so the board shows it instead, capped
 // at 25 readiness calls per load with a task-count fallback beyond it.
 boardProgress=new Map();
 const results=await Promise.allSettled(grants.slice(0,BOARD_PROGRESS_LIMIT).map(async p=>{const r=await api({action:'readiness',projectId:p.id});return [p.id,r.readinessView&&r.readinessView.summary?{done:r.readinessView.summary.done,total:r.readinessView.summary.total}:null];}));
 for(const x of results)if(x.status==='fulfilled'&&x.value[1])boardProgress.set(x.value[0],x.value[1]);
 renderGrantsBoard();}catch(e){message('My Grants could not be loaded: '+e.message,true);}}
// Saved searches (Feature 5): org-level Grants.gov searches, listed on
// the dashboard with run, rename and delete. Run opens the feed with
// the saved keyword; the daily alert email is sent by the scheduled
// runner, never from this page.
async function loadSavedSearches(){
 const host=$('saved-searches-list'),status=$('saved-searches-status');
 if(!host)return;
 host.replaceChildren();
 const orgs=myOrgs.filter(o=>!orgFilter||o.org_id===orgFilter);
 if(!orgs.length){if(status)status.textContent='No organizations yet. Create one in Knowledge base first.';return;}
 try{
  let total=0;
  for(const org of orgs){
   const data=await api({action:'savedSearchList',orgId:org.org_id});
   const searches=data.searches||[];total+=searches.length;
   if(!searches.length)continue;
   for(const s of searches){
    const c=card(host,s.name);
    c.append(node('p','Organization: '+org.kb_organizations.name));
    c.append(node('p',(s.keyword?('Keyword: '+s.keyword):'All grants')+' · '+(s.filters?.sort==='deadline'?'Close date first':'Newest posted first')+(s.filters?.geography?(' · '+(s.filters.geography.kind==='nationwide'?'Nationwide':(s.filters.geography.kind==='state'?'State: ':'County: ')+(s.filters.geography.place||''))):'')));
    c.append(node('p','Saved '+new Date(s.created_at).toLocaleDateString()+(s.last_run_at?' · Last checked '+new Date(s.last_run_at).toLocaleDateString():'')));
    const runBtn=button('Run in feed',()=>{location.href='/opportunities/grants?keyword='+encodeURIComponent(s.keyword||'');});
    const nameInput=node('input');nameInput.value=s.name;nameInput.maxLength=200;nameInput.setAttribute('aria-label','Name for '+s.name);
    const renameBtn=button('Save name',async()=>{const name=nameInput.value.trim();if(!name){message('Enter a name first.',true);return;}await api({action:'savedSearchRename',orgId:org.org_id,searchId:s.id,name});await loadSavedSearches();message('Saved search renamed.');},true);
    const delBtn=button('Delete',async()=>{if(!await askConfirm('Delete saved search "'+s.name+'"? Future alert emails for this search stop.'))return;await api({action:'savedSearchDelete',orgId:org.org_id,searchId:s.id});await loadSavedSearches();message('Saved search deleted.');},true);
    c.append(runBtn,nameInput,renameBtn,delBtn);
   }
  }
  if(status)status.textContent=total?total+' saved search'+(total===1?'':'es')+' across '+orgs.length+' organization'+(orgs.length===1?'':'s')+'.':'No saved searches yet. Save one from the Grants.gov feed.';
 }catch(e){if(status)status.textContent='Saved searches could not be loaded: '+e.message;}
}
// Reusable answers library (Feature 6): org-level approved answers,
// listed on the dashboard with create, edit and remove. Entries are
// created from an approved answer on any project ("Save to my answers")
// or written directly here. Editing an entry creates a new revision;
// projects already using the older revision keep it and show that a
// newer revision exists. The cache is per organization for this page
// session; any library save clears it so the Evidence tab never shows
// a stale revision. Included in every Grant plan, no per-plan gating.
let libraryCache={};
async function libraryForOrg(orgId){
 if(libraryCache[orgId])return libraryCache[orgId];
 const data=await knowledge({action:'library',orgId});
 libraryCache[orgId]=data.entries||[];
 return libraryCache[orgId];
}
function clearLibraryCache(){libraryCache={};}
function libraryEntryById(entries,id){return (entries||[]).find(e=>e.id===id)||null;}
function newerLibraryRevision(entries,mapping){
 const entry=libraryEntryById(entries,mapping.answerId);
 return entry&&entry.revision>mapping.revision?entry:null;
}
function libraryReviewLabel(entry){
 return entry.reviewAt?('Review by '+entry.reviewAt):'No review date set';
}
async function loadAnswersLibrary(){
 const host=$('answers-library-list'),status=$('answers-library-status');
 if(!host)return;
 host.replaceChildren();
 const orgs=myOrgs.filter(o=>!orgFilter||o.org_id===orgFilter);
 if(!orgs.length){if(status)status.textContent='No organizations yet. Create one in Knowledge base first.';return;}
 try{
  let total=0;
  for(const org of orgs){
   const entries=await libraryForOrg(org.org_id);
   total+=entries.length;
   const orgCard=card(host,'My answers · '+org.kb_organizations.name);
   orgCard.append(node('p',entries.length+' of 200 entries.'));
   for(const entry of entries){
    const c=card(orgCard,entry.question);
    c.append(node('p','Category: '+answerCategory(entry.category)+' · Revision '+entry.revision+(entry.approved?' · Approved':' · Not approved')+' · '+libraryReviewLabel(entry)));
    c.append(node('blockquote',entry.answer));
    if(!entry.approved)c.append(node('p','This entry is not approved right now. It cannot be inserted into a project until it is approved again. Save an edit below to re-approve it.'));
    const qInput=node('input');qInput.value=entry.question;qInput.maxLength=1000;qInput.setAttribute('aria-label','Question for this answer');
    const aInput=node('textarea');aInput.value=entry.answer;aInput.maxLength=12000;aInput.setAttribute('aria-label','Answer text');
    const catSel=node('select');catSel.setAttribute('aria-label','Category for this answer');
    for(const cat of ANSWER_CATEGORIES)catSel.append(new Option(cat,cat));
    catSel.value=answerCategory(entry.category);
    const revInput=node('input');revInput.type='date';revInput.value=entry.reviewAt||'';revInput.setAttribute('aria-label','Review date for this answer');
    const saveBtn=button('Save edit',async()=>{
     const question=qInput.value.trim(),answer=aInput.value.trim();
     if(!question||!answer){message('Enter a question and an answer first.',true);return;}
     await knowledge({action:'librarySave',orgId:org.org_id,id:entry.id,revision:entry.revision,question,answer,category:catSel.value,reviewAt:revInput.value||null});
     clearLibraryCache();await loadAnswersLibrary();message('Answer saved as a new revision. Projects using the older revision keep it.');
    },true);
    const delBtn=button('Remove from My answers',async()=>{
     if(!await askConfirm('Remove "'+entry.question+'" from My answers? The knowledge-base answer itself is kept.'))return;
     await knowledge({action:'libraryRemove',orgId:org.org_id,answerId:entry.id});
     clearLibraryCache();await loadAnswersLibrary();message('Answer removed from My answers.');
    },true);
    c.append(qInput,aInput,catSel,revInput,saveBtn,delBtn);
   }
   const createForm=form(orgCard,'Write a new answer',async f=>{
    const question=f.querySelector('[data-question]').value.trim(),answer=f.querySelector('[data-answer]').value.trim();
    if(!question||!answer)throw Error('Enter a question and an answer first.');
    await knowledge({action:'librarySave',orgId:org.org_id,id:null,revision:0,question,answer,category:f.querySelector('[data-category]').value,reviewAt:f.querySelector('[data-review]').value||null});
    clearLibraryCache();await loadAnswersLibrary();message('Answer saved to My answers.');
   });
   const qField=field(createForm,'Question','text','');qField.setAttribute('data-question','');
   const aField=field(createForm,'Answer','textarea','');aField.setAttribute('data-answer','');
   const cField=select(createForm,'Category',ANSWER_CATEGORIES,'Other');cField.setAttribute('data-category','');
   const rField=field(createForm,'Review date (optional)','date','');rField.setAttribute('data-review','');
   submit(createForm,'Save to My answers');
  }
  if(status)status.textContent=total?total+' reusable answer'+(total===1?'':'s')+' across '+orgs.length+' organization'+(orgs.length===1?'':'s')+'.':'No reusable answers yet. Save an approved answer from a project, or write one below.';
 }catch(e){if(status)status.textContent='My answers could not be loaded: '+e.message;}
}
// Template gallery + reusable content library (Feature 8): org-level,
// listed on the dashboard. Templates are built-ins plus the
// organization's own saved templates; choosing one creates a new draft
// project pre-filled with that structure. Blocks are per organization,
// at most 200 entries, and are written here or saved from a draft.
const BLOCK_TYPES=[['pricing-table','Pricing table'],['signature-block','Signature block'],['multi-column','Multi-column layout'],['product-table','Product table'],['full-width-image','Full-width image'],['standard-section','Standard section']];
async function loadTemplates(){
 const host=$('template-gallery-list'),status=$('template-gallery-status');
 if(!host)return;
 host.replaceChildren();
 const orgs=myOrgs.filter(o=>!orgFilter||o.org_id===orgFilter);
 if(!orgs.length){if(status)status.textContent='No organizations yet. Create one in Knowledge base first.';return;}
 try{
  let total=0;
  for(const org of orgs){
   const data=await api({action:'templateList',orgId:org.org_id});
   const templates=data.templates||[];total+=templates.length;
   if(!templates.length)continue;
   const orgCard=card(host,'Templates · '+org.kb_organizations.name);
   for(const t of templates){
    const c=card(orgCard,t.name+' · '+(t.typeLabel||t.type)+(t.orgId?'':' · Built-in'));
    c.append(node('p',t.sections.length+' section'+(t.sections.length===1?'':'s')+': '+t.sections.map(x=>x.title).join(' · ')));
    const titleInput=node('input');titleInput.value=t.name+' proposal';titleInput.maxLength=200;titleInput.setAttribute('aria-label','Project title for '+t.name);
    c.append(titleInput,button('Start a proposal from this template',async()=>{
     const title=titleInput.value.trim();if(!title){message('Enter a project title first.',true);return;}
     const created=await api({action:'templateCreate',orgId:org.org_id,templateId:t.id,title});
     message('Proposal started from '+t.name+'.');await open(created.id);
    },true));
   }
  }
  if(status)status.textContent=total?total+' template'+(total===1?'':'s')+' across '+orgs.length+' organization'+(orgs.length===1?'':'s')+'.':'No templates yet.';
 }catch(e){if(status)status.textContent='Templates could not be loaded: '+e.message;}
}
async function loadContentLibrary(){
 const host=$('content-library-list'),status=$('content-library-status');
 if(!host)return;
 host.replaceChildren();
 const orgs=myOrgs.filter(o=>!orgFilter||o.org_id===orgFilter);
 if(!orgs.length){if(status)status.textContent='No organizations yet. Create one in Knowledge base first.';return;}
 try{
  let total=0;
  for(const org of orgs){
   const data=await api({action:'contentBlockList',orgId:org.org_id});
   const blocks=data.blocks||[];total+=blocks.length;
   const orgCard=card(host,'Content library · '+org.kb_organizations.name);
   orgCard.append(node('p',blocks.length+' of '+(data.limit||200)+' entries.'));
   for(const b of blocks){
    const c=card(orgCard,b.name+' · '+(b.typeLabel||b.type));
    for(const sec of b.content.sections||[])c.append(node('p',sec.title),node('blockquote',sec.text));
    if(b.content.pricing)c.append(node('p','Carries a pricing table ('+(b.content.pricing.rows||[]).length+' lines) that inserts with the block.'));
    c.append(button('Delete',async()=>{if(!await askConfirm('Delete library block \"'+b.name+'\"? Drafts that already inserted it keep their text.'))return;await api({action:'contentBlockDelete',orgId:org.org_id,blockId:b.id});await loadContentLibrary();message('Library block deleted.');},true));
   }
   const createForm=form(orgCard,'Write a new block',async f=>{
    const name=f.querySelector('[data-name]').value.trim(),title=f.querySelector('[data-title]').value.trim(),text=f.querySelector('[data-text]').value;
    if(!name||!title)throw Error('Enter a block name and a section title first.');
    await api({action:'contentBlockSave',orgId:org.org_id,name,type:f.querySelector('[data-type]').value,content:{sections:[{title,text}]}});
    await loadContentLibrary();message('Block saved to the content library.');
   });
   const nField=field(createForm,'Block name','text','');nField.setAttribute('data-name','');
   const tField=select(createForm,'Block type',BLOCK_TYPES,'standard-section');tField.setAttribute('data-type','');
   const sField=field(createForm,'Section title','text','');sField.setAttribute('data-title','');
   const xField=field(createForm,'Section text','textarea','');xField.setAttribute('data-text','');
   submit(createForm,'Save block');
  }
  if(status)status.textContent=total?total+' library block'+(total===1?'':'s')+' across '+orgs.length+' organization'+(orgs.length===1?'':'s')+'.':'No library blocks yet. Save one from a draft, or write one below.';
 }catch(e){if(status)status.textContent='Content library could not be loaded: '+e.message;}
}
// Gaps report + usage totals (Feature 10): org-level, listed on the
// dashboard. Gaps are requirements with no accepted evidence across RFP
// proposals; usage totals count only what exists (shared, viewed, words
// drafted, signed, average days to sign-off). No "time saved" figure is
// ever shown, because it would be invented.
// Dashboard panels (Dec 29, 2026 E2E): approvals/usage/gaps used to sit
// on their static "Loading…" text with no reset on reload, no timeout
// short of the 90s fetch cap, and one organization's failure hid every
// other organization's results behind a single error. Each panel now
// resets to a loading state, times each organization out at 20s, keeps
// the organizations that loaded, and offers Retry for the rest.
const DASHBOARD_LOAD_TIMEOUT_MS=20000;
const dashboardApi=(body,label)=>withTimeout(api(body),DASHBOARD_LOAD_TIMEOUT_MS,label+' timed out after 20 seconds. Use Retry below.');
function dashboardRetry(host,label,reload){host.append(button('Retry '+label,()=>reload(),true));}
async function loadProposalGaps(){
 const host=$('proposal-gaps-list'),status=$('proposal-gaps-status');
 if(!host)return;
 host.replaceChildren();
 const orgs=myOrgs.filter(o=>!orgFilter||o.org_id===orgFilter);
 if(!orgs.length){if(status)status.textContent='No organizations yet. Create one in Knowledge base first.';return;}
 if(status)status.textContent='Loading proposal gaps…';
 const all=[];let trueTotal=0,truncated=false;const failures=[];
 for(const org of orgs){
  try{
   const data=await dashboardApi({action:'gaps',orgId:org.org_id},'Proposal gaps for '+org.kb_organizations.name);
   const gaps=data.gaps||[];trueTotal+=data.total??gaps.length;truncated=truncated||!!data.truncated;
   for(const g of gaps)all.push({...g,orgName:org.kb_organizations.name});
  }catch(e){failures.push(org.kb_organizations.name+': '+e.message);}
 }
 // Hundreds of gaps (429 seen live) rendered as one flat wall. Search +
 // 25-per-page pagination over the loaded gaps, grouped by project with
 // category counts on the page being shown; each gap stays a link to its
 // project and requirement (PR2 M11).
 let query='',page=0;
 const search=field(host,'Search evidence gaps','search','');
 search.placeholder='Project, requirement code, category, or text';
 const list=node('div');host.append(list);
 const draw=()=>{
  const filtered=searchListItems(all,query,g=>[g.orgName,g.projectTitle,g.stableId||g.requirementId,g.category,g.mandatory,g.text].join(' '));
  const paged=paginateList(filtered,page,25);page=paged.page;
  list.replaceChildren();
  if(!filtered.length)list.append(node('p',all.length?'No evidence gaps match this search.':'No requirements without accepted evidence across your RFP proposals.'));
  for(const group of groupEvidenceGaps(paged.items)){
   const orgCard=card(list,group.projectTitle+' · '+group.gaps.length+' gap'+(group.gaps.length===1?'':'s')+' on this page');
   orgCard.append(node('small',group.orgName+' · '+Object.entries(group.categories).map(([k,v])=>k+' '+v).join(' · ')));
   for(const g of group.gaps){const row=node('p');const a=node('a',(g.stableId||g.requirementId)+' · '+(g.category||'Uncategorized')+' · '+(g.mandatory||'Mandatory not stated')+' · '+g.text);a.href='#';a.onclick=e=>{e.preventDefault();tab='Requirements';reqListQuery=g.stableId||g.requirementId;reqListPage=0;void open(g.projectId);};row.append(a);orgCard.append(row);}
  }
  appendPager(list,paged,p=>{page=p;},draw);
 };
 search.oninput=()=>{query=search.value;page=0;draw();};
 draw();
 if(failures.length){host.append(node('p','Proposal gaps could not be loaded for '+failures.join('; ')));dashboardRetry(host,'proposal gaps',loadProposalGaps);}
 if(status)status.textContent=(trueTotal?trueTotal+' requirement'+(trueTotal===1?'':'s')+' with no accepted evidence across '+orgs.length+' organization'+(orgs.length===1?'':'s')+(truncated?' (showing '+all.length+' of '+trueTotal+'; search covers the loaded gaps)':'')+'.':'No requirements without accepted evidence across your RFP proposals.')+(failures.length?' Some organizations failed to load; see Retry below.':'');
}
async function loadProposalUsage(){
 const host=$('proposal-usage-list'),status=$('proposal-usage-status');
 if(!host)return;
 host.replaceChildren();
 const orgs=myOrgs.filter(o=>!orgFilter||o.org_id===orgFilter);
 if(!orgs.length){if(status)status.textContent='No organizations yet. Create one in Knowledge base first.';return;}
 if(status)status.textContent='Loading proposal usage…';
 const failures=[];let loaded=0;
 for(const org of orgs){
  try{
   const u=await dashboardApi({action:'usage',orgId:org.org_id},'Proposal usage for '+org.kb_organizations.name);
   loaded++;
   const c=card(host,'Usage · '+org.kb_organizations.name);
   c.append(node('p',u.projects+' RFP proposal'+(u.projects===1?'':'s')+' · '+u.shared+' shared link'+(u.shared===1?'':'s')+' · '+u.viewed+' opened · '+u.wordsDrafted.toLocaleString('en-US')+' words drafted (saved sections and completed previews) · '+u.signed+' signed'));
   c.append(node('p',u.avgTimeToSignature===null?'Average time to signature: not computable yet (no signed proposals with a creation date).':'Average time to signature: '+u.avgTimeToSignature+' days ('+u.avgTimeToSignatureBasis+')'));
  }catch(e){failures.push(org.kb_organizations.name+': '+e.message);}
 }
 if(failures.length){host.append(node('p','Proposal usage could not be loaded for '+failures.join('; ')));dashboardRetry(host,'proposal usage',loadProposalUsage);}
 if(status)status.textContent=failures.length&&!loaded?'Proposal usage could not be loaded. Use Retry below.':'Totals across '+loaded+' of '+orgs.length+' organization'+(orgs.length===1?'':'s')+'.'+(failures.length?' Some organizations failed to load; see Retry below.':'');
}
// Funder dossier on a pipeline grant (Feature 2): the same dossier shape
// as the feed card panel, rendered compactly on the My Grants board card.
// Figures are labelled with their source and fiscal years; an empty or
// failed USAspending lookup is shown as an honest message, never as a zero.
function boardMoney(value){return typeof value==='number'?('$'+value.toLocaleString('en-US')):null;}
// One retry on a transient 429 (admission budget) or 503 (database
// blip) for the board Funder button, mirroring the feed card. The
// workspace call() already allows 90 s, so no timeout change is needed
// here; the dossier path worst case is about 30 s.
// The board passes its stored agency (E2E #8, phase 2): with the agency
// known the server runs the Grants.gov detail and the USAspending
// history concurrently instead of in series, which is what took ~60 s.
async function boardDossierWithRetry(notice, agency){
 const body={action:'dossier',notice,...(agency&&agency!=='Agency not supplied'?{agency}:{})};
 try{return await call('grants-opportunities',body);}
 catch(e){
  if(e.status===429||e.status===503){await new Promise(r=>setTimeout(r,1000));return await call('grants-opportunities',body);}
  throw e;
 }
}
function renderBoardDossier(card,d){
 const panel=node('div');panel.className='dossier-panel';
 panel.append(node('h3','Funder'));
 panel.append(node('p','Agency: '+(d.agency||'Agency not supplied')));
 const ceiling=boardMoney(d.awardCeiling),floor=boardMoney(d.awardFloor);
 if(ceiling||floor)panel.append(node('p','Award ceiling: '+(ceiling||'not stated')+' · Award floor: '+(floor||'not stated')+'.'));
 else panel.append(node('p','No award ceiling or floor in the Grants.gov record.'));
 if(d.eligibility)panel.append(node('p','Eligibility: '+d.eligibility.slice(0,300)));
 const h=d.history||{};
 if(!h.available){panel.append(node('p',h.reason||'Funder history unavailable right now. Try again later.'));}
 else{
  panel.append(node('p','Past federal awards from this agency, fiscal years '+h.fiscalYears.join(', ')+'. Source: '+(h.source||'USAspending API')+'.'));
  if(h.partial)panel.append(node('p','Totals below cover the '+h.awardsIncluded+' largest awards in this period, not every award.'));
  panel.append(node('p','Total obligations: '+(boardMoney(h.totalObligations)||'not available')+'.'));
  panel.append(node('p',typeof h.awardCount==='number'?('Awards: '+h.awardCount.toLocaleString('en-US')+'.'):'Award count is not available for this agency in this period.'));
  panel.append(node('p',typeof h.medianAward==='number'?('Median award: '+boardMoney(h.medianAward)+'.'):'Median award size is not available for this agency in this period.'));
  if(Array.isArray(h.topAwards)&&h.topAwards.length){panel.append(node('p','Largest awards:'));const list=node('ul');for(const a of h.topAwards)list.append(node('li',a.recipient+': '+(boardMoney(a.amount)||'amount not stated')+(a.awardId?(' (Award '+a.awardId+')'):'')));panel.append(list);}
  if(h.cached)panel.append(node('p','Cached funder history.'));
 }
 card.append(panel);
}
function renderGrantsBoard(){const host=$('grants-board');if(!host)return;host.replaceChildren();const rows=boardGrants.filter(p=>!boardStage||p.pipeline?.status===boardStage).sort((a,b)=>{const da=a.pipeline?.deadline||'',db=b.pipeline?.deadline||'';if(!da&&!db)return a.title.localeCompare(b.title);if(!da)return 1;if(!db)return -1;return da.localeCompare(db)||a.title.localeCompare(b.title);});boardFiltered=rows;const empty=$('grants-empty'),emptyFilter=$('grants-empty-filter');if(empty)empty.hidden=boardGrants.length>0;if(emptyFilter)emptyFilter.hidden=!(boardGrants.length>0&&!rows.length);
 // Ten-stage pipeline board (Dec 9, 2026, E2E #7): one column per stage,
 // headed with the stage name and its count, cards sorted by close date
 // inside the column. The flat grid is gone; the card content is the
 // same details the Pipeline card shows (amount, next task, opportunity
 // number, close date, done count, bid decision).
 for(const stage of PIPELINE_STATUSES){
  const col=node('section');col.className='board-column';
  const inStage=rows.filter(p=>(p.pipeline?.status||'Considering')===stage);
  col.append(node('h3',stage+' ('+inStage.length+')'));
  for(const p of inStage){const c=card(col,p.title);const pl=p.pipeline||{status:'Considering',deadline:null,done:0,total:0};if(p.agency)c.append(node('p','Agency: '+p.agency));if(typeof pl.amount==='number')c.append(node('p','Amount: '+boardMoney(pl.amount)));else c.append(node('p','Amount: not stated'));if(pl.nextTask)c.append(node('p','Next task: '+pl.nextTask.type+' · '+pl.nextTask.title+(pl.nextTask.due?' · Due '+formatCloseDate(pl.nextTask.due):'')));else c.append(node('p','Next task: none'));if(p.grantNotice){const gl=node('p','Funding opportunity number: '+p.grantNotice+' · ');const ga=node('a','View on Grants.gov');ga.href='https://www.grants.gov/search-results-detail/'+p.grantNotice;ga.target='_blank';ga.rel='noopener noreferrer';gl.append(ga);c.append(gl);const fb=button('Funder',async()=>{fb.disabled=true;fb.textContent='Loading funder history…';
   // Staged progress (E2E #8): the dossier is one call, so the stages
   // are time-based and honest — after 10 s the button says so and
   // names the 30 s bound, instead of sitting on "Loading…" silently.
   const progressTimer=setTimeout(()=>{fb.textContent='Still loading funder history… this can take up to 30 seconds.';},10000);
   try{const d=await boardDossierWithRetry(p.grantNotice, p.agency);clearTimeout(progressTimer);renderBoardDossier(c,d);fb.remove();}catch(e){
   // Same fallback as the feed card: a failed dossier endpoint falls
   // back to a detail call so agency, ceiling, floor and eligibility
   // still render with history marked unavailable.
   try{const det=await call('grants-opportunities',{action:'detail',notice:p.grantNotice});clearTimeout(progressTimer);renderBoardDossier(c,{agency:det.item.agency,awardCeiling:det.item.awardCeiling,awardFloor:det.item.awardFloor,eligibility:det.item.eligibility,history:{available:false,reason:'Funder history unavailable right now. Try again later.'}});fb.remove();}catch(detailError){clearTimeout(progressTimer);fb.disabled=false;fb.textContent='Funder';c.querySelector('.dossier-error')?.remove();const err=node('p','Funder history could not be loaded'+(detailError&&detailError.message?' ('+detailError.message+')':'')+'. Open the original grant on Grants.gov.');err.className='dossier-error';c.append(err);}}},true);c.append(fb);}c.append(node('p',pl.deadline?('Close date: '+formatCloseDate(pl.deadline)+' · '+pipelineCountdown(pl.deadline)):pipelineCountdown(null)));c.append(node('p',boardProgressLine(boardProgress.get(p.id),pl)));if(p.bidDecision)c.append(node('p','Bid decision: '+p.bidDecision+(p.fitScore===null||p.fitScore===undefined?'':' · Fit score '+p.fitScore)));const orgName=myOrgs.find(o=>o.org_id===p.org_id);if(orgName)c.append(node('p','Organization: '+orgName.kb_organizations.name));c.append(node('p','Updated '+new Date(p.updated_at).toLocaleString()),button('Open project',()=>open(p.id)));}
  host.append(col);
 }
}

// "Your next step" checklist on the dashboard (Dec 9, 2026, UX first
// slice, change 4): the same five saved-state steps as the project
// Overview checklist, aggregated across the caller's organizations and
// projects by the dashboardOnboarding action. It renders for every
// signed-in user until their first proposal is sent, regardless of the
// intelligence flag: this loader never reads featureFlags.intelligence.
// PR2 UX #5 (Dec 9, 2026): the seven tab names are fixed; the server
// returns them directly and the flag no longer renames any tab.
async function loadDashboardChecklist(){
 const host=$('next-step');if(!host)return;
 const areaLabel=a=>({'Review':'Review (should we bid?)'}[a]||a);
 const go=async area=>{
  if(area==='Knowledge Library'){location.href='/knowledge.html';return;}
  const id=host.dataset.projectId;
  if(!id){$('create').scrollIntoView();return;}
  // PR2 UX #5 (Dec 9, 2026): the server returns the seven tab names
  // directly (Draft, Review), so no old-name mapping is needed.
  if(area==='Review')tab='Review';
  else if(area==='Draft')tab='Draft';
  else if(area==='RFP')tab='RFP';
  else tab='Overview';
  await open(id);
 };
 const showSteps=r=>{
  host.replaceChildren();
  const c=card(host,'Your next step');
  const checking=r.steps.some(x=>x.done===null||x.done===undefined);
  c.replaceChildren(node('h3',checking?'Checking setup progress…':'Your next step: '+areaLabel(r.next)),node('p',checking?'Setup progress comes from your saved project and organization sources.':r.completed+' of '+r.total+' setup steps complete'));
  const ol=node('ol');
  for(const x of r.steps)ol.append(node('li',(x.done===null?'Checking: ':x.done?'Complete: ':'Next: ')+x.label));
  c.append(ol);
  if(!checking){
   c.append(button('Continue: '+areaLabel(r.next),()=>go(r.next)),node('p','Progress comes from your saved project and organization sources.'));
   // Guided evidence pack (seed-the-library, slice 2, Dec 10, 2026):
   // when the next step is the Knowledge Library, point at the pack
   // there instead of duplicating its checklist on the dashboard.
   if(r.next==='Knowledge Library'){
    const pack=node('p','Seed the library first: ');
    const link=node('a','the five-document evidence pack');link.href='/knowledge.html#evidence-pack';
    pack.append(link,document.createTextNode(' — capability statement, past performance, team bios, rate card, and compliance/certifications.'));
    c.append(pack);
   }
  }
 };
 try{
  const r=await api({action:'dashboardOnboarding'});
  if(r.sent){host.hidden=true;host.replaceChildren();return;}
  host.dataset.projectId=r.projectId||'';
  host.hidden=false;
  showSteps(r);
 }catch(e){
  host.hidden=false;host.replaceChildren();
  const c=card(host,'Your next step');
  c.append(node('p','Could not load saved setup progress: '+e.message));
  c.append(button('Retry setup progress',()=>{loadDashboardChecklist();},true));
 }
}

async function loadClientUsage(){
 const host=$('client-usage'),status=$('client-usage-status'),list=$('client-usage-list');
 if(!host||!status||!list)return;
 host.hidden=false;list.replaceChildren();status.textContent='Loading client usage…';
 try{
  const data=await dashboardApi({action:'clientUsage'},'Client usage');
  if(!data.clients.length){status.textContent='No client organizations yet. Organizations you join appear here with their proposal activity.';return;}
  status.textContent=data.totals.projects+' projects · '+data.totals.jobs+' jobs across '+data.clients.length+' client '+(data.clients.length===1?'organization':'organizations')+'. Jobs are background drafting and processing runs; they are not emailed proposal credits.'+(data.truncated?' Showing at most the first 1,000 projects and jobs; totals may be incomplete for larger accounts.':'');
  for(const c of data.clients){
   const row=card(list,c.name);
   row.append(node('p','Your role: '+c.role+' · '+c.projects+' '+(c.projects===1?'project':'projects')+' · '+c.jobs.total+' jobs ('+c.jobs.draft+' drafts, '+c.jobs.export+' exports) · '+c.jobs.completed+' completed, '+c.jobs.failed+' failed, '+c.jobs.pending+' in progress.'));
   row.append(node('p',c.lastActivity?'Last activity: '+new Date(c.lastActivity).toLocaleString()+'.':'No proposal jobs yet.'));
   // Finding #19 (Dec 9, 2026, PR2): "N failed" used to be a dead
   // end. Each client row now expands to the failed jobs and their
   // reasons (the failure code and its plain-language reason), with a
   // link to open the project for the full job list.
   if(c.jobs.failed>0){const det=node('details');det.append(node('summary','Failed jobs ('+c.jobs.failed+') — what failed and why'));if(!(c.failedJobs||[]).length)det.append(node('p','Failed jobs could not be listed from this response. Open the project for the full job list.'));for(const f of c.failedJobs||[]){det.append(node('p',(f.projectTitle||'Untitled project')+' · '+(f.kind||'job')+' · '+(f.createdAt?new Date(f.createdAt).toLocaleString():'date unknown')+' · '+(jobErrorText({error_code:f.errorCode})||'Failed with no reason recorded.')));if(f.projectId)det.append(button('Open project',()=>{void open(f.projectId);},true));}if(c.failedTruncated)det.append(node('p','Showing the first '+(c.failedJobs||[]).length+' failed jobs. Open the project for the full job list.'));row.append(det);}
  }
 }catch(e){status.textContent='Client usage could not be loaded: '+e.message;dashboardRetry(list,'client usage',loadClientUsage);}
}
async function open(id){view=await api({action:'get',projectId:id});if(view.project.state&&view.project.state.grant&&tab==='Send & Track')tab='Overview';lastOpenedId=id;history.replaceState(null,'','#'+id);analysis=null;const fromList=!$('dashboard').hidden;$('dashboard').hidden=true;render();if(fromList)$('project').scrollIntoView();message('Saved project loaded.');}
async function loadApprovalInbox(){
 const host=$('approval-inbox-list'),status=$('approval-inbox-status');
 if(!host)return;
 host.replaceChildren();
 const orgs=myOrgs.filter(o=>!orgFilter||o.org_id===orgFilter);
 if(!orgs.length){if(status)status.textContent='No organizations yet.';return;}
 if(status)status.textContent='Loading approvals…';
 let total=0,loaded=0;const failures=[];
 for(const org of orgs){
  try{
   const data=await dashboardApi({action:'approvalInbox',orgId:org.org_id},'Approvals for '+org.kb_organizations.name);
   loaded++;
   const approvals=data.approvals||[];total+=approvals.length;
   for(const a of approvals){
    const c=card(host,(a.projectTitle||'Proposal')+' · submitted revision '+a.submittedRevision);
    c.append(node('p','Submitted '+new Date(a.createdAt).toLocaleString()+(a.note?' · Note: '+a.note:'')));
    c.append(button('Open project',()=>open(a.projectId),true));
   }
  }catch(e){failures.push(org.kb_organizations.name+': '+e.message);}
 }
 if(failures.length){host.append(node('p','Approvals could not be loaded for '+failures.join('; ')));dashboardRetry(host,'approvals',loadApprovalInbox);}
 if(status)status.textContent=(total?total+' proposal'+(total===1?'':'s')+' awaiting your approval.':loaded?'Nothing awaiting your approval.':'Approvals could not be loaded. Use Retry below.')+(failures.length&&loaded?' Some organizations failed to load; see Retry below.':'');
}
// Dashboard homes (Dec 9, 2026, UX #9): Proposals and My Grants are
// separate homes. Proposal customers never see the grant sections
// unless they open My Grants; the choice is remembered for the session
// and defaults to Proposals.
function setDashboardHome(which){
 const grants=which==='grants';
 const proposalsHome=$('proposals-home'),grantsHome=$('grants-home');
 if(proposalsHome)proposalsHome.hidden=grants;
 if(grantsHome)grantsHome.hidden=!grants;
 const pb=$('home-proposals'),gb=$('home-grants');
 if(pb){pb.setAttribute('aria-pressed',String(!grants));pb.classList.toggle('secondary',grants);}
 if(gb){gb.setAttribute('aria-pressed',String(grants));gb.classList.toggle('secondary',!grants);}
 try{sessionStorage.setItem('tendercrest.dashboardHome',grants?'grants':'proposals');}catch{/* Private mode: the home resets to Proposals. */}
}
function dashboardHome(){
 let saved=null;
 try{saved=sessionStorage.getItem('tendercrest.dashboardHome');}catch{saved=null;}
 return saved==='grants'?'grants':'proposals';
}
// Proposal gaps/usage reload here too (Dec 12, 2026 clubbed fix):
// they were only loaded at init and on org-filter change, so after
// deleteProject returned to the dashboard the gaps list still linked
// to the deleted project's requirements.
// The board reload is awaited alongside the project list: deleteProject
// awaits showProjects, and a fire-and-forget board load left the deleted
// project visible until the next reload. loadGrantsBoard dedupes
// in-flight requests, so the refresh call and the awaited call below
// share one load. (Single-line function: the currently-open-label test
// extracts this line verbatim.)
function showProjects(){view=null;$('project').hidden=true;$('dashboard').hidden=false;history.replaceState(null,'',location.pathname);window.scrollTo(0,0);message('Choose a project or open a saved one.');loadDashboardChecklist();loadGrantsBoard().catch(e=>message(e.message,true));loadSavedSearches().catch(e=>message(e.message,true));loadAnswersLibrary().catch(e=>message(e.message,true));loadTemplates().catch(e=>message(e.message,true));loadContentLibrary().catch(e=>message(e.message,true));loadApprovalInbox().catch(e=>message(e.message,true));loadProposalGaps().catch(e=>message(e.message,true));loadProposalUsage().catch(e=>message(e.message,true));return Promise.all([projects(),loadGrantsBoard()]).catch(e=>message(e.message,true));}
async function deleteProject(deleteAnalyses=false){
 const id=view.project.id;
 // Dec 10, 2026 (E2E follow-up item 14): project deletion never
 // auto-purges the org's saved analyses. When the caller explicitly
 // asked for it in the danger-zone dialog, the analyses this project
 // linked are deleted first — a failed analysis delete aborts the
 // project deletion, so a half-deleted project is impossible.
 if(deleteAnalyses){
  for(const linked of projectLinkedAnalyses(view.project.state))await compliance({action:'delete',analysisId:linked.id});
 }
 await api({action:'delete',projectId:id,confirm:'DELETE '+id});
 await showProjects();
 message('Project and its private copies deleted.'+(deleteAnalyses?' Its saved analyses were deleted too.':''));
}
function checklist(parent){const c=card(parent,'Submission checklist');c.append(node('p',view.readiness.ready?'Checklist resolved. Final authorized sign-off is still required.':'Resolve these items before final sign-off.'));const breakdown=blockerBreakdownLine(view.readiness.blockerCounts);if(breakdown)c.append(node('p',breakdown));const s=view.project.state;const search=field(c,'Search checklist items','search',checklistQuery);const list=node('div');c.append(list);const drawChecklist=()=>{const filtered=searchListItems(view.readiness.blockers,checklistQuery,b=>blockerSearchText(b,s.requirements,s.sections));const page=paginateList(filtered,checklistPage,25);list.replaceChildren();const ul=node('ul');for(const b of page.items)ul.append(node('li',readableBlocker(b,s.requirements,s.sections)));list.append(ul);appendPager(list,page,p=>{checklistPage=p;},drawChecklist);};search.oninput=()=>{checklistQuery=search.value;checklistPage=0;drawChecklist();};drawChecklist();c.append(node('p',checklistCountsLine(view.readiness.wordCount,view.readiness.pageCount)));}
function unresolvedCard(parent){const items=view.unresolved||[];if(!items.length)return;const c=card(parent,'Unresolved traceability items ('+items.length+')');c.append(node('p','Unsupported statements stay visible here until evidence coverage is confirmed and the response is approved. Coverage and response approval are separate: a well-supported requirement can still have an unapproved response.'));for(const item of items.slice(0,10))c.append(node('p',item.stableId+' · '+truncate(item.text,120)+' · '+item.reasons.join('; ')));if(items.length>10)c.append(node('p','Showing 10 of '+items.length+'. Open the Requirements tab for the full list.'));}
// Approval as a workflow step (Feature 9): submit for approval, decide
// as a named approver, and the Approved-by line. Approval is a status
// and a record, not a lock: the author can still edit while in review,
// and an edit after submission marks the approval outdated until
// re-submitted. This card touches only the draft view; the Reviews tab
// team-review flow, finalApprove and the consultant workspace are
// untouched. The decide buttons show for any named pending approver;
// the server checks approver identity, so no role gate is applied here.
function approvalStatusLabel(status){return {none:'Not submitted for approval','in-review':'In review',approved:'Approved','changes-requested':'Changes requested — back in Draft',outdated:'Outdated — edited after submission'}[status]||status;}
function approvalCard(parent,s){
 const summary=view.proposalApprovalSummary||{status:'none',approvers:[],approvedBy:[],requestedChanges:null};
 const c=card(parent,'Approval');
 c.append(node('p','Status: '+approvalStatusLabel(summary.status)));
 if(summary.status==='approved'&&summary.approvedBy.length)c.append(node('p','Approved by '+summary.approvedBy.map(a=>a.label+' on '+new Date(a.at).toLocaleDateString()).join(', ')+'.'));
 if(summary.requestedChanges)c.append(node('p','Changes requested by '+summary.requestedChanges.label+(summary.requestedChanges.at?' on '+new Date(summary.requestedChanges.at).toLocaleDateString():'')+': '+summary.requestedChanges.comment));
 if(summary.status==='outdated')c.append(node('p','The draft changed after submission. Re-submit for approval to get a current decision.'));
 if(summary.submittedAt)c.append(node('p','Submitted '+(summary.submittedBy?('by '+summary.submittedBy+' · '):'')+new Date(summary.submittedAt).toLocaleString()+'.'));
 for(const a of summary.approvers)c.append(node('p',(a.approverLabel||a.approverId)+' · '+a.status+(a.decidedAt?' · '+new Date(a.decidedAt).toLocaleString():'')+(a.comment?' · '+a.comment:'')));
 const mine=(view.proposalApprovals||[]).filter(a=>a.status==='pending'&&a.approverId===user.id);
 for(const a of mine){
  c.append(node('p','You are a named approver on this proposal.'));
  const comment=field(c,'Comment (required when requesting changes)','textarea','');
  c.append(button('Approve',async()=>{await api({action:'approvalDecide',projectId:view.project.id,revision:view.project.revision,evidenceEpoch:view.project.evidence_epoch,approvalId:a.id,decision:'approved',comment:comment.value.trim()||null});await open(view.project.id);message('Proposal approved.');},true));
  c.append(button('Request changes',async()=>{if(!comment.value.trim()){message('Add a comment when requesting changes.',true);return;}await api({action:'approvalDecide',projectId:view.project.id,revision:view.project.revision,evidenceEpoch:view.project.evidence_epoch,approvalId:a.id,decision:'changes-requested',comment:comment.value.trim()});await open(view.project.id);message('Changes requested. The project is back in Draft.');},true));
 }
 if(canWrite()&&summary.status!=='in-review'){
  // PR2 B4 (Dec 9, 2026): the Approver(s) <select multiple> could not
  // be selected in this viewport, so "Submit for approval" silently did
  // nothing and only a small hint named the problem. Approvers are now
  // checkboxes, and a missing choice is an inline error inside this
  // card, not only a distant message.
  const eligible=view.members.filter(m=>['manager','reviewer'].includes(m.role));
  const f=form(c,'Submit for approval',async()=>{
   approverError.hidden=true;
   const approverIds=approverBoxes.filter(b=>b.checked).map(b=>b.value);
   if(!approverIds.length){approverError.textContent='Choose at least one approver before submitting.';approverError.hidden=false;throw Error('Choose at least one approver.');}
   await api({action:'approvalSubmit',projectId:view.project.id,revision:view.project.revision,evidenceEpoch:view.project.evidence_epoch,approverIds,note:note.value.trim()||null});
   await open(view.project.id);message('Submitted for approval.');
  });
  const approverBoxes=[];
  if(!eligible.length)f.append(node('p','No managers or reviewers are on this project yet. Add a project member in Review first.'));
  for(const m of eligible){const label=node('label'),box=node('input');box.type='checkbox';box.value=m.user_id;label.append(box,node('span',' '+(m.label||m.user_id)+' · '+m.role));f.append(label);approverBoxes.push(box);}
  const approverError=node('p');approverError.className='error';approverError.hidden=true;f.append(approverError);
  const note=field(f,'Note for the approver(s) (optional)','textarea','');
  submit(f,'Submit for approval');
  if(summary.status==='approved')c.append(node('p','Re-submitting supersedes this approval and starts a new review.'));
 }
}
function overview(parent,s){
 // PR2 UX #6 (Dec 9, 2026): a sample proposal says so on its Overview.
 if(s.sample){const sampleCard=card(parent,'Sample proposal');sampleCard.append(node('p','This is fictional data for trying the product: a managed service desk proposal for Fictional Harbor Borough, from Fictional Cedar Support. Nothing here is real. Delete it any time from Project settings.'));}
 if(featureFlags.intelligence)enhancement.profile(parent,s);const grid=node('div');grid.className='grid';parent.append(grid);
 // Nov 25 full-site review, logged-in #13: when Bid Intelligence is on,
 // the recorded decision lives in intelligenceDecision, not the legacy
 // decision field — the overview used to read the legacy field and report
 // "Not recorded" for a decision that was recorded.
 const bidDecision=featureFlags.intelligence?s.intelligenceDecision:s.decision;
 for(const [title,t] of [['Requirements',s.requirements.filter(r=>r.status==='Compliant').length+' / '+s.requirements.length+' human-reviewed compliant'],['Sections',s.sections.filter(x=>x.status==='approved').length+' / '+s.sections.length+' approved'],['Evidence',s.evidence.filter(e=>e.decision==='accepted'&&!e.stale).length+' accepted mappings'],['Bid decision',bidDecision?(bidDecision.value+(bidDecision.stale?' · needs renewed decision':'')):'Not recorded']])card(grid,title).append(node('p',t));
 if(!bidDecision)parent.append(button('Record a bid decision',()=>{tab='Review';render();},true));
 // Grant Mode: the gaps checklist and the never-invents promise, beside the
 // workflow. Missing evidence is counted from requirement traces; the full
 // list lives in the checklist and Requirements tab.
 if(s.grant){const missing=s.requirements.filter(r=>['missing-evidence','not-assessed'].includes((r.trace||{}).coverage)).length,unverified=s.sections.filter(x=>x.unverified).length;const gc=card(parent,'Grant project: funding opportunity (NOFO)');gc.append(node('p','Break the funding opportunity (NOFO) into a requirements checklist, draft each section only from your evidence, and export the compliance matrix. Every claim is traced to your evidence or the NOFO; anything unverified is flagged, never invented.'),node('p',s.requirements.length===0?'No requirements yet. Break the NOFO into requirements first to build the checklist.':missing+' requirement(s) still need evidence · '+unverified+' section(s) still unverified.'),button('Open Requirements',()=>{tab='Requirements';render();},true));if(s.grantNotice){const gl=node('p','Funding opportunity number: '+s.grantNotice+' · ');const ga=node('a','View on Grants.gov');ga.href='https://www.grants.gov/search-results-detail/'+s.grantNotice;ga.target='_blank';ga.rel='noopener noreferrer';gl.append(ga);gc.append(gl);}
  // The linked opportunity, from stored state (E2E #3/#5, phase 2): the
  // number alone used to be all the project showed, while agency,
  // ceiling and close date were invisible here even though the server
  // stored them. All four now render from the stored project state.
  if(s.grantAgency)gc.append(node('p','Agency: '+s.grantAgency));
  if(typeof s.grantAwardCeiling==='number'&&Number.isFinite(s.grantAwardCeiling)&&s.grantAwardCeiling>=0)gc.append(node('p','Award ceiling: '+boardMoney(s.grantAwardCeiling)));
  const grantDeadline=pipelineState(s).deadline;if(grantDeadline)gc.append(node('p','Close date: '+formatCloseDate(grantDeadline)+' · '+pipelineCountdown(grantDeadline)));
  // Pipeline card: stage, close date, and checklist for this grant, the
  // same details the My Grants board shows. Every edit saves the whole
  // pipeline object at once, so the board and this card can never disagree.
  const pl=pipelineState(s),pc=card(parent,'Pipeline');
  pc.append(node('p','Stage, close date, and checklist for this grant. The My Grants board shows the same details.'));
  const savePipeline=async overrides=>{const current=pipelineState(view.project.state);await mutate('pipeline',{status:overrides.status??current.status,deadline:overrides.deadline!==undefined?overrides.deadline:current.deadline,tasks:overrides.tasks??current.tasks});render();};
  if(canWrite()){
   // A legacy "In review" stage is display-only: the select offers only
   // the ten stages, so the note says so until the user re-stages it.
   if(pl.status==='In review')pc.append(node('p','Stage: In review (legacy stage — pick one of the ten stages below to re-stage this grant).'));
   const stageSel=select(pc,'Stage',PIPELINE_STATUSES,pl.status);
   // E2E #2 (Dec 9, 2026, phase 2): the select used to keep showing
   // the new stage while the save ran, and a failed save left it there,
   // so the UI lied about the stored stage. It is disabled while
   // saving, and a failed save restores the previous stage.
   stageSel.onchange=()=>run(async()=>{const previousStage=pipelineState(view.project.state).status;stageSel.disabled=true;try{await savePipeline({status:stageSel.value});
    // Verify-after-write (Dec 10, 2026, E2E follow-up item 18): a
    // stage save racing the company-profile save used to leave "Stage
    // saved" / "Company profile saved" on screen while the reload
    // showed the old value. The banner shows only when the saved state
    // actually holds the new stage; otherwise the saved project is
    // reloaded and the failure is stated instead of confirmed.
    if(pipelineState(view.project.state).status!==stageSel.value){await open(view.project.id);message('Stage did not stick — the saved project was reloaded. Pick the stage again.',true);return;}
    message('Stage saved.');}catch(e){stageSel.value=previousStage;throw e;}finally{stageSel.disabled=false;}});
   const deadlineInput=field(pc,'Close date','date',pl.deadline||'');
   deadlineInput.onchange=()=>run(async()=>{const previousDeadline=pipelineState(view.project.state).deadline||'';deadlineInput.disabled=true;try{await savePipeline({deadline:deadlineInput.value||null});message('Close date saved.');}catch(e){deadlineInput.value=previousDeadline;throw e;}finally{deadlineInput.disabled=false;}});
  }else{
   pc.append(node('p','Stage: '+pl.status));
   if(pl.deadline)pc.append(node('p','Close date: '+formatCloseDate(pl.deadline)));
  }
  pc.append(node('p',pl.deadline?pipelineCountdown(pl.deadline):'No close date stated'));
  // Award ceiling: the feed-stated ceiling where the feed states one,
  // else not stated, never guessed. Editable here through the settings
  // action; the board shows the same value.
  const ceiling=typeof s.grantAwardCeiling==='number'&&Number.isFinite(s.grantAwardCeiling)&&s.grantAwardCeiling>=0?s.grantAwardCeiling:null;
  pc.append(node('p',ceiling===null?'Award ceiling: not stated':'Award ceiling: '+boardMoney(ceiling)));
  if(canWrite()){
   const ceilingInput=field(pc,'Award ceiling (USD)','number',ceiling===null?'':String(ceiling));
   ceilingInput.min='0';ceilingInput.step='any';ceilingInput.inputMode='decimal';
   ceilingInput.onchange=()=>run(async()=>{const previousCeiling=ceiling===null?'':String(ceiling);ceilingInput.disabled=true;try{const st=view.project.state,raw=ceilingInput.value.trim();if(raw===''){await mutate('settings',{title:st.title,company:st.company.name,accent:st.company.accent,grantAwardCeiling:null});render();message('Award ceiling cleared.');return;}const value=Number(raw);if(!Number.isFinite(value)||value<0)throw Error('Award ceiling must be a number from 0 up, or empty to clear it.');await mutate('settings',{title:st.title,company:st.company.name,accent:st.company.accent,grantAwardCeiling:value});render();message('Award ceiling saved.');}catch(e){ceilingInput.value=previousCeiling;throw e;}finally{ceilingInput.disabled=false;}});
  }
  const nextTask=nextPipelineTask(pl.tasks);
  pc.append(node('p',nextTask?('Next task: '+nextTask.type+' · '+nextTask.title+(nextTask.due?' · Due '+formatCloseDate(nextTask.due):'')):'No open tasks'));
  const taskList=node('ul');taskList.className='pipeline-tasks';pc.append(taskList);
  pl.tasks.forEach((t,i)=>{
   const li=node('li');
   const box=node('input');box.type='checkbox';box.checked=t.done;box.disabled=!canWrite();
   if(canWrite())box.onchange=()=>run(async()=>{const previousDone=t.done;box.disabled=true;try{const tasks=pipelineState(view.project.state).tasks.map((x,j)=>j===i?{...x,done:box.checked}:x);await savePipeline({tasks});message('Task updated.');}catch(e){box.checked=previousDone;throw e;}finally{box.disabled=false;}});
   const label=node('span',t.type+' · '+t.title+(t.due?' · Due '+formatCloseDate(t.due):'')+(t.assignee?' · '+memberLabel(view.members,t.assignee):'')+(t.reminderDays?' · Remind '+t.reminderDays+(t.reminderDays===1?' day':' days')+' before due':''));if(t.done)label.className='task-done';
   li.append(box,label);
   // Task type (Feature 4): a fixed list, changeable per task. Tasks
   // saved before this feature read back as General, never as blank.
   if(canWrite()){
    const typeSel=node('select');typeSel.setAttribute('aria-label','Task type for '+t.title);
    for(const ty of PIPELINE_TASK_TYPES)typeSel.append(new Option(ty,ty));
    typeSel.value=t.type;
    typeSel.onchange=()=>run(async()=>{const previousType=t.type;typeSel.disabled=true;try{const tasks=pipelineState(view.project.state).tasks.map((x,j)=>j===i?{...x,type:typeSel.value}:x);await savePipeline({tasks});message('Task type saved.');}catch(e){typeSel.value=previousType;throw e;}finally{typeSel.disabled=false;}});
    li.append(typeSel);
    // Task due date, assignee and per-task reminder (Dec 9, 2026, E2E
    // #16, phase 2): each saves on change, with the same disable and
    // restore-on-error as the other task controls. A reminder fires
    // only when a due date is set, so its control is disabled until
    // one exists.
    const dueInput=node('input');dueInput.type='date';dueInput.value=t.due||'';dueInput.setAttribute('aria-label','Due date for '+t.title);
    dueInput.onchange=()=>run(async()=>{const previousDue=t.due||'';dueInput.disabled=true;try{const tasks=pipelineState(view.project.state).tasks.map((x,j)=>j===i?{...x,due:dueInput.value||null}:x);await savePipeline({tasks});message('Task due date saved.');}catch(e){dueInput.value=previousDue;throw e;}finally{dueInput.disabled=false;}});
    li.append(dueInput);
    const assigneeSel=node('select');assigneeSel.setAttribute('aria-label','Assignee for '+t.title);
    assigneeSel.append(new Option('Unassigned',''));
    for(const m of view.members)assigneeSel.append(new Option(m.label||m.user_id,m.user_id));
    assigneeSel.value=t.assignee||'';
    assigneeSel.onchange=()=>run(async()=>{const previousAssignee=t.assignee||'';assigneeSel.disabled=true;try{const tasks=pipelineState(view.project.state).tasks.map((x,j)=>j===i?{...x,assignee:assigneeSel.value||null}:x);await savePipeline({tasks});message('Task assignee saved.');}catch(e){assigneeSel.value=previousAssignee;throw e;}finally{assigneeSel.disabled=false;}});
    li.append(assigneeSel);
    const reminderSel=node('select');reminderSel.setAttribute('aria-label','Reminder for '+t.title);
    for(const [v,l] of [['','No reminder'],['1','1 day before due'],['3','3 days before due'],['7','7 days before due']])reminderSel.append(new Option(l,v));
    reminderSel.value=t.reminderDays===undefined||t.reminderDays===null?'':String(t.reminderDays);
    reminderSel.disabled=!t.due;reminderSel.title=t.due?'':'Set a due date first: reminders fire before the due date.';
    reminderSel.onchange=()=>run(async()=>{const previousReminder=t.reminderDays===undefined||t.reminderDays===null?'':String(t.reminderDays);reminderSel.disabled=true;try{const tasks=pipelineState(view.project.state).tasks.map((x,j)=>j===i?{...x,reminderDays:reminderSel.value===''?null:Number(reminderSel.value)}:x);await savePipeline({tasks});message('Task reminder saved.');}catch(e){reminderSel.value=previousReminder;throw e;}finally{reminderSel.disabled=false;}});
    li.append(reminderSel);
   }
   if(canWrite()){const delBtn=button('Delete',()=>run(async()=>{delBtn.disabled=true;try{const tasks=pipelineState(view.project.state).tasks.filter((x,j)=>j!==i);await savePipeline({tasks});message('Task deleted.');}finally{delBtn.disabled=false;}}),true);li.append(delBtn);}
   taskList.append(li);
  });
  pc.append(node('p',pipelineDoneCount(pl.tasks)+' of '+pl.tasks.length+' done'));
  if(canWrite()){
   // The Add button is disabled while the save runs (E2E #16, phase 2):
   // a second click used to queue behind the first in the single-slot
   // action queue and then run against the rebuilt, empty form, which
   // surfaced a stale "Enter a task title." error and made the first
   // click look like it failed. Typing in the title clears a stale
   // error immediately, so an old failure never stands next to new text.
   const addTask=form(pc,'Add a task',async f=>{const title=addTitle.value.trim();if(!title)throw Error('Enter a task title.');addButton.disabled=true;try{const tasks=[...pipelineState(view.project.state).tasks,{title,type:addType.value,done:false,due:addDue.value||null,assignee:addAssignee.value||null,reminderDays:addReminder.value===''?null:Number(addReminder.value)}];await savePipeline({tasks});message('Task added.');}finally{addButton.disabled=false;}});
   const addTitle=field(addTask,'Task','text','');addTitle.oninput=()=>{if($('message').className==='error')message('');};
   const addType=select(addTask,'Task type',PIPELINE_TASK_TYPES,'General');
   const addDue=field(addTask,'Due date','date','');
   const addAssignee=select(addTask,'Assignee',[['','Unassigned'],...view.members.map(m=>[m.user_id,m.label||m.user_id])],'');
   const addReminder=select(addTask,'Reminder',[['','No reminder'],['1','1 day before due'],['3','3 days before due'],['7','7 days before due']],'');
   const addButton=submit(addTask,'Add task');
  }
  // Reusable answers on the Overview (Dec 9, 2026, E2E #11): the
  // Evidence tab has an insert control, but the Overview did not, so a
  // grant writer opening a project saw no way to insert one. The card
  // below mirrors the Evidence tab picker: pick an approved answer and
  // a requirement, insert as a suggestion for evidence review, never as
  // accepted evidence.
  if(s.grant){
   const ovLibCard=card(parent,'Reusable answers');
   ovLibCard.append(node('p','Inserting an answer adds it as a suggestion for evidence review, never as accepted evidence.'));
   if(!canWrite()){ovLibCard.append(node('p','Sign in as a writer to insert reusable answers.'));}
   else if(!s.requirements.length){ovLibCard.append(node('p','No requirements yet. Break the NOFO into requirements to create the checklist; reusable answers insert against a requirement.'));}
   else{
    const ovLibBox=node('div');ovLibCard.append(ovLibBox);
    const drawOvLib=async()=>{
     ovLibBox.replaceChildren(node('p','Loading reusable answers…'));
     try{
      const entries=await libraryForOrg(view.project.org_id);
      ovLibBox.replaceChildren();
      if(!entries.length){ovLibBox.append(node('p','No reusable answers yet. Save one from an approved answer, or write one in My answers on the dashboard.'));return;}
      for(const e of entries){
       const ec=card(ovLibBox,e.question);
       ec.append(node('p','Category: '+answerCategory(e.category)+' · Revision '+e.revision));
       ec.append(node('blockquote',e.answer));
       const reqSel=node('select');reqSel.setAttribute('aria-label','Requirement for '+e.question);
       for(const r of s.requirements){const o=node('option',(r.stableId||r.id)+' · '+truncate(r.text,80));o.value=r.id;reqSel.append(o);}
       ec.append(reqSel,button('Insert as suggestion',async()=>{await mutate('insertLibraryAnswer',{requirementId:reqSel.value,answerId:e.id});render();message('Reusable answer inserted as a suggestion. Review it in Evidence before accepting.');},true));
      }
     }catch(err){ovLibBox.replaceChildren(node('p','Reusable answers could not be loaded: '+err.message));}
    };
    void drawOvLib();
   }
  }
  if(canWrite()){const bf=form(parent,'Grant budget: table and narrative',async()=>{const rows=[];for(const row of budgetRows.querySelectorAll('[data-budget-row]')){const item=row.querySelector('[data-item]').value.trim(),amountText=row.querySelector('[data-amount]').value.trim(),note=row.querySelector('[data-note]').value.trim();if(!item&&!amountText&&!note)continue;const amount=amountText===''?0:Number(amountText);if(!Number.isFinite(amount)||amount<0)throw Error('Budget amount for '+(item||'this line')+' must be a number from 0 up.');rows.push({item,amount,note});}await mutate('budget',{rows,narrative:budgetNarrative.value});render();message('Budget saved.');});bf.append(node('p','Simple table and narrative only. No indirect-cost rates, modular budgets, multi-year schedules or sub-awards.'));const budgetRows=node('div');bf.append(budgetRows);const addRow=(r)=>{const row=node('div');row.setAttribute('data-budget-row','');const item=node('input');item.setAttribute('data-item','');item.placeholder='Budget item';item.setAttribute('aria-label','Budget item');item.maxLength=200;item.value=r?.item||'';const amount=node('input');amount.setAttribute('data-amount','');amount.type='number';amount.min='0';amount.step='any';amount.placeholder='Amount (USD)';amount.setAttribute('aria-label','Budget amount in USD');amount.inputMode='decimal';amount.value=r?.amount??'';const note=node('input');note.setAttribute('data-note','');note.placeholder='Note';note.setAttribute('aria-label','Budget note');note.maxLength=500;note.value=r?.note||'';row.append(item,amount,note);budgetRows.append(row);};for(const r of (s.budget?.rows||[]))addRow(r);if(!(s.budget?.rows||[]).length)addRow();bf.append(button('Add budget line',()=>addRow(),true));const budgetNarrative=field(bf,'Budget narrative','textarea',s.budget?.narrative||'');submit(bf,'Save budget');}}
 checklist(parent);if(view.readinessView){const rc=card(parent,'Submission readiness');rc.append(node('p',view.readinessView.scopeNote));for(const l of view.readinessView.summary.lines)rc.append(node('p',l));if(view.readinessView.factorCoverage){const fc=view.readinessView.factorCoverage;rc.append(node('p',fc.coveragePercent===null?'Evaluation-factor coverage: no evaluation factors in '+(s.grant?'this NOFO.':'this RFP.'):'Evaluation-factor coverage: '+fc.covered+' of '+fc.total+' factors have drafted responses ('+fc.coveragePercent+'%).'));if(fc.note)rc.append(node('p',fc.note));}rc.append(node('p',view.readinessView.summary.done+' done · '+view.readinessView.summary.notApplicable+' not applicable · '+view.readinessView.summary.unresolved+' outstanding of '+view.readinessView.summary.total+' items.'),button('Open Review',()=>{tab='Review';render();},true));}if(view.amendments&&view.amendments.length){const ac=card(parent,'Solicitation amendments ('+view.amendments.length+')');for(const a of view.amendments){const counts=amendmentCounts(a);ac.append(node('p','Version '+a.versionNumber+' · '+amendmentKindLabels[a.kind]+' · '+a.status+' · '+counts.unresolved+' of '+counts.total+' proposed changes unresolved.'));}ac.append(button('Open Amendments',()=>{tab='RFP';render();},true));}unresolvedCard(parent);const approved=s.sections.filter(x=>x.status==='approved').length,sc=card(parent,'Proposal sections');sc.append(node('p',s.sections.length+' sections · '+approved+' approved · '+(s.sections.length-approved)+' need review.'),button('Open in Draft',()=>{tab='Draft';render();},true));
 // PR2 UX #5 (Dec 9, 2026): the full approval card lives in Review.
 // Overview keeps a one-line status with a link to it; pricing moved
 // to the Draft tab and older records moved to Review.
 const approvalSummary=view.proposalApprovalSummary||{status:'none'};
 parent.append(node('p','Approval: '+approvalStatusLabel(approvalSummary.status)+'.'),button('Open Review',()=>{tab='Review';render();},true));
 if(canWrite()){const f=form(parent,'Project and company branding',async()=>{await mutate('settings',{title:title.value,company:company.value,accent:accent.value,grant:grantBox.checked});render();message('Branding saved.');});const title=field(f,'Project title','text',s.title),company=field(f,'Company name','text',s.company.name),accent=field(f,'Brand color','color',s.company.accent);const gl=node('label'),grantBox=node('input');grantBox.type='checkbox';grantBox.checked=!!s.grant;gl.append(grantBox,node('span',' Grant project (funding opportunity (NOFO))'));f.append(gl);submit(f,'Save branding');}
 const notices=card(parent,'Your notifications');notices.append(node('p','Notifications are in-app. Opt-in email reminders contain only a workspace link and are subject to delivery availability. Share organization invitation links privately; project access is granted separately.'));if(!view.notifications.length)notices.append(node('p','No notifications yet. Assignments and mentions will appear here.'));for(const n of view.notifications){const kindLabel=n.kind.startsWith('assignment:')?'Assignment updated':n.kind.startsWith('review:')?'Review requested':n.kind==='mention'?'Mention':n.kind==='grant-due'?'Grant close date reminder':n.kind==='reminder'?'Due-date reminder':'Notification';notices.append(node('p',kindLabel+' · '+new Date(n.created_at).toLocaleString()+' · '+(n.read_at?'read':'unread')+' · email '+(n.email_state==='Sent'?'Accepted by provider':n.email_state)));if(!n.read_at)notices.append(button('Mark read',async()=>{await api({action:'notificationRead',projectId:view.project.id,notificationId:n.id});await open(view.project.id);message('Notification marked read.');},true));}
 const f=form(parent,'Email reminder preferences',async()=>{await api({action:'preferences',projectId:view.project.id,email:opt.checked});message('Preference saved. Messages contain a workspace link, never proposal text.');});const l=node('label'),opt=node('input');opt.type='checkbox';opt.checked=view.members.find(m=>m.user_id===user.id)?.email_opt_in||false;l.append(opt,node('span',' Receive project notifications and daily due-date reminders'));f.append(l);submit(f,'Save preference');
 // Grant deadline reminders (Feature 4): one on/off toggle for the whole
 // organization, default on. It lives beside the per-project email
 // preference because that is the settings area grant writers already
 // use. Only an organization owner or editor may change it; other members
 // see the current setting. Reminder emails link back here to turn it off.
 if(s.grant){
  const orgEntry=myOrgs.find(o=>o.org_id===view.project.org_id);
  if(orgEntry){
   const grantOn=orgEntry.kb_organizations?.grant_reminders_enabled!==false;
   if(['owner','editor'].includes(orgEntry.role)){
    const gf=form(parent,'Grant deadline reminders',async()=>{await api({action:'grantReminders',orgId:view.project.org_id,enabled:grantOpt.checked});orgEntry.kb_organizations.grant_reminders_enabled=grantOpt.checked;message('Grant reminder setting saved.');});
    const gl=node('label'),grantOpt=node('input');grantOpt.type='checkbox';grantOpt.checked=grantOn;
    gl.append(grantOpt,node('span',' Send grant close date reminders for this organization (7, 3 and 1 days before the close date, plus a close date passed notice)'));
    gf.append(gl);submit(gf,'Save grant reminders');
   }else{
    parent.append(node('p','Grant deadline reminders for this organization are '+(grantOn?'on':'off')+'. An organization owner or editor can change this.'));
   }
  }
 }
 // Proposal follow-ups (Feature 6): org-level toggle, mirroring grant
 // reminders above. Only an organization owner or editor may change it;
 // other members see the current setting.
 if(!s.grant){
  const orgEntry=myOrgs.find(o=>o.org_id===view.project.org_id);
  if(orgEntry){
   const followOn=orgEntry.kb_organizations?.proposal_followups_enabled!==false;
   if(['owner','editor'].includes(orgEntry.role)){
    const pf=form(parent,'Proposal follow-up emails',async()=>{await api({action:'proposalFollowups',orgId:view.project.org_id,enabled:followOpt.checked});orgEntry.kb_organizations.proposal_followups_enabled=followOpt.checked;message('Proposal follow-up setting saved.');});
    const pl=node('label'),followOpt=node('input');followOpt.type='checkbox';followOpt.checked=followOn;
    pl.append(followOpt,node('span',' Send automated follow-up emails for shared proposals in this organization (at most 1 per proposal per day, 3 per proposal; stops when the recipient opens or signs)'));
    pf.append(pl);submit(pf,'Save proposal follow-ups');
   }else{
    parent.append(node('p','Proposal follow-up emails for this organization are '+(followOn?'on':'off')+'. An organization owner or editor can change this.'));
   }
  }
 }
}

function rfp(parent,s){parent.append(node('p','Upload privately, review extracted text, analyze requirements, then explicitly share the snapshot with this project. Existing RFP ownership is preserved.'));
 if(canWrite()){const f=form(parent,'Upload RFP and amendments',async()=>{const fs=[...files.files];if(fs.length<1||fs.length>6)throw Error('Choose one to six files.');const ids=[];for(const file of fs)ids.push(await uploadRfp(file,{supabase:client,user,session,currentUser:()=>user}));analysis=await compliance({action:'prepare',documentIds:ids});render();message('Review the extracted source text below before analyzing.');});const files=field(f,'RFP documents (.pdf, .docx, .txt)','file');files.accept='.pdf,.docx,.txt';files.multiple=true;submit(f,'Upload and extract');
 // Paste-RFP-text path (Dec 10, 2026, E2E follow-up item 5): the RFP
 // tab accepted only file upload. Pasted text becomes a .txt File and
 // runs through the same uploadRfp + prepare pipeline as a file upload,
 // so no second extraction path exists and the text is stored privately
 // exactly like an uploaded document.
 const pasteForm=form(parent,'Paste RFP text instead of a file',async()=>{
  const text=pasteText.value.trim();
  if(text.length<20)throw Error('Paste the RFP text first (at least 20 characters).');
  const file=new File([text],'pasted-rfp.txt',{type:'text/plain'});
  const docId=await uploadRfp(file,{supabase:client,user,session,currentUser:()=>user});
  analysis=await compliance({action:'prepare',documentIds:[docId]});
  render();
  message('Pasted text uploaded privately. Review the extracted source text below before analyzing.');
 });
 const pasteText=field(pasteForm,'RFP text','textarea','');
 pasteText.placeholder='Paste the full solicitation text here…';
 submit(pasteForm,'Upload pasted text and extract');
 // PR2 M20 (Dec 9, 2026): the bare "Resume an existing owned
 // analysis" heading gets a plain-language explanation.
 parent.append(node('p','Use an RFP you already uploaded and analyzed. Pick a saved analysis below, or paste its analysis ID.'));
 const f2=form(parent,'Resume an existing owned analysis',async()=>{const chosen=list.value||id.value.trim();if(!chosen)throw Error('Choose a saved analysis first.');analysis=await compliance({action:'get',analysisId:chosen});prefillAnalysisId=null;render();});const list=select(f2,'Saved analysis',[['','Loading saved analyses…']],prefillAnalysisId||'');const id=field(f2,'Or paste an analysis ID','text',prefillAnalysisId||'');compliance({action:'list'}).then(r=>{if(!r.analyses.length){list.replaceChildren(new Option('No saved analyses yet — upload an RFP above',''));return;}list.replaceChildren(new Option('Choose a saved analysis',''));for(const a of r.analyses)list.append(new Option(savedAnalysisLabel(a,s.analysis?.id||null),a.id));if(prefillAnalysisId)list.value=prefillAnalysisId;}).catch(()=>{list.replaceChildren(new Option('Saved analyses could not be loaded — paste an ID below',''));});if(prefillAnalysisId)parent.append(node('p','Analysis from the compliance page is ready here. Click Load analysis, then share the snapshot to add its requirements to this project.'));submit(f2,'Load analysis');}
 if(analysis){const c=card(parent,'Extracted RFP · '+analysis.analysis.status);for(const doc of analysis.analysis.documents){c.append(node('h4',doc.name));for(const part of doc.segments){const line=sourceLineText(part);if(line)c.append(node('small',line));c.append(node('blockquote',part.text));}}for(const w of analysis.analysis.warnings)c.append(node('p',w));const label=node('label'),checked=node('input');checked.type='checkbox';label.append(checked,node('span',' I reviewed the extracted text and consent to analysis with the configured AI service.'));const shareConfirm=node('div');
 // Dec 10, 2026 (E2E follow-up item 3): "Analysis saved" used to imply
 // the requirements were in the project, but nothing was shared until
 // the user found and confirmed "Save snapshot" — and a reload lost the
 // analysis from the project view. Sharing is not auto-run: the import
 // shares the snapshot and its source files with every project member,
 // which needs the explicit confirmation below, and only an org
 // owner/editor may share. Instead the completed analysis now carries
 // an unmissable prompt to share it (or keep it in Saved analyses),
 // and the completion message states plainly that the requirements are
 // not in the project yet. The prompt shows whenever a completed
 // analysis is loaded that this project has not shared, so it survives
 // a reload; sharing is the step that makes the analysis survive one
 // in the project view.
 const analysisSharedWithProject=()=>!!(s.analysis&&s.analysis.id===analysis.analysis.id);
 const requestShare=async()=>{if(!['Completed','Partial'].includes(analysis.analysis.status))throw Error('Complete the analysis first.');shareConfirm.replaceChildren(node('p','Share this owned RFP snapshot and its source files with all current project members? An amendment invalidates previous reviews.'),button('Yes, share this snapshot',async()=>{message('Sharing snapshot with project members…');await mutate('import',{analysisId:analysis.analysis.id,confirmShare:true,amendment:s.requirements.length>0});render();message('Snapshot shared. '+view.project.state.requirements.length+' requirements are now in this project. Review each one before marking it compliant.');}),button('Cancel',()=>{render();},true));};
 const shareButton=button('Share this snapshot and source files with project members',requestShare);
 c.append(label,button('Analyze / resume',async()=>{if(!checked.checked)throw Error('Review and confirm the extracted text first.');pause=false;while(!pause&&!['Completed','Partial'].includes(analysis.analysis.status)){message('Analyzing chunk '+(analysis.analysis.processed+1)+' / '+analysis.analysis.total_chunks);analysis=await compliance({action:'step',analysisId:analysis.analysis.id,reviewed:true,reviewHash:analysis.analysis.fingerprint,grant:s.grant===true});}render();const reqCount=(analysis.requirements||[]).length;message('Analysis complete: '+reqCount+' requirement'+(reqCount===1?'':'s')+' found. '+(analysisSharedWithProject()?'This analysis is already shared with this project; share again below if the analysis changed.':'They are not in this project yet — share the snapshot below to add them.'));}),shareButton,shareConfirm);const stop=node('button','Pause after current chunk');stop.type='button';stop.onclick=()=>{pause=true;message('Will pause after the current chunk is saved.');};c.append(stop);
 if(['Completed','Partial'].includes(analysis.analysis.status)&&!analysisSharedWithProject()&&!dismissedSharePrompts.has(analysis.analysis.id)){
  const reqCount=(analysis.requirements||[]).length;
  const prompt=card(parent,'Share this analysis with this project');
  prompt.append(node('p','Analysis complete: '+reqCount+' requirement'+(reqCount===1?'':'s')+' found. They are not in this project yet — the Requirements tab stays empty until you share the snapshot. Sharing adds the requirements and their sections to this project.'));
  prompt.append(button('Share this snapshot with this project',async()=>{await requestShare();c.scrollIntoView();}),button('Not now — keep it in Saved analyses',()=>{dismissedSharePrompts.add(analysis.analysis.id);render();message('Analysis kept in Saved analyses. Open it from the RFP tab to share it later.');},true));
 }}
 if(s.analysis){const c=card(parent,'Shared project RFP');c.append(node('p','Analysis · '+s.analysis.status+' — the sentences below are sorted by page, then by position in the document. Open any sentence to jump to its requirement.'));for(const f of view.files.filter(f=>f.kind==='source'))c.append(button('Download '+f.name,()=>download(f.id),true));
 // PR2 M3 (Dec 9, 2026): the old card rendered one sources() block per
 // requirement — 32 identical "file · PDF page 2/3" labels, no sentence
 // text, scrambled order, no way to reach the requirement. Rows are now
 // one per source sentence, sorted by page then requirement order, with
 // the sentence text in the row and an "Open requirement" jump.
 const rows=[];s.requirements.forEach((r,ri)=>{(r.sources||[]).forEach(src=>rows.push({r,ri,src}));});rows.sort((a,b)=>((a.src.page??1e9)-(b.src.page??1e9))||a.ri-b.ri);for(const {r,src} of rows){const d=node('details');const line=sourceLineText(src);d.append(node('summary',(src.fileName||src.file_name||src.document||src.document_name||'Source')+(line?' · '+line:'')+' · '+(r.stableId||r.id)+' · '+truncate(src.quote||r.text,160)));d.append(node('blockquote',src.quote||r.text),node('small','Requirement '+(r.stableId||r.id)+' · '+r.status));d.append(button('Open requirement',()=>{tab='Requirements';reqListQuery=r.stableId||r.id;reqListPage=0;render();},true));c.append(d);}c.append(button('Review the '+s.requirements.length+' requirements',()=>{tab='Requirements';render();},true));}
 // PR2 UX #5 (Dec 9, 2026): Amendments is a section inside the RFP tab,
 // not a tab of its own.
 amendmentsPanel(parent,s);
 if(s.structureSuggestion&&!s.grant){
  // Nov 25 full-site review, logged-in #14: the suggestion is deterministic
  // keyword matching against RFP reference templates. A grant project's
  // structure comes from the NOFO, so an "Agile delivery approach"
  // suggestion is spurious there and is suppressed.
  const sug=s.structureSuggestion;
  if(sug.status==='suggested'){
   const c=card(parent,'Suggested section order (optional)');
   c.append(node('p',sug.title+' — '+sug.guidance));
   c.append(node('p',sug.note));
   const ol=node('ol');
   for(const g of sug.groups||[]){const names=(g.sectionIds||[]).map(id=>{const sec=s.sections.find(x=>x.id===id);return sec?sec.title:id;});ol.append(node('li',g.label+': '+(names.length?names.join('; '):'no matching section in this project')));}
   c.append(ol);
   if((sug.unmatchedSectionIds||[]).length)c.append(node('p','Sections not covered by this suggestion stay in their current order at the end.'));
   if(canWrite())c.append(button('Accept suggested order',async()=>{await mutate('applyStructureSuggestion',{});render();message('Suggested section order applied. No section text changed.');}),button('Dismiss suggestion',async()=>{await mutate('dismissStructureSuggestion',{});render();message('Structure suggestion dismissed. Nothing changed.');},true));
   else c.append(node('p','Ask a project member with write access to accept or dismiss this suggestion.'));
  }else if(sug.status==='applied'){
   const c=card(parent,'Suggested section order applied');
   c.append(node('p','The section order from "'+sug.title+'" was accepted. No section text changed.'));
  }
 }
 if(s.sourceWarnings.length){const c=card(parent,'Extraction limitations');for(const w of s.sourceWarnings)c.append(node('p',w));const recorded=formatWarningReview(s.warningReview);if(recorded)c.append(node('p',recorded));if(canReview()){const f=form(c,'Record source review',async()=>{await mutate('reviewWarnings',{reason:reason.value});render();message('Source review recorded.');});const reason=field(f,'Explain how you checked the original files and addressed these limitations','textarea');reason.required=true;submit(f,'Acknowledge limitations after review');}}
}
// Possible duplicate requirements (sweep finding #20): pairs the extraction
// already surfaced (Jaccard >= 0.8) are shown side by side with a Keep action
// per side. The reviewer picks the keeper and records why they are the same
// requirement; the other becomes a linked duplicate, never deleted.
// Reviewers only; viewers never see merge controls.
function duplicatePairs(parent,s){
  if(!canReview())return;
  const pairs=mergeablePairs(view.similarPairs||[],s.requirements);
  if(!pairs.length)return;
  const c=card(parent,'Possible duplicate requirements ('+pairs.length+')');
  c.append(node('p','These requirements look like the same obligation under different codes. Pick the one to keep; the other becomes a linked duplicate and is not deleted. Its evidence and readiness links move to the kept requirement.'));
  for(const pair of pairs){
    const box=node('div');
    for(const r of pair)box.append(node('p',(r.stableId||r.id)+' · '+r.category+' · mandatory: '+r.mandatory),node('blockquote',r.text));
    const reason=field(box,'Why these are the same requirement (required)','textarea');
    for(let i=0;i<2;i++){
      const keeper=pair[i],dup=pair[1-i];
      box.append(button('Keep '+(keeper.stableId||keeper.id),async()=>{
        if(!reason.value.trim()){message('Give a reason before merging.',true);return;}
        await mutate('mergeDuplicate',{keeperId:keeper.id,duplicateId:dup.id,reason:reason.value});
        render();
        message('Merged as a duplicate of '+(keeper.stableId||keeper.id)+'.');
      },true));
    }
    c.append(box);
  }
}
// PR2 M5 (Dec 9, 2026): one status line per requirement. The audit
// found "supported" evidence next to "Needs Review" compliance and
// "not-approved" response approval with no single source of truth, so
// the three are now combined into one line: "Ready" only when all three
// hold, otherwise the exact outstanding items.
function requirementStatusLine(r){const t=r.trace||{};const approval=(t.responseApproval&&t.responseApproval.status)||'not-approved';if(r.disposition==='not applicable'||r.disposition==='extraction error')return 'Not applicable — excluded from readiness and the compliance matrix.';if(r.status==='Compliant'&&r.support==='supported'&&approval==='approved')return 'Ready — evidence supported, compliance confirmed, response approved.';const todo=[];if(r.support!=='supported')todo.push('evidence support is '+r.support);if(r.status!=='Compliant')todo.push('compliance is '+r.status);if(approval!=='approved')todo.push('response is '+approval);return 'Still to do: '+todo.join(', ')+'.';}
function requirements(parent,s){if(!s.requirements.length){parent.append(node('p',s.grant?'Start with a funding opportunity (NOFO) upload or an existing owned analysis.':'Start with an RFP upload or an existing owned analysis.'));return;}duplicatePairs(parent,s);const reqSearch=field(parent,'Search requirements','search',reqListQuery);const reqStatusFilter=select(parent,'Status',[['','All statuses'],['Needs Review','Needs Review'],['Compliant','Compliant'],['Partial','Partial'],['Non-Compliant','Non-Compliant']],reqListStatus);const reqList=node('div');parent.append(reqList);const drawRequirements=()=>{const filtered=searchListItems(s.requirements,reqListQuery,r=>[r.stableId||r.id,r.text,r.category,r.status,r.mandatory].join(' ')).filter(r=>!reqListStatus||r.status===reqListStatus);const page=paginateList(filtered,reqListPage,25);reqList.replaceChildren();for(const r of page.items){const c=node('details');c.append(node('summary',(r.stableId||r.id)+' · '+r.status+' · '+truncate(r.text,120)));reqList.append(c);if(lastMatchOutcome&&lastMatchOutcome.requirementId===r.id){c.open=true;c.append(node('p',lastMatchOutcome.text));
 // Dec 10, 2026 (E2E follow-up items 9/21): the match result renders
 // here, in the requirement details, instead of only as a transient
 // message or a jump to the Evidence tab. Suggested mappings stored for
 // this requirement are listed inline, with a jump to review them in
 // Evidence — the jump is offered, never forced.
 const suggested=suggestedEvidenceSummary(s,r.id);
 if(suggested.length){const sum=card(c,'Suggested matches ('+suggested.length+')');for(const item of suggested)sum.append(node('p',item.kind+': '+item.question),node('blockquote',item.excerpt));sum.append(button('Review in Evidence',()=>{tab='Evidence';evListQuery=r.stableId||r.id;evListPage=0;render();},true));}
 else c.append(node('p','No suggested mappings are stored for this requirement right now.'));
}const t=r.trace||{};c.append(node('small',(r.stableId||r.id)+' · '+r.category+' · mandatory: '+r.mandatory),node('p',requirementStatusLine(r)),node('p',`Coverage (derived from evidence): ${t.coverage||'not-assessed'}${t.needsReconfirmation?' · NEEDS RECONFIRMATION — linked evidence or the response changed after review':''}`));if(t.explanation)c.append(node('p','Coverage note: '+t.explanation));if(r.previousCompliance)c.append(node('p','Prior compliance decision needs renewed review: '+r.previousCompliance.status));if(r.duplicateOf)c.append(node('p','Duplicate of '+r.duplicateOf+', merged by a reviewer. Its evidence and readiness links moved to the kept requirement.'));for(const note of requirementSourceNeedsReview(r,s.requirements))c.append(node('p',note));c.append(node('small','Requirement source'));sources(c,r.sources,r.text);for(const e of s.evidence.filter(e=>e.requirementId===r.id)){c.append(node('blockquote',e.text),node('p','Supporting evidence · '+e.decision+(e.stale?' · STALE':'')+' · '+(e.kind==='source'?'unapproved source passage':'answer '+e.answerId+' rev '+e.revision)));sources(c,e.citations);}if(canWrite())c.append(button('Find evidence',async()=>{const matchResult=await mutate('matchEvidence',{requirementId:r.id});const outcome=matchEvidenceOutcome(view.project.state,r.id);
 // Dec 10, 2026 (E2E follow-up item 21): the match used to jump to the
 // Evidence tab when it found anything and left only a transient
 // message when it found nothing. The result now renders inline in
 // this requirement's details (see the lastMatchOutcome block above),
 // so the button's message says "Review them below" in both cases and
 // no tab switch is forced.
 const text=matchEvidenceMessage(outcome,r.stableId||r.id,true,matchResult&&matchResult.sourceLookupFailed===true,matchResult&&matchResult.procedural===true);lastMatchOutcome={requirementId:r.id,text};render();message(text);}));if(canReview()){
 // PR2 M4 / UX #7 (Dec 9, 2026): one "Review requirement" step
 // replaces three near-identical forms per requirement (compliance,
 // coverage, response approval). The data model keeps the three-way
 // split; the human is only asked once. Coverage is derived from
 // accepted evidence instead of asked again; response approval is a
 // button on the drafted section in the Draft tab. "Extraction error"
 // stays as a fifth choice so a shred mistake can still be marked.
 const f=form(c,'Review requirement',async()=>{const decision=decisionSel.value;const status=decision==='Not applicable'||decision==='Extraction error'?'Needs Review':decision;const disposition=decision==='Not applicable'?'not applicable':decision==='Extraction error'?'extraction error':'applicable';await mutate('reviewRequirement',{requirementId:r.id,status,reason:reason.value,disposition});render();});const decisionSel=select(f,'Decision',['Compliant','Partial','Non-Compliant','Not applicable','Extraction error'],r.disposition==='not applicable'?'Not applicable':r.disposition==='extraction error'?'Extraction error':r.status),reason=field(f,'Explanation (required)','textarea',r.reviewReason||'');reason.required=true;f.append(node('p','Coverage is derived from accepted evidence: '+r.support+'. Response approval is a button on the drafted section in the Draft tab.'));submit(f,'Record review');}assignment(c,r,false);}appendPager(reqList,page,p=>{reqListPage=p;},drawRequirements);};reqSearch.oninput=()=>{reqListQuery=reqSearch.value;reqListPage=0;drawRequirements();};reqStatusFilter.onchange=()=>{reqListStatus=reqStatusFilter.value;reqListPage=0;drawRequirements();};drawRequirements();sentenceShredPanel(parent,s,reqSearch,drawRequirements);}
// Sentence-level compliance shred (Feature 3): one row per RFP sentence
// with page, requirement yes/no, category and justification. The shred
// classifies only — it never maps requirements to answers; a row links
// to the corresponding requirement where one exists, and the jump button
// filters the requirements list above to that requirement. The XLSX
// export of the same saved shred rides in the draft package (Exports
// tab). Row counts reflect the stored RFP analysis and are not claimed
// deterministic across re-analyses.
function sentenceShredPanel(parent,s,reqSearch,drawRequirements){
 const shred=s.sentenceShred||null;
 // Re-run reporting (Dec 10, 2026): the re-break button used to message
 // only "Sentence shred saved.", which showed nothing about what changed.
 // The counts before and after the re-run are now compared and reported.
 const rerunShred=async(beforeCounts)=>{await mutate('sentenceShred',{});render();const after=view&&view.project&&view.project.state.sentenceShred?view.project.state.sentenceShred.counts:null;message(shredRerunMessage(beforeCounts,after));};
 const c=card(parent,'Sentence-level compliance shred');
 c.append(node('p','A classification pass over the uploaded RFP: every sentence gets a row (page, sentence, Is Requirement yes/no, category, one-line justification). It classifies only; the requirement-to-answer mapping stays in the compliance matrix.'));
 if(!shred){
  // PR2 shred re-run nit (Dec 9, 2026): the first-run wording only
  // shows when there is nothing to re-run. Requirements without a shred
  // still get the re-run wording.
  if(canWrite())c.append(button(s.requirements.length?'Break into requirements again':'Break into requirements',async()=>{await rerunShred(null);},true));
  else c.append(node('p','No shred yet. A writer can run it from this tab.'));
  return;
 }
 const counts=shred.counts||{};
 c.append(node('p','Shredded '+new Date(shred.at).toLocaleString()+' · '+(counts.total??shred.rows.length)+' sentences · '+(counts.requirements??'')+' requirements · '+(counts.nonRequirements??'')+' non-requirements · '+(counts.linked??'')+' linked to a requirement'+(shred.truncated?' · truncated at 2000 rows':'')));
 if(canWrite())c.append(button('Break into requirements again',async()=>{await rerunShred(counts);},true));
 const search=field(c,'Search shred rows','search',shredQuery);
 const list=node('div');c.append(list);
 const draw=()=>{
  // PR2 M3 (Dec 9, 2026): shred rows are sorted by page, then by
  // position in the document. The audit found page 3 before page 2.
  const ordered=searchListItems(shred.rows||[],shredQuery,r=>[r.page,r.sentence,r.isRequirement?'Yes':'No',r.category,r.justification,r.stableId||r.requirementId||''].join(' ')).map((r,i)=>({...r,_i:i})).sort((a,b)=>((a.page??1e9)-(b.page??1e9))||a._i-b._i);
  const page=paginateList(ordered,shredPage,25);
  list.replaceChildren();
  const table=node('table');
  const head=node('tr');for(const h of ['Page','Sentence','Is Requirement','Category','Justification','Linked requirement'])head.append(node('th',h));
  table.append(head);
  for(const r of page.items){
   const tr=node('tr');
   tr.append(node('td',r.page===null||r.page===undefined?'—':String(r.page)));
   tr.append(node('td',r.sentence));
   tr.append(node('td',r.isRequirement?'Yes':'No'));
   tr.append(node('td',r.category));
   tr.append(node('td',r.justification));
   const linkCell=node('td');
   if(r.stableId||r.requirementId)linkCell.append(button(r.stableId||shortId(r.requirementId),()=>{reqListQuery=r.stableId||r.requirementId;reqListPage=0;reqSearch.value=reqListQuery;drawRequirements();reqSearch.scrollIntoView();},true));
   else linkCell.append(node('span','—'));
   tr.append(linkCell);
   table.append(tr);
  }
  list.append(table);
  appendPager(list,page,p=>{shredPage=p;},draw);
 };
 search.oninput=()=>{shredQuery=search.value;shredPage=0;draw();};
 draw();
}

function assignment(c,item,section=true){if(!canWrite())return;const f=form(c,'Assignments and due date',async()=>{await mutate('assign',{...(section?{sectionId:item.id}:{requirementId:item.id}),authorId:author.value||null,reviewerId:reviewer.value||null,dueAt:due.value||null});render();});const author=select(f,'Author',[['','Unassigned'],...view.members.filter(m=>['manager','author'].includes(m.role)).map(m=>[m.user_id,m.label||m.user_id])],item.authorId),reviewer=select(f,'Reviewer',[['','Unassigned'],...view.members.filter(m=>['manager','reviewer'].includes(m.role)&&['owner','reviewer'].includes(m.orgRole)).map(m=>[m.user_id,m.label||m.user_id])],item.reviewerId),due=field(f,'Due date','date',item.dueAt);submit(f,'Save assignment');}
function readinessPanel(parent,s){
 const rv=view.readinessView||{items:[],summary:{lines:[],done:0,notApplicable:0,unresolved:0,total:0},scopeNote:'Readiness covers only the supplied and successfully processed materials.'};
 parent.append(node('p','Know exactly what still blocks submission. Items come from the extracted requirements already in this project; no second extraction runs. Mandatory status describes the requirement; task status describes the checklist work — they are separate. This view does not certify compliance or guarantee readiness.'));
 parent.append(node('p',rv.scopeNote));
 const sc=card(parent,'Outstanding work');for(const l of rv.summary.lines)sc.append(node('p',l));sc.append(node('p',rv.summary.done+' done · '+rv.summary.notApplicable+' not applicable · '+rv.summary.unresolved+' outstanding of '+rv.summary.total+' items.'));
 if(rv.factorCoverage){const fc=rv.factorCoverage;const fcc=card(parent,'Evaluation-factor coverage');fcc.append(node('p',fc.coveragePercent===null?(s.grant?'This NOFO carries no evaluation factors, so no coverage percentage is shown.':'This RFP carries no evaluation factors, so no coverage percentage is shown.'):fc.covered+' of '+fc.total+' evaluation factors have drafted responses ('+fc.coveragePercent+'%).'));for(const u of fc.uncovered)fcc.append(node('p',(u.stableId||u.requirementId)+' · '+u.text));fcc.append(node('p',fc.note));}
 sc.append(button('Download readiness report',async()=>{const r=await api({action:'readinessReport',projectId:view.project.id});const blob=new Blob([r.report],{type:'text/markdown'});const a=node('a');a.href=URL.createObjectURL(blob);a.download=r.filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);message('Readiness report downloaded. Unresolved items are listed first; unresolved mandatory items are in the first section.');}));
 const forms=requiredForms(rv.items);
 const formsCard=card(parent,'Required forms');
 formsCard.append(node('p',forms.length?forms.filter(f=>f.status==='done').length+' of '+forms.length+' required forms done.':'This RFP lists no required forms.'));
 for(const f of forms){
  formsCard.append(node('p',(readinessStatusLabels[f.status]||f.status)+' · '+f.title+' · Owner: '+(view.members.find(m=>m.user_id===f.owner)?.label||f.owner||'unassigned')+' · Due: '+(f.dueAt||'not set')));
  if(f.status!=='done'&&f.status!=='not-applicable'&&canWrite())formsCard.append(button('Mark done: '+truncate(f.title,60),async()=>{await mutate('readinessItem',{itemId:f.id,status:'done',owner:f.owner||null,dueAt:f.dueAt||null,naReason:f.naReason||null});render();message('Required form marked done.');},true));
 }
 const filters=card(parent,'Filter items');
 const categories=[...new Set(rv.items.map(i=>i.category))].sort();
 const mandatory=select(filters,'Mandatory',[['','All mandatory statuses'],['Yes','Yes'],['Unclear','Unclear'],['No','No']],readinessFilters.mandatory);
 const owner=select(filters,'Owner',[['','All owners'],['unassigned','Unassigned'],...view.members.map(m=>[m.user_id,m.label||m.user_id])],readinessFilters.owner);
 const category=select(filters,'Category',[['','All categories'],...categories.map(c=>[c,c])],readinessFilters.category);
 const status=select(filters,'Task status',[['','All task statuses'],...Object.entries(readinessStatusLabels).map(([id,name])=>[id,name])],readinessFilters.status);
 for(const [control,key] of [[mandatory,'mandatory'],[owner,'owner'],[category,'category'],[status,'status']])control.onchange=()=>{readinessFilters[key]=control.value;readinessPage=0;render();};
 const items=filterReadinessItems(rv.items,readinessFilters);
 const page=paginateList(items,readinessPage,25);
 const itemsHost=node('div');parent.append(itemsHost);
 if(!items.length)itemsHost.append(node('p','No readiness items match these filters.'));
 else itemsHost.append(node('p',pageRangeText(page)));
 for(const item of page.items){
  const c=card(itemsHost,item.title);
  c.append(node('small',(item.stableId||'Manual item')+' · '+(readinessKindLabels[item.kind]||item.kind)+' · '+item.category+' · Mandatory: '+item.mandatory+' (separate from task status: '+readinessStatusLabels[item.status]+')'));
  // PR2 M13 (Dec 9, 2026): an "Unclear" that is answered (accepted
  // evidence, or a recorded decision) does not block. The card says so
  // instead of leaving the item looking unresolved.
  if(item.mandatory==='Unclear'&&item.blocking===false)c.append(node('p','Mandatory is Unclear, but this item does not block submission: the requirement is answered by accepted evidence or a recorded decision.'));
  if(item.manual)c.append(node('p','Manual addition — no extracted source.'));
  if(item.corrected)c.append(node('p','Corrected extraction: '+(item.correctionNote||'')));
  if(item.evidenceGap)c.append(node('p','Evidence gap: coverage is '+(item.coverage||'not-assessed')+'.'));
  if(item.responseReviewPending)c.append(node('p','Response awaiting approval ('+(item.responseApproval||'not-approved')+').'));
  if(item.status==='not-applicable')c.append(node('p','Not applicable because: '+(item.naReason||'')));
  if(!item.manual)sources(c,item.sourceReferences.map(r=>({document:r.document,section:r.section,page:r.page,quote:r.quote})),item.title);
  else if(item.sourceReferences[0]&&item.sourceReferences[0].document&&!item.sourceReferences[0].document.startsWith('Manual addition'))c.append(node('p','Source: '+item.sourceReferences[0].document));
  c.append(node('p','Owner: '+(view.members.find(m=>m.user_id===item.owner)?.label||item.owner||'unassigned')+' · Due: '+(item.dueAt||'not set')));
  if(canWrite()){
   const f=form(c,'Update this item',async()=>{
    if(statusSel.value==='not-applicable'&&!reason.value.trim())throw Error('Give a reason for Not applicable.');
    await mutate('readinessItem',{itemId:item.id,status:statusSel.value,owner:ownerSel.value||null,dueAt:due.value||null,naReason:reason.value.trim()||null});render();message('Readiness item updated.');});
   const statusSel=select(f,'Task status',Object.entries(readinessStatusLabels).map(([id,name])=>[id,name]),item.status);
   const ownerSel=select(f,'Owner',[['','Unassigned'],...view.members.map(m=>[m.user_id,m.label||m.user_id])],item.owner||'');
   const due=field(f,'Due date','date',item.dueAt||'');
   const reason=field(f,'Reason (required when Not applicable)','textarea',item.naReason||'');
   submit(f,'Save item');
   if(!item.manual){
    const f2=form(c,'Correct an extraction mistake',async()=>{
     if(!note2.value.trim())throw Error('Describe the extraction correction.');
     await mutate('readinessCorrect',{stableId:item.stableId,text:text2.value.trim(),category:cat2.value.trim(),mandatory:mand2.value,note:note2.value.trim()});render();message('Extraction correction saved and labelled on the item.');});
    const text2=field(f2,'Corrected requirement text','textarea',item.title);
    const cat2=field(f2,'Corrected category','text',item.category);
    const mand2=select(f2,'Corrected mandatory status',['Yes','Unclear','No'],item.mandatory);
    const note2=field(f2,'What was wrong with the extraction?','textarea','');
    note2.required=true;submit(f2,'Save correction');
   } else {
    c.append(button('Remove manual item',async()=>{if(!await askConfirm('Remove this manual readiness item?'))return;await mutate('readinessDeleteManual',{itemId:item.id});render();message('Manual item removed.');},true));
   }
  }
 }
 appendPager(itemsHost,page,p=>{readinessPage=p;},()=>render());
 if(canWrite()){
  const f=form(parent,'Add a manual item',async()=>{
   await mutate('readinessAddManual',{title:title.value,kind:kind.value,category:category2.value||'Other',mandatory:mand.value,source:source.value||null});render();message('Manual item added and labelled as a manual addition.');});
  const title=field(f,'Item','text',''),kind=select(f,'Kind',Object.entries(readinessKindLabels).map(([id,name])=>[id,name]),'other'),category2=field(f,'Category','text','Other'),mand=select(f,'Mandatory',['Yes','Unclear','No'],'No'),source=field(f,'Source (optional)','text','');
  title.required=true;submit(f,'Add manual item');
  parent.append(node('p','Manual items are labelled as manual additions and carry no extracted source reference. Changes to any item are preserved in the project activity history (Reviews tab).'));
 }
}
function amendmentsPanel(parent,s){
 parent.append(node('h3','Amendments'));
 parent.append(node('p','When the solicitation changes, see what needs another look. Add a new solicitation version from an analyzed amendment document; the comparison is deterministic text matching, every proposed change is a suggestion until you confirm or correct it, and nothing is silently overwritten. Absence from a supplemental amendment does not mean a requirement was removed. The original version and its review history stay in the project.'));
 const list=view.amendments||[];
 if(canWrite()){
  let amendmentConfirmed=false,confirmYes=null;const confirmRow=node('div');
 const f=form(parent,'Add a new solicitation version',async()=>{
   if(!analysisId.value.trim()||!shareBox.checked)throw Error('Choose an analyzed amendment document and confirm sharing first.');
   if(!amendmentConfirmed){amendmentConfirmed=true;const yes=node('button','Yes, propose this amendment');yes.type='submit';confirmYes=yes;yes.disabled=!analysisId.value.trim()||!shareBox.checked;const no=node('button','Cancel');no.type='button';no.className='secondary';no.onclick=()=>{amendmentConfirmed=false;confirmRow.replaceChildren();};confirmRow.replaceChildren(node('p','Share this owned amendment snapshot and its source files with all current project members? Proposing an amendment flags affected approvals as needing reconfirmation.'),yes,no);return;}
   amendmentConfirmed=false;
   await mutate('amendmentPropose',{analysisId:analysisId.value.trim(),kind:kind.value,confirmShare:shareBox.checked,versionNumber:null});render();message('Amendment proposed. Review each change below before confirming it.');
  });
  const analysisId=field(f,'Analyzed amendment document — analysis ID (upload and analyze it in the RFP tab first)','text',analysis?.analysis?.id||'');
  const kind=select(f,'What is this upload?',Object.entries(amendmentKindLabels),'supplemental');
  const share=node('label'),shareBox=node('input');shareBox.type='checkbox';share.append(shareBox,node('span',' I reviewed the extracted text and consent to sharing this owned snapshot and its source files with project members.'));f.append(share);f.append(confirmRow);
  const proposeBtn=submit(f,'Propose amendment for review');
  // PR2 M15 (Dec 9, 2026): the disabled Propose button used to say
  // nothing. The hint now states exactly what is missing, and the
  // button below jumps to the RFP upload form at the top of this tab,
  // where the analysis ID comes from.
  const hint=node('p');hint.setAttribute('aria-live','polite');
  const syncPropose=()=>{const ok=!!analysisId.value.trim()&&shareBox.checked;proposeBtn.disabled=!ok;if(confirmYes)confirmYes.disabled=!ok;hint.textContent=ok?'Ready to propose. You will be asked to confirm sharing before it is submitted.':!analysisId.value.trim()?'Choose an analyzed amendment document first (upload and analyze it in the RFP upload form at the top of this tab).':'Tick the sharing consent to enable proposing.';};
  f.append(hint,button('Go to the RFP upload form',()=>{window.scrollTo({top:0,behavior:'smooth'});},true));
  analysisId.oninput=syncPropose;shareBox.onchange=syncPropose;syncPropose();
 }
 if(!list.length){parent.append(node('p','No solicitation versions added yet.'));return;}
 for(const a of [...list].reverse()){
  const counts=amendmentCounts(a);
  const c=card(parent,'Solicitation version '+a.versionNumber+' · '+amendmentKindLabels[a.kind]+' · '+a.status);
  c.append(node('p',counts.total+' proposed changes · '+counts.unresolved+' unresolved · '+counts.notMentioned+' earlier requirements not mentioned.'));
  c.append(node('p','Documents compared: '+a.documentsCompared.map(d=>d.name).join(', ')));
  if(a.documentsUnprocessed.length)for(const d of a.documentsUnprocessed)c.append(node('p','Could not be processed: '+d.name+' — '+(d.reason||'')));
  else c.append(node('p','Documents that could not be processed: none.'));
  if(a.kind==='supplemental'&&a.notMentioned.length){const d=node('details');d.append(node('summary','Not mentioned in this supplemental amendment ('+a.notMentioned.length+') — unchanged, not removed'));for(const n of a.notMentioned)d.append(node('p',n.stableId+' · '+n.text));c.append(d);}
  for(const change of a.changes){
   const ch=card(c,(amendmentChangeTypeLabels[change.type]||change.type)+' · '+(change.stableId||'')+' · '+amendmentChangeStatusLabels[change.status]);
   if(change.oldText)ch.append(node('p','OLD:'),node('blockquote',change.oldText));
   if(change.newText)ch.append(node('p','NEW:'),node('blockquote',change.newText));
   for(const ref of [...(change.oldSources||[]),...(change.newSources||[])]){const line=sourceLineText(ref);ch.append(node('small',(ref.document||'Source unavailable')+(line?' · '+line:'')));}
   if(change.similarity!==null&&change.similarity!==undefined)ch.append(node('p','Similarity '+change.similarity.toFixed(2)+' · matched by '+change.matchMethod+'. No model call was made; confirm or correct the match.'));
   const aff=change.affected||{};
   if(aff.evidence&&aff.evidence.length)for(const e of aff.evidence)ch.append(node('p','Affected evidence: '+e.answerId+' rev '+e.revision+' · '+e.decision+' · '+e.excerpt));
   else ch.append(node('p','Affected evidence: none linked.'));
   if(aff.sections&&aff.sections.length)for(const sec of aff.sections)ch.append(node('p','Affected draft response: '+sec.title+' · '+sec.status));
   else ch.append(node('p','Affected draft response: none yet.'));
   ch.append(node('p','Response approval: '+(aff.responseApproval||'not-approved')+(aff.needsReconfirmation?' · NEEDS RECONFIRMATION':'')+' · Coverage: '+(aff.coverage||'not-assessed')));
   if(change.correctionNote)ch.append(node('p','Correction: '+change.correctionNote));
   if(change.decisionNote)ch.append(node('p','Decision: '+change.decisionNote));
   if(change.status==='proposed'&&canWrite()){
    ch.append(button('Confirm this change',async()=>{await mutate('amendmentConfirm',{amendmentId:a.id,changeId:change.id});render();message('Amendment change confirmed and applied.');},true));
    const f2=form(ch,'Correct this change',async()=>{
     await mutate('amendmentCorrect',{amendmentId:a.id,changeId:change.id,correction:correction.value,targetStableId:target.value.trim()||null,correctedText:corrected.value.trim()||null,note:note.value.trim()});render();message('Amendment correction saved.');
    });
    const correction=select(f2,'Correction',[['reword','Reword the proposed new text'],['same','This uncertain match is the same requirement'],['different','This uncertain match is a different requirement — treat as new']],'reword');
    const target=field(f2,'Same requirement — stable ID (for "same")','text',''),corrected=field(f2,'Corrected new wording (for "reword" or "same")','textarea',''),note=field(f2,'Why is this correction right? (required)','textarea','');note.required=true;submit(f2,'Save correction');
    const f3=form(ch,'Reject this change',async()=>{
     await mutate('amendmentReject',{amendmentId:a.id,changeId:change.id,reason:reason.value.trim()});render();message('Amendment change rejected. Prior approval state restored.');
    });
    const reason=field(f3,'Why is this change wrong? (required)','textarea','');reason.required=true;submit(f3,'Reject change');
   }
  }
  c.append(button('Download amendment impact report',async()=>{const r=await api({action:'amendmentReport',projectId:view.project.id,amendmentId:a.id});const blob=new Blob([r.report],{type:'text/markdown'});const link=node('a');link.href=URL.createObjectURL(blob);link.download=r.filename;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),5000);message('Amendment impact report downloaded. Changes and unresolved reviews are listed with old and new wording side by side.');}));
 }
}
// Evidence tab (Feature 6): warms the org's library cache at the top so
// each mapping can say whether a newer revision exists; a grant-only
// "Reusable answers" picker per requirement; a "Save to my answers"
// button on each approved-answer mapping.
function evidence(parent,s){if(!libraryCache[view.project.org_id]){libraryForOrg(view.project.org_id).then(()=>{if(tab==='Evidence'&&view)render();}).catch(()=>{});}parent.append(node('p','Approved organization answers are suggested first. Matching passages from Knowledge Library documents are also suggested, clearly labeled as unapproved source passages — accept only what the document actually supports. Accept evidence separately from compliance. Expired or potentially contradictory facts require correction at the source, then rematching.'));const a=node('a','Manage source documents and approved answers');a.href='/knowledge.html';a.target='_blank';a.rel='noopener';parent.append(a);if(s.grant&&canWrite()){const libCard=card(parent,'Reusable answers');const libCount=node('p','Loading reusable answers…');libCard.append(libCount);const libBox=node('div');libCard.append(libBox);const showLibrary=async()=>{libBox.replaceChildren(node('p','Loading reusable answers…'));try{const entries=await libraryForOrg(view.project.org_id);libCount.textContent=entries.length+' reusable answer'+(entries.length===1?'':'s')+' in My answers.';libBox.replaceChildren();if(!s.requirements.length){libBox.append(node('p','No requirements yet. Break the NOFO into requirements to create the checklist; reusable answers insert against a requirement.'));return;}if(!entries.length){libBox.append(node('p','No reusable answers yet. Save one from an approved answer, or write one in My answers on the dashboard.'));return;}for(const e of entries){const ec=card(libBox,e.question);ec.append(node('p','Category: '+answerCategory(e.category)+' · Revision '+e.revision+(e.sample?' · Sample - fictional demo data':'')));ec.append(node('blockquote',e.answer));const reqSel=node('select');reqSel.setAttribute('aria-label','Requirement for '+e.question);for(const r of s.requirements){const o=node('option',(r.stableId||r.id)+' · '+truncate(r.text,80));o.value=r.id;reqSel.append(o);}ec.append(reqSel,button('Insert as suggestion',async()=>{await mutate('insertLibraryAnswer',{requirementId:reqSel.value,answerId:e.id});render();message('Reusable answer inserted as a suggestion. Review it below before accepting.');},true));}}catch(err){libBox.replaceChildren(node('p','Reusable answers could not be loaded: '+err.message));}};libCard.append(button('Browse reusable answers',()=>{void showLibrary();},true));libraryForOrg(view.project.org_id).then(es=>{libCount.textContent=es.length+' reusable answer'+(es.length===1?'':'s')+' in My answers. Open a requirement below and use Reusable answers to insert one as a suggestion, or browse them here.';}).catch(()=>{libCount.textContent='Reusable answers could not be counted.';});}const evSearch=field(parent,'Search evidence','search',evListQuery);const evCoverageFilter=select(parent,'Coverage',[['','All coverage'],['not-assessed','Not assessed'],['supported','Supported'],['partially-supported','Partially supported'],['missing-evidence','Missing evidence']],evListCoverage);const evList=node('div');parent.append(evList);const drawEvidence=()=>{const filtered=searchListItems(s.requirements,evListQuery,r=>[r.stableId||r.id,r.text,r.category,(r.trace||{}).coverage].join(' ')).filter(r=>!evListCoverage||(r.trace||{}).coverage===evListCoverage);const page=paginateList(filtered,evListPage,25);evList.replaceChildren();if(s.grant&&!s.requirements.length)evList.append(node('p','No requirements yet. Break the NOFO into requirements to create the checklist; reusable answers insert against a requirement.'));for(const r of page.items){const c=node('details');const t=r.trace||{};c.append(node('summary',(r.stableId||r.id)+' · '+(t.coverage||'not-assessed')+(t.needsReconfirmation?' · NEEDS RECONFIRMATION':'')+' · '+truncate(r.text,120)));evList.append(c);if(lastMatchOutcome&&lastMatchOutcome.requirementId===r.id){c.open=true;c.append(node('p',lastMatchOutcome.text));
 // Dec 10, 2026 (E2E follow-up item 9): "Match / replace suggestions"
 // used to leave the user with only the outcome line while the
 // suggestions it recorded lived further down the details (or, after a
 // re-match that found nothing new, nowhere at all — re-matching
 // replaces unreviewed suggestions by design in
 // core.mergeSuggestedEvidence, while the trace keeps its
 // "ai-suggested" flag). The stored suggestions are now listed
 // directly under the outcome, so a match that found anything is
 // unmissable; the grouped Suggested section with its review forms
 // stays below. When nothing is stored, the empty state says so
 // instead of looking like a failed button.
 const suggested=suggestedEvidenceSummary(s,r.id);
 if(suggested.length){const sum=card(c,'Suggested matches ('+suggested.length+')');for(const item of suggested)sum.append(node('p',item.kind+': '+item.question),node('blockquote',item.excerpt));sum.append(node('p','Review each suggestion below before accepting it.'));}
 else c.append(node('p','No suggested mappings are stored for this requirement right now. A re-match replaces unreviewed suggestions, so a suggestion you have not reviewed yet is dropped when the next match finds nothing new.'));
}c.append(node('small',(r.stableId||r.id)+' · coverage '+(t.coverage||'not-assessed')+' ('+(t.coverageSource||'unrecorded')+')'+(t.needsReconfirmation?' · NEEDS RECONFIRMATION':'')+' · response approval '+((t.responseApproval&&t.responseApproval.status)||'not-approved')));if(canWrite())c.append(button('Match / replace suggestions',async()=>{const matchResult=await mutate('matchEvidence',{requirementId:r.id});const outcome=matchEvidenceOutcome(view.project.state,r.id);const text=matchEvidenceMessage(outcome,r.stableId||r.id,true,matchResult&&matchResult.sourceLookupFailed===true,matchResult&&matchResult.procedural===true);lastMatchOutcome={requirementId:r.id,text};evListQuery=r.stableId||r.id;evListPage=0;render();message(text);}));if(s.grant&&canWrite()){const pickerBox=node('div');c.append(button('Reusable answers',async()=>{pickerBox.replaceChildren(node('p','Loading reusable answers…'));try{const data=await knowledge({action:'library',orgId:view.project.org_id,query:r.text});const matches=data.entries||[];pickerBox.replaceChildren();if(!matches.length){pickerBox.append(node('p','No reusable answers matched this requirement by keyword. Try different wording, or browse all reusable answers at the top of this tab.'));return;}for(const m of matches){const mc=card(pickerBox,m.question);mc.append(node('p','Category: '+answerCategory(m.category)+' · Revision '+m.revision+(m.sample?' · Sample - fictional demo data':'')+' · '+((m.matchedKeywords&&m.matchedKeywords.length)?('Matched: '+m.matchedKeywords.join(', ')):'No keyword match, shown from My answers')));mc.append(node('blockquote',m.answer));mc.append(button('Insert as suggestion',async()=>{await mutate('insertLibraryAnswer',{requirementId:r.id,answerId:m.id});render();message('Reusable answer inserted as a suggestion. Review it below before accepting.');},true));}}catch(e){pickerBox.replaceChildren(node('p','Reusable answers could not be loaded: '+e.message));}},true),pickerBox);}const es=s.evidence.filter(e=>e.requirementId===r.id);if(!es.length)c.append(node('p','Missing evidence. No company claim will be invented.'));const sourceFileByChunk=new Map(es.filter(x=>x.kind==='source').map(x=>[x.chunkId,(x.citations&&x.citations[0]&&x.citations[0].fileName)||'']));
// PR2 M5 (Dec 9, 2026): mappings are grouped under Accepted /
// Suggested / Rejected headings. A rejected mapping can never appear
// under "accepted", and an accepted source passage is labelled as
// accepted, not "unapproved".
for(const [decision,heading] of [['accepted','Accepted evidence (used for compliance)'],['suggested','Suggested evidence (review before accepting)'],['rejected','Rejected evidence (not used)']]){const items=es.filter(e=>e.decision===decision);if(!items.length)continue;c.append(node('h4',heading+' ('+items.length+')'));for(const e of items){const d=card(c,e.question);const sourceLabel=e.kind==='source'?(e.decision==='accepted'?'Accepted source passage':e.decision==='rejected'?'Rejected source passage':'Suggested source passage (not an approved answer)')+' · '+(sourceFileByChunk.get(e.chunkId)||'Knowledge Library document'):('Approved answer '+e.answerId+' · revision '+e.revision);d.append(node('small',sourceLabel),node('blockquote',e.text),node('p',e.decision+(e.stale?' · STALE':'')+(e.expired?' · EXPIRED':'')));if(e.sample)d.append(node('p',SAMPLE_NOTE));if(e.kind!=='source'&&e.answerId){const cached=libraryCache[view.project.org_id]||[];const newer=newerLibraryRevision(cached,e);if(newer)d.append(node('p','A newer revision exists in My answers (revision '+newer.revision+'). Insert it from Reusable answers above to review the new text.'));if(e.decision!=='rejected'&&canWrite()){const savedEntry=libraryEntryById(cached,e.answerId);const saveBox=node('div');const catSel=node('select');catSel.setAttribute('aria-label','Category for '+e.question);for(const cat of ANSWER_CATEGORIES){const o=node('option',cat);o.value=cat;catSel.append(o);}catSel.value=answerCategory(savedEntry?savedEntry.category:null);saveBox.append(catSel,button(savedEntry?'Update in My answers':'Save to My answers',async()=>{await knowledge({action:'libraryPromote',orgId:view.project.org_id,answerId:e.answerId,category:catSel.value,reviewAt:null});clearLibraryCache();await libraryForOrg(view.project.org_id);render();message('Saved to My answers.');},true));d.append(saveBox);}}if(e.decision==='suggested')d.append(node('p',e.kind==='source'?'Suggested evidence from a Knowledge Library document, not an approved answer: accept or reject it with an explanation in the review form below.':'Suggested evidence: accept or reject it with an explanation in the review form below.'));for(const conflict of e.conflicts||[])d.append(node('p',conflict.reason+(conflict.chunkId?(' Other source passage: '+(sourceFileByChunk.get(conflict.chunkId)||'same requirement')):(' Other answer: '+conflict.answerId))));sources(d,e.citations);if(canReview()){const f=form(d,'Evidence review',async()=>{await mutate('reviewEvidence',{evidenceId:e.id,decision:decision.value,support:support.value,reason:reason.value,overrideConflict:override.checked});render();});const decision=select(f,'Decision',['accepted','rejected'],e.decision),support=select(f,'Support',['supported','partially supported','missing evidence','needs review'],evidenceSupportValue(e,r)),reason=field(f,'Explain exact support, replacement, rejection, or remaining gap','textarea',e.reason);const label=node('label'),override=node('input');override.type='checkbox';label.append(override,node('span',' I checked the reporting period and scope of the conflicting sources; my rationale records the resolution.'));if(e.conflicts?.length)f.append(label);reason.required=true;submit(f,'Record evidence decision');}}}}appendPager(evList,page,p=>{evListPage=p;},drawEvidence);};evSearch.oninput=()=>{evListQuery=evSearch.value;evListPage=0;drawEvidence();};evCoverageFilter.onchange=()=>{evListCoverage=evCoverageFilter.value;evListPage=0;drawEvidence();};drawEvidence();
// PR2 UX #5 (Dec 9, 2026): Reference guidance and Document details
// live inside the Evidence tab now, not as tabs of their own.
const refDetails=node('details');refDetails.append(node('summary','Reference guidance'));referenceGuidance(refDetails,s);parent.append(refDetails);
if(featureFlags.intelligence){const docDetails=node('details');docDetails.append(node('summary','Document details'));enhancement.knowledge(docDetails,s);parent.append(docDetails);}else parent.append(node('p','Document details (type, owner, review dates) appear here when the intelligence features are enabled; the source documents themselves are in the Knowledge Library.'));
}
function bid(parent,s){parent.append(node('p','Weighted fit is not a probability of winning. Unknown inputs contribute zero; mandatory disqualifiers override the score. Human-supplied inputs are recorded separately from cited evidence.'));if(!s.assessment)parent.append(node('p','No assessment yet. Fill in the inputs above and save to run it; unknown factors contribute zero.'));if(canWrite()){const f=form(parent,'Assessment inputs and weights',async()=>{const inputs={},weights={};for(const [key,x] of Object.entries(fields)){inputs[key]={value:x.value.value,reason:x.reason.value,sources:[...new Set([...x.sources.selectedOptions].flatMap(o=>o.value.split(',')))],explicitInput:x.explicit.checked};weights[key]=Number(x.weight.value);}await mutate('bidInputs',{inputs,weights});await mutate('assess');render();message('Assessment saved.');});const fields={};for(const key of Object.keys(s.weights)){const c=card(f,key),input=s.bidInputs[key]||{};const value=select(c,'Finding',['unknown','yes','partial','no'],input.value||'unknown'),reason=field(c,'Reason / explicit user-supplied fact','textarea',input.reason||('No verified input yet. Next step: add evidence for '+bidFactorLabel(key)+' in Evidence, or record a human assessment here.')),weight=field(c,'Weight (0–100)','number',s.weights[key]);weight.min=0;weight.max=100;
 // PR2 M14 (Dec 9, 2026): one option per question, not one per mapping.
 // The same question used to appear 5 times per factor (25 options of
 // duplicates). An option's value is the comma-joined mapping ids for
 // that question, expanded back to ids on save.
 const acceptedEvidence=s.evidence.filter(e=>e.decision==='accepted'&&!e.stale);const refsByQuestion=new Map();for(const e of acceptedEvidence){const list=refsByQuestion.get(e.question)||[];list.push(e.id);refsByQuestion.set(e.question,list);}const refs=select(c,'Accepted evidence',[...refsByQuestion.entries()].map(([q,ids])=>[ids.join(','),q+(ids.length>1?' ('+ids.length+' mappings)':'')]),'');refs.multiple=true;for(const o of refs.options)o.selected=(input.sources||[]).some(id=>o.value.split(',').includes(id));const l=node('label'),explicit=node('input');explicit.type='checkbox';explicit.checked=input.explicitInput===true;l.append(explicit,node('span',' This is an explicit human input; it is not a verified source fact.'));c.append(l);fields[key]={value,reason,weight,sources:refs,explicit};}submit(f,'Save inputs and run assessment');}
 if(s.assessment){const a=s.assessment,c=card(parent,`${a.recommendation.toUpperCase()} · fit ${a.fitScore}/100${a.stale?' · STALE':''}`);c.append(node('p',`Known-weight coverage ${a.knownWeightPercent}% · rules ${a.rulesVersion}`));for(const h of a.hardDisqualifiers)c.append(node('p','HARD DISQUALIFIER: '+h.requirementId+' · '+h.reason));
 // PR2 M14 (Dec 9, 2026): the stored placeholder reason is replaced at
 // render with a concrete next action, factor by factor.
 for(const x of a.factors)c.append(node('p',`${x.key}: ${x.value} · weight ${x.weight} · ${x.reason==='Insufficient information; verify company evidence.'?('Next step: add evidence for '+bidFactorLabel(x.key)+' in Evidence, or record a human assessment here.'):x.reason} · references ${x.sources.join(', ')||'explicit input / unknown'}`));for(const n of a.nextActions)c.append(node('p',n));if(canWrite()){const f=form(c,'Record human bid decision',async()=>{await mutate('bidDecision',{decision:decision.value,reason:reason.value});render();});const decision=select(f,'Final human decision',['pursue','review','pass'],s.decision?.value||a.recommendation),reason=field(f,'Decision / override rationale','textarea',s.decision?.reason||'');reason.required=true;submit(f,'Record decision');}}
 const c=card(parent,'Assessment history');for(const a of view.assessments)c.append(node('p',`Revision ${a.revision} · ${a.result.recommendation} · ${a.result.fitScore}/100 · input hash ${a.input_hash}`));}
function draftTab(parent,s){if(featureFlags.intelligence)enhancement.studio(parent,s);recoverableJobs(parent,s);parent.append(node('p','Edit one section at a time. Autosave uses revision checks. A conflicting edit is kept on screen for copying; it never silently overwrites a teammate. Manual edits require evidence review.'));
 // Letter of intent (Dec 9, 2026, E2E #10): a grant project with an LOI
 // task had no sections, so there was nowhere to draft an LOI. The LOI
 // is drafted as an ordinary section here in the Draft tab, so autosave,
 // review and approval all apply. Starting one creates the section;
 // opening it selects it in the section picker below.
 if(s.grant){
  const loiCard=card(parent,'Letter of intent (LOI)');
  const loi=s.sections.find(x=>x.title==='Letter of intent');
  if(loi){loiCard.append(node('p','Your LOI draft lives in the section picker below.'),button('Open the LOI draft',()=>{picker.value=loi.id;show();area.scrollIntoView();},true));}
  else{loiCard.append(node('p','No LOI draft yet. Start one to draft it here in the Draft tab.'),button('Start an LOI draft',async()=>{await mutate('addSection',{title:'Letter of intent'});render();message('LOI draft started. Write it in the section below.');},true));}
 }
 // PR2 UX #5 (Dec 9, 2026): the Draft tab is the studio, the library, and
 // pricing. Review, the checker and sending moved to Review / Send & Track.
 if(!s.grant)pricingCard(parent,s);
 libraryPanel(parent,s);
 for(const archive of s.archivedResponses||[]){const d=node('details');d.append(node('summary','Previous amendment response · '+archive.archivedAt));d.append(node('p','Read-only historical text. Evidence may be stale. Verify it against current requirements before reuse.'));for(const sec of archive.sections){d.append(node('h4',sec.title),node('pre',sec.text));}parent.append(d);}
 const filter=field(parent,'Filter sections by title','search','');filter.placeholder='Title, status, requirement code, or requirement text';
 const picker=select(parent,'Section',s.sections.map(x=>[x.id,sectionOptionLabel(x,s)]),s.sections[0]?.id||'');
 // Large projects (a grant with 177 sections seen live): the picker alone
 // is one long list. Above 25 sections, add a status-grouped summary, a
 // status filter, and a 25-per-page section browser driven by the same
 // search; opening a row selects it in the picker and scrolls to the
 // editor. Pricing (above) already sits before this editor, so empty
 // pricing sections can be filled without hunting below the editor.
 let sectionStatus='',sectionPage=0;const browserHost=node('div'),browserList=node('div');
 const drawSectionBrowser=()=>{
  browserList.replaceChildren();
  if(s.sections.length<=25)return;
  const summary=sectionGroupSummary(s.sections);
  browserList.append(node('p',s.sections.length+' sections · '+summary.map(g=>g.status+' '+g.count+(g.unverified?' ('+g.unverified+' unverified)':'')).join(' · ')+'. Showing 25 at a time; search or filter by status to narrow.'));
  const q=filter.value.toLowerCase();
  const matching=s.sections.filter(x=>(!sectionStatus||x.status===sectionStatus)&&(!q||sectionSearchText(x,s).toLowerCase().includes(q)));
  const paged=paginateList(matching,sectionPage,25);sectionPage=paged.page;
  if(!matching.length)browserList.append(node('p','No sections match this search and status.'));
  for(const x of paged.items){
   const row=node('p');
   row.append(button(sectionOptionLabel(x,s)+' · '+x.status+(x.unverified?' · unverified':''),()=>{
    if(dirty){message('Save or copy your changes first.',true);return;}
    if(![...picker.options].some(o=>o.value===x.id))picker.append(new Option(sectionOptionLabel(x,s),x.id));
    picker.value=x.id;show();area.scrollIntoView();
   },true));
   browserList.append(row);
  }
  appendPager(browserList,paged,p=>{sectionPage=p;},drawSectionBrowser);
 };
 if(s.sections.length>25){const statusFilter=select(browserHost,'Section status',[['','All statuses'],...sectionGroupSummary(s.sections).map(g=>[g.status,g.status+' ('+g.count+')'])],'');statusFilter.onchange=()=>{sectionStatus=statusFilter.value;sectionPage=0;drawSectionBrowser();};}
 browserHost.append(browserList);parent.append(browserHost);
 filter.oninput=()=>{const q=filter.value.toLowerCase(),current=picker.value;picker.replaceChildren();for(const x of s.sections.filter(x=>!q||sectionSearchText(x,s).toLowerCase().includes(q)))picker.append(new Option(sectionOptionLabel(x,s),x.id));picker.value=[...picker.options].some(o=>o.value===current)?current:picker.options[0]?.value||'';sectionPage=0;drawSectionBrowser();if(picker.value!==current)show();};
 drawSectionBrowser();
 const area=node('div');parent.append(area);const show=()=>{area.replaceChildren();const section=s.sections.find(x=>x.id===picker.value);if(!section)return;const c=card(area,section.title);c.dataset.section=section.id;const reqLabels=section.requirementIds.map(id=>{const r=s.requirements.find(x=>x.id===id);return r?.stableId||id;});c.append(node('small',`Revision ${section.revision} · ${section.status} · requirements ${reqLabels.join(', ')}`));if(section.sampleDerived)c.append(node('p',SAMPLE_NOTE));const input=field(c,'Proposal text','textarea',section.text);input.className='editor';input.disabled=!canWrite();const save=node('p','Saved');save.className='save-state';save.setAttribute('role','status');c.append(save);let saving=false;
 async function autosave(){
  // Dec 10, 2026 (E2E follow-up item 18): the autosave used to hold
  // the busy flag directly and call mutate() outside the action queue,
  // so a section autosave could run concurrently with a profile or
  // stage save — two whole-project-state mutations in flight at once,
  // with the loser failing (or, worse, the client showing a stale
  // "saved" state). Every mutation now runs through the one action
  // queue: a queued autosave runs after the action ahead of it and
  // reads the latest text when it runs, so "latest wins" still holds
  // for autosave text while no save is ever silently dropped.
  if(!dirty||saving)return;saving=true;
  try{await actionQueue.run(async()=>{
   if(!dirty)return;
   const latestText=input.value;save.textContent='Saving…';
   try{await mutate('saveSection',{sectionId:section.id,sectionRevision:section.revision,text:latestText});const updated=view.project.state.sections.find(x=>x.id===section.id);Object.assign(section,updated);dirty=input.value!==latestText;save.textContent=dirty?'Unsaved changes':'Saved · revision '+view.project.revision;if(dirty)saveTimer=setTimeout(autosave,900);$('identity').textContent=`Project ${view.project.id} · saved revision ${view.project.revision} · your role: ${view.role}`;}catch(e){save.textContent=e.status===409?'Conflict: your text is preserved here. Copy it, reload the saved version, then reconcile.':'Save failed: '+e.message;save.classList.add('error');message(save.textContent,true);}
  });}finally{saving=false;}}
 input.oninput=()=>{dirty=true;save.textContent='Unsaved changes';clearTimeout(saveTimer);saveTimer=setTimeout(autosave,900);};const saveButton=button('Save now',()=>{},true);saveButton.onclick=autosave;const copyButton=button('Copy current text',()=>{},true);copyButton.onclick=async()=>{try{await navigator.clipboard.writeText(input.value);message('Text copied.');}catch{input.select();message('Select and copy your text with the browser controls.');}};c.append(saveButton,copyButton); // Copy is also available via normal text selection when save is blocked.
 if(canWrite()){c.append(button('Generate a section preview',async()=>{const r=await mutate('generate',{sectionId:section.id,requestKey:crypto.randomUUID()});await waitJob(r.job.id);}),button('Request review',async()=>{await mutate('requestReview',{sectionId:section.id});render();message('Review requested.');}));
  const libForm=form(c,'Save this section to the library',async()=>{
   await api({action:'contentBlockSave',orgId:view.project.org_id,name:libName.value.trim(),type:libType.value,content:{sections:[{title:section.title,text:input.value}]}});
   message('Section saved to the content library.');
  });
  const libName=field(libForm,'Block name','text',section.title),libType=select(libForm,'Block type',BLOCK_TYPES,'standard-section');
  libName.required=true;submit(libForm,'Save to library');
 }
 if(canWrite()&&featureFlags.intelligence){const f=form(c,'Optional AI writing assistance',async()=>{if(!consent.checked)throw Error('Confirm the provider data sharing first.');message('Generating AI preview…');const r=await mutate('generate',{sectionId:section.id,requestKey:crypto.randomUUID(),mode:mode.value,consent:true});await waitJob(r.job.id);});const mode=select(f,'Writing action',[['regenerate','Regenerate selected section'],['clarify','Improve clarity'],['shorten','Shorten response'],['expand','Expand response']],'clarify'),lang=select(f,'Draft language',[['en','English'],['es','Español (Spanish)']],s.draftLanguage||'en'),label=node('label'),consent=node('input');lang.onchange=async()=>{await mutate('settings',{title:s.title,company:s.company.name,accent:s.company.accent,draftLanguage:lang.value});message('Draft language saved. New AI previews for this project will use it.');};consent.type='checkbox';consent.checked=aiConsent;consent.onchange=()=>{aiConsent=consent.checked;};label.append(consent,node('span',' Send saved section text, linked requirements and accepted source excerpts to the existing AI provider. Output requires human review.'));f.append(label,node('p','Only the generated draft prose follows this language. Requirement text, evidence and the compliance matrix stay in the source language.'));submit(f,'Generate AI preview');}
 // PR2 M4 (Dec 9, 2026): response approval is one button on the drafted
 // section, not a form per requirement. One approval covers every linked
 // requirement whose response is still unapproved; the server still
 // records one approval per requirement, so the audit trail keeps the
 // three-way split. A 400 from the server (placeholder-only text, or no
 // linked response) is surfaced by the action queue, not swallowed.
 if(canReview()){const linked=s.requirements.filter(r=>section.requirementIds.includes(r.id));const unapproved=linked.filter(r=>((r.trace||{}).responseApproval||{}).status!=='approved');if(unapproved.length){const f=form(c,'Approve this drafted response',async()=>{for(const r of unapproved)await mutate('approveResponse',{requirementId:r.id,explanation:expl.value});render();message('Response approved for '+unapproved.length+' requirement'+(unapproved.length===1?'':'s')+'.');});f.append(node('p','One approval covers this section for its linked requirements: '+unapproved.map(r=>r.stableId||r.id).join(', ')+'.'));const expl=field(f,'Approval explanation (required)','textarea');expl.required=true;submit(f,'Approve response');}else if(linked.length)c.append(node('p','This drafted response is approved for all linked requirements.'));}
 // PR2 M20 (Dec 9, 2026): the section review form lives here, on the
 // section it belongs to — the triplicated "Section reviews" list that
 // used to repeat the Requirements list in Team and Reviews is gone.
 if(canReview()){const f=form(c,'Review this section',async()=>{await mutate('reviewSection',{sectionId:section.id,sectionRevision:section.revision,status:status.value,reason:reason.value,confirmEvidence:checked.checked});render();});const status=select(f,'Decision',['changes requested','approved'],section.status),reason=field(f,'Review explanation','textarea',section.reviewReason||'');reason.required=true;const l=node('label'),checked=node('input');checked.type='checkbox';l.append(checked,node('span',' I verified factual claims against eligible sources and checked submission instructions.'));f.append(l);submit(f,'Record section review');}
 for(const id of section.requirementIds){const r=s.requirements.find(r=>r.id===id);const rt=r.trace||{};c.append(node('p',r.text+' · '+r.support),node('p',`Trace ${r.stableId||r.id} · coverage ${rt.coverage||'not-assessed'} (${rt.coverageSource||'unrecorded'}) · response approval ${((rt.responseApproval||{}).status||'not-approved')}`));for(const e of s.evidence.filter(e=>e.requirementId===id))sources(c,e.citations);}assignment(c,section);};picker.onchange=()=>{if(dirty){message('Save or copy your changes first.',true);picker.value=area.querySelector('article')?.dataset.section||s.sections.find(x=>x.text)?.id;return;}show();};show();}
// PR2 UX #5 (Dec 9, 2026): Review gathers everything that blocks
// sign-off — approvals, the evaluator review, the document checker,
// readiness, the go/no-go card, and team discussion — instead of four
// separate tabs. Send & Track gathers sending, sharing, and exports.
function reviewTab(parent,s){approvalCard(parent,s);reviewPanel(parent,s);checkerPanel(parent,s);readinessPanel(parent,s);if(featureFlags.intelligence){enhancement.intelligence(parent,s);enhancement.quality(parent,s);}else bid(parent,s);reviews(parent,s);savedRecords(parent);}
function sendTrackTab(parent,s){if(!s.grant){sendWizard(parent,s);tracking(parent,s);}else parent.append(node('p','Grant applications go to the funder through its own portal, so there are no share links or open tracking here. Export your grant package below.'));exportsPanel(parent,s);}
function referenceGuidance(parent,s){
 const intro=card(parent,'Cited response-structure guidance');intro.append(node('p','Use optional public references to organise a response. The current RFP defines the requirements; your approved company evidence must support every capability claim.'),node('p','This collection contains government delivery guidance and historical technical documentation. It is not a library of verified full winning proposals, and using a reference does not establish compliance or predict a win.'));
 // PR2 M6 (Dec 9, 2026): the feature is env-gated. When it is off the
 // button used to render dead (a 503 only visible in the distant message
 // bar, or nothing at all). The card now says so honestly instead.
 if(!featureFlags.reference){intro.append(node('p','Reference guidance is not enabled on this deployment, so there is nothing to find here. Your RFP and evidence are unaffected.'));return;}
 if(!s.sections.length){intro.append(node('p','Import an RFP and create its saved sections first.'));return;}
 const f=form(parent,'Find guidance for a saved section',async()=>{
  // PR2 M6: a missing market/sector and a failed lookup are shown inline
  // in the results area, not only in the distant message bar, and the
  // stale error clears the moment a market or sector changes.
  if(!market.value||!sector.value){results.replaceChildren(node('p','Choose a reference market and sector first.'));return;}
  const selected={sectionId:section.value,jurisdiction:market.value,sector:sector.value},p=view.project;results.replaceChildren(node('p','Finding guidance…'));
  let response;try{response=await api({action:'referenceGuidance',projectId:p.id,revision:p.revision,evidenceEpoch:p.evidence_epoch,...selected});}catch(e){results.replaceChildren(node('p','Reference guidance could not be loaded: '+e.message));return;}
  if(section.value!==selected.sectionId||market.value!==selected.jurisdiction||sector.value!==selected.sector)return;
  results.replaceChildren();results.append(node('p',response.notice));results.scrollIntoView();
  const saved=s.sections.find(x=>x.id===response.sectionId);results.append(node('p','Guidance for '+saved.title+' · saved revision '+response.revision));
  if(!response.guidance.length){results.append(node('p','No reviewed reference matched this section and market. Continue with the buyer instructions and your own evidence; no example has been substituted.'));return;}
  for(const g of response.guidance){const c=card(results,g.title);c.append(node('p',g.guidance),node('p',g.documentType==='government_guidance'?'Government delivery guidance':'Historical technical documentation'),node('p',g.locator),node('small','Public reference SHA-256: '+g.sha256));const a=node('a','Inspect original reference');a.href=g.sourceUrl;a.target='_blank';a.rel='noopener noreferrer';c.append(a,node('p','Structure suggestion only. This is not evidence of your company capabilities or a compliance decision.'));}
 });
 const section=select(f,'Saved proposal section',s.sections.map(x=>[x.id,sectionOptionLabel(x,s)]),s.sections[0].id),market=select(f,'Reference market',[['','Choose a market'],['US federal','US federal'],['US state/local','US state/local']],''),sector=select(f,'Reference sector',[['','Choose a sector'],['IT','IT'],['consulting','consulting']],'');for(const [control,label] of [[section,'Saved proposal section'],[market,'Reference market'],[sector,'Reference sector']])control.setAttribute('aria-label',label);submit(f,'Find cited structure guidance');const results=node('div');results.id='reference-results';results.setAttribute('aria-live','polite');parent.append(results);for(const control of [section,market,sector])control.onchange=()=>{results.replaceChildren();message('');};
}
function showDraftPreview(j){
 if(j.kind!=='draft'||j.status!=='Completed'||typeof j.result?.text!=='string')throw Error('This job does not have a completed section preview.');
 previewJob=j;const stale=j.revision!==view.project.revision||j.evidence_epoch!==view.project.evidence_epoch;
 // A preview that is only [NEEDS INPUT:...] placeholders has no usable
 // draft text: name the reason from the job result's gapReason instead of
 // showing the placeholders as if they were a draft, and do not let the
 // user accept placeholders into the section.
 const noEvidence=isNeedsInputOnly(j.result.text);
 $('preview-text').textContent=noEvidence?draftNoTextMessage(j.result.gapReason):j.result.text;
 $('accept').disabled=stale||!canWrite()||noEvidence;
 $('preview').showModal();
 const explanation=stale?'This preview belongs to an older revision. Copy any useful wording, then generate a fresh preview before accepting.':noEvidence?(j.result.gapReason==='procedural'?'This section\u2019s requirements are submission instructions. Describe how they are satisfied directly in Proposal Studio.':'No draftable evidence for this section yet. Approve evidence for its requirements, then generate a new preview.'):'Preview ready. Nothing has been replaced.';
 if($('preview-status'))$('preview-status').textContent=explanation;message(explanation);
}
function savedRecords(parent){const c=card(parent,'Older project records');c.append(node('p','Generation and export jobs, files, activity, notifications, bid assessments, and review approvals for this project.'));const kind=select(c,'Saved record type',[['jobs','Generation and export jobs'],['files','Files'],['activity','Activity'],['notifications','Your notifications'],['assessments','Bid assessments'],['approvals','Review approvals']],'jobs'),out=node('div');c.append(out);async function load(page=0){const r=await api({action:'browse',projectId:view.project.id,kind:kind.value,page});out.replaceChildren();if(!r.items.length)out.append(node('p','No saved records on this page.'));for(const item of r.items){const row=card(out,item.name||item.action||item.kind||'Saved record');row.append(node('p',(item.status||'Recorded')+' · '+new Date(item.created_at).toLocaleString()+(item.revision!==undefined?' · revision '+item.revision:'')));const failure=kind.value==='jobs'?jobErrorText(item):null;if(failure)row.append(node('p',failure));if(kind.value==='jobs'&&item.kind==='draft'&&item.status==='Completed')row.append(button('Review saved section preview',async()=>{const j=await api({action:'job',projectId:view.project.id,jobId:item.id});showDraftPreview(j.job);},true));if(kind.value==='files')row.append(button('Download authorized file',()=>download(item.id),true));}if(page)out.append(button('Previous saved records',()=>load(page-1),true));if(r.hasMore)out.append(button('Older saved records',()=>load(page+1),true));}c.append(button('Browse saved records',()=>load()));kind.onchange=()=>out.replaceChildren();}
function recoverableJobs(parent,s){
 const jobs=dedupeDraftJobs(view.jobs.filter(j=>j.kind==='draft'));if(!jobs.length)return;const group=card(parent,'Saved section generation jobs');
 group.append(node('p','Reloading does not discard a completed preview. Open it here before generating another draft.'));
 for(const j of jobs){const sec=j.result?.sectionId?s.sections.find(x=>x.id===j.result.sectionId):null;const row=card(group,(sec?sec.title+' · ':'')+'Section draft · '+j.status+' · revision '+j.revision+' · '+new Date(j.created_at).toLocaleString());row.append(node('p','Attempts '+j.attempts+' / 3'));const failure=jobErrorText(j);if(failure)row.append(node('p',failure));if(j.status==='Completed'&&typeof j.result?.text==='string'&&isNeedsInputOnly(j.result.text))row.append(node('p','Completed with no draft text. '+draftNoTextMessage(j.result.gapReason)));
 if(j.status==='Completed')row.append(button('Review saved section preview',async()=>{const r=await api({action:'job',projectId:view.project.id,jobId:j.id});showDraftPreview(r.job);},true));
 else if(['Pending','Processing','Failed'].includes(j.status)&&canWrite()){if(j.status==='Failed'&&j.attempts>=3)row.append(node('p','No attempts remaining (3 of 3). Generate a new draft instead.'));else if(isOwnJob(j))row.append(button('Resume section job',async()=>{if(j.status==='Failed')await mutate('retryJob',{jobId:j.id});await waitJob(j.id);},true));}
 }
}
async function waitJob(id){for(let i=0;i<150;i++){const r=await api({action:'job',projectId:view.project.id,jobId:id});const j=r.job;if(j.status==='Completed'){if(j.kind==='draft'){showDraftPreview(j);}else{await open(view.project.id);message('Submission package saved. Download it in Exports.');}return;}if(['Failed','Cancelled'].includes(j.status))throw Error(jobFailureMessage(j.status,j.error_code,j.attempts));message('Background '+j.kind+' job: '+j.status+' · attempt '+j.attempts);await new Promise(r=>setTimeout(r,2000));}message('Job continues in the background after '+(150*2/60)+' minutes. Use Reload saved version to check its status.');}
function reviews(parent,s){const team=card(parent,'Explicit project access');for(const m of view.members){team.append(node('p',(m.label||m.user_id)+' · project '+m.role+' · organization '+m.orgRole));if(view.role==='manager'&&m.user_id!==view.project.created_by)team.append(button('Remove project access',async()=>{await api({action:'member',projectId:view.project.id,userId:m.user_id,role:m.role,remove:true});await open(view.project.id);message('Project access removed.');},true));}if(view.role==='manager'){const f=form(team,'Add / change an existing organization member',async()=>{await api({action:'member',projectId:view.project.id,userId:id.value,role:role.value,remove:false});await open(view.project.id);message('Project access saved.');});const id=view.directory?.length?select(f,'Organization member',view.directory.map(m=>[m.user_id,m.label]),''):field(f,'Existing organization member user ID'),role=select(f,'Project role',['author','reviewer','viewer','manager'],'viewer');submit(f,'Save project access');team.append(node('p','Invite organization members through Knowledge base → Team first. A display name never grants access.'));}
 const comments=card(parent,'Comments and mentions');for(const x of s.comments)comments.append(node('p',`${x.actor} · ${x.createdAt}${x.sectionId?' · section '+x.sectionId:''}`),node('blockquote',x.text));if(!s.comments.length)comments.append(node('p','No comments yet. Use comments to ask a teammate a question about a section.'));if(canWrite()){const f=form(comments,'Add a comment',async()=>{await mutate('comment',{text:text.value,sectionId:section.value||null,mentions:[...mentions.selectedOptions].map(x=>x.value)});render();});const text=field(f,'Comment (internal only)','textarea'),section=select(f,'Section',[['','Project'],...s.sections.map(x=>[x.id,sectionOptionLabel(x,s)])],''),mentions=select(f,'Mention current members',view.members.map(m=>[m.user_id,m.label||m.user_id]),'');mentions.multiple=true;text.required=true;submit(f,'Post comment');}
 const historyCard=card(parent,'Revision comparisons and approval history');let historyPage=0;const historyButton=button('Load revision history',async()=>{const r=await api({action:'history',projectId:view.project.id,page:historyPage});historyPage++;historyButton.textContent=r.revisions.length===25?'Load older revisions':'All available revisions loaded';historyButton.disabled=r.revisions.length<25;for(const x of r.revisions){historyCard.append(button(`Compare revision ${x.revision} · ${x.operation}`,async()=>{const old=await api({action:'revision',projectId:view.project.id,revision:x.revision});const out=card(historyCard,'Then / current');for(const sec of s.sections){const prev=old.revision.state.sections.find(y=>y.id===sec.id);if(prev?.text!==sec.text)out.append(node('h4',sec.title),node('pre','THEN:\n'+(prev?.text||'(not present)')+'\n\nCURRENT:\n'+sec.text));}if(!out.querySelector('pre'))out.append(node('p','No section text changes. Metadata or reviews may differ.'));},true));}});historyCard.append(historyButton);for(const a of view.approvals)historyCard.append(node('p',`Immutable approval snapshot · revision ${a.revision} · ${a.section_id||'final project'} · ${memberLabel(view.members,a.actor_id)}`));const feed=card(parent,'Project activity');for(const e of view.events)feed.append(node('p',formatActivityDate(e.created_at)+' · '+e.action+' · revision '+e.revision+' · '+memberLabel(view.members,e.actor_id)));
 // PR2 M20 (Dec 9, 2026): the old "Section reviews" list that repeated
 // the Requirements list a third time is gone. Section reviews live in
 // the Draft tab, on the section they belong to; this tab keeps team
 // discussion, approvals, and history only.
 parent.append(node('p','Section reviews live in the Draft tab, on the section they belong to.'));}

// Content library picker + save-as-template (Feature 8): insert a block
// from the organization library into this draft, or save this project's
// structure as an organization template. Inserted blocks arrive as new
// draft sections that still go through evidence review.
function libraryPanel(parent,s){
 const c=card(parent,'Content library and templates');
 c.append(node('p','Insert a reusable block into this draft, or save this project structure as a template for the organization. Inserted blocks arrive as new draft sections and still go through evidence review.'));
 if(!canWrite()){c.append(node('p','Sign in as a writer to insert blocks or save templates.'));return;}
 const box=node('div');c.append(box);
 const draw=async()=>{
  box.replaceChildren(node('p','Loading library blocks…'));
  try{
   const data=await api({action:'contentBlockList',orgId:view.project.org_id});
   const blocks=data.blocks||[];
   box.replaceChildren();
   if(!blocks.length){box.append(node('p','No library blocks yet. Save one from a section below, or write one in the Content library on the dashboard.'));}
   else{
    const sel=select(box,'Library block',blocks.map(b=>[b.id,b.name+' · '+(b.typeLabel||b.type)]),blocks[0].id);
    box.append(button('Insert block into this draft',async()=>{await mutate('contentBlockInsert',{blockId:sel.value});render();message('Library block inserted as new draft sections. Review them before accepting.');},true));
   }
  }catch(e){box.replaceChildren(node('p','Content library could not be loaded: '+e.message));}
 };
 void draw();
 const f=form(c,'Save this project as a template',async()=>{
  await mutate('templateSave',{name:name.value.trim(),type:type.value});
  render();message('Template saved for the organization.');
 });
 const name=field(f,'Template name','text',s.title+' template'),type=select(f,'Template type',[['rfp-response','RFP response'],['cover','Cover'],['executive-summary','Executive summary'],['pricing','Pricing'],['terms','Terms']],'rfp-response');
 name.required=true;submit(f,'Save as template');
}
// Evaluator-style proposal reviewer (Feature 2): a deterministic review
// over the compliance mapping and draft text. No AI call runs here; the
// review says explicitly where evidence is missing and never assumes a
// blank RFP weight. Runs are saved with a timestamp; the latest run is
// shown in full and earlier runs stay readable. The review never edits
// the draft and never blocks sending on its own.
function reviewPanel(parent,s){
 const runs=Array.isArray(s.reviewRuns)?s.reviewRuns:[];
 const c=card(parent,'Evaluator review');
 c.append(node('p','Scores this draft the way a buyer evaluator would: section health from the compliance mapping, a scoring simulation against the RFP evaluation factors, and a prioritised fix list ending in a plain verdict. Missing evidence is stated, never invented; a weight the RFP leaves blank is never assumed.'));
 if(canWrite())c.append(button('Review my draft',async()=>{await mutate('reviewRun');render();message('Review run saved.');},true));
 if(!runs.length){c.append(node('p','No review run yet.'));return;}
 const latest=runs[runs.length-1];
 const vc=card(c,'Latest run · '+new Date(latest.at).toLocaleString());
 vc.append(node('p','Verdict: '+latest.verdict));
 vc.append(node('p','Sections: '+latest.counts.compliant+' compliant · '+latest.counts.partiallyCompliant+' partially compliant · '+latest.counts.nonCompliant+' non-compliant · '+latest.counts.notAssessed+' not assessed ('+latest.counts.sections+' total).'));
 vc.append(node('p','Evaluation factors: '+latest.counts.factors.strong+' Strong · '+latest.counts.factors.adequate+' Adequate · '+latest.counts.factors.weak+' Weak ('+latest.counts.factors.total+' total).'));
 if(latest.factors.length){for(const f of latest.factors)vc.append(node('p',f.rating+' · '+(f.stableId||f.requirementId)+' · '+(f.weight===null?'Weight not stated in the RFP; no score assumed.':'Weight '+f.weight)+' · coverage '+f.coverage));}
 if(latest.actions.length){
  for(const prio of ['Critical','High','Medium']){
   const list=latest.actions.filter(a=>a.priority===prio);
   if(!list.length)continue;
   vc.append(node('p',prio+' ('+list.length+'):'));
   for(const a of list)vc.append(node('p',a.text+' Fix: '+a.fix));
  }
 }else vc.append(node('p','No actions. Nothing in the mapping or draft needs fixing.'));
 if(latest.note)vc.append(node('p',latest.note));
 if(runs.length>1){const prev=card(c,'Previous runs ('+(runs.length-1)+')');for(const r of runs.slice(0,-1).reverse())prev.append(node('p',new Date(r.at).toLocaleString()+' · '+r.verdict+' · '+r.counts.nonCompliant+' non-compliant sections · '+r.counts.actions.critical+' critical actions'));}
}

// Pre-send Document Checker (Feature 5): a deterministic, advisory
// grade of the draft. Each item is GOOD or NEEDS WORK with a one-line
// fix. Advisory only: it never blocks sending and never edits the
// draft. Only the latest run is kept.
function checkerPanel(parent,s){
 const c=card(parent,'Document Checker');
 c.append(node('p','Grades the draft before sending: readability, "you" vs "we", images, numbers, pricing table, first-person consistency, length against any RFP limit, and missing evidence. Advisory only; it never blocks sending.'));
 if(canWrite())c.append(button('Check document',async()=>{await mutate('checkDocument');render();message('Document check saved.');},true));
 const result=s.checkerResult;
 // PR2 M18 (Dec 9, 2026): the quoted "Latest update: Not yet checked"
 // and "Next run: When you generate a proposal" strings do not exist in
 // this codebase, so there was nothing to edit verbatim. The panel now
 // states the truth either way: no run yet means "run one any time", and
 // after a run the next run is "re-run any time", never "when you
 // generate a proposal".
 if(!result){c.append(node('p','No check run yet. Run a check any time with the Check document button; it never blocks sending.'));return;}
 c.append(node('p','Latest run '+new Date(result.at).toLocaleString()+' · '+result.counts.good+' GOOD · '+result.counts.needsWork+' NEEDS WORK. Next run: re-run any time with the Check document button.'));
 for(const item of result.items)c.append(node('p',item.status+' · '+item.label+' · '+item.detail+(item.fix?' Fix: '+item.fix:'')));
 if(result.note)c.append(node('p',result.note));
}

// Guided send wizard (Feature 4): four steps — recipients, email,
// delivery, final review — then Send. Each send creates a share link
// (or attaches the latest completed draft-package PDF) and records it
// in the tracking hub. Send is disabled with the reason on the button
// when the sender's email is unverified, because the server rejects an
// unverified sender; it never fails silently.
function sendWizard(parent,s){
 const c=card(parent,'Send proposal');
 c.append(node('p','Email this proposal to named recipients, either as a share link or with the draft-package PDF attached. Recipients can be asked to sign, in order if you number them. Every send is recorded in the Send & Track tab.'));
 if(!canWrite()){c.append(node('p','Sending needs a manager or author role.'));return;}
 const wiz={step:1,recipients:[{name:'',email:'',signRequired:false,signOrder:0}],subject:'Proposal: '+s.title,message:'Please find our proposal at the link below.',delivery:'link',expiresAt:'',preview:null,results:null,checker:s.checkerResult||null,error:'',notReadyAck:false};
 const verified=!!user?.email_confirmed_at;
 const draw=()=>{
  c.replaceChildren();c.append(node('h3','Send proposal'));
  if(wiz.results){
   const done=card(c,'Send results');
   for(const r of wiz.results.sent)done.append(node('p','Sent to '+r.recipientEmail+(r.link?' · link created':'')));
   for(const r of wiz.results.failed)done.append(node('p','Failed for '+r.recipientEmail+': '+r.error));
   done.append(node('p','See Send & Track for opens, dwell, and signatures.'));
   c.append(button('Send another',()=>{wiz.results=null;wiz.step=1;wiz.notReadyAck=false;draw();},true));
   return;
  }
  c.append(node('p','Step '+wiz.step+' of 4: '+['Recipients','Email','Delivery','Final review'][wiz.step-1]));
  // Wizard errors render inside the card, not only in the #message bar
  // at the top of the page: on a phone the wizard sits far below that
  // bar, so a validation or preview failure used to look like a dead
  // button with no error at all.
  if(wiz.error){const wizErr=node('p',wiz.error);wizErr.className='error';wizErr.setAttribute('role','status');c.append(wizErr);}
  if(wiz.step===1){
   const list=node('div');c.append(list);
   const drawRows=()=>{list.replaceChildren();wiz.recipients.forEach((r,i)=>{const row=node('div');const name=field(row,'Name');name.value=r.name;name.oninput=()=>{r.name=name.value;};const email=field(row,'Email','email');email.value=r.email;email.oninput=()=>{r.email=email.value;};const sign=node('label');const box=node('input');box.type='checkbox';box.checked=r.signRequired;box.onchange=()=>{r.signRequired=box.checked;};sign.append(box,node('span',' Required to sign'));row.append(sign);const order=field(row,'Signing order (0 signs first)','number');order.value=String(r.signOrder);order.oninput=()=>{r.signOrder=Math.max(0,Math.floor(Number(order.value)||0));};row.append(node('small','Number recipients in signing order; 0 signs first. Leave 0 when no signing order is needed.'));if(wiz.recipients.length>1)row.append(button('Remove',()=>{wiz.recipients.splice(i,1);wiz.error='';draw();},true));list.append(row);});};
   drawRows();
   c.append(button('Add recipient',()=>{
    // Closer fix (Dec 9, 2026, E2E M1 root cause): "Add recipient" used
    // to append a blank row unconditionally, so every click stacked
    // another blank row that then blocked "Next: email". Only append
    // when the last row already has a name or an email; when the last
    // row is still blank, move focus to its Name field instead, so the
    // click still does something useful. The empty-row filter on Next
    // stays as defence in depth.
    const lastRow=wiz.recipients[wiz.recipients.length-1];
    if(lastRow&&!lastRow.name.trim()&&!lastRow.email.trim()){drawRows();const rows=list.children;const rowEl=rows[rows.length-1];const nameInput=rowEl&&rowEl.querySelector('input[type="text"]');if(nameInput)nameInput.focus();return;}
    wiz.recipients.push({name:'',email:'',signRequired:false,signOrder:0});drawRows();},true));
   c.append(button('Next: email',()=>{
    // PR2 M1 (Dec 9, 2026): "Add recipient" used to append a blank row
    // that then blocked "Next: email" with "Recipient 2 needs a name and
    // a valid email", and removing the row left the stale error on
    // screen. Fully empty rows are now dropped before validation, and
    // Remove clears the error (see the Remove handler above).
    wiz.recipients=wiz.recipients.filter(r=>r.name.trim()||r.email.trim());
    if(!wiz.recipients.length){wiz.error='Add at least one recipient with a name and a valid email.';draw();return;}
    const badIndex=wiz.recipients.findIndex(r=>!r.name.trim()||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim()));if(badIndex>=0){wiz.error='Recipient '+(badIndex+1)+' needs a name and a valid email.';draw();return;}const emails=wiz.recipients.map(r=>r.email.trim().toLowerCase());if(new Set(emails).size!==emails.length){wiz.error='Each recipient email may appear only once.';draw();return;}wiz.error='';wiz.step=2;draw();}));
  }
  if(wiz.step===2){
   const subject=field(c,'Subject');subject.value=wiz.subject;subject.oninput=()=>{wiz.subject=subject.value;drawPreview();};
   const msg=field(c,'Message','textarea');msg.value=wiz.message;msg.oninput=()=>{wiz.message=msg.value;drawPreview();};
   const prev=card(c,'Live preview');const drawPreview=()=>{prev.replaceChildren();prev.append(node('h3','Live preview'));prev.append(node('p','Subject: '+wiz.subject));prev.append(node('p',wiz.message));prev.append(node('p',wiz.delivery==='link'?'View the proposal: [share link is created when you send]':'The proposal is attached as a PDF.'));};drawPreview();
   c.append(button('Back',()=>{wiz.error='';wiz.step=1;draw();},true));
   c.append(button('Next: delivery',()=>{if(!wiz.subject.trim()){wiz.error='Enter a subject.';draw();return;}if(!wiz.message.trim()){wiz.error='Enter a message.';draw();return;}wiz.error='';wiz.step=3;draw();}));
  }
  if(wiz.step===3){
   const del=node('label');const sel=node('select');sel.append(new Option('Send share link','link'),new Option('Attach draft-package PDF','attachment'));sel.value=wiz.delivery;sel.onchange=()=>{wiz.delivery=sel.value;};del.append(node('span','Delivery: '),sel);c.append(del);
   c.append(node('p','Attachment delivery uses the latest completed export of the current revision. If none exists, export a draft package first (Send & Track, Exports), then send.'));
   const expiry=field(c,'Link expiry (optional; blank means 30 days)','date');expiry.value=wiz.expiresAt;expiry.onchange=()=>{wiz.expiresAt=expiry.value;};
   c.append(button('Back',()=>{wiz.error='';wiz.step=2;draw();},true));
   c.append(button('Next: final review',async()=>{try{wiz.preview=await call('proposal-send',{action:'preview',projectId:view.project.id});}catch(e){wiz.error=e.message||'The preview could not be loaded.';draw();return;}wiz.error='';wiz.step=4;draw();}));
  }
  if(wiz.step===4){
   const pv=wiz.preview;
   const list=card(c,'Recipients ('+wiz.recipients.length+')');
   for(const r of wiz.recipients)list.append(node('p',r.name+' · '+r.email+(r.signRequired?' · must sign'+(r.signOrder?' · order '+r.signOrder:' · first'):' · no signature')));
   if(pv&&pv.pricingTotals){const totals=Object.entries(pv.pricingTotals.totals).filter(([,v])=>v>0).map(([k,v])=>'Total ('+k+'): $'+v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}));c.append(node('p','Pricing total (sender defaults): '+(totals.length?totals.join(' · '):'No priced items.')));}
   c.append(node('p','Delivery: '+(wiz.delivery==='link'?'Share link':'PDF attachment')+(wiz.expiresAt?' · link expires '+wiz.expiresAt:' · expires in 30 days')));
   if(wiz.delivery==='attachment'&&pv&&!pv.exportAvailable)c.append(node('p','No completed export of the current revision exists. Send will fail until you export a draft package.'));
   const prev=card(c,'Email preview');prev.append(node('p','Subject: '+wiz.subject));prev.append(node('p',wiz.message));prev.append(node('p',wiz.delivery==='link'?'View the proposal: [share link]':'The proposal is attached as a PDF.'));
   const chk=card(c,'Document Checker (advisory)');
   if(wiz.checker){chk.append(node('p',wiz.checker.counts.good+' GOOD · '+wiz.checker.counts.needsWork+' NEEDS WORK.'));for(const item of wiz.checker.items)if(item.status==='NEEDS WORK')chk.append(node('p','NEEDS WORK · '+item.label+' · Fix: '+item.fix));chk.append(node('p','The checker never blocks sending.'));}
   else chk.append(node('p','Not run yet.'));
   chk.append(button('Run Document Checker',async()=>{const r=await mutate('checkDocument');wiz.checker=r.project.state.checkerResult;draw();message('Document check saved.');},true));
   // Readiness gate (Dec 10, 2026, E2E follow-up item 13): the wizard
   // used to reach Send on a "Not ready for submission" draft with only
   // advisory warnings. A not-ready draft now lists its blockers here
   // and needs an explicit acknowledgement before Send is enabled. The
   // emailed-draft workflow itself is unchanged: this is an override
   // step, not a removal, and a ready draft never sees this card.
   // Sample hard block (seed-the-library, Slice 3): sample content
   // can never be sent, and no acknowledgement overrides it. The
   // server enforces the same block in proposal-send.js.
   const gate=sendReadinessGate(view.readiness,s.reviewRuns,view.project&&view.project.state?sampleBlockers(view.project.state):[]);
   if(gate.notReady){
    const gateCard=card(c,'Not ready for submission');
    gateCard.append(node('p','This draft is not ready for submission. Sending it anyway needs an explicit acknowledgement below.'));
    if(gate.sampleBlocked){
     gateCard.append(node('p','This draft contains SAMPLE (fictional demo) content and cannot be sent as a real proposal. No acknowledgement can override this block.'));
     for(const b of gate.sampleBlockers.slice(0,10))gateCard.append(node('p',b.label));
     if(gate.sampleBlockers.length>10)gateCard.append(node('p','Showing 10 of '+gate.sampleBlockers.length+'. See Review for the full list.'));
    }
    if(gate.checklistNotReady&&gate.blockers.length){
     gateCard.append(node('p','Submission checklist ('+gate.blockers.length+' outstanding):'));
     for(const b of gate.blockers.slice(0,10))gateCard.append(node('p',readableBlocker(b,s.requirements,s.sections)));
     if(gate.blockers.length>10)gateCard.append(node('p','Showing 10 of '+gate.blockers.length+'. See Review for the full list.'));
    }
    if(gate.reviewNotReady)gateCard.append(node('p','Latest evaluator review verdict: Not ready for submission.'));
    if(!gate.sampleBlocked){
     const ackLabel=node('label'),ackBox=node('input');
     ackBox.type='checkbox';ackBox.checked=wiz.notReadyAck;
     ackBox.onchange=()=>{wiz.notReadyAck=ackBox.checked;draw();};
     ackLabel.append(ackBox,node('span',' I understand this draft is not ready for submission and want to send it anyway.'));
     gateCard.append(ackLabel);
    }
   }
   c.append(button('Back',()=>{wiz.error='';wiz.step=3;draw();},true));
   const sendBtn=button('Send',async()=>{sendBtn.disabled=true;try{const r=await call('proposal-send',{action:'send',projectId:view.project.id,recipients:wiz.recipients,subject:wiz.subject,message:wiz.message,delivery:wiz.delivery,expiresAt:wiz.expiresAt?new Date(wiz.expiresAt+'T23:59:59').toISOString():''});wiz.results=r;draw();if(r.sent.some(x=>x.link)&&refreshTrackingHub)await refreshTrackingHub();message(r.sent.length?('Sent to '+r.sent.length+' recipient'+(r.sent.length>1?'s':'')+(r.failed.length?'; '+r.failed.length+' failed.':'.')):'Nothing was sent.');}catch(e){wiz.error=e.message||'Send failed.';draw();}});
   if(!verified){sendBtn.disabled=true;c.append(node('p','Verify your email to send. The server rejects sends from an unverified sender.'));}
   if(gate.notReady&&!wiz.notReadyAck)sendBtn.disabled=true;
   if(gate.sampleBlocked){sendBtn.disabled=true;c.append(node('p','Send is blocked: this draft contains SAMPLE (fictional demo) content. Remove the sample library from the Knowledge Base, or reject the sample evidence and regenerate the affected sections from real company evidence.'));}
   c.append(sendBtn);
  }
 };
 c.append(button('Start send wizard',()=>{draw();},true));
}

// Interactive pricing table (Feature 7): the sender's line items for
// the shared view. Totals are computed server-side from these lines
// plus the recipient's selections and are shown to recipients in the
// shared view and to the sender in the Tracking tab; this card never
// shows a client-computed total.
function pricingCard(parent,s){const pricing=s.pricing&&Array.isArray(s.pricing.rows)?s.pricing:{rows:[],choiceGroups:{}};
 const pc=card(parent,'Pricing table');
 pc.append(node('p','Line items recipients can interact with in the shared view: optional lines, client-set quantities with min/max, percent lines, discounts, and choice groups. Totals are calculated by the server from the recipient\'s choices.'));
 if(!canWrite()){if(!pricing.rows.length)pc.append(node('p','No pricing lines yet.'));for(const r of pricing.rows)pc.append(node('p',r.description+' · '+(r.amountType==='percent'?r.amount+'%':'$'+r.amount)+' · '+r.billing+(r.optional?' · optional':'')+(r.choiceGroup?' · choice group: '+r.choiceGroup:'')));return;}
 const rowsEl=node('div');pc.append(rowsEl);
 const forceChoices=new Map(Object.entries(pricing.choiceGroups||{}).map(([k,v])=>[k,!!(v&&v.forceChoice)]));
 const groupsEl=node('div');pc.append(groupsEl);
 function drawGroups(){groupsEl.replaceChildren();const names=[...new Set([...rowsEl.querySelectorAll('[data-group]')].map(i=>i.value.trim()).filter(Boolean))];if(!names.length)return;groupsEl.append(node('p','Choice groups: tick "Force a choice" when the recipient must pick at least one option in the group.'));for(const name of names){const l=node('label'),box=node('input');box.type='checkbox';box.checked=forceChoices.get(name)||false;box.onchange=()=>forceChoices.set(name,box.checked);l.append(box,node('span',' Force a choice in "'+name+'"'));groupsEl.append(l);}}
 function addRow(r){const row=node('div');row.setAttribute('data-pricing-row','');
  const desc=node('input');desc.placeholder='Description';desc.setAttribute('aria-label','Pricing line description');desc.maxLength=200;desc.value=r?.description||'';desc.setAttribute('data-desc','');
  const amount=node('input');amount.type='number';amount.min='0';amount.step='any';amount.placeholder='Amount';amount.setAttribute('aria-label','Pricing line amount');amount.inputMode='decimal';amount.value=r?.amount??'';amount.setAttribute('data-amount','');
  const typeSel=node('select');typeSel.setAttribute('data-type','');typeSel.setAttribute('aria-label','Pricing line amount type');for(const t of ['amount','percent'])typeSel.append(new Option(t==='amount'?'Amount':'Percent of same-billing subtotal',t));typeSel.value=r?.amountType||'amount';
  const billSel=node('select');billSel.setAttribute('data-billing','');billSel.setAttribute('aria-label','Pricing line billing period');for(const b of ['one-off','monthly','quarterly','annually'])billSel.append(new Option(b,b));billSel.value=r?.billing||'one-off';
  const qty=node('input');qty.type='number';qty.min='0';qty.step='any';qty.placeholder='Qty';qty.setAttribute('aria-label','Pricing line quantity');qty.value=r?.quantity??1;qty.setAttribute('data-qty','');
  const qtyMode=node('select');qtyMode.setAttribute('data-qty-mode','');qtyMode.setAttribute('aria-label','Pricing line quantity mode');qtyMode.append(new Option('Fixed quantity','fixed'),new Option('Client sets quantity','client'));qtyMode.value=r?.quantityMode||'fixed';
  const qmin=node('input');qmin.type='number';qmin.min='0';qmin.step='any';qmin.placeholder='Min qty';qmin.setAttribute('aria-label','Pricing line minimum quantity');qmin.value=r?.quantityMin??'';qmin.setAttribute('data-qmin','');
  const qmax=node('input');qmax.type='number';qmax.min='0';qmax.step='any';qmax.placeholder='Max qty';qmax.setAttribute('aria-label','Pricing line maximum quantity');qmax.value=r?.quantityMax??'';qmax.setAttribute('data-qmax','');
  const optL=node('label'),opt=node('input');opt.type='checkbox';opt.checked=!!r?.optional;opt.setAttribute('data-optional','');optL.append(opt,node('span',' Optional'));
  const disc=node('input');disc.type='number';disc.min='0';disc.max='100';disc.step='any';disc.placeholder='Discount %';disc.setAttribute('aria-label','Pricing line discount percent');disc.value=r?.discount??'';disc.setAttribute('data-discount','');
  const group=node('input');group.placeholder='Choice group (optional)';group.setAttribute('aria-label','Pricing choice group (optional)');group.maxLength=100;group.value=r?.choiceGroup||'';group.setAttribute('data-group','');group.onchange=drawGroups;
  const del=button('Delete',()=>{row.remove();drawGroups();},true);
  row.append(desc,amount,typeSel,billSel,qty,qtyMode,qmin,qmax,optL,disc,group,del);rowsEl.append(row);}
 for(const r of pricing.rows)addRow(r);if(!pricing.rows.length)addRow();
 pc.append(button('Add pricing line',()=>addRow(),true));
 drawGroups();
 pc.append(button('Save pricing table',async()=>{const rows=[];for(const row of rowsEl.querySelectorAll('[data-pricing-row]')){const desc=row.querySelector('[data-desc]').value.trim(),amountText=row.querySelector('[data-amount]').value.trim();if(!desc&&!amountText)continue;if(!desc)throw Error('Each pricing line needs a description.');const amount=amountText===''?0:Number(amountText);if(!Number.isFinite(amount)||amount<0)throw Error('Pricing amount for "'+desc+'" must be a number from 0 up.');const qtyText=row.querySelector('[data-qty]').value.trim(),qty=qtyText===''?1:Number(qtyText);if(!Number.isFinite(qty)||qty<0)throw Error('Quantity for "'+desc+'" must be a number from 0 up.');const qminText=row.querySelector('[data-qmin]').value.trim(),qmaxText=row.querySelector('[data-qmax]').value.trim();rows.push({id:(pricing.rows.find(x=>x.description===desc)||{}).id||crypto.randomUUID(),description:desc,amount,amountType:row.querySelector('[data-type]').value,billing:row.querySelector('[data-billing]').value,quantity:qty,quantityMode:row.querySelector('[data-qty-mode]').value,quantityMin:qminText===''?null:Number(qminText),quantityMax:qmaxText===''?null:Number(qmaxText),optional:row.querySelector('[data-optional]').checked,discount:Number(row.querySelector('[data-discount]').value.trim()||0),choiceGroup:row.querySelector('[data-group]').value.trim()||null});}const choiceGroups={};for(const name of [...new Set(rows.map(r=>r.choiceGroup).filter(Boolean))])choiceGroups[name]={forceChoice:forceChoices.get(name)||false};await mutate('pricing',{rows,choiceGroups});render();message('Pricing table saved.');},true));
}

// Share links + tracking hub (Feature 1): one share row per recipient.
// The hub states plainly what it counts: an open per recipient (first
// and last viewed, never an inflated count), total time on the proposal
// in seconds, and pricing selections when a pricing table exists. No
// tracking pixel is added to emailed DOCX/PDF exports; nothing about a
// recipient is recorded beyond opens, dwell, and selections.
async function tracking(parent,s){parent.append(node('p','Share a read-only hosted view of this proposal with a signed link. Recipients need no sign-in. Links expire on the date you set, or never if you leave expiry blank; revoke a link any time to stop it working immediately.'));
 // Approval as a workflow step (Feature 9): the tracking hub shows the
 // approval status and, once approved, the Approved-by line. It never
 // decides or records anything; decisions happen on the Overview.
 const approvalSummary=view.proposalApprovalSummary;
 if(approvalSummary&&approvalSummary.status!=='none')parent.append(node('p',approvalSummary.status==='approved'&&approvalSummary.approvedBy.length?'Approval: Approved by '+approvalSummary.approvedBy.map(a=>a.label+' on '+new Date(a.at).toLocaleDateString()).join(', ')+'.':'Approval: '+approvalStatusLabel(approvalSummary.status)+'.'));
 const counts=card(parent,'What tracking counts');counts.append(node('p','One open per recipient: the hub shows whether each recipient opened the link and when they first and last opened it. Repeat opens update "last viewed"; they never inflate a count. Time on the proposal is the total seconds the shared view was on screen, summed across opens. Pricing selections, when a pricing table exists, show the recipient\'s latest choices. Nothing else about a recipient is recorded, and emailed DOCX/PDF exports carry no tracking pixel.'));
 // A refused creation (e.g. the server 409 for a sample-derived
 // draft) must surface here, in the form: run() also puts it in the
 // page-top #message, which is off-screen at this form, so the
 // refusal read as silence (Dec 10, 2026 live check).
 if(canWrite()){const f=form(parent,'Share as link',async()=>{shareError.hidden=true;shareError.textContent='';const expires=expiry.value?new Date(expiry.value+'T23:59:59').toISOString():null;let r;try{r=await call('proposal-share',{action:'create',projectId:view.project.id,recipientName:name.value.trim(),recipientEmail:email.value.trim(),expiresAt:expires});}catch(e){shareError.textContent=e.message;shareError.hidden=false;throw e;}const link=location.origin+'/share.html?t='+encodeURIComponent(r.token);const c=card(parent,'Link created for '+r.share.recipientName);const input=document.createElement('textarea');input.readOnly=true;input.value=link;input.rows=3;input.className='share-url';input.setAttribute('aria-label','Share link URL');c.append(input,button('Copy link',async()=>{await navigator.clipboard.writeText(link);message('Share link copied.');},true));autoSizeTextarea(input);message('Share link created for '+r.share.recipientName+'.');await drawHub();});const name=field(f,'Recipient name'),email=field(f,'Recipient email','email'),expiry=field(f,'Expiry date (optional; blank means 30 days)','date');name.required=true;email.required=true;const d=new Date(Date.now()+30*86400000);expiry.value=d.toISOString().slice(0,10);f.append(node('p','Suggested expiry is 30 days from today. Clear the date to use the 30-day default.'));const shareError=node('p');shareError.setAttribute('role','alert');shareError.hidden=true;f.append(shareError);submit(f,'Create share link');}
 const hub=node('div');parent.append(hub);
 async function drawHub(){hub.replaceChildren();let data;try{data=await call('proposal-share',{action:'list',projectId:view.project.id});}catch(e){hub.append(node('p',e.message,true));return;}const h=data.hub;let followupsByShare={};try{const f=await call('proposal-share',{action:'followups',projectId:view.project.id});for(const row of f.followups||[])followupsByShare[row.share_id]=row;}catch{/* Follow-ups are not set up yet; the hub still renders. */}const list=card(hub,'Shared links ('+h.shares.length+')');if(!h.shares.length)list.append(node('p','No links yet. Create one above.'));for(const sh of h.shares){const status=sh.revokedAt?'Revoked':sh.expiresAt&&Date.parse(sh.expiresAt)<=Date.now()?'Expired':sh.viewed?'Viewed':'Not viewed yet';
 // PR2 M19 (Dec 9, 2026): two links to the same person used to be
 // indistinguishable. The card title now carries status and creation
 // date, so a Viewed link and a Revoked link never look identical.
 const c=card(list,sh.recipientName+' · '+sh.recipientEmail+' · '+status+' · created '+new Date(sh.createdAt).toLocaleString());c.append(node('p','Status: '+status+(sh.expiresAt?' · expires '+new Date(sh.expiresAt).toLocaleString():' · expires in 30 days')));c.append(node('p','First opened: '+(sh.firstViewedAt?new Date(sh.firstViewedAt).toLocaleString():'—')+' · Last opened: '+(sh.lastViewedAt?new Date(sh.lastViewedAt).toLocaleString():'—')));c.append(node('p','Total time on proposal: '+sh.totalDwellSeconds+' seconds'));if(sh.signed)c.append(node('p','Signed: '+(sh.signedBy||'recipient')+(sh.signedAt?' · '+new Date(sh.signedAt).toLocaleString():'')));const dwellEntries=Object.entries(sh.dwellBySection||{});if(dwellEntries.length){const parts=dwellEntries.map(([secId,secs])=>{const sec=s.sections.find(x=>x.id===secId);return (sec?sec.title:'a section that is no longer in this proposal')+' · '+secs+'s';});c.append(node('p','Time per section (aggregate across opens; a section counts while at least half of it is on screen): '+parts.join('; ')));}if(sh.latestSelectionTotals){const t=sh.latestSelectionTotals;const lines=t.lines.filter(l=>l.included).map(l=>l.description+' · qty '+l.quantity+' · $'+l.lineTotal.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}));c.append(node('p','Latest pricing selections: '+(lines.length?lines.join('; '):'nothing selected')));const totals=Object.entries(t.totals).filter(([,v])=>v>0).map(([k,v])=>'Total ('+k+'): $'+v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}));if(totals.length)c.append(node('p',totals.join(' · ')));}else if(sh.latestSelection)c.append(node('p','Latest pricing selections: '+JSON.stringify(sh.latestSelection)));
 // PR2 M9 (Dec 9, 2026): the share URL used to exist only behind
 // "Copy link". It is shown in a readonly field with an Open link.
 if(sh.token){const link=location.origin+'/share.html?t='+encodeURIComponent(sh.token);const linkInput=document.createElement('textarea');linkInput.readOnly=true;linkInput.value=link;linkInput.rows=3;linkInput.className='share-url';linkInput.setAttribute('aria-label','Share link URL');const openA=node('a','Open link');openA.href=link;openA.target='_blank';openA.rel='noopener';c.append(linkInput,openA,button('Copy link',async()=>{await navigator.clipboard.writeText(link);message('Share link copied.');},true));autoSizeTextarea(linkInput);}if(canWrite()&&!sh.revokedAt)c.append(button('Revoke link',async()=>{if(!await askConfirm('Revoke the link for '+sh.recipientName+'? It stops working immediately.'))return;await call('proposal-share',{action:'revoke',projectId:view.project.id,shareId:sh.id});message('Share link revoked.');await drawHub();},true));
   const fu=followupsByShare[sh.id];
   if(fu&&!sh.revokedAt){const fc=card(c,'Follow-ups');
    // PR2 M5 (Dec 9, 2026): the scheduler already skips viewed shares,
    // but the hub still rendered a "next run" from the stale schedule
    // row. A viewed recipient now reads "stopped", never a next run.
    if(sh.viewed){fc.append(node('p','Follow-ups stopped — the recipient opened the proposal'+(sh.firstViewedAt?' on '+new Date(sh.firstViewedAt).toLocaleString():'')+'.'));}
    else{fc.append(node('p','Sent '+fu.sent_count+' of 3'+(fu.last_sent_at?' · last sent '+new Date(fu.last_sent_at).toLocaleString():'')+(fu.enabled&&fu.frequency!=='never'?' · next run '+new Date(fu.next_run_at).toLocaleString():' · paused')+'. Stops when the recipient opens or signs.'));}if(canWrite()&&!sh.viewed){const freq=node('select');for(const [v,l] of [['daily','Every day'],['weekly','Once a week'],['never','Never']])freq.append(new Option(l,v));freq.value=fu.frequency;const subj=field(fc,'Subject');subj.value=fu.subject;const body=field(fc,'Message','textarea');body.value=fu.body;const en=node('label');const box=node('input');box.type='checkbox';box.checked=fu.enabled;en.append(box,node('span',' Follow-ups on'));fc.append(node('span','Frequency: '),freq,en);fc.append(button('Save follow-up settings',async()=>{await call('proposal-share',{action:'followup',projectId:view.project.id,shareId:sh.id,frequency:freq.value,subject:subj.value,body:body.value,enabled:box.checked});message('Follow-up settings saved.');await drawHub();},true));}else if(!sh.viewed)fc.append(node('p','Frequency: '+fu.frequency+' · '+(fu.enabled?'on':'off')));}
   else if(fu&&sh.revokedAt){c.append(node('p','Follow-ups stopped: this link was revoked.'));}
  }
  const feed=card(hub,'Latest activity');if(!h.feed.length)feed.append(node('p','No activity yet.'));for(const e of h.feed){let text=e.text;
   // PR2 M19 (Dec 9, 2026): dwell entries name the section. The feed
   // text is built server-side and only says "on a section"; the
   // sectionId rides on the event, so the name is resolved here.
   if(e.kind==='dwell'&&e.sectionId){const sec=s.sections.find(x=>x.id===e.sectionId);text=e.text.replace('on a section','on '+(sec?'"'+sec.title+'"':'a section that is no longer in this proposal'));}feed.append(node('p',new Date(e.at).toLocaleString()+' · '+text));}}
 // The send wizard publishes link creations through this hook (see the
 // module-level refreshTrackingHub): a fresh drawHub after a wizard send
 // is what puts the new link in the list without a reload.
 refreshTrackingHub=drawHub;
 await drawHub();}

async function download(id){const r=await api({action:'download',projectId:view.project.id,fileId:id});const a=node('a');a.href=r.url;a.download=r.name;a.rel='noopener';document.body.append(a);a.click();a.remove();}
function exportsPanel(parent,s){parent.append(node('p','DOCX, PDF and compliance XLSX/CSV use the same saved revision. The ZIP also includes a readiness report (readiness-report.md) with unresolved items first and unresolved mandatory items in the first section. The manifest lists included files, hashes and unresolved items. Internal comments are excluded. Generated packages expire after seven days.'));
 if(s.sentenceShred&&Array.isArray(s.sentenceShred.rows)&&s.sentenceShred.rows.length)parent.append(node('p','The package also includes sentence-shred.xlsx ('+s.sentenceShred.rows.length+' sentences, shredded '+new Date(s.sentenceShred.at).toLocaleString()+').'));
 const pointer=node('p','Standalone compliance CSV and Excel downloads are on the ');const complianceLink=node('a',(s.grant?'NOFO':'RFP')+' compliance page');complianceLink.href='/compliance.html';pointer.append(complianceLink,node('span','. The exports below are the draft package ZIP.'));parent.append(pointer);
 if(canWrite()){parent.append(button('Render and download a draft package',async()=>{message('Rendering draft package… This usually takes up to 30 seconds; the package appears below when it is ready.');const r=await mutate('export',{draft:true,requestKey:crypto.randomUUID()});await waitJob(r.job.id);}));const f=form(parent,'Authorized final sign-off',async()=>{await mutate('finalApprove',{reason:reason.value});render();});const reason=field(f,'Final review explanation','textarea');reason.required=true;const signoffBtn=submit(f,'Sign off this saved content');
 // Sample hard block (seed-the-library, Slice 3): fictional demo
 // content can never be signed off as a real proposal. The server
 // enforces the same block in finalApprove; this only disables the
 // button early with the reason.
 const projectState=view.project&&view.project.state;
 const sampleBlockersHere=projectState?sampleBlockers(projectState):[];
 if(sampleBlockersHere.length){signoffBtn.disabled=true;f.append(node('p',sampleBlockerMessage(projectState)));}
 if(!view.readiness.ready){signoffBtn.disabled=true;f.append(node('p','Sign-off is unavailable until the submission checklist is resolved: '+(blockerBreakdownLine(view.readiness.blockerCounts)||view.readiness.blockers.length+' items outstanding')+' See Review for the blocking items.'));}f.hidden=!canReview();if(canReview()){const finalBtn=button('Generate final submission package',async()=>{message('Rendering final package… This usually takes up to 30 seconds; the package appears below when it is ready.');const r=await mutate('export',{draft:false,requestKey:crypto.randomUUID()});await waitJob(r.job.id);});if(sampleBlockersHere.length){finalBtn.disabled=true;parent.append(node('p',sampleBlockerMessage(projectState)));}parent.append(finalBtn);}else parent.append(node('p','Final submission needs a reviewer sign-off. Ask a manager or reviewer to sign off first.'));
 const attach=form(parent,'Include an authorized supporting attachment',async()=>{await mutate('attachment',{documentId:doc.value,requirementIds:[...req.selectedOptions].map(x=>x.value)});render();});const doc=field(attach,'Ready knowledge-base document ID (copy it from your Knowledge Library)');
 // Dec 9, 2026 mobile workspace audit #10: this listbox holds one
 // option per requirement (32 in the audited project), which is slow to
 // scroll through on a phone. A filter narrows it by text; hiding (not
 // rebuilding) options keeps already-selected requirements selected
 // while filtered out. The Draft tab's section picker already had this
 // pattern ("Filter sections by title"), so nothing changes there.
 const reqFilter=field(attach,'Filter requirements','search','');
 const req=select(attach,'Satisfies requirements',s.requirements.map(r=>[r.id,(r.stableId||r.id)+' · '+truncate(r.text,120)]),'');req.multiple=true;
 reqFilter.oninput=()=>{const q=reqFilter.value.trim().toLowerCase();for(const o of req.options)o.hidden=!!q&&!o.text.toLowerCase().includes(q);};
 submit(attach,'Copy private attachment into project');}
 checklist(parent);
 for(const a of s.attachments){const c=card(parent,a.name);c.append(node('p',a.requirementIds.map(id=>{const r=s.requirements.find(x=>x.id===id);return r?.stableId||shortId(id);}).join(', ')),button('Download attachment',()=>download(a.fileId),true));if(canWrite())c.append(button('Remove from package',async()=>{await mutate('removeAttachment',{fileId:a.fileId});render();},true));}
 const jobCard=j=>{const sec=j.result?.sectionId?s.sections.find(x=>x.id===j.result.sectionId):null;const c=card(parent,(sec?sec.title+' · ':'')+j.kind+' · revision '+j.revision+' · '+j.status+' · '+new Date(j.created_at).toLocaleString());c.append(node('p','Attempts '+j.attempts+' / 3'));
 // PR2 M8 (Dec 9, 2026): two near-identical packages used to be
 // indistinguishable. An export package now names its trigger (draft or
 // final), who requested it, its file size, and its contents.
 if(j.kind==='export'){const file=j.result?.fileId?view.files.find(f=>f.id===j.result.fileId):null;c.append(node('p',(j.result?.draft?'Draft package':'Final submission package')+' · requested by '+(j.requested_by?memberLabel(view.members,j.requested_by):'unknown')+(file&&file.size_bytes?' · '+formatFileSize(file.size_bytes):'')+(file&&file.name?' · '+file.name:'')));c.append(node('p','Contents: proposal DOCX, proposal PDF, compliance matrix (XLSX and CSV), readiness report, manifest with file hashes'+(s.sentenceShred&&Array.isArray(s.sentenceShred.rows)&&s.sentenceShred.rows.length?'; sentence-shred.xlsx ('+s.sentenceShred.rows.length+' sentences)':'')));}const failure=jobErrorText(j);if(failure)c.append(node('p',failure));if(j.status==='Completed'&&j.kind==='draft'&&typeof j.result?.text==='string'&&isNeedsInputOnly(j.result.text))c.append(node('p','Completed with no draft text. '+draftNoTextMessage(j.result.gapReason)));if(j.status==='Completed'&&j.result?.fileId){const file=view.files.find(f=>f.id===j.result.fileId);const expired=!file||(file.expires_at&&Date.parse(file.expires_at)<=Date.now());if(expired)c.append(node('p','This package has expired or is no longer available. Generate a new package from the current saved proposal.'));else{c.append(node('p','Available until '+(file.expires_at?new Date(file.expires_at).toLocaleString():'the current access expires')),button('Download package'+(j.result.draft?' (DRAFT)':''),()=>download(j.result.fileId)));}}if(j.status==='Completed'&&j.kind==='draft')c.append(button('Review saved section preview',async()=>{const r=await api({action:'job',projectId:view.project.id,jobId:j.id});showDraftPreview(r.job);},true));if(['Pending','Processing','Failed'].includes(j.status)&&canWrite()){if(j.status==='Failed'&&j.attempts>=3)c.append(node('p','No attempts remaining (3 of 3). Generate a new job instead.'));else if(isOwnJob(j))c.append(button('Retry / resume job',async()=>{await mutate('retryJob',{jobId:j.id});await waitJob(j.id);},true));}};
 // Export packages and section drafts were mixed in server order, newest
 // last. Group them under headings, newest first.
 const {exports:exportJobs,drafts:draftJobs}=partitionJobs(view.jobs);
 if(exportJobs.length){parent.append(node('h3','Export packages'));for(const j of exportJobs)jobCard(j);}
 if(draftJobs.length){parent.append(node('h3','Section drafts'));for(const j of dedupeDraftJobs(draftJobs))jobCard(j);}
}
$('reload').onclick=async()=>{if(dirty&&!await askConfirm('Your unsaved text will be discarded. Copy it first if needed. Reload anyway?'))return;clearTimeout(saveTimer);dirty=false;run(()=>open(view.project.id));};
$('back').onclick=async()=>{if(dirty&&!await askConfirm('Your unsaved text will be discarded. Copy it first if needed. Go back to projects anyway?'))return;clearTimeout(saveTimer);dirty=false;showProjects();};
$('close-preview').onclick=()=>$('preview').close();$('accept').onclick=()=>run(async()=>{await mutate('acceptDraft',{sectionId:previewJob.result.sectionId,jobId:previewJob.id,confirmReplace:true});$('preview').close();render();message('Suggested section accepted and saved. Review is still required.');});
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});

// Entitlement banner (Dec 27, 2026): server gates workspace writes on
// plan state; this only explains it. Past due keeps read/export.
async function entitlementBanner(){try{const s=await session(),r=await fetch('/.netlify/functions/account-usage',{headers:{Authorization:'Bearer '+s.access_token}});if(!r.ok)return;const u=await r.json();if(u.available)return;const bar=node('div');bar.className='error';bar.setAttribute('role','alert');const pastDue=u.state==='past_due';bar.append(node('p',pastDue?'Your payment is past due. You can read and export existing work. Update your card in the billing portal to resume drafting and sending.':'Choose a plan to use the workspace. Drafting, knowledge base, share and send need an active or trialing plan.'));const a=node('a',pastDue?'Open billing':'See plans and start trial');a.href=pastDue&&typeof u.billingUrl==='string'&&/^https:\/\/billing\.stripe\.com\//.test(u.billingUrl)?u.billingUrl:'/pricing.html';bar.append(a);$('app').prepend(bar);}catch{/* Banner is explanatory only; server gating still applies. */}}
async function init(){const response=await fetch('/.netlify/functions/proposal-config',{signal:AbortSignal.timeout(15000)});let config;try{config=await response.json();}catch{throw Error('The service did not return usable data. Reload the page to retry.');}if(!response.ok||!config.enabled)throw Error(config.error||'Proposal workspace is not enabled for this deployment.');featureFlags=config.features||{};const {createClient}=await withTimeout(import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/+esm'),20000,'The sign-in service could not load. Check your connection and reload.');client=createClient(config.url,config.key);const sessionResult=await withTimeout(client.auth.getSession(),15000,'Sign-in check timed out. Reload to retry.');user=sessionResult.data.session?.user;if(!user){const id=location.hash.slice(1);$('login').querySelector('a').href='/auth.html?next=workspace'+(/^[a-f0-9-]{36}$/i.test(id)?'&project='+encodeURIComponent(id):'');$('login').hidden=false;message('Sign in to access your private projects.');return;}client.auth.onAuthStateChange(async(event,s)=>{const current=user;if(!current)return;const outcome=await resolveAuthChange(event,s,current,()=>client.auth.getSession());if(outcome.kind==='ignore'||user!==current)return;void identifyUsage(null);accountEpoch++;sessionEndReason=outcome.kind;user=null;view=null;dirty=false;clearTimeout(saveTimer);$('app').hidden=true;$('login').hidden=false;$('panel').replaceChildren();message(outcome.kind==='account-changed'?('You are now signed in as '+(outcome.user&&outcome.user.email?outcome.user.email:'a different account')+'. Sign in again to continue with that account.'):'Your session ended. Sign in again to continue.');});await session();$('app').hidden=false;void entitlementBanner();const orgs=await knowledge({action:'organizations'});myOrgs=orgs.organizations||[];renderOrgControls();$('project-settings').onclick=()=>{settingsOpen=true;render();};$('org-filter').onchange=()=>{orgFilter=$('org-filter').value;run(async()=>{await showProjects();await loadClientUsage();await loadProposalGaps();await loadProposalUsage();});};$('grants-stage-filter').onchange=()=>{boardStage=$('grants-stage-filter').value;renderGrantsBoard();};$('home-proposals').onclick=()=>setDashboardHome('proposals');$('home-grants').onclick=()=>setDashboardHome('grants');setDashboardHome(dashboardHome());
// CSV export (Feature 3): exactly the currently filtered board rows, as
// a plain client-side download, never an emailed file.
$('grants-csv').onclick=()=>{const csv=buildGrantsCsv(boardFiltered);const blob=new Blob([csv],{type:'text/csv'});const a=node('a');a.href=URL.createObjectURL(blob);a.download='my-grants.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);message(boardFiltered.length+' grant'+(boardFiltered.length===1?'':'s')+' exported to CSV.');};const creatable=myOrgs.filter(o=>['owner','editor'].includes(o.role));if(!myOrgs.length)message('No organization yet — create one in the "Start a proposal" form above.');$('create').onsubmit=e=>{e.preventDefault();run(async()=>{message('Creating your project…');const f=new FormData(e.target);let orgId=$('organization').value;if(!orgId){const name=($('new-organization').value||'').trim();if(!name)throw Error('Enter an organization name first.');const created=await knowledge({action:'bootstrap',name,website:($('new-organization-website').value||'').trim()||undefined,capabilityStatement:($('new-organization-capability').value||'').trim()||undefined});orgId=created.id;const fresh=await knowledge({action:'organizations'});myOrgs=fresh.organizations||[];renderOrgControls(orgId);message('Organization "'+(created.name||name)+'" created.');}if(f.get('grant')!=='on')tab='RFP';const r=await api({action:'create',orgId,title:f.get('title'),company:f.get('company'),grant:f.get('grant')==='on'});await projects();await open(r.id);const params=new URLSearchParams(location.search),notice=params.get('notice'),deadline=params.get('deadline'),agency=params.get('agency'),ceiling=params.get('ceiling'),notes=[];if(view.project.state.grant){const st=view.project.state,settingsFields={title:st.title,company:st.company.name,accent:st.company.accent};let linked=false;if(/^\d{1,12}$/.test(notice||'')){settingsFields.grantNotice=notice;if(agency&&agency!=='Agency not supplied')settingsFields.grantAgency=agency.slice(0,200);linked=true;notes.push('Funding opportunity '+notice+' linked to this grant project.');}
// The award ceiling travels on the workspace link only when the user
// opened the award amounts on the feed first. A value that is not a
// plain number from 0 up is ignored, never guessed.
if(ceiling!==null&&/^\d+(\.\d+)?$/.test(ceiling.trim())){const value=Number(ceiling.trim());if(Number.isFinite(value)&&value>=0){settingsFields.grantAwardCeiling=value;linked=true;notes.push('Award ceiling saved to this grant project.');}}
// When the ceiling did not travel on the link, fetch the grant detail
// once during creation so the board Amount shows the feed-stated
// ceiling without the extra "Award amounts" click. Best effort: a
// failed detail fetch leaves the ceiling blank, never guessed, and
// never blocks project creation; the manual ceiling field on the
// Pipeline card still works.
if(/^\d{1,12}$/.test(notice||'')&&settingsFields.grantAwardCeiling===undefined){try{const det=await call('grants-opportunities',{action:'detail',notice});const value=det&&det.item&&det.item.awardCeiling;if(typeof value==='number'&&Number.isFinite(value)&&value>=0){settingsFields.grantAwardCeiling=value;linked=true;notes.push('Award ceiling saved to this grant project.');}}catch{/* Ceiling stays blank; see above. */}}
if(linked)await mutate('settings',settingsFields);}if(/^\d{4}-\d{2}-\d{2}$/.test(deadline||'')&&!Number.isNaN(Date.parse(deadline+'T00:00:00Z'))&&new Date(deadline+'T00:00:00Z').toISOString().slice(0,10)===deadline&&view.project.state.grant){await mutate('pipeline',{status:'Considering',deadline,tasks:[]});notes.push('Close date '+deadline+' saved to this grant project.');}if(params.get('assistant')==='1'){let run=null;try{run=JSON.parse(sessionStorage.getItem('tendercrest.grantAssistantRun')||'null');}catch{run=null;}if(run&&typeof run.description==='string'&&run.description.trim()&&Array.isArray(run.matches)){await mutate('assistantRun',{description:run.description.trim(),answers:run.answers||{},matches:run.matches,projectName:(run.projectName||'').trim()||view.project.state.title});sessionStorage.removeItem('tendercrest.grantAssistantRun');notes.push('Assistant run saved on this project. Re-run it from the Grants.gov feed with edited answers.');}}
// Feed "Break into requirements" landing (Dec 10, 2026): a grant project
// created from the feed with the NOFO flag lands on the RFP tab, where
// the NOFO upload lives, instead of an empty Proposal Studio.
if(params.get('nofo')==='1'&&view.project.state.grant){tab='RFP';notes.push('Upload the full funding opportunity (NOFO) on the RFP tab to break it into requirements.');}
// PR2 M17 (Dec 9, 2026): a new RFP project lands on the RFP tab (see
// tab='RFP' above) with the guided next step stated, instead of an empty
// Proposal Studio with no call to action.
if(!view.project.state.grant)notes.push('Next step: upload your RFP on the RFP tab, then break it into requirements.');if(notes.length){render();message(notes.join(' '));}});};
 // Grant Mode: a Grants.gov feed link (?grant=1&notice=<id>&title=...) preselects the
 // grant checkbox and fills the project title. The org and company still
 // come from the person creating the project.
 const grantParams=new URLSearchParams(location.search);
 if(grantParams.get('grant')==='1'){const box=$('create').querySelector('[name=grant]');if(box)box.checked=true;}
 const grantTitle=grantParams.get('title');if(grantTitle){const titleInput=$('create').querySelector('[name=title]');if(titleInput)titleInput.value=grantTitle.slice(0,200);}if($('project-search'))$('project-search').onsubmit=e=>{e.preventDefault();projectQuery=$('project-query').value;message('Searching projects…');run(()=>projects());};const listed=await projects();void loadClientUsage();void loadGrantsBoard();void loadSavedSearches();void loadAnswersLibrary();void loadProposalGaps();void loadProposalUsage();void loadDashboardChecklist();
// PR2 B2 (Dec 9, 2026): these three dashboard loaders were only ever
// called from showProjects(), so on first load the templates, content
// library and approval inbox sections sat on "Loading …" forever. They
// now load with the rest of the dashboard.
void loadTemplates();void loadContentLibrary();void loadApprovalInbox();
// PR2 UX #6 (Dec 9, 2026): one-click sample. The sample proposal is
// created from the fictional demo data and labelled as a sample; if it
// already exists it is opened instead of duplicated. The starter
// template is the built-in "RFP response" template (cover + executive
// summary + pricing + terms).
$('sample-proposal').onclick=()=>{run(async()=>{const creatable=myOrgs.filter(o=>['owner','editor'].includes(o.role));if(!creatable.length)throw Error('Create your organization in the "Start a proposal" form above first.');const orgId=creatable[0].org_id;const existing=await api({action:'list',orgId,query:'Sample proposal'});const found=(existing.projects||[]).find(p=>p.title.startsWith('Sample proposal'));if(found){await open(found.id);message('Sample proposal opened. It is fictional data, for trying the product.');return;}const created=await api({action:'sampleCreate',orgId});await projects();await open(created.id);message('Sample proposal opened. It is fictional data, for trying the product.');});};
$('starter-template').onclick=()=>{run(async()=>{const creatable=myOrgs.filter(o=>['owner','editor'].includes(o.role));if(!creatable.length)throw Error('Create your organization in the "Start a proposal" form above first.');const orgId=creatable[0].org_id;const list=await api({action:'templateList',orgId});const starter=(list.templates||[]).find(t=>t.name==='RFP response');if(!starter)throw Error('The starter template is not available yet. Try again after reloading.');const created=await api({action:'templateCreate',orgId,templateId:starter.id,title:'My proposal from the starter template'});await projects();await open(created.id);message('Started from the starter template (cover, executive summary, pricing, terms).');});};let duplicateTitle=false;if(grantTitle){const wanted=grantTitle.trim().toLowerCase();duplicateTitle=listed.projects.some(p=>p.title.trim().toLowerCase()===wanted);let page=1,more=listed.hasMore;while(!duplicateTitle&&more&&page<=10){const next=await api({action:'list',page,query:projectQuery,...(orgFilter?{orgId:orgFilter}:{})});duplicateTitle=next.projects.some(p=>p.title.trim().toLowerCase()===wanted);more=next.hasMore;page++;}}const prefill=new URLSearchParams(location.search).get('analysis');if(prefill&&/^[a-f0-9-]{36}$/i.test(prefill))prefillAnalysisId=prefill;const id=location.hash.slice(1);if(/^[a-f0-9-]{36}$/i.test(id))await open(id);
 // Nov 25 full-site review, logged-in #3: a Grants.gov feed link preselects
 // a grant project title. If a project with that title already exists
 // anywhere (all list pages are checked, up to 550 projects), warn instead
 // of inviting a duplicate creation.
 else if(grantTitle&&duplicateTitle)message('A project titled "'+grantTitle.slice(0,200)+'" already exists below — open it instead of creating a duplicate.',true);
 else message(creatable.length?'Choose a project or create one.':myOrgs.length?'Open a shared project below, or ask your organization owner for project access.':'Create your organization in the "Start a proposal" form above, then create your first project.');}
init().catch(e=>message(e.message,true));
