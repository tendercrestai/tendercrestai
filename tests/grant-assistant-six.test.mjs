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
  assert.ok(out.matches[0].reasons.some(r=>r.includes('Title matches your words')));
  assert.ok(out.matches[0].reasons.some(r=>r==='Eligibility lists nonprofits'));
  assert.ok(out.matches[0].reasons.some(r=>r.includes('Award ceiling $200,000 is inside your $100k+ band')));
  assert.equal(out.suggestedName,'A shelter and transitional housing program for young');
  assert.equal(out.matches[0].item.title,'Youth housing shelter program');
 }finally{global.fetch=saved.fetch;kb.rpc=saved.rpc;F.db=saved.db;}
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
  assert.ok(s.admissions.every(p=>p.p_kind==='grants'));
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
 assert.ok(src.includes("call('grants-opportunities',{action:'dossier',notice:p.grantNotice})"));
 assert.ok(src.includes('renderBoardDossier'));
 assert.ok(src.includes('Funder history could not be loaded'));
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
 assert.ok(csv.endsWith('\r\n'));
 const lines=csv.slice(0,-2).split('\r\n');
 assert.equal(lines.length,3);
 assert.equal(lines[0],'Title,Agency,Opportunity number,Stage,Close date,Days left,Amount,Next task,Tasks done/total');
 assert.equal(lines[1],'Grant X,Fictional Agency Name,123456,Application In Progress,2026-12-15,'+left+',200000,"Write LOI, draft 2 (due 2026-12-01)",1/2');
 assert.equal(lines[2],'"Grant Y, ""quoted""",,,Considering,,,,,0/0');
 // An empty board exports the header only, and a missing pipeline reads
 // as a blank row, never as an error.
 assert.equal(buildGrantsCsv([]),'Title,Agency,Opportunity number,Stage,Close date,Days left,Amount,Next task,Tasks done/total\r\n');
 const blank=buildGrantsCsv([{title:'Grant Z'}]).slice(0,-2).split('\r\n');
 assert.equal(blank[1],'Grant Z,,,,,,,,0/0');
});

test('feature 3: board and Pipeline card show amount and next task, and the stage filter offers the ten',()=>{
 const ws=readFileSync(new URL('../assets/workspace.mjs',import.meta.url),'utf8');
 assert.ok(ws.includes("const PIPELINE_STATUSES=['Considering','Planned','LOI In Progress','LOI Submitted','Application In Progress','Application Submitted','Declined','Abandoned','Awarded-Active','Awarded-Closed']"));
 assert.ok(ws.includes("PIPELINE_STAGE_MAP={Considering:'Considering',Drafting:'Application In Progress',Submitted:'Application Submitted',Awarded:'Awarded-Active','Not awarded':'Declined'}"));
 assert.ok(ws.includes("if(typeof pl.amount==='number')c.append(node('p','Amount: '+boardMoney(pl.amount)))"));
 assert.ok(ws.includes("if(pl.nextTask)c.append(node('p','Next task: '+pl.nextTask.type+' · '+pl.nextTask.title"));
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
 for(const bad of ['Urgent','full proposal','LOI ',123,{}])assert.throws(()=>core.apply(s,'pipeline',{status:'Considering',deadline:null,tasks:[{title:'Do it',type:bad}]},'u'),e=>e.status===400);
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
 assert.ok(ws.includes("const type=f.querySelector('select')?.value||'General'"));
 assert.ok(ws.includes("{title,type,done:false,due:null}"));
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
  const on=await createHandler()({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:true})});
  assert.equal(on.statusCode,200);
  assert.deepEqual(JSON.parse(on.body),{saved:true,enabled:true});
  const off=await createHandler()({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:false})});
  assert.equal(off.statusCode,200);
  assert.deepEqual(JSON.parse(off.body),{saved:true,enabled:false});
  // Only the admit check and the toggle RPC ran: no project was loaded.
  assert.deepEqual(calls.map(c=>c.name),['admit','grant_reminders','admit','grant_reminders']);
  assert.deepEqual(calls[1].args,{p_org:'22222222-2222-4222-8222-222222222222',p_user:'11111111-1111-4111-8111-111111111111',p_enabled:true});
  assert.equal(calls[3].args.p_enabled,false);
  // A non-boolean toggle value and an unexpected field are rejected.
  const bad=await createHandler()({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:'yes'})});
  assert.equal(bad.statusCode,400);
  const extra=await createHandler()({httpMethod:'POST',headers:{authorization:'Bearer x'},body:JSON.stringify({action:'grantReminders',orgId:'22222222-2222-4222-8222-222222222222',enabled:true,projectId:'33333333-3333-4333-8333-333333333333'})});
  assert.equal(extra.statusCode,400);
 }finally{S.kb.configuration=originalConfig;S.kb.authenticate=originalAuth;S.rpc=originalRpc;process.env=env;}
});

test('feature 4: organizations list carries the grant reminders toggle, and no new cron schedule is added',()=>{
 const src=readFileSync(new URL('../netlify/functions/knowledge.js',import.meta.url),'utf8');
 assert.ok(src.includes("kb_organizations(id,name,grant_reminders_enabled)"));
 const toml=readFileSync(new URL('../netlify.toml',import.meta.url),'utf8');
 // The hourly workspace-reminders schedule is the only reminder schedule;
 // no new scheduled function is added for grant reminders.
 assert.ok(toml.includes('[functions."workspace-reminders-scheduled"]'));
 assert.ok(!toml.includes('grant-reminders-scheduled'));
});
