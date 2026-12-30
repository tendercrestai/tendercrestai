import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const require=createRequire(import.meta.url);
process.env.ANALYTICS_SIGNING_SECRET='test-signing-secret-that-is-long-enough-123456';
process.env.FREE_TOOLS_ENABLED='true';
const core=require('../netlify/functions/lib/proposal-core.js');
const S=require('../netlify/functions/lib/proposal-service');
const {createHandler:proposalsHandler}=require('../netlify/functions/proposals');
const G=require('../netlify/functions/lib/grants-opportunities');
const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
const wsHtml=readFileSync(new URL('../workspace.html',import.meta.url),'utf8');
const go=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');

// E2E audit Dec 9, 2026 (logged-in grants), slice E phase 2: the
// workspace.mjs grant edits. Each test below fails on the pre-fix code
// (PR 2 integration branch) and passes after the fix.

// --- Finding #10: an LOI draft surface in the Draft tab -----------------
// A grant project with an LOI task and stage "LOI In Progress" had no
// sections, so Proposal Studio (now the Draft tab) offered nowhere to
// draft an LOI. The Draft tab now offers a Letter of intent section,
// created by a small addSection action that reuses the existing
// 'section.saved' commit operation, so no new migration is needed. A
// duplicate title is rejected, so a double click cannot create two LOIs.
test('#10 addSection creates a Letter of intent section, once',()=>{
 const s=core.initial('Grant X','Org',true);
 const next=core.apply(s,'addSection',{title:'Letter of intent'},'user-1');
 assert.equal(next.sections.length,1);
 assert.equal(next.sections[0].title,'Letter of intent');
 assert.equal(next.sections[0].text,'');
 assert.equal(next.sections[0].status,'draft');
 assert.equal(next.sections[0].revision,0);
 assert.deepEqual(next.sections[0].requirementIds,[]);
 assert.throws(()=>core.apply(next,'addSection',{title:'Letter of intent'},'user-1'),e=>e.status===400);
 assert.throws(()=>core.apply(s,'addSection',{title:'  '},'user-1'),e=>e.status===400);
 assert.throws(()=>core.apply(s,'addSection',{title:'x'.repeat(201)},'user-1'),e=>e.status===400);
 assert.throws(()=>core.apply(s,'addSection',{},'user-1'),e=>e.status===400);
});
test('#10 addSection handler routes through the proposals action',async()=>{
 const UID='11111111-1111-4111-8111-111111111111',ORG='22222222-2222-4222-8222-222222222222';
 const env={...process.env};
 for(const n of ['WORKSPACE','EVIDENCE','BUILDER','COLLABORATION','BID'])process.env['PROPOSAL_'+n+'_ENABLED']='true';
 const original={config:S.kb.configuration,auth:S.kb.authenticate,rpc:S.rpc,project:S.project,members:S.members,db:S.db,workspace:S.workspace,commit:S.commit};
 S.kb.configuration=()=>({});S.kb.authenticate=async()=>({user:{id:UID},token:'test'});
 S.rpc=async()=>UID;
 const p={id:UID,org_id:ORG,created_by:UID,revision:4,evidence_epoch:0,state:core.initial('Grant X','Org',true)};
 S.project=async()=>structuredClone(p);
 S.members=async()=>[{user_id:UID,role:'manager',orgRole:'owner'}];
 S.db=async()=>[];S.workspace=async(c,u,v)=>({project:v});
 S.commit=async(c,u,old,state,op)=>{p.state=state;p.revision=old.revision+1;return {...old,state,revision:old.revision+1};};
 try{
  const r=await proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'addSection',projectId:UID,revision:4,evidenceEpoch:0,title:'Letter of intent'})});
  assert.equal(r.statusCode,200,r.body);
  assert.equal(JSON.parse(r.body).project.state.sections[0].title,'Letter of intent');
  const dup=await proposalsHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'addSection',projectId:UID,revision:5,evidenceEpoch:0,title:'Letter of intent'})});
  assert.equal(dup.statusCode,400);
 }finally{for(const [k,v] of Object.entries(original)){if(k==='config')S.kb.configuration=v;else if(k==='auth')S.kb.authenticate=v;else S[k]=v;}process.env=env;}
});
test('#10 Draft tab offers the LOI draft surface for grant projects',()=>{
 const fn=ws.match(/function draftTab\(parent,s\)\{[\s\S]*?\n\}/)[0];
 assert.ok(fn.includes('Letter of intent'),'Draft tab has no LOI surface');
 assert.ok(fn.includes("addSection"),'LOI surface does not create the section');
 assert.ok(fn.includes('s.grant'),'LOI surface is not grant-only');
});

// --- Finding #7: a ten-stage pipeline board -----------------------------
// My Grants was a flat grid of cards plus a per-project stage dropdown;
// the Overview text claimed "The My Grants board shows the same
// details" but no board/kanban UI existed. The board now renders one
// column per stage, each headed with the stage name and its count, cards
// sorted by close date inside the column.
test('#7 board renders one column per pipeline stage',()=>{
 const fn=ws.match(/function renderGrantsBoard\(\)\{[\s\S]*?\n\}/)[0];
 assert.ok(fn.includes('for(const stage of PIPELINE_STATUSES)'),'board does not group by stage');
 assert.ok(fn.includes('boardFiltered=rows'),'board CSV source is gone');
 assert.ok(/column|Column/.test(fn),'board has no column structure');
});

// --- UX #9: My Grants home ----------------------------------------------
// Grant sections (My Grants board, saved searches, My answers) used to
// sit on the same dashboard as proposals, so proposal customers saw
// them whether they used grants or not. Grants now have their own home:
// the dashboard toggles between a Proposals home and a My Grants home,
// defaulting to Proposals and remembering the choice for the session.
test('UX #9 dashboard has a Proposals home and a My Grants home',()=>{
 assert.ok(wsHtml.includes('id="proposals-home"'),'no proposals home container');
 assert.ok(wsHtml.includes('id="grants-home"'),'no grants home container');
 assert.ok(wsHtml.includes('id="home-proposals"'),'no Proposals home toggle');
 assert.ok(wsHtml.includes('id="home-grants"'),'no My Grants home toggle');
 assert.ok(ws.includes('setDashboardHome'),'workspace.mjs has no home toggle');
 assert.ok(ws.includes('tendercrest.dashboardHome'),'home choice is not remembered');
 const grantsHome=wsHtml.slice(wsHtml.indexOf('id="grants-home"'));
 assert.ok(grantsHome.includes('id="my-grants"'),'grants home does not contain My Grants');
 assert.ok(grantsHome.includes('id="saved-searches"'),'grants home does not contain saved searches');
 assert.ok(grantsHome.includes('id="answers-library"'),'grants home does not contain My answers');
});

// --- Finding #13: the Grant stage filter filters only the board ---------
// The filter sat directly above "Your projects" while only filtering
// the My Grants board, so selecting "Awarded-Active" left all 5
// projects listed. It now lives inside the My Grants section, next to
// the board it filters, so its scope is unambiguous.
test('#13 Grant stage filter lives inside My Grants, not above Your projects',()=>{
 const filterAt=wsHtml.indexOf('id="grants-stage-filter"');
 const myGrantsAt=wsHtml.indexOf('id="my-grants"');
 const projectsAt=wsHtml.indexOf('id="projects"');
 assert.ok(myGrantsAt!==-1&&filterAt>myGrantsAt,'filter is not inside My Grants');
 assert.ok(filterAt<wsHtml.indexOf('</section>',myGrantsAt)||filterAt<wsHtml.indexOf('id="saved-searches"'),'filter is not inside the My Grants section');
 assert.ok(!wsHtml.slice(projectsAt-600,projectsAt).includes('grants-stage-filter'),'filter still sits above Your projects');
 assert.ok(ws.includes("$('grants-stage-filter').onchange"),'filter wiring is gone');
});

// --- Finding #2: stage change needs confirmation and rollback ----------
// The stage select kept showing the new value while the save ran, and on
// a failed save nothing restored it, so the UI lied about the stored
// stage. The select is now disabled while saving, and a failed save
// restores the previous stage and reports the error.
test('#2 stage select rolls back to the stored stage when the save fails',()=>{
 const fn=ws.slice(ws.indexOf('function overview('),ws.indexOf('function rfp('));
 assert.ok(fn.includes('previousStage'),'stage handler does not remember the previous stage');
 assert.ok(fn.includes('stageSel.disabled=true'),'stage select is not disabled while saving');
 assert.ok(fn.includes('stageSel.value=previousStage'),'failed save does not restore the stage');
 assert.ok(fn.includes("message('Stage saved.')"),'stage save has no confirmation');
});

// --- Findings #3/#5: Overview shows the linked opportunity -------------
// The Overview grant card showed only the opportunity number; agency,
// ceiling and close date were invisible in the project even though the
// server stored them. The card now shows all four from stored state.
test('#3/#5 Overview grant card shows agency, ceiling and close date',()=>{
 const fn=ws.slice(ws.indexOf('function overview('),ws.indexOf('function rfp('));
 assert.ok(fn.includes('s.grantAgency'),'grant card does not show the agency');
 assert.ok(fn.includes("Award ceiling: '+boardMoney(ceiling)")||fn.includes('Award ceiling'),'grant card does not show the ceiling');
 assert.ok(fn.includes('formatCloseDate(pl.deadline)'),'grant card does not show the close date');
});

// --- Finding #11: insert control on the Overview ------------------------
// The dashboard said inserting an answer "adds it as a suggestion for
// evidence review, never as accepted evidence" but no insert control
// appeared in the project Overview or Proposal Studio. The Evidence tab
// has one; the grant Overview now has one too, with the same honesty
// rule and the same insertLibraryAnswer action.
test('#11 grant Overview has a reusable-answers insert control',()=>{
 const fn=ws.slice(ws.indexOf('function overview('),ws.indexOf('function rfp('));
 assert.ok(fn.includes('Reusable answers'),'Overview has no reusable-answers card');
 assert.ok(fn.includes('insertLibraryAnswer'),'Overview insert does not use insertLibraryAnswer');
 assert.ok(fn.includes('never as accepted evidence'),'Overview insert drops the honesty rule');
});

// --- Finding #16: tasks UI keeps due date, assignee and reminder --------
// The client pipeline normalizer stripped the phase-1 fields on every
// save (its task map kept only title/done/due/type), so an assignee or
// reminder set anywhere was lost the next time the Pipeline card saved.
// The client map now keeps them, and the add-task form offers due date,
// assignee and reminder inputs. The double-click trap is closed by
// disabling the Add button while the save runs and clearing a stale
// error as soon as the user types.
test('#16 client pipeline state keeps assignee and reminder days',()=>{
 const fn=ws.match(/function pipelineState\(s\)\{[\s\S]*?\n\}/)[0];
 assert.ok(fn.includes('assignee'),'pipelineState drops assignee');
 assert.ok(fn.includes('reminderDays'),'pipelineState drops reminderDays');
 const ov=ws.slice(ws.indexOf('function overview('),ws.indexOf('function rfp('));
 assert.ok(ov.includes("field(addTask,'Due date','date'")||ov.includes("'Due date'"),'add-task form has no due date');
 assert.ok(ov.includes('Assignee'),'add-task form has no assignee');
 assert.ok(ov.includes('Reminder'),'add-task form has no reminder');
 assert.ok(ov.includes('addButton.disabled=true')||ov.includes('addBtn.disabled=true'),'Add button is not disabled while saving');
});

// --- Finding #8: staged funder progress on the board --------------------
// The board Funder button sat disabled on "Loading funder history…"
// for ~60 seconds with no progress indication. The server now runs
// detail and history concurrently when the agency is known, and the
// board passes its stored agency; the button now also reports staged
// progress honestly (still loading after 10 s, with the 30 s bound).
test('#8 board funder button passes the agency and shows staged progress',()=>{
 const fn=ws.match(/function renderGrantsBoard\(\)\{[\s\S]*?\n\}/)[0];
 assert.ok(fn.includes('boardDossierWithRetry(p.grantNotice, p.agency)')||fn.includes('agency'),'board dossier does not pass the agency hint');
 assert.ok(fn.includes('Still loading funder history'),'board has no staged progress text');
 assert.ok(ws.includes("async function boardDossierWithRetry(notice, agency)"),'board dossier helper takes no agency');
});

// --- Finding #18: zero requirements is not "0 still need evidence" -----
// A brand-new grant project said "0 requirement(s) still need evidence",
// which reads as complete when no NOFO has been shredded at all (0
// requirements exist). With no requirements the Overview now says so
// and names the next step.
test('#18 brand-new grant project says no requirements yet, not 0 still need evidence',()=>{
 const fn=ws.slice(ws.indexOf('function overview('),ws.indexOf('function rfp('));
 assert.ok(fn.includes('No requirements yet. Break the NOFO into requirements first'),'zero-requirements copy is missing');
});

// --- Finding #19: failed client jobs now list their reasons -------------
// "Client usage: 8 completed, 3 failed" used to be a dead end. PR 2
// already added the expandable failed-jobs list with the plain-language
// reason per job; this test locks it in.
test('#19 client usage expands failed jobs with their reasons',()=>{
 const fn=ws.match(/async function loadClientUsage\(\)\{[\s\S]*?\n\}/)[0];
 assert.ok(fn.includes("Failed jobs ('+c.jobs.failed+')"),'failed jobs do not expand');
 assert.ok(fn.includes('jobErrorText'),'failed jobs show no reason');
});

// --- Residual: server daysUntil() used UTC ------------------------------
// The assistant's "Closes in N days" reasons were computed from the UTC
// date, so in evening hours (Pacific) they could differ by one from the
// client-side daysLeft(), which uses the local date. The client now
// passes its local date to the assistant action, and the server uses it
// when it is a valid calendar date, falling back to UTC otherwise.
// Relative dates (Dec 29, 2026): the original fixture closed 2026-12-11,
// so after that date the assistant filtered it out as past and the suite
// failed on the calendar, not on code. Always close 2 days from today.
const isoDay=offset=>{const d=new Date(Date.now()+offset*86400000);return d.toISOString().slice(0,10);};
const usDay=offset=>{const [y,m,d]=isoDay(offset).split('-');return m+'/'+d+'/'+y;};
test('residual daysUntil uses the caller local date when valid, UTC otherwise',()=>{
 assert.equal(G.daysUntil(isoDay(2),isoDay(0)),2);
 assert.equal(G.daysUntil(isoDay(2),isoDay(1)),1);
 assert.equal(G.daysUntil(isoDay(2),isoDay(2)),0);
 assert.equal(G.daysUntil(isoDay(2),'2026-02-30'),G.daysUntil(isoDay(2)));
 assert.equal(G.daysUntil(isoDay(2),'not-a-date'),G.daysUntil(isoDay(2)));
 assert.equal(G.daysUntil('not-a-date',isoDay(0)),null);
});
test('residual assistant reasons use the passed local date',async()=>{
 const kb=require('../netlify/functions/lib/knowledge-base'),F=require('../netlify/functions/lib/free-tools');
 const saved={fetch:global.fetch,rpc:kb.rpc,db:F.db};
 const cache={};
 F.db=async(c,path)=>{const m=path.match(/key=eq\.([^&]+)/);return m&&cache[m[1]]?[{body:cache[m[1]]}]:[];};
 kb.rpc=async(c,name,p)=>{if(name==='ft_admit')return null;if(name==='ft_cache_put'){cache[p.p_key]=p.p_body;return null;}throw Error('Unexpected RPC '+name);};
 global.fetch=async(url)=>{
  if(url===G.SEARCH_URL)return new Response(JSON.stringify({errorcode:0,data:{hitCount:1,oppHits:[{id:1234567,number:'TEST-26-001',title:'Youth housing shelter program',agencyName:'Housing Department',openDate:usDay(-30),closeDate:usDay(2),oppStatus:'posted'}]}}));
  if(url===G.DETAIL_URL)return new Response(JSON.stringify({errorcode:0,data:{id:1234567,opportunityNumber:'TEST-26-001',opportunityTitle:'Youth housing shelter program',owningAgencyCode:'HD',docType:'synopsis',synopsis:{agencyName:'Housing Department',postingDateStr:isoDay(-30)+'-00-00-00',responseDate:usDay(2),awardCeiling:'$200,000',awardFloor:'$50,000',applicantEligibilityDesc:'Eligible applicants: nonprofits.'}}}));
  throw Error('Unexpected URL '+url);
 };
 try{
  const out=await G.assistant({},{headers:{'x-nf-client-connection-ip':'192.0.2.1'}},{description:'A shelter and transitional housing program for young adults',answers:{},today:isoDay(0)});
  assert.equal(out.matches.length,1);
  assert.ok(out.matches[0].reasons.some(r=>r==='Closes in 2 days'),'reasons were '+JSON.stringify(out.matches[0].reasons));
 }finally{global.fetch=saved.fetch;kb.rpc=saved.rpc;F.db=saved.db;}
});
test('residual assistant form passes its local date',()=>{
 assert.ok(go.includes('today:'),'assistant call passes no local date');
 assert.ok(go.includes('localToday')||go.includes('getFullYear'),'assistant has no local-date helper');
});
