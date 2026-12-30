const S=require('./lib/proposal-service');
const upgrade=require('./lib/customer-upgrade');
const A=require('./lib/grant-alerts');
const G=require('./lib/grants-opportunities');
const F=require('./lib/free-tools');
const {randomUUID}=require('node:crypto');
const {kb,core}=S;
const writable=['manager','author','reviewer'];
// Entitlement gate (Dec 27, 2026 audit #1): workspace use requires an
// active/trialing/complimentary plan; past_due keeps read/export of
// existing work. Read actions are allowlisted; every other action
// (including unknown ones) defaults to write, so a new mutating action
// is gated until classified here. preferences/notificationRead are
// read-mode housekeeping so a past-due user can still use read mode.
// export enqueues a package of existing work, so it stays read;
// generate/retryJob can spend AI drafting, so they are write.
const READ_ACTIONS=new Set(['list','clientUsage','savedSearchList','savedSearchRun','gaps','usage','templateList','contentBlockList','approvalInbox','dashboardOnboarding','browse','get','trace','readiness','readinessReport','history','revision','download','job','preferences','notificationRead','referenceGuidance','amendments','amendmentReport','export']);
function entitlementMode(action){return READ_ACTIONS.has(action)||require('./lib/customer-upgrade').READ.has(action)?'read':'write';}
// Import-time structure suggestion (PR #76 catalogue): optional, gated on
// the reference flag, and never allowed to fail an import. A missing or
// unloadable catalogue, a failed load, or no matching template all leave
// the field null and the import proceeds exactly as before. The catalogue
// loader is injectable through adapters so tests can prove the failure
// path without touching the shipped catalogue.
function referenceRoot(){const path=require('node:path'),fs=require('node:fs');const roots=[path.resolve(process.cwd(),'reference-library'),path.resolve(__dirname,'../../reference-library')];return roots.find(p=>fs.existsSync(path.join(p,'catalogue.json')))||roots[0];}
function structureSuggestionFor(state,adapters){
 if(!S.isEnabled('reference'))return null;
 try{
  const catalogue=(adapters.structureCatalogue||(()=>require('./lib/reference-catalogue').load(referenceRoot(),'catalogue.json')))();
  return core.structureSuggestion(state,catalogue);
 }catch(e){console.error(JSON.stringify({event:'structure_suggestion_failed',error:String(e&&e.message||e)}));return null;}
}
function expected(payload,p){if(!Number.isSafeInteger(payload.revision)||payload.revision!==p.revision||payload.evidenceEpoch!==p.evidence_epoch)kb.fail(409,'This proposal changed. Reload saved changes before retrying.');}
// Org-scoped template/library reads and writes go through the service
// key (proposal_templates and proposal_content_blocks are service-role
// only, like proposal_followups), so membership is checked explicitly
// here: the caller must hold an active membership in the organization,
// whatever the caller sends.
async function requireOrgMember(config,user,orgId){
 const rows=await S.db(config,'kb_memberships?org_id=eq.'+kb.uuid(orgId)+'&user_id=eq.'+user.id+'&active=eq.true&select=user_id');
 if(!rows.length)kb.fail(403,'Organization access was removed.');
}
// Answer-lookup query for one requirement: the requirement's complete
// source sentence, when it can be restored from the project's stored RFP
// analysis (see core.restoreRequirementSentence). A stored requirement text
// can be a line-wrap fragment — "Each resume must show" — which shares no
// vocabulary with its evidence, so the fragment alone can never match the
// answer. Passages keep the stored text: the fragment already retrieves
// them, and the 12-term sentence would dilute the passage match. The
// compliance loader is injectable through adapters so tests can prove the
// fallback without a stored analysis. Best-effort: any failure (no
// analysis, failed fetch, no sentence found) falls back to the stored text
// and matching proceeds exactly as before.
async function answerQueryFor(r,p,event,adapters){
 try{
  if(!p.state.analysis||!p.state.analysis.id)return r.text;
  const prior=await (adapters.compliance||require('./compliance').handler)({...event,body:JSON.stringify({action:'get',analysisId:kb.uuid(p.state.analysis.id)})});
  if(prior.statusCode!==200)return r.text;
  const w=JSON.parse(prior.body);
  return core.restoreRequirementSentence(r,w.analysis)||r.text;
 }catch{return r.text;}
}
function createHandler(adapters={}){return async event=>{
 try{
  S.enabled();const data=kb.parse(event,100000),config=kb.configuration(),{user,token}=await kb.authenticate(event,config);const action=data.action;await (adapters.requireEntitlement||require('./lib/entitlement').requireEntitlement)(config,user,entitlementMode(action));await S.rpc(config,'admit',{p_org:null,p_user:user.id,p_action:'read'});
  if(action==='list'){
   kb.exact(data,['action','page','query','orgId']);const page=data.page??0;if(!Number.isSafeInteger(page)||page<0||page>1000||data.query!==undefined&&(typeof data.query!=='string'||data.query.length>200))kb.fail(400,'Invalid project search.');const query=new URLSearchParams({select:'id,org_id,title,revision,evidence_epoch,created_by,updated_at,state',order:'updated_at.desc,id.desc',limit:'51',offset:String(page*50)});if(data.query?.trim())query.set('title','ilike.*'+data.query.trim().replace(/[\*%]/g,'')+'*');if(data.orgId!==undefined)query.set('org_id','eq.'+kb.uuid(data.orgId));const rows=await kb.database(config,'pw_projects?'+query,{token});return kb.reply(200,{projects:rows.slice(0,50).map(({state,...p})=>{const grant=state?.grant===true;const decision=state?.decision?.value||state?.intelligenceDecision?.value||null;return {...p,grant,...(grant?{pipeline:core.pipelineSummary(state),grantNotice:state?.grantNotice||null,agency:state?.grantAgency||null,bidDecision:decision,fitScore:typeof state?.assessment?.fitScore==='number'?state.assessment.fitScore:null}:{})};}),page,hasMore:rows.length>50});
  }
  if(action==='create'){
   kb.exact(data,['action','orgId','title','company','grant','grantNotice','grantAgency','grantAwardCeiling','grantDeadline']);
   // A project created with a linked funding opportunity is a grant
   // project from the start, even when the caller did not set the grant
   // flag (the feed's assistant fallback used to drop the flag): the
   // opportunity number alone proves the grant link.
   const isGrant=data.grant===true||(typeof data.grantNotice==='string'&&/^\d{1,12}$/.test(data.grantNotice));
   const state=core.initial(data.title,data.company,isGrant,{grantNotice:data.grantNotice,grantAgency:data.grantAgency,grantAwardCeiling:data.grantAwardCeiling,pipelineDeadline:data.grantDeadline});
   // A linked opportunity without a ceiling, or with a search-stated
   // close date, gets the current values from the Grants.gov detail
   // record, best effort: a failed lookup never blocks creation, and
   // the board then shows the stored ceiling instead of "not stated".
   if(state.grant===true&&state.grantNotice){
    try{const det=await (adapters.grantDetail||G.detail)(config,event,state.grantNotice);const value=det&&det.item&&det.item.awardCeiling;if(state.grantAwardCeiling===null&&typeof value==='number'&&Number.isFinite(value)&&value>=0)state.grantAwardCeiling=value;const deadline=det&&det.item&&det.item.deadline;if(typeof deadline==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(deadline)&&state.pipeline)state.pipeline.deadline=deadline;}catch{/* Ceiling and deadline stay as passed; the project is still created linked. */}
   }
   const id=await S.rpc(config,'create',{p_org:kb.uuid(data.orgId),p_user:user.id,p_title:state.title,p_state:state});return kb.reply(200,{id});
  }
  // Sample proposal (UX first slice, change 6, Dec 9, 2026): one click
  // creates the fictional sample project (see lib/sample-proposal.js).
  // Same create RPC as a blank project, so membership and limits are
  // identical; the client opens an existing sample instead of creating
  // a second one.
  if(action==='sampleCreate'){
   kb.exact(data,['action','orgId']);const state=require('./lib/sample-proposal').sampleProjectState();const id=await S.rpc(config,'create',{p_org:kb.uuid(data.orgId),p_user:user.id,p_title:state.title,p_state:state});return kb.reply(200,{id});
  }
  if(action==='clientUsage'){kb.exact(data,['action']);return kb.reply(200,await require('./lib/client-usage').clientUsage(config,user,token));}
  // Grant deadline reminders (Feature 4): the org-level on/off toggle,
  // default on. Org-scoped, so it runs before the project load below; the
  // SQL function enforces organization owner/editor. No new commit
  // operation, so pw_commit needs no change for this toggle. Naming:
  // S.rpc prefixes the name with 'pw_' (proposal-service.js), so the
  // unprefixed 'grant_reminders' here correctly reaches
  // pw_grant_reminders — do NOT rename it to the pw_ name (that would
  // apply the prefix a second time, reaching a function that does not exist).
  if(action==='grantReminders'){kb.exact(data,['action','orgId','enabled']);if(typeof data.enabled!=='boolean')kb.fail(400,'Invalid grant reminder setting.');await S.rpc(config,'grant_reminders',{p_org:kb.uuid(data.orgId),p_user:user.id,p_enabled:data.enabled});return kb.reply(200,{saved:true,enabled:data.enabled});}
  // Proposal follow-ups (Feature 6): org-level toggle, mirroring
  // grantReminders. The SQL function enforces organization owner/editor.
  // Same naming rule as grantReminders: S.rpc adds the 'pw_' prefix, so
  // 'proposal_followups' here correctly reaches pw_proposal_followups.
  if(action==='proposalFollowups'){kb.exact(data,['action','orgId','enabled']);if(typeof data.enabled!=='boolean')kb.fail(400,'Invalid proposal follow-up setting.');await S.rpc(config,'proposal_followups',{p_org:kb.uuid(data.orgId),p_user:user.id,p_enabled:data.enabled});return kb.reply(200,{saved:true,enabled:data.enabled});}
  // Saved searches (Feature 5): org-level Grants.gov searches with a
  // daily alert email for new matches. Org-scoped, so they run before
  // the project load below, like grantReminders. No pw_commit change:
  // searches live in grant_saved_searches, not in project state, so no
  // new save operation is allowlisted. Renaming never resets the alert
  // history; running a search shows the live feed without emailing and
  // without recording the run, so a manual run never consumes the one
  // daily alert for that search.
  if(action==='savedSearchList'){kb.exact(data,['action','orgId']);const rows=await S.rpc(config,'grant_saved_search_list',{p_org:kb.uuid(data.orgId),p_user:user.id});return kb.reply(200,{searches:Array.isArray(rows)?rows:[]});}
  if(action==='savedSearchCreate'){kb.exact(data,['action','orgId','name','keyword','filters']);const saved=A.normalizeSavedSearch({name:data.name,keyword:data.keyword,filters:data.filters});const row=await S.rpc(config,'grant_saved_search_create',{p_org:kb.uuid(data.orgId),p_user:user.id,p_name:saved.name,p_keyword:saved.keyword,p_filters:saved.filters});return kb.reply(200,{search:Array.isArray(row)?row[0]:row});}
  if(action==='savedSearchRename'){kb.exact(data,['action','orgId','searchId','name']);const name=A.normalizeSearchName(data.name);const row=await S.rpc(config,'grant_saved_search_rename',{p_id:kb.uuid(data.searchId),p_org:kb.uuid(data.orgId),p_user:user.id,p_name:name});return kb.reply(200,{search:Array.isArray(row)?row[0]:row});}
  if(action==='savedSearchDelete'){kb.exact(data,['action','orgId','searchId']);await S.rpc(config,'grant_saved_search_delete',{p_id:kb.uuid(data.searchId),p_org:kb.uuid(data.orgId),p_user:user.id});return kb.reply(200,{deleted:true});}
  // Alert settings per saved search (Dec 9, 2026, E2E #14): pause and
  // daily/weekly frequency. Org-scoped like the other saved-search
  // actions; the SQL function enforces membership. Pausing never resets
  // the alert history, so resuming does not re-email old matches.
  if(action==='savedSearchSettings'){kb.exact(data,['action','orgId','searchId','paused','frequency','weekday']);const settings=A.normalizeSavedSearchSettings({paused:data.paused,frequency:data.frequency,weekday:data.weekday});const row=await S.rpc(config,'grant_saved_search_settings',{p_id:kb.uuid(data.searchId),p_org:kb.uuid(data.orgId),p_user:user.id,p_paused:settings.paused,p_frequency:settings.frequency,p_weekday:settings.weekday});return kb.reply(200,{search:Array.isArray(row)?row[0]:row});}
  if(action==='savedSearchRun'){kb.exact(data,['action','orgId','searchId']);if(!F.enabled())kb.fail(503,'The opportunity feed is not active on this deployment.');const rows=await S.rpc(config,'grant_saved_search_list',{p_org:kb.uuid(data.orgId),p_user:user.id});const saved=(Array.isArray(rows)?rows:[]).find(x=>x.id===kb.uuid(data.searchId));if(!saved)kb.fail(404,'Saved search not found.');const result=await G.search(config,event,{keyword:saved.keyword||'',page:0});return kb.reply(200,{search:saved,items:result.items,total:result.total,checkedAt:result.checkedAt});}
  // Gaps report + usage totals (Feature 10): org-scoped reads over
  // projects the caller can already see (RLS through the caller token).
  // Shares are read with the service key because proposal_shares has no
  // permissive policy; they are scoped to the same project ids. No
  // pw_commit change: nothing is saved here.
  if(action==='gaps'||action==='usage'){kb.exact(data,['action','orgId']);const orgId=kb.uuid(data.orgId);const projects=await kb.database(config,'pw_projects?org_id=eq.'+orgId+'&select=id,org_id,title,created_at,state&order=updated_at.desc&limit='+require('./lib/proposal-gaps').PROJECT_LIMIT,{token});const gapsLib=require('./lib/proposal-gaps');if(action==='gaps')return kb.reply(200,gapsLib.computeGaps(projects));const ids=[...new Set((Array.isArray(projects)?projects:[]).map(p=>p.id).filter(id=>typeof id==='string'))];let shares=[];for(let i=0;i<ids.length;i+=100)shares.push(...await S.db(config,'proposal_shares?project_id=in.('+ids.slice(i,i+100).join(',')+')&select=project_id,first_viewed_at'));let previews=[];for(let i=0;i<ids.length;i+=100)previews.push(...await S.db(config,'pw_jobs?project_id=in.('+ids.slice(i,i+100).join(',')+')&kind=eq.draft&status=eq.Completed&select=project_id,result'));return kb.reply(200,gapsLib.computeUsage(projects,shares,previews.map(j=>({projectId:j.project_id,sectionId:j.result?.sectionId||null,text:j.result?.text||''}))));}
  // Template gallery + reusable content library (Feature 8): org-scoped,
  // so they run before the project load below. Templates are built-ins
  // (org_id null) plus the organization's own saved templates; blocks are
  // per organization with a 200-entry cap matching the grant answers
  // library. No pw_commit change: templates and blocks live in their own
  // tables, not in project state — only the insert below commits state,
  // as 'section.saved'.
  if(action==='templateList'){kb.exact(data,['action','orgId']);const orgId=kb.uuid(data.orgId);await requireOrgMember(config,user,orgId);const rows=await S.db(config,'proposal_templates?select=id,org_id,name,type,structure,created_at&or=(org_id.is.null,org_id.eq.'+orgId+')&order=created_at.asc&limit=100');return kb.reply(200,{templates:(Array.isArray(rows)?rows:[]).map(r=>require('./lib/proposal-templates').toTemplate(r))});}
  if(action==='templateCreate'){
   kb.exact(data,['action','orgId','templateId','title']);const orgId=kb.uuid(data.orgId);await requireOrgMember(config,user,orgId);
   // "Start from an uploaded file" is the existing RFP upload flow, not
   // a template: the workspace gallery links to it instead of calling
   // this action. This action only starts from a gallery template.
   const rows=await S.db(config,'proposal_templates?id=eq.'+kb.uuid(data.templateId)+'&select=id,org_id,name,type,structure,created_at');
   const template=rows[0];
   if(!template||(template.org_id!==null&&template.org_id!==orgId))kb.fail(404,'Template is not available to this organization.');
   const T=require('./lib/proposal-templates');
   const title=core.text(data.title,200);
   const state=core.initial(title,template.name,false);
   state.sections=T.sectionsFromTemplate(T.structureFromTemplate(template),user.id);
   const id=await S.rpc(config,'create',{p_org:orgId,p_user:user.id,p_title:state.title,p_state:state});
   return kb.reply(200,{id});
  }
  if(action==='contentBlockList'){kb.exact(data,['action','orgId','query']);const orgId=kb.uuid(data.orgId);await requireOrgMember(config,user,orgId);const rows=await S.db(config,'proposal_content_blocks?org_id=eq.'+orgId+'&select=id,org_id,name,type,content,created_at,updated_at&order=updated_at.desc&limit=200');const L=require('./lib/proposal-library');const blocks=(Array.isArray(rows)?rows:[]).map(r=>L.toBlock(r));return kb.reply(200,{blocks:data.query?L.matchBlocks(data.query,blocks):blocks,total:blocks.length,limit:L.LIBRARY_LIMIT});}
  if(action==='contentBlockSave'){
   kb.exact(data,['action','orgId','name','type','content']);const orgId=kb.uuid(data.orgId);await requireOrgMember(config,user,orgId);
   const L=require('./lib/proposal-library');const block=L.normalizeBlock({name:data.name,type:data.type,content:data.content});
   const existing=await S.db(config,'proposal_content_blocks?org_id=eq.'+orgId+'&select=id&limit=201');
   if(existing.length>=L.LIBRARY_LIMIT)kb.fail(400,'At most 200 library entries per organization.');
   const rows=await S.db(config,'proposal_content_blocks',{method:'POST',body:{org_id:orgId,name:block.name,type:block.type,content:block.content}});
   return kb.reply(200,{block:L.toBlock(Array.isArray(rows)?rows[0]:rows)});
  }
  if(action==='contentBlockDelete'){kb.exact(data,['action','orgId','blockId']);const orgId=kb.uuid(data.orgId);await requireOrgMember(config,user,orgId);await S.db(config,'proposal_content_blocks?id=eq.'+kb.uuid(data.blockId)+'&org_id=eq.'+orgId,{method:'DELETE'});return kb.reply(200,{deleted:true});}
  // Approval inbox (Feature 9): pending approvals where the caller is
  // the named approver. Org-scoped, so it runs before the project load
  // below. The caller sees only their own pending rows.
  if(action==='approvalInbox'){
   kb.exact(data,['action','orgId']);const orgId=kb.uuid(data.orgId);await requireOrgMember(config,user,orgId);
   const rows=await S.db(config,'proposal_approvals?org_id=eq.'+orgId+'&approver_id=eq.'+user.id+'&status=eq.pending&select=id,project_id,org_id,approver_id,submitted_by,note,status,comment,submitted_revision,created_at&order=created_at.desc&limit=50');
   const list=Array.isArray(rows)?rows:[];
   const ids=[...new Set(list.map(r=>r.project_id))];
   const titles={};
   if(ids.length){const projects=await S.db(config,'pw_projects?id=in.('+ids.map(encodeURIComponent).join(',')+')&select=id,title');for(const pr of (Array.isArray(projects)?projects:[]))titles[pr.id]=pr.title;}
   const A=require('./lib/proposal-approval');
   return kb.reply(200,{approvals:list.map(r=>({...A.toApproval(r),projectTitle:titles[r.project_id]||'Proposal'}))});
  }
  // Dashboard "Your next step" checklist (Dec 9, 2026, UX first slice,
  // change 4): org-scoped read over projects the caller can already see
  // (RLS through the caller token), aggregated by
  // customer-intelligence.dashboardOnboarding. Runs before the project
  // load below; it never depends on the intelligence flag, so the
  // checklist renders for every signed-in user until their first proposal
  // is sent. No pw_commit change: nothing is saved here.
  if(action==='dashboardOnboarding'){
   kb.exact(data,['action']);
   const memberships=await kb.database(config,'kb_memberships?user_id=eq.'+user.id+'&active=eq.true&select=org_id,role',{token});
   const orgIds=[...new Set((Array.isArray(memberships)?memberships:[]).map(m=>m.org_id).filter(id=>typeof id==='string'))];
   let projects=[],documents=0;
   for(const orgId of orgIds){
    const rows=await kb.database(config,'pw_projects?org_id=eq.'+orgId+'&select=id,org_id,title,created_at,updated_at,state&order=updated_at.desc&limit='+require('./lib/proposal-gaps').PROJECT_LIMIT,{token});
    projects.push(...(Array.isArray(rows)?rows:[]));
    const docs=await kb.database(config,'kb_documents?org_id=eq.'+orgId+'&status=eq.Ready&select=id&limit=1',{token});
    if(Array.isArray(docs)&&docs.length)documents+=docs.length;
   }
   const ids=[...new Set(projects.map(p=>p.id).filter(id=>typeof id==='string'))];
   let shares=[];
   for(let i=0;i<ids.length;i+=100)shares.push(...await S.db(config,'proposal_shares?project_id=in.('+ids.slice(i,i+100).join(',')+')&select=project_id,first_viewed_at'));
   const sent=shares.length>0||projects.some(p=>p.state&&p.state.finalApproval);
   return kb.reply(200,require('./lib/customer-intelligence').dashboardOnboarding({orgCount:orgIds.length,documents,projects,sent}));

  }
  const readActions=['browse','get','trace','readiness','readinessReport','history','revision','download','job','preferences','notificationRead','referenceGuidance','amendments','amendmentReport'];const p=await S.project(config,user,data.projectId,(readActions.includes(action)||upgrade.READ.has(action))?undefined:writable);const memberRows=await S.members(config,p,user),me=memberRows.find(m=>m.user_id===user.id);if(!me)kb.fail(403,'Project access was removed.');const reviewer=['manager','reviewer'].includes(me.role)&&['owner','reviewer'].includes(me.orgRole);
  const enhanced=await upgrade.handle(data,{config,user,p,me,reviewer,expected});if(enhanced)return enhanced;
  if(action==='referenceGuidance'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','sectionId','jurisdiction','sector']);S.enabled('reference');expected(data,p);
   const result=(adapters.referenceGuidance||require('./lib/reference-guidance').guidance)(p,data);
   const current=await S.project(config,user,p.id);expected(data,current);return kb.reply(200,result);
  }
  if(action==='browse'){
   kb.exact(data,['action','projectId','kind','page']);const kinds={jobs:['pw_jobs','id,kind,revision,status,attempts,requested_by,result,error_code,created_at'],files:['pw_files','id,name,kind,mime,size_bytes,revision,expires_at,created_at'],activity:['pw_events','id,action,revision,created_at'],notifications:['pw_notifications','id,kind,read_at,email_state,created_at'],assessments:['pw_assessments','id,revision,result,created_at'],approvals:['pw_approvals','id,section_id,revision,created_at']};const shape=kinds[data.kind],page=data.page??0;if(!Object.hasOwn(kinds,data.kind)||!shape||!Number.isSafeInteger(page)||page<0||page>1000)kb.fail(400,'Invalid saved-record page.');const query=new URLSearchParams({project_id:'eq.'+p.id,select:shape[1],order:'created_at.desc,id.desc',limit:'51',offset:String(page*50)});if(data.kind==='notifications')query.set('user_id','eq.'+user.id);const rows=await S.db(config,shape[0]+'?'+query);return kb.reply(200,{items:rows.slice(0,50),page,hasMore:rows.length>50});
  }
  if(action==='get'){kb.exact(data,['action','projectId']);return kb.reply(200,await S.workspace(config,user,p));}
  if(action==='trace'){kb.exact(data,['action','projectId']);return kb.reply(200,{trace:core.traceSummary(p.state,p.evidence_epoch),unresolved:core.unresolvedItems(p.state),revision:p.revision,evidenceEpoch:p.evidence_epoch});}
  if(action==='readiness'){kb.exact(data,['action','projectId']);return kb.reply(200,{readinessView:core.readinessView(p.state),revision:p.revision,evidenceEpoch:p.evidence_epoch});}
  if(action==='readinessReport'){kb.exact(data,['action','projectId']);return kb.reply(200,{report:require('./lib/proposal-export').readinessReportText({id:p.id,revision:p.revision,state:p.state}),filename:'readiness-report-rev'+p.revision+'.md',revision:p.revision,evidenceEpoch:p.evidence_epoch});}
  if(action==='amendments'){kb.exact(data,['action','projectId']);return kb.reply(200,{amendments:core.amendmentView(p.state),revision:p.revision,evidenceEpoch:p.evidence_epoch});}
  if(action==='amendmentReport'){kb.exact(data,['action','projectId','amendmentId']);return kb.reply(200,{report:require('./lib/proposal-export').amendmentImpactReportText({id:p.id,revision:p.revision,state:p.state},data.amendmentId||undefined),filename:'amendment-impact-report-rev'+p.revision+'.md',revision:p.revision,evidenceEpoch:p.evidence_epoch});}
  if(action==='history'){kb.exact(data,['action','projectId','page']);const page=data.page??0;if(!Number.isSafeInteger(page)||page<0||page>1000)kb.fail(400,'Invalid history page.');return kb.reply(200,{revisions:await S.db(config,'pw_revisions?project_id=eq.'+p.id+'&select=revision,actor_id,operation,evidence_epoch,created_at&order=revision.desc&limit=25&offset='+page*25),page});}
  if(action==='revision'){kb.exact(data,['action','projectId','revision']);if(!Number.isSafeInteger(data.revision)||data.revision<0)kb.fail(400,'Invalid revision.');const rows=await S.db(config,'pw_revisions?project_id=eq.'+p.id+'&revision=eq.'+data.revision+'&select=*');if(!rows[0])kb.fail(404,'Saved revision unavailable.');return kb.reply(200,{revision:rows[0]});}
  if(action==='download'){kb.exact(data,['action','projectId','fileId']);S.enabled('builder');return kb.reply(200,await S.signedFile(config,user,p,data.fileId));}
  if(action==='job'){kb.exact(data,['action','projectId','jobId']);const rows=await S.db(config,'pw_jobs?id=eq.'+kb.uuid(data.jobId)+'&project_id=eq.'+p.id+'&select=id,kind,revision,evidence_epoch,status,attempts,requested_by,result,error_code');if(!rows[0])kb.fail(404,'Job not found.');return kb.reply(200,{job:rows[0]});}
  if(action==='preferences'){kb.exact(data,['action','projectId','email']);S.enabled('collaboration');if(typeof data.email!=='boolean')kb.fail(400,'Invalid preference.');await S.rpc(config,'preferences',{p_project:p.id,p_user:user.id,p_email:data.email});return kb.reply(200,{saved:true});}
  if(action==='notificationRead'){kb.exact(data,['action','projectId','notificationId']);await S.db(config,'pw_notifications?id=eq.'+kb.uuid(data.notificationId)+'&project_id=eq.'+p.id+'&user_id=eq.'+user.id,{method:'PATCH',body:{read_at:new Date().toISOString()}});return kb.reply(200,{saved:true});}
  if(action==='member'){
   kb.exact(data,['action','projectId','userId','role','remove']);S.enabled('collaboration');if(typeof data.remove!=='boolean')kb.fail(400,'Invalid membership state.');await S.rpc(config,'member',{p_project:p.id,p_user:user.id,p_target:kb.uuid(data.userId),p_role:data.role,p_remove:data.remove});return kb.reply(200,await S.workspace(config,user,await S.project(config,user,p.id)));
  }
  if(action==='delete'){
   kb.exact(data,['action','projectId','confirm']);if(me.role!=='manager'||p.created_by!==user.id||data.confirm!=='DELETE '+p.id)kb.fail(403,'Only the creator may explicitly delete this project.');const files=await S.db(config,'pw_files?project_id=eq.'+p.id+'&select=id,path');for(const f of files){if(f.path!==p.org_id+'/'+p.id+'/'+f.id)kb.fail(409,'Unexpected private path.');await S.storage(config,'object/'+S.BUCKET,'DELETE',JSON.stringify({prefixes:[f.path]}),'application/json');await S.db(config,'pw_files?id=eq.'+f.id+'&project_id=eq.'+p.id,{method:'DELETE'});}await S.rpc(config,'delete',{p_project:p.id,p_user:user.id});return kb.reply(200,{deleted:true});
  }
  expected(data,p);
  if(['saveSection','acceptDraft','generate','requestReview'].includes(action)){const section=p.state.sections.find(s=>s.id===data.sectionId);if(me.role==='author'&&section?.authorId&&section.authorId!==user.id)kb.fail(403,'This section is assigned to another author.');}
  if(action==='sentenceShred'){
   // Sentence-level compliance shred (Feature 3): a classification pass
   // over the stored RFP analysis. The rows are saved on the project
   // state, so the Requirements-tab view and the sentence-shred.xlsx in
   // the export package read the same saved shred. Re-running replaces
   // the saved shred; the compliance matrix is untouched.
   kb.exact(data,['action','projectId','revision','evidenceEpoch']);S.enabled('evidence');
   if(!p.state.analysis||!p.state.analysis.id)kb.fail(409,'Shred an RFP into this project first.');
   const prior=await (adapters.compliance||require('./compliance').handler)({...event,body:JSON.stringify({action:'get',analysisId:kb.uuid(p.state.analysis.id)})});
   if(prior.statusCode!==200)kb.fail(409,'The stored RFP analysis could not be loaded.');
   const w=JSON.parse(prior.body);
   const segments=(w.analysis.documents||[]).flatMap(d=>(d.segments||[]).map(s=>({...s,document:d.name})));
   const shred=require('./lib/sentence-shred').shredSentences(segments,w.analysis.documents,p.state.requirements);
   const state=structuredClone(p.state);
   state.sentenceShred={at:new Date().toISOString(),analysisId:w.analysis.id,by:user.id,rows:shred.rows,truncated:shred.truncated,counts:shred.counts};
   const saved=await S.commit(config,user,p,state,'sentence.shredded');
   return kb.reply(200,await S.workspace(config,user,saved));
  }
  if(action==='templateSave'){
   // Save this project's structure as an organization template: the
   // section titles and starter text only — no requirements, evidence,
   // pricing totals or approval state travel with it.
   kb.exact(data,['action','projectId','revision','evidenceEpoch','name','type']);
   const T=require('./lib/proposal-templates');
   const template=T.normalizeTemplate({name:data.name,type:data.type,sections:T.structureFromSections(p.state.sections).sections});
   const rows=await S.db(config,'proposal_templates',{method:'POST',body:{org_id:p.org_id,name:template.name,type:template.type,structure:{sections:template.sections}}});
   return kb.reply(200,{template:T.toTemplate(Array.isArray(rows)?rows[0]:rows)});
  }
  if(action==='contentBlockInsert'){
   // Insert one library block into this draft. The lookup is
   // permission-enforced the same way insertLibraryAnswer is: only a
   // block from this project's organization can be inserted, whatever
   // the caller sends. The insert commits as 'section.saved' through
   // the existing insertContentBlock core action, so the new sections
   // still go through evidence review; nothing bypasses it.
   kb.exact(data,['action','projectId','revision','evidenceEpoch','blockId']);S.enabled('builder');
   const rows=await S.db(config,'proposal_content_blocks?id=eq.'+kb.uuid(data.blockId)+'&org_id=eq.'+p.org_id+'&select=id,org_id,name,type,content');
   const found=rows[0];
   if(!found)kb.fail(404,'Library block is not available to this project.');
   const L=require('./lib/proposal-library');
   const block=L.toBlock(found);
   const state=core.apply(p.state,'insertContentBlock',{block:{sections:block.content.sections,pricing:block.content.pricing||null}},user.id,{reviewer,members:memberRows,evidenceEpoch:p.evidence_epoch});
   const saved=await S.commit(config,user,p,state,'section.saved');
   return kb.reply(200,await S.workspace(config,user,saved));
  }
  // Approval as a workflow step (Feature 9). Submit creates one row per
  // chosen approver; the project status becomes "In review" as derived
  // from those rows. Approval is a status and a record, not a lock: the
  // author can still edit while in review, and the commit hook marks a
  // pending approval outdated on the next saved edit. A re-submission
  // supersedes a still-pending earlier submission, so only one
  // submission is ever in review at a time. Neither action commits
  // project state, so neither needs a pw_commit operation — and neither
  // can trip the outdated hook on itself. This touches only the draft
  // view, the tracking hub and the dashboard inbox; the Reviews tab
  // team-review flow, finalApprove and the consultant workspace are
  // left alone (see proposal-approval.js).
  if(action==='approvalSubmit'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','approverIds','note']);
   const A=require('./lib/proposal-approval');
   const submit=A.normalizeApprovalSubmit({approverIds:data.approverIds,note:data.note},memberRows);
   await S.db(config,'proposal_approvals?project_id=eq.'+p.id+'&status=eq.pending',{method:'PATCH',body:{status:'outdated',updated_at:new Date().toISOString()}});
   for(const approverId of submit.approverIds){
    await S.db(config,'proposal_approvals',{method:'POST',body:{project_id:p.id,org_id:p.org_id,approver_id:approverId,submitted_by:user.id,note:submit.note,status:'pending',comment:'',submitted_revision:p.revision}});
   }
   return kb.reply(200,await S.workspace(config,user,p));
  }
  if(action==='approvalDecide'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','approvalId','decision','comment']);
   const A=require('./lib/proposal-approval');
   const rows=await S.db(config,'proposal_approvals?id=eq.'+kb.uuid(data.approvalId)+'&project_id=eq.'+p.id+'&select=*');
   const row=rows[0];
   if(!row)kb.fail(404,'Approval not found.');
   if(row.approver_id!==user.id)kb.fail(403,'Only the named approver can decide this approval.');
   if(row.status!=='pending')kb.fail(409,'This approval was already decided or marked outdated.');
   const decision=A.normalizeApprovalDecision({decision:data.decision,comment:data.comment});
   await S.db(config,'proposal_approvals?id=eq.'+row.id+'&project_id=eq.'+p.id,{method:'PATCH',body:{status:decision.decision,comment:decision.comment,decided_at:new Date().toISOString(),updated_at:new Date().toISOString()}});
   return kb.reply(200,await S.workspace(config,user,p));
  }
  if(action==='import'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','analysisId','confirmShare','amendment']);S.enabled('evidence');if(data.confirmShare!==true)kb.fail(400,'Confirm sharing this owned RFP snapshot and sources with project members.');if(!['owner','editor'].includes(me.orgRole))kb.fail(403,'Only an organization owner/editor may share source documents.');
   const legacy=await (adapters.compliance||require('./compliance').handler)({...event,body:JSON.stringify({action:'get',analysisId:kb.uuid(data.analysisId)})});if(legacy.statusCode!==200)kb.fail(legacy.statusCode,'The owned RFP analysis could not be imported.');const w=JSON.parse(legacy.body);S.verifyAnalysis(w);const state=core.imported(p.state,w,data.amendment===true);state.reviewedEpoch=p.evidence_epoch;
   state.structureSuggestion=structureSuggestionFor(state,adapters);
   // A free-shredder analysis saved to the workspace (engine_version
   // free-shred-v1) has no Knowledge Library source files: its documents
   // are pasted or uploaded text, not kb_documents. The requirements
   // still import with their quoted sources; the analysis documents
   // remain the source of truth, so no file copy runs for it.
   const originalFiles=[];if(w.analysis.engine_version!=='free-shred-v1'){for(const doc of w.analysis.documents){const src=await kb.verifyDocument(config,token,user,doc.id,true);const file=await S.putFile(config,p,{name:doc.name,mime:src.mime_type||src.mime||kb.MIME[src.extension],bytes:src.bytes,kind:'source',sourceDocumentId:doc.id});originalFiles.push({id:file.id,documentId:doc.id});}}
   state.inputFiles=originalFiles;const saved=await S.commit(config,user,p,state,data.amendment?'amendment':'import');return kb.reply(200,await S.workspace(config,user,saved));
  }
  if(action==='amendmentPropose'){
   // Capability 3: add a new solicitation version as a PROPOSED amendment.
   // Unlike import with amendment:true (which replaces the live snapshot),
   // this never touches the live requirements, responses, deadlines or
   // evidence links: it only records proposed changes for human review.
   // Documents come through the same supported upload/extraction pipeline
   // as import (owned analysis + verified source files stored as pw_files
   // kind source). The caller states whether the upload is a complete
   // replacement or a supplemental amendment; that choice decides whether an
   // absent requirement is "potentially removed" or merely "not mentioned".
   kb.exact(data,['action','projectId','revision','evidenceEpoch','analysisId','kind','confirmShare','versionNumber']);S.enabled('evidence');if(data.confirmShare!==true)kb.fail(400,'Confirm sharing this owned RFP snapshot and sources with project members.');if(!['owner','editor'].includes(me.orgRole))kb.fail(403,'Only an organization owner/editor may share source documents.');
   if(!core.AMENDMENT_KINDS.includes(data.kind))kb.fail(400,'Choose replacement or supplemental.');
   const legacy=await (adapters.compliance||require('./compliance').handler)({...event,body:JSON.stringify({action:'get',analysisId:kb.uuid(data.analysisId)})});if(legacy.statusCode!==200)kb.fail(legacy.statusCode,'The owned RFP analysis could not be imported.');const w=JSON.parse(legacy.body);S.verifyAnalysis(w);
   const newRequirements=core.normalizeAnalysisRequirements(w);
   const documentsCompared=w.analysis.documents.map(d=>({id:d.id,name:d.name}));
   // Deadline comparison: the pairwise requirement comparison cannot see
   // a deadline-only amendment, so pass the amendment's extracted
   // submission-deadline fact (with its source) through; the core
   // compares it with the project's stored deadline fact.
   const deadlineFact=(w.analysis.facts||[]).find(f=>f&&f.type==='Submission Deadline');
   let deadlineSources=[];
   if(deadlineFact){
    const segment=(w.analysis.documents||[]).flatMap(d=>(d.segments||[]).map(s=>({...s,document:d.name}))).find(s=>s.id===deadlineFact.segment_id);
    if(segment)deadlineSources=[{document:segment.document||'Source unavailable',section:segment.section||null,page:segment.page??null,quote:deadlineFact.quote||segment.text||''}];
   }
   // Documents the analysis reports but could not extract are named here;
   // a document missing from the analysis entirely cannot be named, and the
   // report says so instead of pretending the comparison was complete.
   const documentsUnprocessed=w.analysis.status==='Partial'?w.analysis.documents.filter(d=>!(d.segments&&d.segments.length)).map(d=>({id:d.id,name:d.name,reason:'No extracted segments in this analysis.'})):[];
   // Timetable fallback for the deadline: short amendment notices often
   // extract no Submission Deadline fact, so pass the analysis segment
   // text through on both sides and let the core read the response-due
   // row when the fact comparison cannot run. The project's stored
   // analysis is fetched the same way; a failed fetch only disables the
   // fallback, and proposing never fails on it.
   const amendmentTextSegments=(w.analysis.documents||[]).flatMap(d=>(d.segments||[]).map(s=>({...s,document:d.name})));
   let oldAnalysisTextSegments=null;
   try{
    if(p.state.analysis&&p.state.analysis.id){
     const prior=await (adapters.compliance||require('./compliance').handler)({...event,body:JSON.stringify({action:'get',analysisId:kb.uuid(p.state.analysis.id)})});
     if(prior.statusCode===200){const pw=JSON.parse(prior.body);oldAnalysisTextSegments=(pw.analysis.documents||[]).flatMap(d=>(d.segments||[]).map(s=>({...s,document:d.name})));}
    }
   }catch{/* Text fallback unavailable; the fact comparison still runs. */}
   const fileIds=[];for(const doc of w.analysis.documents){const src=await kb.verifyDocument(config,token,user,doc.id,true);const file=await S.putFile(config,p,{name:doc.name,mime:src.mime_type||src.mime||kb.MIME[src.extension],bytes:src.bytes,kind:'source',sourceDocumentId:doc.id});fileIds.push(file.id);}
   const state=core.proposeAmendment(p.state,{kind:data.kind,versionNumber:data.versionNumber??null,analysisId:w.analysis.id,sourceDocumentId:w.analysis.documents[0]?.id||null,fileIds,documentsCompared,documentsUnprocessed,newRequirements,amendmentFacts:w.analysis.facts||[],deadlineSources,amendmentTextSegments,oldAnalysisTextSegments},user.id);
   const amendment=state.amendments[state.amendments.length-1];
   const saved=await S.commit(config,user,p,state,'amendment.proposed',{amendmentId:amendment.id,versionNumber:amendment.versionNumber,kind:data.kind});
   return kb.reply(200,await S.workspace(config,user,saved));
  }
  if(action==='attachment'||action==='removeAttachment'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','documentId','requirementIds','fileId']);S.enabled('builder');const state=structuredClone(p.state);
   if(action==='removeAttachment'){state.attachments=state.attachments.filter(a=>a.fileId!==data.fileId);}
   else{if(!['owner','editor'].includes(me.orgRole))kb.fail(403,'An organization owner/editor must share attachments.');if(state.attachments.length>=10)kb.fail(400,'At most ten supporting attachments.');if(!Array.isArray(data.requirementIds)||data.requirementIds.some(id=>!state.requirements.some(r=>r.id===id)))kb.fail(400,'Choose current requirement IDs.');const docs=await S.db(config,'kb_documents?id=eq.'+kb.uuid(data.documentId)+'&org_id=eq.'+p.org_id+'&status=eq.Ready&select=*');const doc=docs[0];if(!doc)kb.fail(404,'Ready organization document unavailable.');
   // Sample hard block (seed-the-library, Slice 3): a fictional demo
   // source attached to the package would ship as if it were real
   // company evidence. Sample sources cannot be attached at all.
   if(doc.is_sample===true)kb.fail(400,'Sample (fictional demo) sources cannot be attached to a proposal. Attach a real company source instead.');const response=await S.storage(config,'object/authenticated/kb-documents/'+doc.storage_path);const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>10485760||require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==doc.sha256)kb.fail(409,'Attachment integrity changed.');const file=await S.putFile(config,p,{name:doc.file_name,mime:doc.mime_type,bytes,kind:'attachment',sourceDocumentId:doc.id});state.attachments.push({fileId:file.id,documentId:doc.id,name:file.name,requirementIds:data.requirementIds});}
   state.finalApproval=null;return kb.reply(200,await S.workspace(config,user,await S.commit(config,user,p,state,'section.saved')));
  }
  if(action==='matchEvidence'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','requirementId']);S.enabled('evidence');const r=p.state.requirements.find(r=>r.id===data.requirementId);if(!r)kb.fail(404,'Requirement unavailable.');
   // Procedural requirements (submission mechanics, attachments, evaluation
   // process) are satisfied by the response itself, not by Knowledge
   // Library evidence: the draft, readiness and review flows already treat
   // them that way. Matching them anyway only returned generic-vocabulary
   // passages — Dec 4 live check, Gap 2: the deadline matched the guide
   // and the compliance memo on "date"/"proposal"/"time", the page limit
   // matched the capability statement on "page"/"past performance", and
   // neither passage states the deadline or the limit. So no lookup runs
   // and no state is committed: no new suggestions, no revision bump, and
   // a human compliance decision on the requirement is left untouched.
   // The client reports this with the procedural message, not the
   // "no answer matched" text.
   if(core.procedural(r))return kb.reply(200,{...(await S.workspace(config,user,p)),sourceLookupFailed:false,procedural:true});
   // Approved answers are matched on the requirement's complete source
   // sentence (restored from the stored RFP analysis when the stored text
   // is a line-wrap fragment); passages are matched on the stored text,
   // which already retrieves them — see answerQueryFor.
   const answerQuery=await answerQueryFor(r,p,event,adapters);
   const values=await S.rpc(config,'candidates',{p_project:p.id,p_user:user.id,p_query:answerQuery.slice(0,2000)});
   // Unapproved source passages from the Knowledge Library are
   // suggested alongside approved answers, clearly labeled, and only
   // ever as suggestions a human must accept. Passages already cited
   // by a matched approved answer are dropped so the same text is not
   // suggested twice. The lookup must use the exact function name
   // pw_source_candidates: 'sourceCandidates' builds rpc/pw_sourceCandidates,
   // which PostgREST cannot resolve, and the old silent catch hid that 404
   // as "no passage matches" for every requirement. A failed lookup is now
   // logged and reported to the client instead of degrading silently.
   let passages=[],sourceLookupFailed=false;
   try{passages=await S.rpc(config,'source_candidates',{p_project:p.id,p_user:user.id,p_query:r.text.slice(0,2000)});}catch(e){sourceLookupFailed=true;console.error(JSON.stringify({event:'match_evidence_source_lookup_failed',project:p.id,requirement:r.id,error:e&&e.message||String(e)}));passages=[];}
   const citedChunkIds=new Set(values.flatMap(v=>(v.citations||[]).map(c=>c.id)));
   const rawSources=(Array.isArray(passages)?passages:[]).filter(v=>v&&!citedChunkIds.has(v.chunkId)).map(v=>core.sourceEvidence(v));
   const all=[...values,...rawSources];
   const ranked=[...values.map(v=>core.candidateFlags(v,all)),...rawSources.map(v=>core.candidateFlags(v,all))];
   const state=structuredClone(p.state);const kept=core.mergeSuggestedEvidence(state,r.id,ranked);if(!kept){core.invalidateRequirement(state.requirements.find(x=>x.id===r.id),'Evidence suggestions replaced; review support and compliance.');state.requirements.find(x=>x.id===r.id).support=ranked.length?'needs review':'missing evidence';}core.evidenceSuggested(state,r.id,user.id);state.reviewedEpoch=p.evidence_epoch;state.finalApproval=null;if(state.assessment)state.assessment.stale=true;for(const section of state.sections.filter(x=>x.requirementIds.includes(r.id)))section.status='changes requested';const saved=await S.commit(config,user,p,state,'evidence.suggested',{requirementId:r.id});await S.recordTrace(config,saved,user.id,r.id);return kb.reply(200,{...(await S.workspace(config,user,saved)),sourceLookupFailed});
  }
  if(action==='linkEvidence'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','requirementId','answerId']);S.enabled('evidence');const r=p.state.requirements.find(r=>r.id===data.requirementId);if(!r)kb.fail(404,'Requirement unavailable.');
   // Permission-enforced lookup: pw_candidates requires explicit project
   // membership (pw_require) and only returns this org's approved answers.
   // An answer that is not returned here cannot be linked, whatever the caller sends.
   // Explicit linking is not second-guessed by the relevance filter:
   // p_min_fraction 0 returns every approved answer the query matches, so
   // a reviewer can link an answer the matcher would not have suggested.
   // The query is the restored source sentence for the same reason as in
   // matchEvidence: a fragment requirement could otherwise never link its
   // answer, whatever the caller sends.
   const answerQuery=await answerQueryFor(r,p,event,adapters);
   const values=await S.rpc(config,'candidates',{p_project:p.id,p_user:user.id,p_query:answerQuery.slice(0,2000),p_min_fraction:0});
   const found=values.find(v=>v.answerId===data.answerId);if(!found)kb.fail(404,'Evidence is not available to this project.');
   const flagged=core.candidateFlags(found,values);const state=core.apply(p.state,'linkEvidence',{requirementId:r.id,evidence:{answerId:flagged.answerId,revision:flagged.revision,question:flagged.question,text:flagged.text,sample:flagged.sample===true,citations:flagged.citations||[]}},user.id,{reviewer,members:memberRows,evidenceEpoch:p.evidence_epoch});
   const saved=await S.commit(config,user,p,state,'evidence.reviewed',{requirementId:r.id});await S.recordTrace(config,saved,user.id,r.id);return kb.reply(200,await S.workspace(config,user,saved));
  }
  if(action==='insertLibraryAnswer'){
   // Reusable answers library (Feature 6): insert one library entry as
   // a suggested evidence mapping for a requirement. The lookup is
   // permission-enforced the same way linkEvidence is: only an approved
   // library entry from this project's organization can be inserted,
   // whatever the caller sends, and a citation-free entry (written
   // directly in My answers) inserts with no citations. The mapping
   // goes in as 'suggested' through the existing linkEvidence core
   // action, so a reviewer must still accept or reject it in the
   // Evidence tab; nothing is auto-inserted and nothing bypasses
   // review. It commits as 'evidence.suggested', already allowlisted
   // by pw_commit, so no new commit operation exists. pw_commit
   // re-validates the exact approved revision and text at commit time.
   kb.exact(data,['action','projectId','revision','evidenceEpoch','requirementId','answerId']);S.enabled('evidence');const r=p.state.requirements.find(r=>r.id===data.requirementId);if(!r)kb.fail(404,'Requirement unavailable.');
   const rows=await S.db(config,'kb_answers?id=eq.'+kb.uuid(data.answerId)+'&org_id=eq.'+p.org_id+'&in_library=eq.true&select=id,question,answer,revision,approved_revision,is_sample,kb_answer_citations(chunk_id)');
   const found=rows[0];
   if(!found||found.approved_revision!==found.revision)kb.fail(404,'Library answer is not available to this project.');
   const chunkIds=(found.kb_answer_citations||[]).map(c=>c.chunk_id).filter(Boolean);
   let citations=[];
   if(chunkIds.length){
    const chunks=await S.db(config,'kb_chunks?id=in.('+chunkIds.map(encodeURIComponent).join(',')+')&org_id=eq.'+p.org_id+'&select=id,content,page,section,document_id');
    const docIds=[...new Set(chunks.map(c=>c.document_id).filter(Boolean))];
    const docs=docIds.length?await S.db(config,'kb_documents?id=in.('+docIds.map(encodeURIComponent).join(',')+')&org_id=eq.'+p.org_id+'&select=id,file_name,sha256'):[];
    citations=chunks.map(c=>{const d=docs.find(d=>d.id===c.document_id);return {id:c.id,documentId:c.document_id||null,fileName:d?d.file_name:'',page:c.page??null,section:c.section?String(c.section).slice(0,200):null,quote:String(c.content||'').slice(0,1000),sha256:d?d.sha256:null};});
   }
   const state=core.apply(p.state,'linkEvidence',{requirementId:r.id,evidence:{answerId:found.id,revision:found.revision,question:found.question,text:found.answer,sample:found.is_sample===true,citations}},user.id,{reviewer,members:memberRows,evidenceEpoch:p.evidence_epoch});
   const saved=await S.commit(config,user,p,state,'evidence.suggested',{requirementId:r.id});await S.recordTrace(config,saved,user.id,r.id);return kb.reply(200,await S.workspace(config,user,saved));
  }
  if(action==='generate'||action==='export'||action==='retryJob'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','sectionId','requestKey','draft','jobId','mode','consent']);S.enabled('builder');let job;
   if(action==='retryJob'){const rows=await S.db(config,'pw_jobs?id=eq.'+kb.uuid(data.jobId)+'&project_id=eq.'+p.id+'&requested_by=eq.'+user.id+'&select=*');job=rows[0];if(!job||!['Failed','Pending','Processing'].includes(job.status))kb.fail(409,'No retryable job found.');if(job.attempts>=3)kb.fail(409,'No attempts remaining (3 of 3). Generate a new job instead.');}
   else{
    if(action==='generate'&&data.mode){S.enabled('intelligence');if(data.consent!==true||!require('./lib/proposal-writing').MODES.includes(data.mode))kb.fail(400,'Confirm sending this section and its accepted excerpts to the configured AI provider.');}
    if(action==='generate'&&!p.state.sections.some(s=>s.id===data.sectionId))kb.fail(404,'Section unavailable.');const input=action==='generate'?{sectionId:data.sectionId,...(data.mode?{mode:data.mode,promptVersion:'proposal-writing-v1',language:core.normalizeDraftLanguage(p.state.draftLanguage)}:{})}:{draft:data.draft===true,contentHash:core.contentHash(p.state)};
    if(action==='export'&&data.draft!==true){upgrade.requireAudit(p);const sampleMessage=core.sampleBlockerMessage(p.state);if(sampleMessage)kb.fail(409,sampleMessage);const view=await S.workspace(config,user,p);if(!view.readiness.ready||!p.state.finalApproval||p.state.finalApproval.contentHash!==core.contentHash(p.state))kb.fail(409,'Resolve the checklist and obtain final sign-off, or explicitly export a draft.');}
    job=await S.rpc(config,'enqueue',{p_project:p.id,p_user:user.id,p_revision:p.revision,p_epoch:p.evidence_epoch,p_kind:action==='generate'?'draft':'export',p_key:kb.uuid(data.requestKey),p_input:input});
   }return kb.reply(202,{job,dispatchPending:await S.dispatch(job)});
  }
  if(action==='acceptDraft'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','sectionId','jobId','confirmReplace']);S.enabled('builder');if(data.confirmReplace!==true)kb.fail(400,'Preview and explicitly accept replacing this section.');const rows=await S.db(config,'pw_jobs?id=eq.'+kb.uuid(data.jobId)+'&project_id=eq.'+p.id+'&kind=eq.draft&status=eq.Completed&select=*');const j=rows[0];if(!j||j.revision!==p.revision||j.evidence_epoch!==p.evidence_epoch||j.result.sectionId!==data.sectionId)kb.fail(409,'This preview is stale; regenerate against the saved revision.');const state=core.apply(p.state,'acceptDraft',{...data,preview:j.result},user.id);return kb.reply(200,await S.workspace(config,user,await S.commit(config,user,p,state,'draft.accepted',{sectionId:data.sectionId})));
  }
  if(action==='assess'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch']);S.enabled('bid');const state=structuredClone(p.state);state.assessment=core.assessment(state,p.evidence_epoch);if(state.decision)state.decision.stale=state.decision.assessmentHash!==state.assessment.inputHash;const saved=await S.commit(config,user,p,state,'bid.assessed');await S.db(config,'pw_assessments',{method:'POST',body:{project_id:p.id,revision:saved.revision,evidence_epoch:p.evidence_epoch,input_hash:state.assessment.inputHash,inputs:{requirements:state.requirements,evidence:state.evidence,weights:state.weights,bidInputs:state.bidInputs},result:state.assessment,actor_id:user.id}});return kb.reply(200,await S.workspace(config,user,saved));
  }
  if(action==='finalApprove'){
   kb.exact(data,['action','projectId','revision','evidenceEpoch','reason']);S.enabled('collaboration');if(!reviewer)kb.fail(403,'An authorized manager/reviewer must sign off.');upgrade.requireAudit(p);
   // Sample hard block (seed-the-library, Slice 3): fictional demo
   // evidence can draft but can never be signed off as a real
   // proposal. Checked before readiness so the message names the
   // sample content instead of hiding behind the checklist.
   const sampleMessage=core.sampleBlockerMessage(p.state);if(sampleMessage)kb.fail(409,sampleMessage);
   const view=await S.workspace(config,user,p);if(!view.readiness.ready)kb.fail(409,'The submission checklist has unresolved blockers.');const state=structuredClone(p.state);state.finalApproval={actor:user.id,reason:core.text(data.reason,3000),contentHash:core.contentHash(state),evidenceEpoch:p.evidence_epoch,createdAt:new Date().toISOString()};return kb.reply(200,await S.workspace(config,user,await S.commit(config,user,p,state,'project.approved')));
  }
  const operations={settings:['section.saved','builder',['title','company','accent','draftLanguage','grant','grantNotice','grantAgency','grantAwardCeiling']],pipeline:['pipeline.updated','builder',['status','deadline','tasks']],assistantRun:['assistant.updated','builder',['description','answers','matches','projectName']],addSection:['section.saved','builder',['title']],budget:['section.saved','builder',['rows','narrative']],pricing:['section.saved','builder',['rows','choiceGroups']],reviewRun:['review.run','builder',[]],checkDocument:['checker.run','builder',[]],applyStructureSuggestion:['section.saved','reference',[]],dismissStructureSuggestion:['section.saved','reference',[]],reviewWarnings:['evidence.reviewed','evidence',['reason']],saveSection:['section.saved','builder',['sectionId','sectionRevision','text']],reviewEvidence:['evidence.reviewed','evidence',['evidenceId','decision','support','reason','overrideConflict']],reviewRequirement:['evidence.reviewed','evidence',['requirementId','status','reason','disposition']],mergeDuplicate:['evidence.reviewed','evidence',['keeperId','duplicateId','reason']],assessCoverage:['evidence.reviewed','evidence',['requirementId','coverage','explanation']],approveResponse:['review.approved','collaboration',['requirementId','explanation']],readinessItem:['readiness.updated','collaboration',['itemId','status','owner','dueAt','naReason']],readinessAddManual:['readiness.manual-added','collaboration',['title','kind','category','mandatory','source']],readinessCorrect:['readiness.corrected','collaboration',['stableId','text','category','mandatory','note']],readinessDeleteManual:['readiness.manual-removed','collaboration',['itemId']],amendmentConfirm:['amendment.confirmed','collaboration',['amendmentId','changeId']],amendmentCorrect:['amendment.corrected','collaboration',['amendmentId','changeId','correction','targetStableId','correctedText','note']],amendmentReject:['amendment.rejected','collaboration',['amendmentId','changeId','reason']],requestReview:['review.requested','collaboration',['sectionId']],reviewSection:['review.approved','collaboration',['sectionId','sectionRevision','status','reason','confirmEvidence']],assign:['assignment.updated','collaboration',['sectionId','requirementId','authorId','reviewerId','dueAt']],comment:['comment.added','collaboration',['sectionId','requirementId','text','mentions']],bidInputs:['bid.assessed','bid',['inputs','weights']],bidDecision:['bid.decided','bid',['decision','reason']]};
  const operation=operations[action];if(!operation)kb.fail(400,'Unknown proposal action.');kb.exact(data,['action','projectId','revision','evidenceEpoch',...operation[2]]);S.enabled(operation[1]);
  if(action==='saveSection'){const section=p.state.sections.find(x=>x.id===data.sectionId);if(me.role==='author'&&section?.authorId&&section.authorId!==user.id)kb.fail(403,'This section is assigned to another author.');}
  // E2E #15: linking a funding opportunity stores its ceiling, so the
  // board amount and the funder dossier stop disagreeing. Best effort
  // only: a failed detail lookup never blocks the settings save, and a
  // ceiling the caller already supplies is never overwritten.
  if(action==='settings'&&typeof data.grantNotice==='string'&&/^\d{1,12}$/.test(data.grantNotice)&&data.grantAwardCeiling===undefined&&(p.state.grantAwardCeiling===null||p.state.grantAwardCeiling===undefined)){
   try{const det=await (adapters.grantDetail||G.detail)(config,event,data.grantNotice);const value=det&&det.item&&det.item.awardCeiling;if(typeof value==='number'&&Number.isFinite(value)&&value>=0)data.grantAwardCeiling=value;}catch{/* Ceiling stays blank; the save still proceeds. */}
  }
  const state=core.apply(p.state,action,data,user.id,{reviewer,members:memberRows,evidenceEpoch:p.evidence_epoch});const op=action==='reviewSection'&&data.status==='changes requested'?'review.changes':operation[0];const saved=await S.commit(config,user,p,state,op,{...(data.sectionId?{sectionId:data.sectionId}:{}),...(data.requirementId?{requirementId:data.requirementId}:{}),...(data.amendmentId?{amendmentId:data.amendmentId}:{}),...(data.changeId?{changeId:data.changeId}:{}),...(data.keeperId?{keeperId:data.keeperId}:{}),...(data.duplicateId?{duplicateId:data.duplicateId}:{})});
  if(['assessCoverage','approveResponse','reviewEvidence','mergeDuplicate'].includes(action))await S.recordTrace(config,saved,user.id,data.requirementId||data.keeperId||state.evidence.find(e=>e.id===data.evidenceId)?.requirementId);
  if(action.startsWith('amendment')){const am=saved.state.amendments?.find(x=>x.id===data.amendmentId);const ch=am?.changes.find(x=>x.id===data.changeId);if(ch?.oldRequirementId)await S.recordTrace(config,saved,user.id,ch.oldRequirementId);}
  return kb.reply(200,await S.workspace(config,user,saved));
 }catch(e){return kb.reply(e.status||503,{error:e.status?e.message:'Proposal workspace is temporarily unavailable. Saved work remains available.',...(['subscription_required','subscription_past_due','billing_review'].includes(e.code)?{code:e.code,billingUrl:e.billingUrl||'/pricing'}:{})});}
};}
exports.handler=createHandler();exports.createHandler=createHandler;exports.READ_ACTIONS=READ_ACTIONS;exports.entitlementMode=entitlementMode;
