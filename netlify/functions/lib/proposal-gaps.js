const core=require('./proposal-core');
// Section-level engagement + unanswered-gap reporting (Feature 10,
// Dec 9, 2026). Pure computation over projects the caller can already
// see; no migration, no new table. A gap is a requirement with no
// accepted evidence: excluded requirements, amendment-removed ones and
// procedural requirements (satisfied by describing how the instruction
// is met, not by evidence) are never gaps. Grant projects are excluded
// here because their gaps already surface on the grant checklist; this
// report covers RFP proposals. Usage totals count only what exists:
// shared links, links opened, drafted words, and final sign-offs with
// their time from project creation. No "time saved" figure is invented:
// where a total cannot be computed it is null, never a guess.
// Dec 9, 2026 (PR2, M11): the old loop filled the 200 slots
// project-by-project in list order, so one project's legal boilerplate
// could dominate the whole wall and other projects never appeared. Gaps
// are now collected per project (at most 25 each), then interleaved
// round-robin across projects, so every project with gaps is
// represented. `total` is the true uncapped count across the org's
// projects, so the dashboard can say "showing 200 of 347" instead of
// reporting the cap as the count.
const GAPS_MAX=200,PROJECT_LIMIT=1000,GAPS_PER_PROJECT=25;
function computeGaps(projects){
 const perProject=[];
 for(const p of Array.isArray(projects)?projects:[]){
  const s=p&&p.state;if(!s||s.grant===true)continue;
  const list=[];
  for(const r of Array.isArray(s.requirements)?s.requirements:[]){
   if(core.excluded(r)||core.amendmentRemoved(r)||core.procedural(r))continue;
   if(core.activeEvidence(s,r.id).length)continue;
   list.push({projectId:p.id,projectTitle:s.title||p.title||'Untitled proposal',requirementId:r.id,stableId:r.stableId||core.stableRequirementId(r),text:String(r.text||'').slice(0,300),category:r.category||null,mandatory:r.mandatory||null});
  }
  if(list.length)perProject.push(list);
 }
 const total=perProject.reduce((n,l)=>n+l.length,0);
 const capped=perProject.map(l=>l.slice(0,GAPS_PER_PROJECT));
 const gaps=[];let i=0,more=true;
 while(more&&gaps.length<GAPS_MAX){
  more=false;
  for(const list of capped){
   if(i<list.length){more=true;if(gaps.length>=GAPS_MAX)break;gaps.push(list[i]);}
  }
  i++;
 }
 const truncated=total>gaps.length;
 return {gaps,truncated,total};
}
function computeUsage(projects,shares,draftPreviews){
 let shared=0,viewed=0,wordsDrafted=0,signed=0;const signatureDays=[];
 const shareByProject=new Map();
 for(const sh of Array.isArray(shares)?shares:[]){if(!sh||typeof sh.project_id!=='string')continue;const row=shareByProject.get(sh.project_id)||{shared:0,viewed:0};row.shared++;if(sh.first_viewed_at)row.viewed++;shareByProject.set(sh.project_id,row);}
 // Dec 9, 2026 (PR2, M11): "words drafted" used to count only saved
 // section text, so a project whose draft lived in completed but
 // unaccepted section previews read as ~0 words. Completed draft
 // previews count too — but only where the saved section is still
 // empty or placeholder-only, so an accepted preview is never counted
 // twice (once as a preview, once as saved text).
 const previewsByProject=new Map();
 for(const pv of Array.isArray(draftPreviews)?draftPreviews:[]){
  if(!pv||typeof pv.projectId!=='string'||typeof pv.text!=='string')continue;
  const list=previewsByProject.get(pv.projectId)||[];list.push(pv);previewsByProject.set(pv.projectId,list);
 }
 for(const p of Array.isArray(projects)?projects:[]){
  const s=p&&p.state;if(!s||s.grant===true)continue;
  const row=shareByProject.get(p.id);if(row){shared+=row.shared;viewed+=row.viewed;}
  const sections=Array.isArray(s.sections)?s.sections:[];
  for(const sec of sections)wordsDrafted+=core.words(core.strippedResponseText(sec.text||''));
  for(const pv of previewsByProject.get(p.id)||[]){
   const sec=pv.sectionId?sections.find(x=>x.id===pv.sectionId):null;
   if(sec&&core.strippedResponseText(sec.text||'').trim())continue;
   wordsDrafted+=core.words(core.strippedResponseText(pv.text||''));
  }
  if(s.finalApproval){signed++;const created=Date.parse(p.created_at||'');const signedAt=Date.parse(s.finalApproval.createdAt||'');if(Number.isFinite(created)&&Number.isFinite(signedAt)&&signedAt>=created)signatureDays.push((signedAt-created)/86400000);}
 }
 const avgTimeToSignature=signatureDays.length?Math.round(signatureDays.reduce((a,b)=>a+b,0)/signatureDays.length*10)/10:null;
 return {projects:(Array.isArray(projects)?projects:[]).filter(p=>p&&p.state&&p.state.grant!==true).length,shared,viewed,wordsDrafted,signed,avgTimeToSignature,avgTimeToSignatureBasis:signatureDays.length?signatureDays.length+' signed proposal(s); days from project creation to final sign-off.':null};
}
module.exports={computeGaps,computeUsage,GAPS_MAX,GAPS_PER_PROJECT,PROJECT_LIMIT};
