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
 const staged=core.apply(withRun,'pipeline',{status:'Drafting',deadline:'2026-12-15',tasks:[{title:'Confirm eligibility'}]},'user-1');
 const rerun=core.apply(staged,'assistantRun',{description:'Youth housing in Minnesota, updated',answers:{},matches:['1234568'],projectName:'Youth housing'},'user-1');
 assert.deepEqual(rerun.grantAssistant.matches,['1234568']);
 assert.equal(rerun.pipeline.status,'Drafting');
 assert.equal(rerun.pipeline.deadline,'2026-12-15');
 assert.equal(rerun.pipeline.tasks.length,1);
 assert.throws(()=>core.apply(fresh,'assistantRun',{description:'x',answers:{},matches:['not-a-number'],projectName:'X'},'u'),e=>e.status===400);
 assert.throws(()=>core.apply(fresh,'assistantRun',{description:'x',answers:{},matches:Array.from({length:26},()=> '1234567'),projectName:'X'},'u'),e=>e.status===400);
 assert.throws(()=>core.apply(fresh,'assistantRun',{description:'',answers:{},matches:[],projectName:'X'},'u'),e=>e.status===400);
});
