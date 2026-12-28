import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const require=createRequire(import.meta.url);
const G=require('../netlify/functions/lib/grants-opportunities');
const core=require('../netlify/functions/lib/proposal-core.js');
process.env.ANALYTICS_SIGNING_SECRET='test-secret-for-grant-assistant-tests-1';

// Grant assistant, six features (Dec 8, 2026). One file, one section per
// feature; each section is independently readable. Feature 1 is the
// plain-language prospecting assistant: rules-based matching over the live
// Grants.gov feed, every reason citing the feed field it used.

// --- Feature 1: prospecting assistant ---

function item(over={}){return {id:'1234567',number:'TEST-26-001',title:'Youth housing shelter program',agency:'Housing Department',posted:'2026-11-01',deadline:'2099-12-15',status:'posted',url:'https://www.grants.gov/search-results-detail/1234567',provider:'grants',...over};}
function input(over={}){return {description:'A shelter and transitional housing program for young adults in Minnesota',answers:{},...over};}

test('feature 1: keyword derivation drops stopwords, dedupes and caps at eight',()=>{
 assert.deepEqual(G.deriveKeywords('the youth and the housing shelter for young adults in Minnesota youth'),['youth','housing','shelter','young','adults','minnesota']);
 assert.deepEqual(G.deriveKeywords('a an the of to'),[]);
 assert.ok(G.deriveKeywords('one two three four five six seven eight nine ten').length<=8);
});

test('feature 1: suggested project name is the first eight words, capped at 200',()=>{
 assert.equal(G.suggestProjectName('A shelter and transitional housing program for young adults in Minnesota'),'A shelter and transitional housing program for young');
 assert.equal(G.suggestProjectName(''), 'Grant program');
 assert.ok(G.suggestProjectName('word '.repeat(100)).length<=200);
});

test('feature 1: assistant input validation rejects bad descriptions and answers',()=>{
 assert.throws(()=>G.normalizeAssistantInput({}),e=>e.status===400);
 assert.throws(()=>G.normalizeAssistantInput({description:'  '}),e=>e.status===400);
 assert.throws(()=>G.normalizeAssistantInput({description:'x'.repeat(2001)}),e=>e.status===400);
 assert.throws(()=>G.normalizeAssistantInput({description:'ok',answers:{orgType:'Alien'}}),e=>e.status===400);
 assert.throws(()=>G.normalizeAssistantInput({description:'ok',answers:{size:'huge'}}),e=>e.status===400);
 assert.throws(()=>G.normalizeAssistantInput({description:'ok',answers:{geography:'planet'}}),e=>e.status===400);
 assert.throws(()=>G.normalizeAssistantInput({description:'ok',answers:{surprise:true}}),e=>e.status===400);
 const norm=G.normalizeAssistantInput({description:'  Youth housing  ',answers:{size:'no-minimum',geography:{kind:'state',place:'Minnesota'}}});
 assert.equal(norm.description,'Youth housing');
 assert.equal(norm.answers.size,'none');
 assert.deepEqual(norm.answers.geography,{kind:'state',place:'Minnesota'});
});

test('feature 1: match ranking puts title keyword hits first and cites each reason',()=>{
 const matches=G.matchAssistant([
  item({id:'1',title:'Community garden project',agency:'Parks Department'}),
  item({id:'2',title:'Youth housing shelter program'}),
  item({id:'3',title:'Housing help for seniors',agency:'Youth Services'}),
 ],input(),{});
 assert.equal(matches.length,2);
 assert.equal(matches[0].item.id,'2');
 assert.ok(matches[0].reasons.some(r=>r.includes('Title matches your words: shelter, housing, program')));
 assert.ok(matches[0].reasons.some(r=>r.startsWith('Closes in')));
 assert.ok(matches.every(m=>m.reasons.length>0));
});

test('feature 1: eligibility and size reasons cite the detail fields they used',()=>{
 const details={'2':{eligibility:'Eligible applicants: nonprofits and tribal governments.',awardCeiling:200000,awardFloor:50000}};
 const matches=G.matchAssistant([item({id:'2'})],input({answers:{orgType:'Nonprofit',size:'100k+'}}),details);
 assert.equal(matches.length,1);
 assert.ok(matches[0].reasons.some(r=>r==='Eligibility lists nonprofits'));
 assert.ok(matches[0].reasons.some(r=>r==='Award ceiling $200,000 is inside your $100k+ band'));
 // A ceiling outside the band earns no size reason and no size score.
 const outside=G.matchAssistant([item({id:'2'})],input({answers:{size:'under-25k'}}),details);
 assert.ok(!outside[0].reasons.some(r=>r.includes('inside your')));
 // No detail at all: no eligibility or size reason is invented.
 const nodetail=G.matchAssistant([item({id:'2'})],input({answers:{orgType:'Nonprofit',size:'100k+'}}),{});
 assert.ok(!nodetail[0].reasons.some(r=>r.includes('Eligibility')));
 assert.ok(!nodetail[0].reasons.some(r=>r.includes('Award ceiling')));
});

test('feature 1: no keyword, eligibility or size hit means no match, never an invented grant',()=>{
 assert.deepEqual(G.matchAssistant([item({id:'1',title:'Community garden project',agency:'Parks Department'})],input(),{}),[]);
 assert.deepEqual(G.matchAssistant([],input(),{}),[]);
 const closed=G.matchAssistant([item({id:'1',title:'Youth housing',agency:'Parks Department',deadline:'2001-01-01'})],input(),{});
 assert.equal(closed.length,1); // a keyword hit still matches; the deadline reason is simply absent
 assert.ok(!closed[0].reasons.some(r=>r.includes('Closes in')));
});

test('feature 1: at most 25 matches are returned',()=>{
 const items=Array.from({length:30},(_,i)=>item({id:String(1000000+i),title:'Youth housing grant '+(i+1)}));
 assert.equal(G.matchAssistant(items,input(),{}).length,25);
});

test('feature 1: assistant run end to end over the mocked feed',async()=>{
 const kb=require('../netlify/functions/lib/knowledge-base'),F=require('../netlify/functions/lib/free-tools');
 const saved={fetch:global.fetch,rpc:kb.rpc,db:F.db};
 const state={cache:{},calls:[]};
 F.db=async(c,path)=>{const m=path.match(/key=eq\.([^&]+)/);return m&&state.cache[m[1]]?[{body:state.cache[m[1]]}]:[];};
 kb.rpc=async(c,name,p)=>{if(name==='ft_admit')return null;if(name==='ft_cache_put'){state.cache[p.p_key]=p.p_body;return null;}throw Error('Unexpected RPC '+name);};
 global.fetch=async(url,o)=>{const body=JSON.parse(o.body);state.calls.push({url,body});
  if(url===G.SEARCH_URL)return new Response(JSON.stringify({errorcode:0,data:{hitCount:2,oppHits:[
   {id:1234567,number:'TEST-26-001',title:'Youth housing shelter program',agencyName:'Housing Department',openDate:'11/01/2026',closeDate:'12/15/2099',oppStatus:'posted'},
   {id:1234568,number:'TEST-26-002',title:'Community garden project',agencyName:'Parks Department',openDate:'11/01/2026',closeDate:'12/15/2099',oppStatus:'posted'}]}}));
  if(url===G.DETAIL_URL)return new Response(JSON.stringify({errorcode:0,data:{id:1234567,opportunityNumber:'TEST-26-001',opportunityTitle:'Youth housing shelter program',owningAgencyCode:'HD',docType:'synopsis',synopsis:{agencyName:'Housing Department',postingDateStr:'2026-11-01-00-00-00',responseDate:'12/15/2099',awardCeiling:'$200,000',awardFloor:'$50,000',applicantEligibilityDesc:'Eligible applicants: nonprofits.'}}}));
  throw Error('Unexpected URL '+url);};
 try{
  const out=await G.assistant({}, {headers:{'x-nf-client-connection-ip':'192.0.2.1'}}, input({answers:{orgType:'Nonprofit',size:'100k+'}}));
  assert.equal(out.matches.length,1);
  assert.equal(out.matches[0].item.id,'1234567');
  // The detail fetched for scoring carries its ceiling into the match,
  // so a saved match can carry the Amount to the board.
  assert.equal(out.matches[0].item.awardCeiling,200000);
  assert.equal(out.matches[0].item.awardFloor,50000);
  assert.ok(out.matches[0].reasons.some(r=>r.includes('Title matches your words')));
  assert.ok(out.matches[0].reasons.some(r=>r==='Eligibility lists nonprofits'));
  assert.ok(out.matches[0].reasons.some(r=>r.includes('Award ceiling $200,000 is inside your $100k+ band')));
  // E2E #20 (Dec 9, 2026): the suggested project name is the best
  // match's opportunity title, not the first eight words of the
  // description.
  assert.equal(out.suggestedName,'Youth housing shelter program');
  assert.equal(out.matches[0].item.title,'Youth housing shelter program');
 }finally{global.fetch=saved.fetch;kb.rpc=saved.rpc;F.db=saved.db;}
});

test('feature 1 fix: assistant match cards offer award amounts, like feed cards',()=>{
 const src=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');
 const fn=src.match(/function renderAssistantResults\(d\)\{[\s\S]*?\n\}/)[0];
 assert.ok(fn.includes("node('button','Award amounts and eligibility')"));
 assert.ok(fn.includes("item.awardCeiling=d.item.awardCeiling"));
 assert.ok(fn.includes("grantStartLink(item,'Save to My Grants')"));
});

test('feature 5 fix: the sign-in check runs once instead of re-importing the auth client per click',()=>{
 const src=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');
 const fn=src.match(/async function checkSignedIn\(\) \{[\s\S]*?\n\}/)[0];
 // A known session answers immediately; an unknown one shares one
 // in-flight promise and reuses the cached client.
 assert.ok(fn.includes('if (signedIn !== null) return signedIn;'));
 assert.ok(fn.includes('signedInCheckPromise'));
 assert.ok(fn.includes('await supabaseClient()'));
 assert.ok(!fn.includes("import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js"));
 // The client itself is defined above checkSignedIn: the load-time
 // check runs before later declarations evaluate, so a later `let`
 // would be a temporal-dead-zone error on the first call.
 assert.ok(src.indexOf('async function supabaseClient()')<src.indexOf('async function checkSignedIn()'));
});

test('feature 1: migration adds assistant.updated to the pw_commit allowlist and nothing else',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261208000000_pw_commit_assistant_updated.sql',import.meta.url),'utf8');
 const prior=readFileSync(new URL('../supabase/migrations/20261207000000_pw_commit_pipeline_updated.sql',import.meta.url),'utf8');
 const allowlist=s=>s.match(/if p_operation not in \(([^)]*)\)/)[1];
 assert.ok(allowlist(sql).includes("'assistant.updated'"));
 assert.equal(allowlist(sql),allowlist(prior)+",'assistant.updated'");
 const body=s=>s.split('\n').filter(l=>!l.startsWith('--')).join('\n');
 assert.equal(body(sql).replace(allowlist(sql),allowlist(prior)),body(prior));
});

test('feature 1: assistant run is saved on the project and a re-run never touches the pipeline',()=>{
 const fresh=core.initial('Grant X','Org',true);
 assert.equal(fresh.grantAssistant,null);
 const withRun=core.apply(fresh,'assistantRun',{description:'Youth housing in Minnesota',answers:{orgType:'Nonprofit',size:null,fundingUse:null,geography:null},matches:['1234567'],projectName:'Youth housing'},'user-1');
 assert.equal(withRun.grantAssistant.description,'Youth housing in Minnesota');
 assert.deepEqual(withRun.grantAssistant.matches,['1234567']);
 assert.deepEqual(withRun.pipeline,{status:'Considering',deadline:null,tasks:[]});
 const staged=core.apply(withRun,'pipeline',{status:'Application In Progress',deadline:'2026-12-15',tasks:[{title:'Confirm eligibility'}]},'user-1');
 const rerun=core.apply(staged,'assistantRun',{description:'Youth housing in Minnesota, updated',answers:{},matches:['1234568'],projectName:'Youth housing'},'user-1');
 assert.deepEqual(rerun.grantAssistant.matches,['1234568']);
 assert.equal(rerun.pipeline.status,'Application In Progress');
 assert.equal(rerun.pipeline.deadline,'2026-12-15');
 assert.equal(rerun.pipeline.tasks.length,1);
 assert.throws(()=>core.apply(fresh,'assistantRun',{description:'x',answers:{},matches:['not-a-number'],projectName:'X'},'u'),e=>e.status===400);
 assert.throws(()=>core.apply(fresh,'assistantRun',{description:'x',answers:{},matches:Array.from({length:26},()=> '1234567'),projectName:'X'},'u'),e=>e.status===400);
 assert.throws(()=>core.apply(fresh,'assistantRun',{description:'',answers:{},matches:[],projectName:'X'},'u'),e=>e.status===400);
});

// --- Feature 2: funder dossier ---

const D=require('../netlify/functions/lib/funder-dossier');

test('feature 2: fiscal window covers the last three fiscal years ending today, never hardcoded years',()=>{
 assert.deepEqual(D.fiscalWindow(new Date('2026-12-08T00:00:00Z')),{startDate:'2024-10-01',endDate:'2026-12-08',fiscalYears:[2025,2026,2027]});
 assert.deepEqual(D.fiscalWindow(new Date('2026-03-15T00:00:00Z')),{startDate:'2023-10-01',endDate:'2026-03-15',fiscalYears:[2024,2025,2026]});
 assert.deepEqual(D.fiscalWindow(new Date('2026-10-01T00:00:00Z')),{startDate:'2024-10-01',endDate:'2026-10-01',fiscalYears:[2025,2026,2027]});
 assert.deepEqual(D.fiscalWindow(new Date('2026-09-30T00:00:00Z')),{startDate:'2023-10-01',endDate:'2026-09-30',fiscalYears:[2024,2025,2026]});
 assert.equal(D.fiscalLabel({fiscalYears:[2025,2026,2027]}),'fiscal years 2025, 2026, 2027');
});

test('feature 2: USAspending request body uses the grants award-type group, the exact agency name and the fiscal window',()=>{
 const body=D.buildUsaspendingBody('Department of Energy',D.fiscalWindow(new Date('2026-12-08T00:00:00Z')));
 assert.deepEqual(body,{
  filters:{
   time_period:[{start_date:'2024-10-01',end_date:'2026-12-08'}],
   award_type_codes:['02','03','04','05','F001','F002'],
   agencies:[{type:'awarding',tier:'toptier',name:'Department of Energy'}],
  },
  fields:['Award ID','Recipient Name','Award Amount'],
  sort:'Award Amount',order:'desc',page:1,limit:100,
 });
 assert.deepEqual(D.buildUsaspendingCountBody('Department of Energy',D.fiscalWindow(new Date('2026-12-08T00:00:00Z'))),{
  filters:{
   time_period:[{start_date:'2024-10-01',end_date:'2026-12-08'}],
   award_type_codes:['02','03','04','05','F001','F002'],
   agencies:[{type:'awarding',tier:'toptier',name:'Department of Energy'}],
  },
 });
 assert.equal(D.buildUsaspendingBody('Agency',D.fiscalWindow(new Date('2026-12-08T00:00:00Z')),3,'asc').page,3);
 assert.equal(D.buildUsaspendingBody('Agency',D.fiscalWindow(new Date('2026-12-08T00:00:00Z')),3,'asc').order,'asc');
});

test('feature 2: aggregation totals, counts, medians odd and even, and the top five by amount',()=>{
 const rows=(amounts)=>amounts.map((a,i)=>({awardId:'AWD-'+(i+1),recipient:'Recipient '+(i+1),amount:a}));
 const odd=D.aggregateAwards(rows([100,300,200]));
 assert.equal(odd.available,true);assert.equal(odd.totalObligations,600);assert.equal(odd.awardCount,3);assert.equal(odd.medianAward,200);
 assert.deepEqual(odd.topAwards.map(a=>a.amount),[300,200,100]);
 const even=D.aggregateAwards(rows([100,400,200,300]));
 assert.equal(even.totalObligations,1000);assert.equal(even.medianAward,250);
 const seven=D.aggregateAwards(rows([700,100,600,200,500,300,400]));
 assert.equal(seven.topAwards.length,5);assert.deepEqual(seven.topAwards.map(a=>a.amount),[700,600,500,400,300]);
 assert.equal(seven.medianAward,400);
 const single=D.aggregateAwards(rows([4250.5]));
 assert.equal(single.medianAward,4250.5);assert.equal(single.totalObligations,4250.5);
 // Empty input is an available:false shape, never a zero that looks like a fact.
 assert.deepEqual(D.aggregateAwards([]),{available:false,reason:'No grant awards from this agency were found in the period.'});
 assert.equal(D.aggregateAwards(null).available,false);
 assert.equal(D.aggregateAwards([{awardId:'X',recipient:'Y',amount:'not a number'}]).available,false);
 assert.equal(D.aggregateAwards([{awardId:'X',recipient:'Y',amount:50},{awardId:'Z',recipient:'W',amount:NaN}]).awardCount,1);
 assert.deepEqual(D.medianPositions(3),{lo:2,hi:2});
 assert.deepEqual(D.medianPositions(250),{lo:125,hi:126});
 assert.deepEqual(D.medianPositions(1200),{lo:600,hi:601});
 assert.equal(D.normalizeUsaspendingRow({'Award ID':'A-1','Recipient Name':'  Some Org ','Award Amount':1234.5}).recipient,'Some Org');
 assert.equal(D.normalizeUsaspendingRow({'Award ID':'A-1','Recipient Name':'','Award Amount':1234}).recipient,'Recipient not named');
 assert.equal(D.normalizeUsaspendingRow({'Award ID':'A-1','Recipient Name':'Org','Award Amount':'1234'}),null);
});

function dossierDetailFixture(over={}){return {id:1234567,opportunityNumber:'TEST-26-001',opportunityTitle:'Fictional grant opportunity',owningAgencyCode:'FA',docType:'synopsis',synopsis:{synopsisDesc:'<p>Fictional grant synopsis.</p>',agencyName:'Fictional Agency Name',postingDateStr:'2026-11-01-00-00-00',responseDate:'12/15/2099',awardCeiling:'$200,000',awardFloor:'$5,000',applicantEligibilityDesc:'Eligible applicants: nonprofits.'},...over};}
function dossierHarness(){
 const kb=require('../netlify/functions/lib/knowledge-base'),F=require('../netlify/functions/lib/free-tools');
 const saved={fetch:global.fetch,rpc:kb.rpc,db:F.db};
 const state={cache:{},ttlPuts:[],admissions:[],calls:[],usaTotal:3,usaCount:3,usaFail:false,detail:null};
 F.db=async(c,path)=>{const m=path.match(/key=eq\.([^&]+)/);return m&&state.cache[m[1]]?[{body:state.cache[m[1]]}]:[];};
 kb.rpc=async(c,name,p)=>{if(name==='ft_admit'){state.admissions.push(p);return null;}if(name==='ft_cache_put'){state.cache[p.p_key]=p.p_body;return null;}if(name==='ft_cache_put_ttl'){state.ttlPuts.push(p);state.cache[p.p_key]=p.p_body;return null;}throw Error('Unexpected RPC '+name);};
 global.fetch=async(url,o)=>{const body=JSON.parse(o.body);state.calls.push({url,body});
  if(url===G.DETAIL_URL)return new Response(JSON.stringify({errorcode:0,data:state.detail||dossierDetailFixture()}));
  if(url===D.USASPENDING_COUNT_URL){
   if(state.usaFail)return new Response(JSON.stringify({detail:'boom'}),{status:500});
   return new Response(JSON.stringify({results:{contracts:0,direct_payments:0,grants:state.usaCount,idvs:0,loans:0,other:0}}));
  }
  if(url===D.USASPENDING_URL){
   if(state.usaFail)return new Response(JSON.stringify({detail:'boom'}),{status:500});
   // One self-consistent award set: ascending position k holds k*100, so
   // descending page 1 starts at usaTotal*100 and each page holds 100.
   const page=body.page||1,order=body.order||'desc',start=(page-1)*100,rows=[];
   for(let i=start;i<Math.min(start+100,state.usaTotal);i++)rows.push({'Award ID':'AWD-'+(i+1),'Recipient Name':'Recipient '+(i+1),'Award Amount':order==='desc'?(state.usaTotal-i)*100:(i+1)*100});
   return new Response(JSON.stringify({results:rows,page_metadata:{page,hasNext:start+100<state.usaTotal}}));
  }
  throw Error('Unexpected URL '+url);};
 return {state,c:{},e:{headers:{'x-nf-client-connection-ip':'192.0.2.1'}},restore(){global.fetch=saved.fetch;kb.rpc=saved.rpc;F.db=saved.db;}};
}
const DOSSIER_NOW=new Date('2026-12-08T00:00:00Z');

test('feature 2: dossier returns ceiling, floor, eligibility and USAspending history with source and fiscal years',async()=>{
 const h=dossierHarness(),s=h.state;
 try{
  const d=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.equal(d.agency,'Fictional Agency Name');
  assert.equal(d.awardCeiling,200000);assert.equal(d.awardFloor,5000);assert.equal(d.eligibility,'Eligible applicants: nonprofits.');
  const hist=d.history;
  assert.equal(hist.available,true);assert.equal(hist.source,'USAspending API');assert.deepEqual(hist.fiscalYears,[2025,2026,2027]);
  assert.equal(hist.totalObligations,600);assert.equal(hist.awardCount,3);assert.equal(hist.medianAward,200);assert.equal(hist.partial,false);
  assert.deepEqual(hist.topAwards.map(a=>a.amount),[300,200,100]);
  assert.equal(hist.topAwards[0].recipient,'Recipient 1');
  assert.equal(hist.cached,false);
  // USAspending was asked once for the count and once for page 1.
  assert.equal(s.calls.filter(c=>c.url===D.USASPENDING_URL).length,1);
  assert.equal(s.calls.filter(c=>c.url===D.USASPENDING_COUNT_URL).length,1);
  assert.equal(s.calls.filter(c=>c.url===G.DETAIL_URL).length,1);
  // The 24-hour cache write went through ft_cache_put_ttl, not the 1-hour put.
  assert.equal(s.ttlPuts.length,1);assert.equal(s.ttlPuts[0].p_hours,24);
  // One admission per dossier action: the detail admits under the feed
  // kind, and the history step admits nothing of its own, so a dossier
  // click can no longer burn a second admission from the budget.
  assert.deepEqual(s.admissions.map(p=>p.p_kind),['grants']);
  assert.ok(s.admissions.every(p=>p.p_limit===50&&p.p_global===500));
  // A repeat open serves the cached history and re-queries nothing.
  const again=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.equal(again.history.cached,true);assert.equal(again.history.totalObligations,600);
  assert.equal(s.calls.length,3);
  assert.equal(s.ttlPuts.length,1);
 }finally{h.restore();}
});

test('feature 2: a large agency gets exact count and median with partial totals labelled, not invented',async()=>{
 const h=dossierHarness(),s=h.state;
 s.usaTotal=1200;s.usaCount=1200;
 try{
  const d=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  const hist=d.history;
  assert.equal(hist.available,true);assert.equal(hist.partial,true);assert.equal(hist.awardsIncluded,500);
  assert.equal(hist.awardCount,1200);
  // Descending pages 1-5 hold amounts 120000 down to 70100; the median
  // positions 600 and 601 sit on ascending pages 6 and 7 (60000, 60100).
  assert.equal(hist.totalObligations,47525000);
  assert.equal(hist.medianAward,60050);
  assert.deepEqual(hist.topAwards.map(a=>a.amount),[120000,119900,119800,119700,119600]);
  // Pages 2-5 plus the two median pages were fetched; no page 6 desc.
  const awardCalls=s.calls.filter(c=>c.url===D.USASPENDING_URL);
  assert.deepEqual(awardCalls.map(c=>c.body.page+':'+c.body.order),['1:desc','2:desc','3:desc','4:desc','5:desc','6:asc','7:asc']);
 }finally{h.restore();}
});

test('feature 2: USAspending failure degrades to available:false and the detail still renders',async()=>{
 const h=dossierHarness(),s=h.state;
 s.usaFail=true;
 try{
  const d=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.equal(d.awardCeiling,200000);assert.equal(d.eligibility,'Eligible applicants: nonprofits.');
  assert.equal(d.history.available,false);
  assert.match(d.history.reason,/Funder history unavailable right now/);
  assert.ok(!('totalObligations' in d.history));
  // An outage is never cached: the next open re-queries USAspending.
  assert.equal(s.ttlPuts.length,0);
  const callsAfterFirst=s.calls.length;
  await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.ok(s.calls.length>callsAfterFirst);
 }finally{h.restore();}
});

test('feature 2 fix: a failed history step degrades to detail-only, never a failed panel',async()=>{
 const h=dossierHarness(),s=h.state;
 const kb=require('../netlify/functions/lib/knowledge-base'),F=require('../netlify/functions/lib/free-tools');
 const mockRpc=kb.rpc,mockDb=F.db;
 try{
  // The history step performs no ft_admit of its own: a dossier call on
  // a cold cache admits exactly once (the detail admission under
  // 'grants'), even when the history lookup itself fails, and the detail
  // still renders with history honestly marked unavailable.
  s.usaFail=true;
  const d=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.equal(d.agency,'Fictional Agency Name');
  assert.equal(d.awardCeiling,200000);assert.equal(d.awardFloor,5000);assert.equal(d.eligibility,'Eligible applicants: nonprofits.');
  assert.equal(d.history.available,false);
  assert.match(d.history.reason,/Funder history unavailable right now/);
  assert.deepEqual(s.admissions.map(p=>p.p_kind),['grants']);
  // A cache-read blip is a miss, never a failed dossier: the fetch
  // below still runs and history comes back available.
  s.usaFail=false;
  F.db=async()=>{throw Error('cache read failed');};
  const again=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.equal(again.history.available,true);
  assert.equal(again.history.totalObligations,600);
 }finally{kb.rpc=mockRpc;F.db=mockDb;h.restore();}
});

test('feature 2 fix: sub-agency names map to their USAspending top-tier agency',()=>{
 assert.equal(D.topTierAgency('Administration for Children and Families'),'Department of Health and Human Services');
 assert.equal(D.topTierAgency('National Institutes of Health'),'Department of Health and Human Services');
 assert.equal(D.topTierAgency('Office of Fair Housing and Equal Opportunity'),'Department of Housing and Urban Development');
 assert.equal(D.topTierAgency('National Science Foundation'),'National Science Foundation');
 assert.equal(D.topTierAgency('U.S. Geological Survey'),'Department of the Interior');
 assert.equal(D.topTierAgency('  administration for children and families  '),'Department of Health and Human Services');
 // An unmapped name passes through unchanged, so a new or renamed agency
 // never breaks the lookup; it just falls back to the honest no-awards message.
 assert.equal(D.topTierAgency('Fictional Agency Name'),'Fictional Agency Name');
 const body=D.buildUsaspendingBody('Administration for Children and Families',D.fiscalWindow(new Date('2026-12-08T00:00:00Z')));
 assert.equal(body.filters.agencies[0].name,'Department of Health and Human Services');
 assert.equal(D.buildUsaspendingCountBody('National Institutes of Health',D.fiscalWindow(new Date('2026-12-08T00:00:00Z'))).filters.agencies[0].name,'Department of Health and Human Services');
});

test('feature 2 fix: a sub-agency grant queries USAspending under its top-tier agency',async()=>{
 const h=dossierHarness(),s=h.state;
 s.detail=dossierDetailFixture({synopsis:{...dossierDetailFixture().synopsis,agencyName:'Administration for Children and Families'}});
 try{
  const d=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.equal(d.agency,'Administration for Children and Families');
  assert.equal(d.history.available,true);
  const usa=s.calls.filter(c=>c.url===D.USASPENDING_URL);
  assert.equal(usa.length,1);
  assert.equal(usa[0].body.filters.agencies[0].name,'Department of Health and Human Services');
 }finally{h.restore();}
});

test('feature 2 fix: migration adds the grants-dossier admission kind and nothing else',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261208050000_ft_admit_grants_dossier.sql',import.meta.url),'utf8');
 // Based on the latest ft_admit definition (20261120120000), not the
 // older grants one: copying an older allowlist would silently revoke
 // the webs, socrata and dc-pass kinds.
 const prior=readFileSync(new URL('../supabase/migrations/20261120120000_ft_admit_socrata_dc_pass.sql',import.meta.url),'utf8');
 const allowlist=s=>s.match(/if p_kind not in \(([^)]*)\)/)[1];
 assert.ok(allowlist(sql).includes("'grants-dossier'"));
 assert.equal(allowlist(sql),allowlist(prior).replace("'dc-pass'","'dc-pass','grants-dossier'"));
 const body=s=>s.split('\n').filter(l=>!l.startsWith('--')).join('\n');
 assert.equal(body(sql).replace(allowlist(sql),allowlist(prior)),body(prior));
 assert.match(sql,/revoke all on function public\.ft_admit\(text,text,integer,integer\) from public,anon,authenticated/);
 assert.match(sql,/grant execute on function public\.ft_admit\(text,text,integer,integer\) to service_role/);
});

test('feature 2: an unknown agency returns available:false, never zeros',async()=>{
 const h=dossierHarness(),s=h.state;
 s.usaTotal=0;s.usaCount=0;
 try{
  const d=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.equal(d.history.available,false);
  assert.match(d.history.reason,/No grant awards from this agency were found in fiscal years 2025, 2026, 2027/);
  assert.ok(!('totalObligations' in d.history));assert.ok(!('awardCount' in d.history));assert.ok(!('medianAward' in d.history));
  // A genuine no-awards result is a stable fact for the window, so it is cached.
  assert.equal(s.ttlPuts.length,1);
 }finally{h.restore();}
});

test('feature 2: a record with no agency never queries USAspending',async()=>{
 const h=dossierHarness(),s=h.state;
 s.detail=dossierDetailFixture({synopsis:{...dossierDetailFixture().synopsis,agencyName:''}});
 s.detail.owningAgencyCode='';
 try{
  const d=await G.dossier(h.c,h.e,'1234567',DOSSIER_NOW);
  assert.equal(d.agency,'Agency not supplied');
  assert.equal(d.history.available,false);
  assert.match(d.history.reason,/does not name an agency/);
  assert.equal(s.calls.filter(c=>c.url===D.USASPENDING_URL||c.url===D.USASPENDING_COUNT_URL).length,0);
 }finally{h.restore();}
});

test('feature 2: handler routes dossier and rejects unexpected fields',async()=>{
 const h=dossierHarness(),kb=require('../netlify/functions/lib/knowledge-base'),F=require('../netlify/functions/lib/free-tools'),handler=require('../netlify/functions/grants-opportunities').handler;
 const saved={enabled:F.enabled,configuration:kb.configuration};F.enabled=()=>true;kb.configuration=()=>h.c;
 try{
  const res=await handler({httpMethod:'POST',headers:{'x-nf-client-connection-ip':'192.0.2.1'},body:JSON.stringify({action:'dossier',notice:'1234567'})});
  assert.equal(res.statusCode,200);
  assert.equal(JSON.parse(res.body).history.available,true);
  const bad=await handler({httpMethod:'POST',headers:{},body:JSON.stringify({action:'dossier',notice:'1234567',extra:1})});
  assert.equal(bad.statusCode,400);
 }finally{F.enabled=saved.enabled;kb.configuration=saved.configuration;h.restore();}
});

test('feature 2: migration adds ft_cache_put_ttl with an hours-bounded TTL and a service-role-only grant',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261208010000_ft_cache_put_ttl.sql',import.meta.url),'utf8');
 assert.match(sql,/create or replace function public\.ft_cache_put_ttl\(p_key text,p_body jsonb,p_hours integer\)/);
 assert.match(sql,/make_interval\(hours=>p_hours\)/);
 assert.match(sql,/p_hours<1 or p_hours>168/);
 assert.match(sql,/revoke all on function public\.ft_cache_put_ttl\(text,jsonb,integer\) from public,anon,authenticated/);
 assert.match(sql,/grant execute on function public\.ft_cache_put_ttl\(text,jsonb,integer\) to service_role/);
});

test('feature 2: My Grants board card offers the funder dossier for the linked grant',()=>{
 const src=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 // E2E #8 (Dec 9, 2026, phase 2): the board passes its stored agency so
 // the server runs detail and history concurrently.
 assert.ok(src.includes("boardDossierWithRetry(p.grantNotice, p.agency)"));
 assert.ok(src.includes('renderBoardDossier'));
 assert.ok(src.includes('Funder history could not be loaded'));
 // A failed dossier endpoint falls back to a detail call so the panel
 // still renders with history marked unavailable.
 assert.ok(src.includes("call('grants-opportunities',{action:'detail',notice:p.grantNotice})"));
});

// --- Feature 3: My Grants pipeline, ten stages, amount, next task, CSV ---
import {nextPipelineTask,PIPELINE_TASK_TYPES,pipelineTaskType,buildGrantsCsv,csvCell,daysLeft} from '../assets/ui-helpers.mjs';

test('feature 3: the ten stages are accepted on save and the old six map on read',()=>{
 const s=core.initial('Grant X','Org',true);
 // Each old stage reads back as its mapped new stage, except In review,
 // which displays as-is until the user re-stages it.
 const mapped={Considering:'Considering',Drafting:'Application In Progress',Submitted:'Application Submitted',Awarded:'Awarded-Active','Not awarded':'Declined','In review':'In review'};
 for(const [oldStage,mappedStage] of Object.entries(mapped)){
  const stored=core.initial('Grant X','Org',true);
  stored.pipeline={status:oldStage,deadline:null,tasks:[]};
  assert.equal(core.pipelineState(stored).status,mappedStage);
  assert.equal(core.pipelineSummary(stored).status,mappedStage);
  // Reading never rewrites the stored value: it only changes when the
  // user saves the pipeline again.
  assert.equal(stored.pipeline.status,oldStage);
 }
 // The mapping is spelled out in the core, not just in the test.
 assert.deepEqual(core.PIPELINE_STAGE_MAP,{Considering:'Considering',Drafting:'Application In Progress',Submitted:'Application Submitted',Awarded:'Awarded-Active','Not awarded':'Declined'});
 assert.deepEqual(core.PIPELINE_LEGACY_DISPLAY_STATUSES,['In review']);
 // Saving an old stage is rejected; the legacy display alias is rejected
 // too. Saving a mapped new stage works.
 for(const oldStage of Object.keys(mapped)){
  if(oldStage==='Considering')continue;
  assert.throws(()=>core.apply(s,'pipeline',{status:oldStage,deadline:null,tasks:[]},'u'),e=>e.status===400);
 }
 const saved=core.apply(s,'pipeline',{status:'LOI In Progress',deadline:null,tasks:[]},'u');
 assert.equal(saved.pipeline.status,'LOI In Progress');
});

test('feature 3: nextTask is the earliest open task by due date, then creation order',()=>{
 const summary=tasks=>core.pipelineSummary({pipeline:{status:'Considering',deadline:null,tasks}}).nextTask;
 assert.equal(summary([]),null);
 assert.equal(summary([{title:'A',done:true},{title:'B',done:true}]),null);
 // Earliest due date first; done tasks are skipped.
 assert.deepEqual(summary([{title:'Late',due:'2026-12-20'},{title:'Early',due:'2026-12-01'},{title:'Done early',done:true,due:'2026-11-01'}]),{title:'Early',due:'2026-12-01',type:'General'});
 // No due date sorts last, in creation order.
 assert.deepEqual(summary([{title:'No date first'},{title:'Dated',due:'2026-12-01'},{title:'No date second'}]),{title:'Dated',due:'2026-12-01',type:'General'});
 assert.deepEqual(summary([{title:'First undated'},{title:'Second undated'}]),{title:'First undated',due:null,type:'General'});
 // Same due date keeps creation order.
 assert.deepEqual(summary([{title:'First',due:'2026-12-01'},{title:'Second',due:'2026-12-01'}]),{title:'First',due:'2026-12-01',type:'General'});
 // The client helper follows the same rule as the server summary.
 assert.deepEqual(nextPipelineTask([{title:'Late',due:'2026-12-20'},{title:'Early',due:'2026-12-01'}]),{title:'Early',due:'2026-12-01',type:'General'});
 assert.equal(nextPipelineTask([{title:'A',done:true}]),null);
 assert.equal(nextPipelineTask(null),null);
});

test('feature 3: pipelineSummary amount is the ceiling or null, never guessed',()=>{
 const s=core.initial('Grant X','Org',true);
 assert.equal(core.pipelineSummary(s).amount,null);
 s.grantAwardCeiling=200000;
 assert.equal(core.pipelineSummary(s).amount,200000);
 s.grantAwardCeiling=0;
 assert.equal(core.pipelineSummary(s).amount,0);
 // A damaged stored value reads back as null, never as a number.
 s.grantAwardCeiling='200000';
 assert.equal(core.pipelineSummary(s).amount,null);
 s.grantAwardCeiling=-5;
 assert.equal(core.pipelineSummary(s).amount,null);
});

test('feature 3: grantAwardCeiling validation in settings',()=>{
 const base={title:'Grant X',company:'Org',accent:'#1d4ed8'};
 const s=core.initial('Grant X','Org',true);
 assert.equal(core.apply(s,'settings',{...base,grantAwardCeiling:250000},'u').grantAwardCeiling,250000);
 assert.equal(core.apply(s,'settings',{...base,grantAwardCeiling:0},'u').grantAwardCeiling,0);
 assert.equal(core.apply(s,'settings',{...base,grantAwardCeiling:250000.5},'u').grantAwardCeiling,250000.5);
 // Null clears it; leaving it out leaves it alone.
 assert.equal(core.apply(s,'settings',{...base,grantAwardCeiling:null},'u').grantAwardCeiling,null);
 const kept=core.apply(core.apply(s,'settings',{...base,grantAwardCeiling:250000},'u'),'settings',{...base},'u');
 assert.equal(kept.grantAwardCeiling,250000);
 for(const bad of [-1,'250000',NaN,Infinity,{},[]])assert.throws(()=>core.apply(s,'settings',{...base,grantAwardCeiling:bad},'u'),e=>e.status===400);
 // Turning a project back into an RFP clears the ceiling with the notice.
 const cleared=core.apply(core.apply(s,'settings',{...base,grantAwardCeiling:250000},'u'),'settings',{...base,grant:false},'u');
 assert.equal(cleared.grantAwardCeiling,null);
 assert.equal(cleared.grantNotice,null);
});

test('feature 3: settings endpoint accepts grantAwardCeiling',()=>{
 const src=readFileSync(new URL('../netlify/functions/proposals.js',import.meta.url),'utf8');
 assert.ok(src.includes("'grantAwardCeiling'"));
});

test('feature 3: CSV cells escape quotes, commas and newlines',()=>{
 assert.equal(csvCell('plain'),'plain');
 assert.equal(csvCell('with, comma'),'"with, comma"');
 assert.equal(csvCell('with "quote"'),'"with ""quote"""');
 assert.equal(csvCell('line one\nline two'),'"line one\nline two"');
 assert.equal(csvCell(null),'');
 assert.equal(csvCell(undefined),'');
 assert.equal(csvCell(200000),'200000');
 assert.equal(csvCell(0),'0');
});

test('feature 3: CSV builder exports exactly the filtered rows with nine columns',()=>{
 const left=daysLeft('2026-12-15');
 const rows=[
  {title:'Grant X',agency:'Fictional Agency Name',grantNotice:'123456',pipeline:{status:'Application In Progress',deadline:'2026-12-15',done:1,total:2,amount:200000,nextTask:{title:'Write LOI, draft 2',due:'2026-12-01'}}},
  {title:'Grant Y, "quoted"',agency:'',grantNotice:'',pipeline:{status:'Considering',deadline:null,done:0,total:0,amount:null,nextTask:null}},
 ];
 const csv=buildGrantsCsv(rows);
 assert.ok(csv.startsWith('\uFEFF'));
 assert.ok(csv.endsWith('\r\n'));
 const lines=csv.slice(1,-2).split('\r\n');
 assert.equal(lines.length,3);
 assert.equal(lines[0],'Title,Agency,Opportunity number,Stage,Close date,Days left,Amount,Next task,Tasks done/total');
 assert.equal(lines[1],'Grant X,Fictional Agency Name,123456,Application In Progress,2026-12-15,'+left+',200000,"Write LOI, draft 2 (due 2026-12-01)",1/2');
 assert.equal(lines[2],'"Grant Y, ""quoted""",,,Considering,,,,,0/0');
 // An empty board exports the header only, and a missing pipeline reads
 // as a blank row, never as an error.
 assert.equal(buildGrantsCsv([]),'\uFEFFTitle,Agency,Opportunity number,Stage,Close date,Days left,Amount,Next task,Tasks done/total\r\n');
 const blank=buildGrantsCsv([{title:'Grant Z'}]).slice(1,-2).split('\r\n');
 assert.equal(blank[1],'Grant Z,,,,,,,,0/0');
});

test('feature 3 fix: creating a grant project from a feed link fetches the detail once when the ceiling did not travel on the link',()=>{
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 // The creation flow fetches the detail exactly when the link carried no
 // ceiling, stores only the feed-stated ceiling, and never lets a failed
 // fetch block creation.
 assert.ok(ws.includes("settingsFields.grantAwardCeiling===undefined"));
 assert.ok(ws.includes("call('grants-opportunities',{action:'detail',notice})"));
 assert.ok(ws.includes("typeof value==='number'&&Number.isFinite(value)&&value>=0"));
 assert.ok(ws.includes('Ceiling stays blank; see above.'));
});

test('feature 3 fix: CSV Amount column carries the ceiling once pipelineSummary carries it',()=>{
 const s=core.initial('Grant X','Org',true);
 assert.equal(core.pipelineSummary(s).amount,null);
 const saved=core.apply(s,'settings',{title:'Grant X',company:'Org',accent:'#1d4ed8',grantAwardCeiling:200000},'u');
 const amount=core.pipelineSummary(saved).amount;
 assert.equal(amount,200000);
 const csv=buildGrantsCsv([{title:'Grant X',agency:'Fictional Agency Name',grantNotice:'123456',pipeline:{status:'Considering',deadline:null,done:0,total:0,amount,nextTask:null}}]);
 const lines=csv.slice(1,-2).split('\r\n');
 assert.equal(lines.length,2);
 assert.equal(lines[1],'Grant X,Fictional Agency Name,123456,Considering,,,200000,,0/0');
 // And a project with no ceiling still exports a blank Amount, never a guess.
 const blank=buildGrantsCsv([{title:'Grant Y',agency:'',grantNotice:'',pipeline:{status:'Considering',deadline:null,done:0,total:0,amount:core.pipelineSummary(core.initial('Grant Y','Org',true)).amount,nextTask:null}}]);
 assert.equal(blank.slice(1,-2).split('\r\n')[1],'Grant Y,,,Considering,,,,,0/0');
});

test('feature 3: board and Pipeline card show amount and next task, and the stage filter offers the ten',()=>{
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 assert.ok(ws.includes("const PIPELINE_STATUSES=['Considering','Planned','LOI In Progress','LOI Submitted','Application In Progress','Application Submitted','Declined','Abandoned','Awarded-Active','Awarded-Closed']"));
 assert.ok(ws.includes("PIPELINE_STAGE_MAP={Considering:'Considering',Drafting:'Application In Progress',Submitted:'Application Submitted',Awarded:'Awarded-Active','Not awarded':'Declined'}"));
 assert.ok(ws.includes("if(typeof pl.amount==='number')c.append(node('p','Amount: '+boardMoney(pl.amount)))"));
 assert.ok(ws.includes("if(pl.nextTask)c.append(node('p','Next task: '+pl.nextTask.type+' · '+pl.nextTask.title"));
 // Fix 3: blank values render as visible "not stated"/"none" lines, so a
 // missing amount or task is distinguishable from a broken board.
 assert.ok(ws.includes("else c.append(node('p','Amount: not stated'))"));
 assert.ok(ws.includes("else c.append(node('p','Next task: none'))"));
 assert.ok(ws.includes("Award ceiling (USD)"));
 assert.ok(ws.includes("grantAwardCeiling:value"));
 assert.ok(ws.includes("nextPipelineTask(pl.tasks)"));
 assert.ok(ws.includes("buildGrantsCsv(boardFiltered)"));
 assert.ok(ws.includes("params.get('ceiling')"));
 assert.ok(ws.includes('settingsFields.grantAwardCeiling=value'));
 const html=readFileSync(new URL('../workspace.html',import.meta.url),'utf8');
 for(const stage of core.PIPELINE_STATUSES)assert.ok(html.includes('<option>'+stage+'</option>'),stage);
 assert.ok(!html.includes('<option>Drafting</option>'));
 assert.ok(!html.includes('<option>In review</option>'));
 assert.ok(!html.includes('<option>Submitted</option>'));
 assert.ok(!html.includes('<option>Awarded</option>'));
 assert.ok(!html.includes('<option>Not awarded</option>'));
 assert.ok(html.includes('id="grants-csv"'));
 assert.ok(html.includes('Download CSV'));
});

test('feature 3: no migration is needed for the stage change',()=>{
 // pw_commit allowlists save operations, never stage values: the latest
 // definition carries no stage name, and stages live in state JSON.
 const sql=readFileSync(new URL('../supabase/migrations/20261208000000_pw_commit_assistant_updated.sql',import.meta.url),'utf8');
 const allowlist=sql.match(/if p_operation not in \(([^)]*)\)/)[1];
 for(const stage of [...core.PIPELINE_STATUSES,'Drafting','In review','Submitted','Awarded','Not awarded'])assert.ok(!allowlist.includes("'"+stage+"'"),stage);
});

// --- Feature 4: typed tasks and deadline reminders (7/3/1 days) ---

test('feature 4: the twelve task types are the scope list, in order, on server and client',()=>{
 assert.deepEqual(core.PIPELINE_TASK_TYPES,['Full Proposal','LOI','Report','Cultivation','Application','Payment Request','Contract/Agreement','Site Visit','Communications','Event','General','Other']);
 assert.deepEqual(PIPELINE_TASK_TYPES,core.PIPELINE_TASK_TYPES);
 assert.equal(core.pipelineTaskType('LOI'),'LOI');
 assert.equal(core.pipelineTaskType('Contract/Agreement'),'Contract/Agreement');
 assert.equal(pipelineTaskType('Site Visit'),'Site Visit');
 // A missing or damaged type reads back as General, never as blank.
 assert.equal(core.pipelineTaskType(undefined),'General');
 assert.equal(core.pipelineTaskType(null),'General');
 assert.equal(core.pipelineTaskType('Urgent'),'General');
 assert.equal(pipelineTaskType('Urgent'),'General');
});

test('feature 4: pipeline save accepts all twelve types, defaults a missing type to General, rejects an unknown type',()=>{
 const s=core.initial('Grant X','Org',true);
 for(const type of core.PIPELINE_TASK_TYPES){
  const saved=core.apply(s,'pipeline',{status:'Considering',deadline:null,tasks:[{title:'Do it',type}]},'u');
  assert.equal(saved.pipeline.tasks[0].type,type);
 }
 const missing=core.apply(s,'pipeline',{status:'Considering',deadline:null,tasks:[{title:'Old task'}]},'u');
 assert.equal(missing.pipeline.tasks[0].type,'General');
 const nulled=core.apply(s,'pipeline',{status:'Considering',deadline:null,tasks:[{title:'Old task',type:null}]},'u');
 assert.equal(nulled.pipeline.tasks[0].type,'General');
 // E2E #2 (Dec 9, 2026): an unknown task type no longer rejects the whole
 // pipeline save (one stale/legacy-typed task used to poison even a
 // stage-only save, so the stage change silently failed). It normalizes
 // to General, the same as the read path already did.
 for(const bad of ['Urgent','full proposal','LOI ',123,{}]){const saved=core.apply(s,'pipeline',{status:'Considering',deadline:null,tasks:[{title:'Do it',type:bad}]},'u');assert.equal(saved.pipeline.tasks[0].type,'General');}
 // A task saved before this PR (no type) reads back as General through
 // the state normalizer and the summary, without rewriting the stored task.
 const stored=core.initial('Grant X','Org',true);
 stored.pipeline={status:'Considering',deadline:null,tasks:[{title:'Old task',done:false,due:null}]};
 assert.equal(core.pipelineState(stored).tasks[0].type,'General');
 assert.equal(core.pipelineSummary(stored).nextTask.type,'General');
 assert.equal('type' in stored.pipeline.tasks[0],false);
 stored.pipeline.tasks[0].type='Bogus';
 assert.equal(core.pipelineState(stored).tasks[0].type,'General');
});

test('feature 4: the next task carries its type, still ordered by due date then creation order',()=>{
 const summary=tasks=>core.pipelineSummary({pipeline:{status:'Considering',deadline:null,tasks}}).nextTask;
 assert.deepEqual(summary([{title:'Late',type:'Report',due:'2026-12-20'},{title:'Early',type:'LOI',due:'2026-12-01'}]),{title:'Early',due:'2026-12-01',type:'LOI'});
 assert.deepEqual(summary([{title:'Undated',type:'Cultivation'}]),{title:'Undated',due:null,type:'Cultivation'});
 // The client helper follows the same rule as the server summary.
 assert.deepEqual(nextPipelineTask([{title:'Late',type:'Report',due:'2026-12-20'},{title:'Early',type:'LOI',due:'2026-12-01'}]),{title:'Early',due:'2026-12-01',type:'LOI'});
 assert.equal(nextPipelineTask([{title:'Done',type:'LOI',done:true}]),null);
});

test('feature 4: board and Pipeline card show and set the type, and the notifications list labels grant reminders',()=>{
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 // The Pipeline card shows each task type, offers a per-task type select,
 // and offers a type select on the add-task form (default General).
 assert.ok(ws.includes("const label=node('span',t.type+' · '+t.title"));
 assert.ok(ws.includes("typeSel.setAttribute('aria-label','Task type for '+t.title)"));
 assert.ok(ws.includes("for(const ty of PIPELINE_TASK_TYPES)typeSel.append(new Option(ty,ty))"));
 assert.ok(ws.includes("{...x,type:typeSel.value}"));
 assert.ok(ws.includes("select(addTask,'Task type',PIPELINE_TASK_TYPES,'General')"));
 // E2E #16 (Dec 9, 2026, phase 2): the add-task form now captures its
 // fields by reference (title, type, due date, assignee, reminder)
 // instead of re-querying the form, and the created task carries all of
 // them. The old re-query shape is gone with the double-click trap it
 // fed: a queued second submit ran against the rebuilt, empty form.
 assert.ok(ws.includes("type:addType.value"));
 assert.ok(ws.includes("due:addDue.value||null,assignee:addAssignee.value||null,reminderDays:addReminder.value===''?null:Number(addReminder.value)"));
 // The board Next Task line and the card Next Task line show the type.
 assert.ok(ws.includes("'Next task: '+pl.nextTask.type+' · '+pl.nextTask.title"));
 assert.ok(ws.includes("'Next task: '+nextTask.type+' · '+nextTask.title"));
 // A grant close-date reminder is labelled as one in the notifications list.
 assert.ok(ws.includes("n.kind==='grant-due'?'Grant close date reminder'"));
 // The org-level toggle sits beside the per-project email preference,
 // calls the grantReminders action, and is editable only for org
 // owners/editors; other members see the current setting as text.
 assert.ok(ws.includes("form(parent,'Grant deadline reminders'"));
 assert.ok(ws.includes("api({action:'grantReminders',orgId:view.project.org_id,enabled:grantOpt.checked})"));
 assert.ok(ws.includes("Send grant close date reminders for this organization (7, 3 and 1 days before the close date, plus a close date passed notice)"));
 assert.ok(ws.includes("if(['owner','editor'].includes(orgEntry.role))"));
 assert.ok(ws.includes("Grant deadline reminders for this organization are '+(grantOn?'on':'off')"));
 assert.ok(ws.includes("orgEntry.kb_organizations.grant_reminders_enabled"));
});

test('feature 4: migration adds the org toggle column, default on, and the toggle function',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261208020000_pw_reminders_grant_deadlines.sql',import.meta.url),'utf8');
 assert.match(sql,/alter table public\.kb_organizations add column grant_reminders_enabled boolean not null default true;/);
 assert.match(sql,/create function public\.pw_grant_reminders\(p_org uuid,p_user uuid,p_enabled boolean\) returns void/);
 assert.match(sql,/perform public\.kb_require\(p_org,p_user,array\['owner','editor'\]\);/);
 assert.match(sql,/update public\.kb_organizations set grant_reminders_enabled=p_enabled where id=p_org;/);
 assert.match(sql,/revoke all on function public\.pw_grant_reminders\(uuid,uuid,boolean\) from public,anon,authenticated;/);
 assert.match(sql,/grant execute on function public\.pw_grant_reminders\(uuid,uuid,boolean\) to service_role;/);
});

test('feature 4: migration extends pw_reminders with 7/3/1-day and passed grant reminders, keeping the old due-date insert',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261208020000_pw_reminders_grant_deadlines.sql',import.meta.url),'utf8');
 const old=readFileSync(new URL('../supabase/migrations/20261023160000_integrated_proposal_workspace.sql',import.meta.url),'utf8');
 // The original due-date insert is preserved verbatim.
 assert.ok(sql.includes("select p.id,m.user_id,'due:'||(x.item->>'id')||':'||day,'reminder'"));
 assert.ok(sql.includes("where p.archived_at is null and x.item->>'dueAt'<=day and x.item->>'status' not in ('approved','Compliant')"));
 assert.ok(sql.includes("order by p.id,x.item->>'id',m.user_id limit 500 on conflict(project_id,user_id,event_key) do nothing;"));
 // The old function returned only the due-date count; the new one sums all three inserts.
 assert.ok(!sql.includes("get diagnostics affected=row_count;return affected;"));
 assert.equal((sql.match(/get diagnostics inserted=row_count;affected:=affected\+inserted;/g)||[]).length,3);
 assert.ok(sql.includes("return affected;"));
 // Grant inserts: one row per threshold per grant per member, gated on
 // the org toggle, grant projects only, close date only.
 assert.ok(sql.includes("'grant-due:'||p.id||':'||t.days,'grant-due'"));
 assert.ok(sql.includes("cross join (values (7),(3),(1)) t(days)"));
 assert.ok(sql.includes("((p.state->'pipeline'->>'deadline')::date - day::date)=t.days"));
 assert.ok(sql.includes("'grant-due:'||p.id||':passed','grant-due'"));
 assert.ok(sql.includes("((p.state->'pipeline'->>'deadline')::date - day::date)<0"));
 assert.ok(sql.includes("(p.state->>'grant')::boolean is true"));
 assert.ok(sql.includes("coalesce(o.grant_reminders_enabled,true)"));
 // Dedupe: the same threshold is never inserted twice for a grant, even
 // if the close date is edited after it was sent.
 assert.ok(sql.includes("and not exists(select 1 from public.pw_notifications n where n.project_id=p.id and n.user_id=m.user_id and n.event_key='grant-due:'||p.id||':'||t.days)"));
 assert.ok(sql.includes("and not exists(select 1 from public.pw_notifications n where n.project_id=p.id and n.user_id=m.user_id and n.event_key='grant-due:'||p.id||':passed')"));
 assert.ok(sql.includes("order by p.id,m.user_id,t.days limit 500 on conflict(project_id,user_id,event_key) do nothing;"));
 assert.ok(sql.includes("order by p.id,m.user_id limit 500 on conflict(project_id,user_id,event_key) do nothing;"));
 // A damaged stored close date cannot fail the whole reminder run.
 assert.ok(sql.includes("(p.state->'pipeline'->>'deadline') ~ '^\\d{4}-\\d{2}-\\d{2}$'"));
 // Reminders are created by the scheduled function, not by a workspace
 // save: the migration does not redefine pw_commit or its allowlist.
 assert.ok(!sql.includes('create or replace function public.pw_commit'));
 assert.ok(!sql.includes("p_operation not in")); 
 // The function is redefined, not newly granted: create or replace keeps
 // the service-role-only grant from the original migration.
 assert.ok(sql.includes("create or replace function public.pw_reminders() returns integer"));
 assert.ok(old.includes("create function public.pw_reminders() returns integer"));
});

test('feature 4: grantReminders action saves the org toggle without loading a project',async()=>{
 const env={...process.env};
 process.env.PROPOSAL_WORKSPACE_ENABLED='true';
 const S=require('../netlify/functions/lib/proposal-service');
 const originalConfig=S.kb.configuration,originalAuth=S.kb.authenticate,originalRpc=S.rpc;
 S.kb.configuration=()=>({});S.kb.authenticate=async()=>({user:{id:'11111111-1111-4111-8111-111111111111'},token:'test'});
 const calls=[];
 S.rpc=async(c,name,args)=>{calls.push({name,args});return null;};
 const createHandler=require('../netlify/functions/proposals').createHandler;
 try{
  const on=await createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:true})});
  assert.equal(on.statusCode,200);
  assert.deepEqual(JSON.parse(on.body),{saved:true,enabled:true});
  const off=await createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:false})});
  assert.equal(off.statusCode,200);
  assert.deepEqual(JSON.parse(off.body),{saved:true,enabled:false});
  // Only the admit check and the toggle RPC ran: no project was loaded.
  assert.deepEqual(calls.map(c=>c.name),['admit','grant_reminders','admit','grant_reminders']);
  assert.deepEqual(calls[1].args,{p_org:'22222222-2222-4222-8222-222222222222',p_user:'11111111-1111-4111-8111-111111111111',p_enabled:true});
  assert.equal(calls[3].args.p_enabled,false);
  // A non-boolean toggle value and an unexpected field are rejected.
  const bad=await createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:'yes'})});
  assert.equal(bad.statusCode,400);
  const extra=await createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:true,projectId:'33333333-3333-4333-8333-333333333333'})});
  assert.equal(extra.statusCode,400);
 }finally{S.kb.configuration=originalConfig;S.kb.authenticate=originalAuth;S.rpc=originalRpc;process.env=env;}
});

test('notification prefs: toggle actions reach the pw_ database functions through S.rpc (Dec 9, 2026)',async()=>{
 // Root-cause check, not a rename: proposals.js calls S.rpc with the
 // UNPREFIXED names 'grant_reminders' / 'proposal_followups', and
 // proposal-service.js:12 prefixes every S.rpc name with 'pw_' before
 // calling kb.rpc, so the wire call is rpc/pw_grant_reminders and
 // rpc/pw_proposal_followups — the functions the migrations define.
 // Renaming the S.rpc calls to the pw_ names would double-prefix them
 // (rpc/pw_pw_grant_reminders, which does not exist) and break both
 // toggles. This test pins the full chain at the kb.rpc boundary.
 const env={...process.env};
 process.env.PROPOSAL_WORKSPACE_ENABLED='true';
 const S=require('../netlify/functions/lib/proposal-service');
 const originalConfig=S.kb.configuration,originalAuth=S.kb.authenticate,originalRpc=S.kb.rpc;
 S.kb.configuration=()=>({});S.kb.authenticate=async()=>({user:{id:'11111111-1111-4111-8111-111111111111'},token:'test'});
 const calls=[];
 S.kb.rpc=async(c,name,args)=>{calls.push({name,args});return null;};
 const createHandler=require('../netlify/functions/proposals').createHandler;
 const post=body=>createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
 try{
  const on=await post({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:true});
  assert.equal(on.statusCode,200);
  assert.deepEqual(JSON.parse(on.body),{saved:true,enabled:true});
  const off=await post({action:'proposalFollowups',orgId:'22222222-2222-4222-8222-222222222222',enabled:false});
  assert.equal(off.statusCode,200);
  assert.deepEqual(JSON.parse(off.body),{saved:true,enabled:false});
  // Admit first, then the toggle — both with the pw_ prefix applied
  // by S.rpc, and the exact (p_org, p_user, p_enabled) args the
  // migration functions accept.
  assert.deepEqual(calls.map(c=>c.name),['pw_admit','pw_grant_reminders','pw_admit','pw_proposal_followups']);
  assert.deepEqual(calls[1].args,{p_org:'22222222-2222-4222-8222-222222222222',p_user:'11111111-1111-4111-8111-111111111111',p_enabled:true});
  assert.deepEqual(calls[3].args,{p_org:'22222222-2222-4222-8222-222222222222',p_user:'11111111-1111-4111-8111-111111111111',p_enabled:false});
 }finally{S.kb.configuration=originalConfig;S.kb.authenticate=originalAuth;S.kb.rpc=originalRpc;process.env=env;}
});

test('notification prefs: guard against the double-prefix rename (Dec 9, 2026)',()=>{
 const src=readFileSync(new URL('../netlify/functions/proposals.js',import.meta.url),'utf8');
 const service=readFileSync(new URL('../netlify/functions/lib/proposal-service.js',import.meta.url),'utf8');
 const followups=readFileSync(new URL('../netlify/functions/lib/proposal-followups.js',import.meta.url),'utf8');
 // S.rpc prefixes 'pw_' itself (proposal-service.js:12), so callers
 // must pass the unprefixed names — a pw_ name here would reach the
 // database as pw_pw_* and 404.
 assert.ok(src.includes("S.rpc(config,'grant_reminders'"));
 assert.ok(src.includes("S.rpc(config,'proposal_followups'"));
 assert.ok(!src.includes("S.rpc(config,'pw_grant_reminders'"));
 assert.ok(!src.includes("S.rpc(config,'pw_proposal_followups'"));
 assert.ok(!/S\.rpc\(config,'pw_/.test(src));
 assert.ok(!src.includes('pw_pw_'));
 assert.ok(!service.includes('pw_pw_'));
 assert.ok(!followups.includes('pw_pw_'));
 // No direct kb.rpc call (which does NOT prefix) uses the unprefixed
 // names either: kb.rpc callers pass the full function name.
 assert.ok(!/kb\.rpc\(config,'(grant_reminders|proposal_followups)'/.test(src));
 assert.ok(!/kb\.rpc\(config,'(grant_reminders|proposal_followups)'/.test(followups));
 // The pw_ functions accept exactly what the toggles pass.
 const sql=readFileSync(new URL('../supabase/migrations/20261209030000_proposal_followups.sql',import.meta.url),'utf8');
 assert.match(sql,/create function public\.pw_proposal_followups\(p_org uuid, p_user uuid, p_enabled boolean\) returns void/);
 assert.match(sql,/perform public\.kb_require\(p_org, p_user, array\['owner', 'editor'\]\);/);
 assert.match(sql,/update public\.kb_organizations set proposal_followups_enabled = p_enabled where id = p_org;/);
});

test('feature 4: organizations list carries the grant reminders toggle, and no new cron schedule is added',()=>{
 const src=readFileSync(new URL('../netlify/functions/knowledge.js',import.meta.url),'utf8');
 assert.ok(src.includes('kb_organizations(id,name,website,grant_reminders_enabled,proposal_followups_enabled)'));
 const toml=readFileSync(new URL('../netlify.toml',import.meta.url),'utf8');
 // The hourly workspace-reminders schedule is the only reminder schedule;
 // no new scheduled function is added for grant reminders.
 assert.ok(toml.includes('[functions."workspace-reminders-scheduled"]'));
 assert.ok(!toml.includes('grant-reminders-scheduled'));
 assert.ok(!toml.includes('proposal-followups-scheduled'));
});

// --- Feature 5: saved searches and email alerts for new matches ---

const A = require('../netlify/functions/lib/grant-alerts');

test('feature 5: saved search validation defaults the sort, keeps geography, rejects bad input',()=>{
 assert.deepEqual(A.normalizeSavedSearch({name:'  Youth housing  ',keyword:'housing',filters:{}}),{name:'Youth housing',keyword:'housing',filters:{sort:'posted',geography:null}});
 assert.deepEqual(A.normalizeSavedSearch({name:'X',keyword:'',filters:{sort:'deadline',geography:{kind:'state',place:' Minnesota '}}}),{name:'X',keyword:'',filters:{sort:'deadline',geography:{kind:'state',place:'Minnesota'}}});
 // Nationwide never keeps a place: the place field is meaningless there.
 assert.deepEqual(A.normalizeSavedSearchFilters({geography:{kind:'nationwide',place:'Minnesota'}}),{sort:'posted',geography:{kind:'nationwide',place:null}});
 assert.deepEqual(A.normalizeSavedSearchFilters(),{sort:'posted',geography:null});
 assert.deepEqual(A.normalizeSavedSearchFilters({geography:'county'}),{sort:'posted',geography:{kind:'county',place:null}});
 assert.equal(A.normalizeSearchName('  Loose ends  '),'Loose ends');
 for(const bad of [
  {name:'',keyword:''},{name:'   ',keyword:''},{name:'x'.repeat(201),keyword:''},{name:123,keyword:''},
  {name:'X',keyword:'x'.repeat(101)},{name:'X',keyword:'bad\nkeyword'},{name:'X',keyword:'',filters:{sort:'recent'}},
  {name:'X',keyword:'',filters:{sort:'posted',geography:'planet'}},{name:'X',keyword:'',filters:{sort:'posted',geography:{kind:'state',place:'x'.repeat(201)}}},
  {name:'X',keyword:'',filters:{surprise:true}},{name:'X',keyword:'',filters:[]},
 ])assert.throws(()=>A.normalizeSavedSearch(bad),e=>e.status===400);
 assert.throws(()=>A.normalizeSearchName(''),e=>e.status===400);
 assert.throws(()=>A.normalizeSearchName('x'.repeat(201)),e=>e.status===400);
});

test('feature 5: new matches are compared by opportunity number against the previous run',()=>{
 const items=[
  {id:'1',number:'OPP-1',title:'A',agency:'Agency',deadline:'2099-01-01',url:'https://www.grants.gov/search-results-detail/1'},
  {id:'2',number:'OPP-2',title:'B',agency:'Agency',deadline:null,url:'https://www.grants.gov/search-results-detail/2'},
  {id:'3',number:'OPP-3',title:'C',agency:'Agency',deadline:'2099-02-01',url:'https://www.grants.gov/search-results-detail/3'},
 ];
 assert.deepEqual(A.newMatches(items,[]).map(x=>x.number),['OPP-1','OPP-2','OPP-3']);
 assert.deepEqual(A.newMatches(items,['OPP-1','OPP-3']).map(x=>x.number),['OPP-2']);
 assert.deepEqual(A.newMatches(items,['OPP-1','OPP-2','OPP-3']),[]);
 // A damaged stored list reads as empty, never as an error; an item
 // without a number is never a match.
 assert.deepEqual(A.newMatches(items,null).map(x=>x.number),['OPP-1','OPP-2','OPP-3']);
 assert.deepEqual(A.newMatches([...items,{id:'4',title:'No number'}],['OPP-1']).map(x=>x.number),['OPP-2','OPP-3']);
 assert.deepEqual(A.newMatches(null,[]),[]);
});

test('feature 5: alert email lists at most ten matches with title, agency, close date and link',()=>{
 const origin='https://www.tendercrestai.com';
 const one=[{number:'OPP-1',title:'Youth housing grant',agency:'Housing Department',deadline:'2099-12-15',url:'https://www.grants.gov/search-results-detail/1234567'}];
 const email=A.buildAlertEmail({name:'Youth housing',keyword:'housing'},one,origin);
 assert.equal(email.subject,'TenderCrest AI: 1 new grant for "Youth housing"');
 assert.ok(email.text.includes('1 new grant matched your saved search "Youth housing".'));
 assert.ok(email.text.includes('Youth housing grant (Housing Department) - Close date: 2099-12-15 - https://www.grants.gov/search-results-detail/1234567'));
 assert.ok(email.text.includes('See the full results: https://www.tendercrestai.com/opportunities/grants?keyword=housing'));
 assert.ok(email.text.includes('Pause this search or change its frequency on the Grants.gov feed. You can also turn off grant email alerts for this organization in the project Overview: https://www.tendercrestai.com/workspace.html'));
 assert.ok(!email.subject.includes('—')&&!email.text.includes('—'));
 // No close date is stated as such, never invented.
 const nodate=A.buildAlertEmail({name:'All',keyword:''},[{number:'OPP-2',title:'Grant B',agency:'Agency',deadline:null,url:'https://example.invalid/b'}],origin);
 assert.ok(nodate.text.includes('Close date not stated'));
 assert.ok(nodate.text.includes('See the full results: https://www.tendercrestai.com/opportunities/grants'));
 // Twelve new matches: ten listed, the rest behind the full-results link.
 const twelve=Array.from({length:12},(_,i)=>({number:'OPP-'+(i+1),title:'Grant '+(i+1),agency:'Agency',deadline:'2099-12-15',url:'https://www.grants.gov/search-results-detail/'+(1000000+i)}));
 const big=A.buildAlertEmail({name:'Broad',keyword:'grant'},twelve,origin);
 assert.equal(big.subject,'TenderCrest AI: 12 new grants for "Broad"');
 assert.ok(big.text.includes('Grant 10 (Agency)'));
 assert.ok(!big.text.includes('Grant 11 (Agency)'));
 assert.ok(big.text.includes('And 2 more new matches. See the full results: https://www.tendercrestai.com/opportunities/grants?keyword=grant'));
});

test('feature 5: migration creates grant_saved_searches with the scope columns, RLS service-only, and the 20 cap',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261208030000_grant_saved_searches.sql',import.meta.url),'utf8');
 assert.match(sql,/create table public\.grant_saved_searches \(/);
 for(const col of ['id uuid primary key default gen_random_uuid()','org_id uuid not null references public\\.kb_organizations\\(id\\) on delete cascade','user_id uuid not null references auth\\.users\\(id\\)','name text not null check\\(length\\(btrim\\(name\\)\\) between 1 and 200\\)',"keyword text not null default '' check\\(length\\(keyword\\) <= 100\\)","filters jsonb not null default '\\{\\}' check\\(jsonb_typeof\\(filters\\) = 'object'\\)",'created_at timestamptz not null default now()','last_run_at timestamptz',"last_seen_notice_ids jsonb not null default '\\[\\]' check\\(jsonb_typeof\\(last_seen_notice_ids\\) = 'array'\\)"])assert.match(sql,new RegExp(col));
 assert.match(sql,/alter table public\.grant_saved_searches enable row level security;/);
 assert.match(sql,/revoke all on public\.grant_saved_searches from public, anon, authenticated;/);
 assert.match(sql,/grant all on public\.grant_saved_searches to service_role;/);
 // The five functions: list, create, rename, delete, alert target.
 for(const fn of ['pw_grant_saved_search_list\\(p_org uuid, p_user uuid\\)','pw_grant_saved_search_create\\(p_org uuid, p_user uuid, p_name text, p_keyword text, p_filters jsonb\\)','pw_grant_saved_search_rename\\(p_id uuid, p_org uuid, p_user uuid, p_name text\\)','pw_grant_saved_search_delete\\(p_id uuid, p_org uuid, p_user uuid\\)','pw_grant_alert_target\\(p_user uuid\\)'])assert.match(sql,new RegExp('create function public\\.'+fn));
 // Every mutation function enforces active org membership; the target
 // function reads only confirmed emails, like pw_notification_targets.
 assert.equal((sql.match(/perform public\.kb_require\(p_org, p_user, array\['owner', 'reviewer', 'editor', 'viewer'\]\);/g)||[]).length,4);
 assert.match(sql,/select u\.email into email from auth\.users u where u\.id = p_user and u\.email_confirmed_at is not null;/);
 assert.match(sql,/create function public\.pw_grant_alert_target\(p_user uuid\)\nreturns text language plpgsql security definer/);
 // The 20-per-organization cap lives in the create function.
 assert.match(sql,/if n >= 20 then raise exception 'At most 20 saved searches per organization' using errcode = '22023'; end if;/);
 // No existing table is repurposed and pw_commit is untouched: saved
 // searches are not project state, so no new commit operation exists,
 // and this is the only table the migration creates.
 assert.equal((sql.match(/create table /g)||[]).length,1);
 assert.ok(!sql.includes('create or replace function public.pw_commit'));
 assert.ok(!sql.includes('p_operation not in'));
 for(const fn of ['pw_grant_saved_search_list','pw_grant_saved_search_create','pw_grant_saved_search_rename','pw_grant_saved_search_delete','pw_grant_alert_target'])assert.match(sql,new RegExp('grant execute on function public\\.'+fn+'\\([^)]*\\) to service_role;'));
});

test('feature 5 fix: upgrade migration moves the old saved-searches schema to the new signatures',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261209070000_grant_saved_searches_upgrade.sql',import.meta.url),'utf8');
 // Production already holds an older saved-searches table (id,
 // org_id, user_id, name, query, filters, created_at, updated_at)
 // with no keyword, last_run_at or last_seen_notice_ids, so
 // 20261208030000 cannot apply there verbatim (CREATE TABLE fails
 // 42P07). The upgrade adds the three columns if they are missing
 // and backfills keyword from the old query column.
 assert.match(sql,/alter table public\.grant_saved_searches/);
 assert.match(sql,/add column if not exists keyword text not null default '' check \(length\(keyword\) <= 100\)/);
 assert.match(sql,/add column if not exists last_run_at timestamptz/);
 assert.match(sql,/add column if not exists last_seen_notice_ids jsonb not null default '\[\]' check \(jsonb_typeof\(last_seen_notice_ids\) = 'array'\)/);
 // The backfill only runs where the old query column exists, so a
 // fresh database (no query column) is a no-op, not an error.
 assert.match(sql,/if exists \(select 1 from information_schema\.columns where table_schema = 'public' and table_name = 'grant_saved_searches' and column_name = 'query'\)/);
 assert.match(sql,/update public\.grant_saved_searches set keyword = left\(coalesce\(query, ''\), 100\) where keyword = '';/);
 // The five new-signature functions are created-or-replaced, so the
 // file applies both on production (old schema) and on a fresh
 // database (20261208030000 already created them).
 for(const fn of ['pw_grant_saved_search_list\\(p_org uuid, p_user uuid\\)','pw_grant_saved_search_create\\(p_org uuid, p_user uuid, p_name text, p_keyword text, p_filters jsonb\\)','pw_grant_saved_search_rename\\(p_id uuid, p_org uuid, p_user uuid, p_name text\\)','pw_grant_saved_search_delete\\(p_id uuid, p_org uuid, p_user uuid\\)','pw_grant_alert_target\\(p_user uuid\\)'])assert.match(sql,new RegExp('create or replace function public\\.'+fn));
 // The old-signature functions are dropped; nothing in the repo calls
 // them (proposals.js calls only the new signatures). The old query
 // and updated_at columns are left in place, never dropped.
 assert.match(sql,/drop function if exists public\.pw_grant_saved_search_list\(uuid\);/);
 assert.match(sql,/drop function if exists public\.pw_grant_saved_search_create\(uuid, text, text, jsonb\);/);
 assert.match(sql,/drop function if exists public\.pw_grant_saved_search_rename\(uuid, text\);/);
 assert.match(sql,/drop function if exists public\.pw_grant_saved_search_delete\(uuid\);/);
 assert.ok(!sql.includes('drop column'));
 // The 20-per-organization cap still lives in the new create.
 assert.match(sql,/if n >= 20 then raise exception 'At most 20 saved searches per organization' using errcode = '22023'; end if;/);
});

test('feature 5: no migration is needed for pw_commit, and the daily schedule is recorded in netlify.toml',()=>{
 const prior=readFileSync(new URL('../supabase/migrations/20261208000000_pw_commit_assistant_updated.sql',import.meta.url),'utf8');
 const allowlist=s=>s.match(/if p_operation not in \(([^)]*)\)/)[1];
 // Feature 5 adds no save operation: the allowlist gains nothing.
 assert.ok(!allowlist(prior).includes('savedSearch'));
 const toml=readFileSync(new URL('../netlify.toml',import.meta.url),'utf8');
 assert.ok(toml.includes('[functions."workspace-reminders-scheduled"]'));
 assert.match(toml,/\[functions\."grant-alerts-scheduled"\]\n  schedule = "0 15 \* \* \*"/);
});

test('feature 5 fix: the save success message survives a failed list reload, and the call is bounded',()=>{
 const src=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');
 // The success text is set after the post-save list reload, never
 // before it: a failed reload used to overwrite it with the list error,
 // so a saved search looked like nothing happened.
 const save=src.match(/\$\('saved-search-save'\)\.onclick=async\(\)=>\{[\s\S]*?\n\};/)[0];
 assert.ok(save.indexOf("await loadSavedSearches();")<save.indexOf('Saved search "'));
 assert.ok(save.includes("await loadSavedSearches();\n  // The success text is set after the list reload"));
 // authedCall is bounded like customerFetch (90 s), so a hung
 // function cannot leave "Saving this search…" up forever.
 const call=src.match(/async function authedCall\(name,body\)\{[\s\S]*?\n\}/)[0];
 assert.ok(call.includes('AbortSignal.timeout(90000)'));
});

function alertHarness(over={}){
 const state={
  orgs:[{id:'22222222-2222-4222-8222-222222222222',grant_reminders_enabled:true}],
  searches:[{id:'33333333-3333-4333-8333-333333333333',org_id:'22222222-2222-4222-8222-222222222222',user_id:'11111111-1111-4111-8111-111111111111',name:'Youth housing',keyword:'housing',filters:{sort:'posted',geography:null},created_at:'2026-12-01T00:00:00Z',last_run_at:null,last_seen_notice_ids:[]}],
  emails:{},feedFail:false,sendFail:false,patches:[],searchCalls:0,sent:[],
  ...over,
 };
 const feedItems=over.feedItems||[
  {id:'1234567',number:'OPP-1',title:'Youth housing grant',agency:'Housing Department',deadline:'2099-12-15',url:'https://www.grants.gov/search-results-detail/1234567'},
  {id:'1234568',number:'OPP-2',title:'Community garden grant',agency:'Parks Department',deadline:'2099-11-01',url:'https://www.grants.gov/search-results-detail/1234568'},
 ];
 const db=async(c,path,options={})=>{
  if(path.startsWith('kb_organizations?'))return state.orgs;
  if(path.startsWith('grant_saved_searches?select='))return state.searches;
  if(path.startsWith('grant_saved_searches?id=eq.')&&options.method==='PATCH'){
   const id=path.slice('grant_saved_searches?id=eq.'.length);
   const row=state.searches.find(x=>x.id===id);
   if(!row)throw Error('Saved search not found');
   Object.assign(row,options.body);state.patches.push({id,body:options.body});return [row];
  }
  throw Error('Unexpected db path '+path);
 };
 const rpc=async(c,name,args)=>{
  if(name==='grant_alert_target')return Object.hasOwn(state.emails,args.p_user)?state.emails[args.p_user]:'saver@example.invalid';
  throw Error('Unexpected RPC '+name);
 };
 const searchFn=async()=>{
  state.searchCalls++;
  if(state.feedFail)throw Object.assign(Error('Grants.gov could not be reached.'),{status:503});
  return {items:feedItems,total:feedItems.length,checkedAt:'2026-12-08T07:00:00Z'};
 };
 const send=async(url,options)=>{
  if(state.sendFail)return {ok:false,json:async()=>({})};
  const body=JSON.parse(options.body);state.sent.push({url,headers:options.headers,body});return {ok:true,json:async()=>({id:'resend-1'})};
 };
 return {state,deps:{db,rpc,searchFn,send,now:new Date('2026-12-08T15:00:00Z')}};
}
async function withAlertEnv(fn){
 const env={...process.env};
 Object.assign(process.env,{FREE_TOOLS_ENABLED:'true',RESEND_API_KEY:'test-resend-key',PROPOSAL_PUBLIC_ORIGIN:'https://www.tendercrestai.com'});
 try{await fn();}finally{process.env=env;}
}

test('feature 5: alert runner emails new matches once, then stays silent until something new appears',async()=>{
 await withAlertEnv(async()=>{
  const h=alertHarness(),s=h.state;
  const first=await A.run({},h.deps);
  assert.deepEqual(first,{disabled:false,searched:1,sent:1,skipped:0,failed:0});
  assert.equal(s.sent.length,1);
  assert.equal(s.sent[0].headers.Authorization,'Bearer test-resend-key');
  assert.equal(s.sent[0].headers['Idempotency-Key'],'grant-alert-33333333-3333-4333-8333-333333333333-2026-12-08');
  assert.deepEqual(s.sent[0].body,{from:'TenderCrest AI <hello@tendercrestai.com>',to:['saver@example.invalid'],subject:'TenderCrest AI: 2 new grants for "Youth housing"',text:s.sent[0].body.text});
  assert.ok(s.sent[0].body.text.includes('Youth housing grant (Housing Department)'));
  assert.ok(s.sent[0].body.text.includes('Community garden grant (Parks Department)'));
  assert.equal(s.patches.length,1);
  assert.deepEqual(s.patches[0].body.last_seen_notice_ids,['OPP-1','OPP-2']);
  assert.equal(s.patches[0].body.last_run_at,'2026-12-08T15:00:00.000Z');
  // A second run the same day is skipped outright: one email per
  // saved search per day at most, and the feed is not even queried.
  const callsBefore=s.searchCalls;
  const again=await A.run({}, {...h.deps,now:new Date('2026-12-08T16:00:00Z')});
  assert.deepEqual(again,{disabled:false,searched:0,sent:0,skipped:1,failed:0});
  assert.equal(s.searchCalls,callsBefore);
  assert.equal(s.sent.length,1);
  // The next day, nothing new: no email, but the run is recorded.
  const next=await A.run({}, {...h.deps,now:new Date('2026-12-09T15:00:00Z')});
  assert.deepEqual(next,{disabled:false,searched:1,sent:0,skipped:0,failed:0});
  assert.equal(s.sent.length,1);
  assert.equal(s.patches.length,2);
  // The day after, one new arrival: only it is listed.
  const later=await A.run({}, {...h.deps,now:new Date('2026-12-10T15:00:00Z'),searchFn:async()=>{s.searchCalls++;return {items:[
   {id:'1234567',number:'OPP-1',title:'Youth housing grant',agency:'Housing Department',deadline:'2099-12-15',url:'https://www.grants.gov/search-results-detail/1234567'},
   {id:'1234569',number:'OPP-3',title:'New shelter grant',agency:'Housing Department',deadline:'2099-10-01',url:'https://www.grants.gov/search-results-detail/1234569'}],total:2,checkedAt:'2026-12-10T07:00:00Z'};}});
  assert.deepEqual(later,{disabled:false,searched:1,sent:1,skipped:0,failed:0});
  assert.equal(s.sent.length,2);
  assert.ok(s.sent[1].body.text.includes('New shelter grant (Housing Department)'));
  assert.ok(!s.sent[1].body.text.includes('Youth housing grant'));
 });
});

test('feature 5: alert runner respects the org toggle, the per-org daily cap, and a missing email',async()=>{
 await withAlertEnv(async()=>{
  // Toggle off: the search is never run and nothing is recorded.
  const off=alertHarness({orgs:[{id:'22222222-2222-4222-8222-222222222222',grant_reminders_enabled:false}]});
  assert.deepEqual(await A.run({},off.deps),{disabled:false,searched:0,sent:0,skipped:1,failed:0});
  assert.equal(off.state.searchCalls,0);
  assert.equal(off.state.patches.length,0);
  // Six searches in one organization, all with new matches: five
  // emails go out, the sixth is skipped by the daily cap before its
  // feed query even runs.
  const org='22222222-2222-4222-8222-222222222222';
  const many=alertHarness({searches:Array.from({length:6},(_,i)=>({id:'33333333-3333-4333-8333-33333333333'+i,org_id:org,user_id:'11111111-1111-4111-8111-111111111111',name:'Search '+(i+1),keyword:'housing',filters:{sort:'posted',geography:null},created_at:'2026-12-01T00:00:00Z',last_run_at:null,last_seen_notice_ids:[]}))});
  assert.deepEqual(await A.run({},many.deps),{disabled:false,searched:5,sent:5,skipped:1,failed:0});
  assert.equal(many.state.sent.length,5);
  assert.equal(many.state.patches.length,5);
  // No confirmed email for the saver: skipped, and the baseline is
  // left alone so a later run with an email still sees the matches.
  const noMail=alertHarness({emails:{'11111111-1111-4111-8111-111111111111':null}});
  assert.deepEqual(await A.run({},noMail.deps),{disabled:false,searched:1,sent:0,skipped:1,failed:0});
  assert.equal(noMail.state.sent.length,0);
  assert.equal(noMail.state.patches.length,0);
 });
});

test('feature 5: a failed feed or a failed send updates nothing, so the next day retries the same baseline',async()=>{
 await withAlertEnv(async()=>{
  const feedDown=alertHarness({feedFail:true});
  assert.deepEqual(await A.run({},feedDown.deps),{disabled:false,searched:0,sent:0,skipped:0,failed:1});
  assert.equal(feedDown.state.patches.length,0);
  assert.equal(feedDown.state.searches[0].last_run_at,null);
  const sendDown=alertHarness({sendFail:true});
  assert.deepEqual(await A.run({},sendDown.deps),{disabled:false,searched:1,sent:0,skipped:0,failed:1});
  assert.equal(sendDown.state.patches.length,0);
  assert.deepEqual(sendDown.state.searches[0].last_seen_notice_ids,[]);
  // The runner is disabled when the feed is disabled, and sends nothing.
  const env={...process.env};
  process.env.FREE_TOOLS_ENABLED='false';
  try{
   const h=alertHarness();
   assert.deepEqual(await A.run({},h.deps),{disabled:true,searched:0,sent:0,skipped:0,failed:0});
   assert.equal(h.state.searchCalls,0);
  }finally{process.env=env;}
 });
});

test('feature 5: proposals actions list, create, rename, delete and run saved searches',async()=>{
 const env={...process.env};
 Object.assign(process.env,{PROPOSAL_WORKSPACE_ENABLED:'true',FREE_TOOLS_ENABLED:'true'});
 const S=require('../netlify/functions/lib/proposal-service');
 const G=require('../netlify/functions/lib/grants-opportunities');
 const originalConfig=S.kb.configuration,originalAuth=S.kb.authenticate,originalRpc=S.rpc,originalSearch=G.search;
 S.kb.configuration=()=>({});S.kb.authenticate=async()=>({user:{id:'11111111-1111-4111-8111-111111111111'},token:'test'});
 const calls=[];
 const savedRow={id:'33333333-3333-4333-8333-333333333333',org_id:'22222222-2222-4222-8222-222222222222',user_id:'11111111-1111-4111-8111-111111111111',name:'Youth housing',keyword:'housing',filters:{sort:'posted',geography:null},created_at:'2026-12-01T00:00:00Z',last_run_at:null,last_seen_notice_ids:[]};
 S.rpc=async(c,name,args)=>{calls.push({name,args});if(name==='admit')return null;if(name==='grant_saved_search_list')return [savedRow];if(name==='grant_saved_search_create')return {...savedRow,name:args.p_name};if(name==='grant_saved_search_rename')return {...savedRow,name:args.p_name};if(name==='grant_saved_search_delete')return null;throw Error('Unexpected RPC '+name);};
 G.search=async()=>({items:[{id:'1234567',number:'OPP-1',title:'Youth housing grant',agency:'Housing Department',deadline:'2099-12-15',url:'https://www.grants.gov/search-results-detail/1234567'}],total:1,checkedAt:'2026-12-08T07:00:00Z'});
 const createHandler=require('../netlify/functions/proposals').createHandler;
 const post=body=>createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify(body)});
 try{
  const list=await post({action:'savedSearchList',orgId:'22222222-2222-4222-8222-222222222222'});
  assert.equal(list.statusCode,200);
  assert.deepEqual(JSON.parse(list.body),{searches:[savedRow]});
  const created=await post({action:'savedSearchCreate',orgId:'22222222-2222-4222-8222-222222222222',name:'  Youth housing  ',keyword:'housing',filters:{sort:'deadline',geography:{kind:'state',place:'Minnesota'}}});
  assert.equal(created.statusCode,200);
  assert.equal(JSON.parse(created.body).search.name,'Youth housing');
  assert.deepEqual(calls.find(c=>c.name==='grant_saved_search_create').args,{p_org:'22222222-2222-4222-8222-222222222222',p_user:'11111111-1111-4111-8111-111111111111',p_name:'Youth housing',p_keyword:'housing',p_filters:{sort:'deadline',geography:{kind:'state',place:'Minnesota'}}});
  const renamed=await post({action:'savedSearchRename',orgId:'22222222-2222-4222-8222-222222222222',searchId:'33333333-3333-4333-8333-333333333333',name:'Renamed'});
  assert.equal(renamed.statusCode,200);
  assert.equal(JSON.parse(renamed.body).search.name,'Renamed');
  const deleted=await post({action:'savedSearchDelete',orgId:'22222222-2222-4222-8222-222222222222',searchId:'33333333-3333-4333-8333-333333333333'});
  assert.equal(deleted.statusCode,200);
  assert.deepEqual(JSON.parse(deleted.body),{deleted:true});
  // Run shows the live feed for the saved keyword without touching
  // the alert baseline: no create/rename/delete call runs for it.
  const writesBefore=calls.filter(c=>['grant_saved_search_create','grant_saved_search_rename','grant_saved_search_delete'].includes(c.name)).length;
  const run=await post({action:'savedSearchRun',orgId:'22222222-2222-4222-8222-222222222222',searchId:'33333333-3333-4333-8333-333333333333'});
  assert.equal(run.statusCode,200);
  assert.equal(JSON.parse(run.body).items.length,1);
  assert.equal(JSON.parse(run.body).items[0].number,'OPP-1');
  assert.equal(calls.filter(c=>['grant_saved_search_create','grant_saved_search_rename','grant_saved_search_delete'].includes(c.name)).length,writesBefore);
  // Unknown id, bad name and unexpected fields are rejected; no
  // project was loaded for any of these org-scoped actions.
  const missing=await post({action:'savedSearchRun',orgId:'22222222-2222-4222-8222-222222222222',searchId:'44444444-4444-4444-8444-444444444444'});
  assert.equal(missing.statusCode,404);
  const badName=await post({action:'savedSearchCreate',orgId:'22222222-2222-4222-8222-222222222222',name:'',keyword:'housing',filters:{}});
  assert.equal(badName.statusCode,400);
  const extra=await post({action:'savedSearchList',orgId:'22222222-2222-4222-8222-222222222222',projectId:'55555555-5555-4555-8555-555555555555'});
  assert.equal(extra.statusCode,400);
  assert.ok(calls.every(c=>['admit','grant_saved_search_list','grant_saved_search_create','grant_saved_search_rename','grant_saved_search_delete'].includes(c.name)));
 }finally{S.kb.configuration=originalConfig;S.kb.authenticate=originalAuth;S.rpc=originalRpc;G.search=originalSearch;process.env=env;}
});

test('feature 5: scheduled entry point returns the runner summary, and a runner failure is a 503',async()=>{
 const A2=require('../netlify/functions/lib/grant-alerts');
 const kb=require('../netlify/functions/lib/knowledge-base');
 const scheduled=require('../netlify/functions/grant-alerts-scheduled');
 const original={run:A2.run,configuration:kb.configuration};
 kb.configuration=()=>({});
 try{
  A2.run=async()=>({disabled:false,searched:2,sent:1,skipped:0,failed:0});
  const ok=await scheduled.handler();
  assert.equal(ok.statusCode,200);
  assert.deepEqual(JSON.parse(ok.body),{disabled:false,searched:2,sent:1,skipped:0,failed:0});
  A2.run=async()=>{throw Object.assign(Error('Database unavailable'),{status:503});};
  const down=await scheduled.handler();
  assert.equal(down.statusCode,503);
 }finally{A2.run=original.run;kb.configuration=original.configuration;}
});

test('feature 5: feed page and dashboard list saved searches with run, edit-name and delete',()=>{
 const html=readFileSync(new URL('../grants-opportunities.html',import.meta.url),'utf8');
 assert.ok(html.includes('id="saved-searches"'));
 assert.ok(html.includes('Save this search'));
 assert.ok(html.includes('id="saved-search-name"'));
 assert.ok(html.includes('id="saved-search-org"'));
 assert.ok(html.includes('id="saved-search-geography"'));
 assert.ok(html.includes('id="saved-search-list"'));
 assert.ok(html.includes('At most 20 saved searches per organization'));
 assert.ok(html.includes('geography is saved with the search but does not filter matches'));
 // The new feed copy carries no em dash.
 const section=html.slice(html.indexOf('id="saved-searches"'),html.indexOf('id="grants-status"'));
 assert.ok(!section.includes('—'));
 const feed=readFileSync(new URL('../assets/grants-opportunities.mjs',import.meta.url),'utf8');
 assert.ok(feed.includes("authedCall('proposals',{action:'savedSearchList',orgId})"));
 assert.ok(feed.includes("authedCall('proposals',{action:'savedSearchCreate',orgId,name,keyword,filters:savedSearchFilters()})"));
 assert.ok(feed.includes("authedCall('proposals',{action:'savedSearchRename',orgId:$('saved-search-org').value,searchId:s.id,name})"));
 assert.ok(feed.includes("authedCall('proposals',{action:'savedSearchDelete',orgId:$('saved-search-org').value,searchId:s.id})"));
 assert.ok(feed.includes("askConfirm('Delete saved search"));
 assert.ok(feed.includes("const runBtn=node('button','Run')"));
 const wsHtml=readFileSync(new URL('../workspace.html',import.meta.url),'utf8');
 assert.ok(wsHtml.includes('id="saved-searches"'));
 assert.ok(wsHtml.includes('id="saved-searches-list"'));
 assert.ok(wsHtml.includes('at most 5 alert emails per organization per day'));
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 assert.ok(ws.includes('async function loadSavedSearches()'));
 assert.ok(ws.includes("api({action:'savedSearchList',orgId:org.org_id})"));
 assert.ok(ws.includes("api({action:'savedSearchRename',orgId:org.org_id,searchId:s.id,name})"));
 assert.ok(ws.includes("api({action:'savedSearchDelete',orgId:org.org_id,searchId:s.id})"));
 assert.ok(ws.includes("location.href='/opportunities/grants?keyword='+encodeURIComponent(s.keyword||'')"));
 assert.ok(ws.includes('void loadSavedSearches();'));
});

// --- Feature 6: reusable answers library, in every Grant plan ---

const L = require('../netlify/functions/lib/grant-answers');

test('feature 6: library categories are the fixed seven, and the cap is 200',()=>{
 assert.deepEqual(L.ANSWER_CATEGORIES,['Mission','Programs','Budget','Team','Outcomes','Compliance','Other']);
 assert.equal(L.LIBRARY_LIMIT,200);
 assert.equal(L.MAX_LIBRARY_MATCHES,10);
});

test('feature 6: library entry validation trims, defaults and rejects bad input',()=>{
 assert.deepEqual(L.normalizeLibraryEntry({question:'  Describe your mission  ',answer:'  We house young adults.  '}),{question:'Describe your mission',answer:'We house young adults.',category:'Other',reviewAt:null});
 assert.deepEqual(L.normalizeLibraryEntry({question:'Q',answer:'A',category:'Budget',reviewAt:'2027-01-15'}),{question:'Q',answer:'A',category:'Budget',reviewAt:'2027-01-15'});
 assert.equal(L.normalizeLibraryEntry({question:'Q',answer:'A',category:null,reviewAt:''}).category,'Other');
 assert.equal(L.normalizeLibraryEntry({question:'Q',answer:'A',reviewAt:undefined}).reviewAt,null);
 assert.equal(L.normalizeReviewDate(''),null);
 assert.equal(L.normalizeReviewDate(null),null);
 assert.equal(L.normalizeReviewDate('2027-01-15'),'2027-01-15');
 for(const bad of [
  {question:'',answer:'A'},{question:'   ',answer:'A'},{question:'x'.repeat(1001),answer:'A'},
  {question:'Q',answer:''},{question:'Q',answer:'x'.repeat(12001)},
  {question:'Q',answer:'A',category:'Finance'},{question:'Q',answer:'A',category:7},
  {question:'Q',answer:'A',reviewAt:'2027-02-30'},{question:'Q',answer:'A',reviewAt:'15/01/2027'},
  {question:'Q',answer:'A',reviewAt:'2027-13-01'},{question:'Q',answer:'A',reviewAt:20270115},
 ])assert.throws(()=>L.normalizeLibraryEntry(bad),e=>e.status===400);
 assert.throws(()=>L.normalizeLibraryCategory('Finance'),e=>e.status===400);
 assert.throws(()=>L.normalizeReviewDate('2027-02-30'),e=>e.status===400);
});

test('feature 6: library matching ranks question hits first and never invents a match',()=>{
 const entries=[
  {id:'a',question:'Describe your budget',answer:'Our annual budget is $500,000.',revision:0,updatedAt:'2026-12-01T00:00:00Z'},
  {id:'b',question:'Describe your mission',answer:'We run a youth housing program for young adults in Minnesota.',revision:0,updatedAt:'2026-12-02T00:00:00Z'},
  {id:'c',question:'Who leads the team',answer:'Our youth housing program director has ten years of experience.',revision:0,updatedAt:'2026-12-03T00:00:00Z'},
 ];
 // "youth housing program" hits b in the answer and c in the answer;
 // b also carries "describe" in the question, so it outranks a, whose
 // hits are "describe" and "budget" in the question.
 const ranked=L.matchLibraryAnswers('Describe the youth housing program and its budget',entries);
 assert.deepEqual(ranked.map(e=>e.id),['b','a','c']);
 assert.equal(ranked[0].score,5); // describe in the question, youth/housing/program in the answer
 assert.deepEqual(ranked[0].matchedKeywords,['describe','youth','housing','program']);
 assert.equal(ranked[1].score,4);
 assert.deepEqual(ranked[1].matchedKeywords,['describe','budget']);
 assert.ok(ranked[2].matchedKeywords.includes('youth'));
 // A question hit outranks an answer-only hit with the same word count.
 const qFirst=L.matchLibraryAnswers('team leadership',[
  {id:'x',question:'Our programs',answer:'The team leads youth housing.',revision:0,updatedAt:'2026-12-01T00:00:00Z'},
  {id:'y',question:'Team leadership',answer:'Something else entirely.',revision:0,updatedAt:'2026-12-01T00:00:00Z'},
 ]);
 assert.deepEqual(qFirst.map(e=>e.id),['y','x']);
 assert.deepEqual(L.matchLibraryAnswers('Describe the youth housing program',[]),[]);
 assert.deepEqual(L.matchLibraryAnswers('the and of',entries),[]);
 assert.deepEqual(L.matchLibraryAnswers('',entries),[]);
 // At most ten matches, best first.
 const many=Array.from({length:12},(_,i)=>({id:'m'+i,question:'Youth housing program '+i,answer:'',revision:0,updatedAt:'2026-12-01T00:00:00Z'}));
 assert.equal(L.matchLibraryAnswers('youth housing program',many).length,10);
});

test('feature 6 fix: zero keyword hits fall back to the newest entries instead of silence',()=>{
 const entries=[
  {id:'a',question:'Describe your budget',answer:'Our annual budget is $500,000.',revision:0,updatedAt:'2026-12-01T00:00:00Z'},
  {id:'b',question:'Describe your mission',answer:'We run a youth housing program.',revision:0,updatedAt:'2026-12-03T00:00:00Z'},
  {id:'c',question:'Who leads the team',answer:'Our director has ten years of experience.',revision:0,updatedAt:'2026-12-02T00:00:00Z'},
 ];
 // Nothing shares a keyword with "zoning permits": the fallback shows
 // the library newest first, clearly marked with no matched keywords.
 const fallback=L.matchLibraryAnswers('zoning permits',entries);
 assert.deepEqual(fallback.map(e=>e.id),['b','c','a']);
 assert.ok(fallback.every(e=>e.score===0&&Array.isArray(e.matchedKeywords)&&e.matchedKeywords.length===0));
 // The fallback is capped at ten, like keyword matches.
 const many=Array.from({length:12},(_,i)=>({id:'m'+i,question:'Entry '+i,answer:'Unrelated text.',revision:0,updatedAt:'2026-12-0'+((i%9)+1)+'T00:00:00Z'}));
 assert.equal(L.matchLibraryAnswers('zoning permits',many).length,10);
 // Keyword hits still win whenever they exist: no fallback entries leak in.
 const hits=L.matchLibraryAnswers('youth housing program',entries);
 assert.deepEqual(hits.map(e=>e.id),['b']);
 // No keywords at all, or no entries, still returns nothing.
 assert.deepEqual(L.matchLibraryAnswers('the and of',entries),[]);
 assert.deepEqual(L.matchLibraryAnswers('zoning permits',[]),[]);
});

test('feature 6 fix: the Evidence tab surfaces reusable answers above the requirements',()=>{
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 assert.ok(ws.includes("card(parent,'Reusable answers')"));
 assert.ok(ws.includes("button('Browse reusable answers'"));
 assert.ok(ws.includes("reusable answer'+(entries.length===1?'':'s')+' in My answers."));
 assert.ok(ws.includes("mutate('insertLibraryAnswer',{requirementId:reqSel.value,answerId:e.id})"));
 assert.ok(ws.includes('No reusable answers matched this requirement by keyword. Try different wording, or browse all reusable answers at the top of this tab.'));
 assert.ok(ws.includes('No keyword match, shown from My answers'));
 // A grant project with zero requirements gets an empty-state hint
 // instead of a silent empty list, and the top-of-tab library browser
 // does not offer an insert against a requirement that does not exist.
 assert.ok(ws.includes('No requirements yet. Break the NOFO into requirements to create the checklist; reusable answers insert against a requirement.'));
 assert.ok(ws.includes("if(!s.requirements.length){libBox.append(node('p','No requirements yet."));
 assert.ok(ws.includes("if(s.grant&&!s.requirements.length)evList.append(node('p','No requirements yet."));
});

test('feature 6: library entry view maps the stored row and marks approval',()=>{
 assert.deepEqual(L.toLibraryEntry({id:'a',question:'Q',answer:'A',revision:2,approved_revision:2,approved_by:'u',approved_at:'2026-12-01T00:00:00Z',category:'Team',review_at:'2027-03-01T00:00:00+00:00',in_library:true,updated_at:'2026-12-02T00:00:00Z'}),{id:'a',question:'Q',answer:'A',revision:2,approved:true,approvedBy:'u',approvedAt:'2026-12-01T00:00:00Z',category:'Team',reviewAt:'2027-03-01',inLibrary:true,updatedAt:'2026-12-02T00:00:00Z',sample:false});
 // An unapproved row and a damaged category read back honestly.
 const draft=L.toLibraryEntry({id:'b',question:'Q',answer:'A',revision:3,approved_revision:2,approved_by:null,approved_at:null,category:'Finance',review_at:null,in_library:true,updated_at:null});
 assert.equal(draft.approved,false);
 assert.equal(draft.category,'Other');
 assert.equal(draft.reviewAt,null);
 assert.equal(L.libraryEntryApproved({revision:1,approved_revision:1}),true);
 assert.equal(L.libraryEntryApproved({revision:2,approved_revision:1}),false);
});

test('feature 6: migration reuses kb_answers with three columns and three functions, no new table, no pw_commit change',()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261208040000_kb_answers_library.sql',import.meta.url),'utf8');
 assert.match(sql,/alter table public\.kb_answers add column category text not null default 'Other' check\(category in \('Mission', 'Programs', 'Budget', 'Team', 'Outcomes', 'Compliance', 'Other'\)\);/);
 assert.match(sql,/alter table public\.kb_answers add column review_at timestamptz;/);
 assert.match(sql,/alter table public\.kb_answers add column in_library boolean not null default false;/);
 assert.match(sql,/create index kb_answers_library on public\.kb_answers\(org_id, updated_at desc, id\) where in_library;/);
 // The three functions, with exact signatures.
 for(const fn of ['kb_library_save\\(p_org uuid, p_user uuid, p_id uuid, p_revision integer, p_question text, p_answer text, p_category text, p_review_at timestamptz\\)','kb_library_promote\\(p_org uuid, p_user uuid, p_answer_id uuid, p_category text, p_review_at timestamptz\\)','kb_library_remove\\(p_org uuid, p_user uuid, p_answer_id uuid\\)'])assert.match(sql,new RegExp('create function public\\.'+fn));
 // Every function enforces active org membership for owner, editor or reviewer.
 assert.equal((sql.match(/perform public\.kb_require\(p_org, p_user, array\['owner', 'editor', 'reviewer'\]\);/g)||[]).length,3);
 // The 200 cap lives in the save and the promote; a promote of an entry
 // already in the library does not re-count it.
 assert.equal((sql.match(/if n >= 200 then raise exception 'At most 200 answers in My answers per organization' using errcode = '22023'; end if;/g)||[]).length,2);
 assert.ok(sql.includes("if not a.in_library then"));
 // A new entry is approved at write time; an edit bumps the revision,
 // re-approves the new text and drops the old citations; a promote
 // never bumps the revision and requires the answer to be approved.
 assert.ok(sql.includes('approved_revision, approved_by, approved_at, updated_by, category, review_at, in_library'));
 assert.ok(sql.includes('revision = revision + 1, approved_revision = revision + 1'));
 assert.ok(sql.includes('delete from public.kb_answer_citations where answer_id = a.id;'));
 assert.ok(sql.includes("if a.approved_revision is distinct from a.revision then raise exception 'Only an approved answer can be saved to My answers' using errcode = '22023'; end if;"));
 assert.ok(sql.includes("if p_category is null then p_category := a.category; end if;"));
 assert.ok(sql.includes("if p_review_at is null then p_review_at := a.review_at; end if;"));
 // Remove only clears the flag; the answer row and its citations stay.
 assert.ok(sql.includes('update public.kb_answers set in_library = false, updated_at = now()'));
 assert.ok(!sql.includes('delete from public.kb_answers'));
 // Service-role-only functions, like the other kb_* functions.
 for(const fn of ['kb_library_save','kb_library_promote','kb_library_remove'])assert.match(sql,new RegExp('grant execute on function public\\.'+fn+'\\([^)]*\\) to service_role;'));
 // No new table is created, and pw_commit is not redefined: library
 // saves go through these functions, and the project insert commits
 // as the already-allowlisted 'evidence.suggested'.
 assert.equal((sql.match(/create table /g)||[]).length,0);
 assert.ok(!sql.includes('create or replace function public.pw_commit'));
 assert.ok(!sql.includes('p_operation not in'));
});

test('feature 6: no migration is needed for pw_commit, and the insert reuses evidence.suggested',()=>{
 const prior=readFileSync(new URL('../supabase/migrations/20261208000000_pw_commit_assistant_updated.sql',import.meta.url),'utf8');
 const allowlist=s=>s.match(/if p_operation not in \(([^)]*)\)/)[1];
 assert.ok(!allowlist(prior).includes('library'));
 assert.ok(allowlist(prior).includes("'evidence.suggested'"));
 const src=readFileSync(new URL('../netlify/functions/proposals.js',import.meta.url),'utf8');
 assert.ok(src.includes("S.commit(config,user,p,state,'evidence.suggested',{requirementId:r.id})"));
});

test('feature 6: linking a library answer adds a suggested mapping that still needs review',()=>{
 const state=core.initial('Grant X','Org',true);
 state.requirements=[{id:'req-1',text:'Describe your mission',category:'Mission',mandatory:'Yes',status:'Needs Review',reviewReason:'',support:'needs review'}];
 const next=core.apply(state,'linkEvidence',{requirementId:'req-1',evidence:{answerId:'ans-1',revision:2,question:'Describe your mission',text:'We house young adults.',citations:[]}},'user-1',{});
 assert.equal(next.evidence.length,1);
 assert.equal(next.evidence[0].decision,'suggested');
 assert.equal(next.evidence[0].answerId,'ans-1');
 assert.equal(next.evidence[0].revision,2);
 assert.equal(next.evidence[0].reason,'Linked as a suggestion; a reviewer must accept or reject it.');
 // The same answer revision cannot be linked twice to one requirement.
 assert.throws(()=>core.apply(next,'linkEvidence',{requirementId:'req-1',evidence:{answerId:'ans-1',revision:2,question:'Describe your mission',text:'We house young adults.',citations:[]}},'user-1',{}),e=>e.status===409);
 // A newer revision of the same answer is a different mapping, so the
 // reviewer can insert it and compare; the old one stays put.
 const newer=core.apply(next,'linkEvidence',{requirementId:'req-1',evidence:{answerId:'ans-1',revision:3,question:'Describe your mission',text:'We house young adults across Minnesota.',citations:[]}},'user-1',{});
 assert.equal(newer.evidence.length,2);
 assert.equal(newer.evidence[1].revision,3);
});

function libraryHarness(over={}) {
 const state={
  answers:[{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',question:'Describe your mission',answer:'We house young adults.',revision:2,approved_revision:2,approved_by:'11111111-1111-4111-8111-111111111111',approved_at:'2026-12-01T00:00:00Z',category:'Mission',review_at:null,updated_at:'2026-12-02T00:00:00Z'}],
  rpcs:[],...over,
 };
 const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
 const calls=[];
 const fetchMock=async(url,options={})=>{
  calls.push({url,options});
  const u=new URL(url);
  if(u.pathname==='/auth/v1/user')return json({id:'11111111-1111-4111-8111-111111111111',email:'fixture@example.invalid',email_confirmed_at:'2026-01-01'});
  if(u.pathname==='/rest/v1/kb_memberships')return json([{role:'editor'}]);
  if(u.pathname==='/rest/v1/kb_answers')return json(state.answers);
  if(u.pathname.startsWith('/rest/v1/rpc/')){
   const name=u.pathname.split('/').pop();
   const body=options.body?JSON.parse(options.body):{};
   state.rpcs.push({name,body});
   if(name==='kb_library_save')return json({id:body.p_id||'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',question:body.p_question,answer:body.p_answer,revision:(body.p_revision||0)+1,approved_revision:(body.p_revision||0)+1,category:body.p_category,review_at:body.p_review_at,in_library:true});
   if(name==='kb_library_promote')return json({...state.answers[0],category:body.p_category||'Mission',review_at:body.p_review_at||null,in_library:true});
   if(name==='kb_library_remove')return json(null);
   throw Error('Unexpected RPC '+name);
  }
  throw Error('Unexpected test network request: '+u.hostname+u.pathname);
 };
 return {state,calls,fetchMock};
}
async function withLibraryEnv(fn){
 const env={...process.env};
 Object.assign(process.env,{KB_ENABLED:'true',SUPABASE_URL:'https://kb-test.invalid',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',SUPABASE_SERVICE_ROLE_KEY:'server-only',KB_WORKER_SECRET:'x'.repeat(48),KB_EMBEDDING_API_KEY:'private-embedding-key',KB_EMBEDDING_MODEL:'text-embedding-3-small',DEPLOY_PRIME_URL:'https://kb-demo.netlify.app'});
 const originalFetch=global.fetch;
 try{await fn();}finally{process.env=env;global.fetch=originalFetch;}
}

test('feature 6: knowledge library actions list, rank, save, promote and remove',async()=>{
 await withLibraryEnv(async()=>{
  const h=libraryHarness();
  global.fetch=h.fetchMock;
  const {createHandler}=require('../netlify/functions/knowledge');
  const post=body=>createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
  const org='22222222-2222-4222-8222-222222222222';
  const list=await post({action:'library',orgId:org});
  assert.equal(list.statusCode,200);
  assert.deepEqual(JSON.parse(list.body).entries,[{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',question:'Describe your mission',answer:'We house young adults.',revision:2,approved:true,approvedBy:'11111111-1111-4111-8111-111111111111',approvedAt:'2026-12-01T00:00:00Z',category:'Mission',reviewAt:null,inLibrary:false,updatedAt:'2026-12-02T00:00:00Z',sample:false}]);
  // A query ranks matches; an unrelated query falls back to the library
  // newest first, marked with no matched keywords, so the picker shows
  // what exists instead of going silent (Fix 4). The entries are never
  // presented as matches: score 0 and an empty matchedKeywords list.
  const ranked=await post({action:'library',orgId:org,query:'Describe the youth housing mission'});
  assert.equal(ranked.statusCode,200);
  assert.equal(JSON.parse(ranked.body).entries.length,1);
  assert.equal(JSON.parse(ranked.body).entries[0].score,4);
  const nomatch=await post({action:'library',orgId:org,query:'Quantum computing grants'});
  assert.equal(nomatch.statusCode,200);
  assert.deepEqual(JSON.parse(nomatch.body).entries.map(e=>({id:e.id,score:e.score,matchedKeywords:e.matchedKeywords})),[{id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',score:0,matchedKeywords:[]}]);
  // Save a directly-written entry: no citations, approved at write.
  const saved=await post({action:'librarySave',orgId:org,id:null,revision:0,question:'  Describe your budget  ',answer:'Our budget is $500,000.',category:'Budget',reviewAt:'2027-01-15'});
  assert.equal(saved.statusCode,200);
  assert.deepEqual(h.state.rpcs.find(r=>r.name==='kb_library_save').body,{p_org:org,p_user:'11111111-1111-4111-8111-111111111111',p_id:null,p_revision:0,p_question:'Describe your budget',p_answer:'Our budget is $500,000.',p_category:'Budget',p_review_at:'2027-01-15'});
  // Edit an entry: the stored revision is sent, so a stale edit fails
  // at the RPC instead of silently overwriting.
  const edited=await post({action:'librarySave',orgId:org,id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',revision:2,question:'Describe your mission',answer:'We house young adults across Minnesota.',category:'Mission',reviewAt:null});
  assert.equal(edited.statusCode,200);
  assert.equal(h.state.rpcs.filter(r=>r.name==='kb_library_save')[1].body.p_review_at,null);
  // Promote passes a null category through so the stored category is
  // kept; remove returns {removed:true}.
  const promoted=await post({action:'libraryPromote',orgId:org,answerId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',category:null,reviewAt:null});
  assert.equal(promoted.statusCode,200);
  assert.deepEqual(h.state.rpcs.find(r=>r.name==='kb_library_promote').body,{p_org:org,p_user:'11111111-1111-4111-8111-111111111111',p_answer_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',p_category:null,p_review_at:null});
  const removed=await post({action:'libraryRemove',orgId:org,answerId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'});
  assert.equal(removed.statusCode,200);
  assert.deepEqual(JSON.parse(removed.body),{removed:true});
  assert.deepEqual(h.state.rpcs.find(r=>r.name==='kb_library_remove').body,{p_org:org,p_user:'11111111-1111-4111-8111-111111111111',p_answer_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'});
  // A bad category, a bad review date and an unexpected field are
  // rejected before any library RPC runs.
  const rpcsBefore=h.state.rpcs.length;
  const badCat=await post({action:'librarySave',orgId:org,id:null,revision:0,question:'Q',answer:'A',category:'Finance',reviewAt:null});
  assert.equal(badCat.statusCode,400);
  const badDate=await post({action:'librarySave',orgId:org,id:null,revision:0,question:'Q',answer:'A',category:'Other',reviewAt:'2027-02-30'});
  assert.equal(badDate.statusCode,400);
  const extra=await post({action:'library',orgId:org,query:'mission',projectId:'33333333-3333-4333-8333-333333333333'});
  assert.equal(extra.statusCode,400);
  assert.equal(h.state.rpcs.length,rpcsBefore);
 });
});

test('feature 6: insertLibraryAnswer inserts a suggested mapping and rejects anything not approved in this org',async()=>{
 const env={...process.env};
 for(const n of ['WORKSPACE','EVIDENCE','BUILDER','COLLABORATION','BID'])process.env['PROPOSAL_'+n+'_ENABLED']='true';
 const S=require('../netlify/functions/lib/proposal-service');
 const originalConfig=S.kb.configuration,originalAuth=S.kb.authenticate,originalKbRpc=S.kb.rpc,originalDatabase=S.kb.database,originalWorkspace=S.workspace,originalRecordTrace=S.recordTrace;
 S.kb.configuration=()=>({});S.kb.authenticate=async()=>({user:{id:'11111111-1111-4111-8111-111111111111'},token:'test'});
 const USER='11111111-1111-4111-8111-111111111111',ORG='22222222-2222-4222-8222-222222222222',PROJECT='33333333-3333-4333-8333-333333333333',ANSWER='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',CHUNK='cccccccc-cccc-4ccc-8ccc-cccccccccccc',DOC='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
 const grantState=core.initial('Grant X','Org',true);
 grantState.requirements=[{id:'req-1',stableId:'R-1',text:'Describe your organization mission and youth housing program',category:'Mission',mandatory:'Yes',status:'Needs Review',reviewReason:'',support:'needs review'}];
 const projectRow={id:PROJECT,org_id:ORG,revision:1,evidence_epoch:0,created_by:USER,updated_at:'2026-12-07T00:00:00.000Z',state:grantState};
 const answerRow={id:ANSWER,question:'Describe your mission',answer:'We house young adults across Minnesota.',revision:2,approved_revision:2,kb_answer_citations:[{chunk_id:CHUNK}]};
 const chunkRow={id:CHUNK,content:'We house young adults across Minnesota.',page:1,section:null,document_id:DOC};
 const docRow={id:DOC,file_name:'mission.txt',sha256:'a'.repeat(64)};
 let answerOverride=null,commits=[];
 // The service's project/member/commit calls go through kb.rpc and
 // kb.database internally, so both are mocked here: kb.rpc closes over
 // the local database function, so mocking kb.database alone cannot
 // intercept the RPCs.
 S.kb.rpc=async(c,name,args)=>{
  if(name==='pw_admit')return null;
  if(name==='pw_require')return structuredClone(projectRow);
  if(name==='pw_people')return [];
  if(name==='pw_commit'){commits.push(args);return {...projectRow,state:args.p_state,revision:projectRow.revision+1};}
  throw Error('Unexpected RPC '+name);
 };
 S.kb.database=async(c,path,options={})=>{
  if(path.startsWith('pw_members?'))return [{user_id:USER,role:'manager',email_opt_in:true}];
  if(path.startsWith('kb_memberships?'))return [{user_id:USER,role:'owner'}];
  if(path.startsWith('kb_answers?'))return answerOverride!==null?answerOverride:[answerRow];
  if(path.startsWith('kb_chunks?'))return [chunkRow];
  if(path.startsWith('kb_documents?'))return [docRow];
  throw Error('Unexpected db path '+path);
 };
 S.workspace=async(c,user,p)=>({project:p});
 S.recordTrace=async()=>{};
 const createHandler=require('../netlify/functions/proposals').createHandler;
 const post=body=>createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod:'POST',headers:{authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
 const base={action:'insertLibraryAnswer',projectId:PROJECT,revision:1,evidenceEpoch:0,requirementId:'req-1',answerId:ANSWER};
 try{
  const ok=await post(base);
  assert.equal(ok.statusCode,200);
  assert.equal(commits.length,1);
  assert.equal(commits[0].p_operation,'evidence.suggested');
  assert.deepEqual(commits[0].p_details,{requirementId:'req-1'});
  const mapping=commits[0].p_state.evidence[0];
  assert.equal(mapping.decision,'suggested');
  assert.equal(mapping.answerId,ANSWER);
  assert.equal(mapping.revision,2);
  assert.equal(mapping.text,'We house young adults across Minnesota.');
  assert.equal(mapping.citations.length,1);
  assert.equal(mapping.citations[0].fileName,'mission.txt');
  // A citation-free library entry inserts with no citations.
  answerOverride=[{...answerRow,kb_answer_citations:[]}];
  commits=[];
  const free=await post(base);
  assert.equal(free.statusCode,200);
  assert.deepEqual(commits[0].p_state.evidence[0].citations,[]);
  answerOverride=null;
  // An unapproved answer, an answer from another organization and a
  // missing requirement are all unavailable, never inserted.
  answerOverride=[{...answerRow,approved_revision:1}];
  assert.equal((await post(base)).statusCode,404);
  answerOverride=[];
  assert.equal((await post(base)).statusCode,404);
  answerOverride=null;
  assert.equal((await post({...base,requirementId:'req-9'})).statusCode,404);
  // A bad answer id and an unexpected field are rejected before any
  // library lookup runs.
  assert.equal((await post({...base,answerId:'not-a-uuid'})).statusCode,400);
  assert.equal((await post({...base,surprise:true})).statusCode,400);
  // The same revision twice is a duplicate, not a second suggestion.
  grantState.evidence=[{id:'e1',requirementId:'req-1',answerId:ANSWER,revision:2,question:'Describe your mission',text:'We house young adults across Minnesota.',citations:[],decision:'suggested',reason:'',stale:false}];
  assert.equal((await post(base)).statusCode,409);
  assert.equal(commits.length,1);
 }finally{S.kb.configuration=originalConfig;S.kb.authenticate=originalAuth;S.kb.rpc=originalKbRpc;S.kb.database=originalDatabase;S.workspace=originalWorkspace;S.recordTrace=originalRecordTrace;process.env=env;}
});

test('feature 6: workspace dashboard lists My answers with create, edit and remove, and the Evidence tab picks and saves',()=>{
 const wsHtml=readFileSync(new URL('../workspace.html',import.meta.url),'utf8');
 assert.ok(wsHtml.includes('id="answers-library"'));
 assert.ok(wsHtml.includes('id="answers-library-status"'));
 assert.ok(wsHtml.includes('id="answers-library-list"'));
 assert.ok(wsHtml.includes('At most 200 entries per organization'));
 assert.ok(wsHtml.includes('included in every Grant plan'));
 const librarySection=wsHtml.slice(wsHtml.indexOf('id="answers-library"'),wsHtml.indexOf('<h2>Your projects</h2>'));
 assert.ok(!librarySection.includes('—'));
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 assert.ok(ws.includes('async function loadAnswersLibrary()'));
 assert.ok(ws.includes("knowledge({action:'library',orgId})"));
 assert.ok(ws.includes("knowledge({action:'librarySave',orgId:org.org_id,id:entry.id,revision:entry.revision,question,answer,category:catSel.value,reviewAt:revInput.value||null})"));
 assert.ok(ws.includes("knowledge({action:'libraryRemove',orgId:org.org_id,answerId:entry.id})"));
 assert.ok(ws.includes("knowledge({action:'library',orgId:view.project.org_id,query:r.text})"));
 assert.ok(ws.includes("mutate('insertLibraryAnswer',{requirementId:r.id,answerId:m.id})"));
 assert.ok(ws.includes("knowledge({action:'libraryPromote',orgId:view.project.org_id,answerId:e.answerId,category:catSel.value,reviewAt:null})"));
 assert.ok(ws.includes('A newer revision exists in My answers'));
 assert.ok(ws.includes("button('Reusable answers'"));
 assert.ok(ws.includes("button(savedEntry?'Update in My answers':'Save to My answers'"));
 assert.ok(ws.includes('void loadAnswersLibrary();'));
 assert.ok(ws.includes('loadAnswersLibrary().catch(e=>message(e.message,true))'));
 // The picker only runs on grant projects, and the insert message says
 // the mapping still needs review.
 assert.ok(ws.includes('if(s.grant&&canWrite())'));
 assert.ok(ws.includes('Reusable answer inserted as a suggestion. Review it below before accepting.'));
 // New copy carries no em dash.
 for(const snippet of ['Reusable answers could not be loaded','No reusable answers matched this requirement by keyword. Try different wording, or browse all reusable answers at the top of this tab.','A newer revision exists in My answers','Answer saved as a new revision']){
  const at=ws.indexOf(snippet);
  assert.ok(at>=0,snippet);
  assert.ok(!ws.slice(at,at+snippet.length+200).includes('—'),snippet);
 }
 const helpers=readFileSync(new URL('../assets/ui-helpers.mjs',import.meta.url),'utf8');
 assert.ok(helpers.includes('export const ANSWER_CATEGORIES = ["Mission","Programs","Budget","Team","Outcomes","Compliance","Other"];'));
 const kbPage=readFileSync(new URL('../knowledge.html',import.meta.url),'utf8');
 assert.ok(kbPage.includes('My answers on the proposal workspace'));
 assert.ok(kbPage.includes('href="/workspace.html"'));
 const kbJs=readFileSync(new URL('../assets/knowledge.mjs',import.meta.url),'utf8');
 assert.ok(kbJs.includes("api({action:'libraryPromote',orgId:org,answerId:a.id,category:null,reviewAt:null})"));
 assert.ok(kbJs.includes("button('Save to My answers'"));
 const pricing=readFileSync(new URL('../pricing.html',import.meta.url),'utf8');
 const grants=pricing.slice(pricing.indexOf('<section id="grants">'),pricing.indexOf('<section id="grant-starter">'));
 assert.ok(grants.includes('The reusable answers library is included in every Grant plan.'));
 assert.ok(!grants.includes('—'));
});
