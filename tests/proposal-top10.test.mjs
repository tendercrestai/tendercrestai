import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const share=require('../netlify/functions/lib/proposal-share');
const core=require('../netlify/functions/lib/proposal-core');
const S=require('../netlify/functions/lib/proposal-service');
const {createHandler}=require('../netlify/functions/proposal-share');
process.env.ANALYTICS_SIGNING_SECRET='test-signing-secret-at-least-32-chars-long';

// Proposal top 10, PR 1: share, track, and price (Dec 9, 2026). One
// section per feature; each section is independently readable.
// Feature 1 is share links + the per-document tracking hub.

// --- Feature 1: signed share tokens ---

test('feature 1: share token round-trips and a tampered token is rejected',()=>{
 const id='11111111-1111-4111-8111-111111111111';
 const token=share.sign(id);
 assert.equal(share.verifyShareToken(token),id);
 assert.throws(()=>share.verifyShareToken(token.slice(0,-1)+'0'),e=>e.status===401);
 assert.throws(()=>share.verifyShareToken('not-a-token'),e=>e.status===401);
 assert.throws(()=>share.verifyShareToken(id),e=>e.status===401);
});
test('feature 1: a free-tools job token never verifies as a share token',()=>{
 const F=require('../netlify/functions/lib/free-tools');
 const jobToken=F.sign('11111111-1111-4111-8111-111111111111');
 assert.throws(()=>share.verifyShareToken(jobToken),e=>e.status===401);
});
test('feature 1: share state distinguishes active, expired, revoked and missing',()=>{
 assert.equal(share.shareState(null),'not-found');
 assert.equal(share.shareState({revoked_at:'2026-12-09T00:00:00Z'}),'revoked');
 assert.equal(share.shareState({expires_at:'2020-01-01T00:00:00Z'}),'expired');
 assert.equal(share.shareState({expires_at:new Date(Date.now()+86400000).toISOString()}),'active');
 assert.equal(share.shareState({expires_at:null}),'active');
});

// --- Feature 1: public view model ---

function projectFixture(){const s=core.initial('Fictional','Fictional');s.sections=[{id:'sec-a',title:'Introduction',text:'We will deliver the work on time.',revision:0,status:'draft',claims:[],unverified:false},{id:'sec-b',title:'Empty section',text:'',revision:0,status:'draft',claims:[],unverified:false},{id:'sec-c',title:'Placeholder only',text:'[NEEDS INPUT: staffing plan]',revision:0,status:'draft',claims:[],unverified:false}];s.requirements=[{id:'r1',text:'Submit by Friday.',mandatory:'Yes',category:'Administrative',status:'Needs Review',support:'needs review',sources:[]}];s.comments=[{actor:'someone',createdAt:'2026-12-09',text:'Internal only'}];return {id:'11111111-1111-4111-8111-111111111111',revision:4,org_id:'22222222-2222-4222-8222-222222222222',state:s,evidence_epoch:0};}
test('feature 1: public view shares only drafted sections and no internal data',()=>{
 const view=share.publicView(projectFixture(),{id:'33333333-3333-4333-8333-333333333333',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,created_at:'2026-12-09T00:00:00Z'});
 assert.equal(view.title,'Fictional');
 assert.equal(view.sections.length,1);
 assert.equal(view.sections[0].title,'Introduction');
 assert.equal(view.sectionsShared,1);
 assert.equal(view.sectionsTotal,3);
 assert.ok(!('comments' in view)&&!('requirements' in view)&&!JSON.stringify(view).includes('Internal only'));
 assert.ok(!JSON.stringify(view).includes('NEEDS INPUT'));
});

// --- Feature 1: tracking hub model ---

test('feature 1: hub counts one open per recipient and feeds newest first',()=>{
 const shares=[{id:'a',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:null,created_at:'2026-12-09T00:00:00Z',first_viewed_at:'2026-12-09T01:00:00Z',last_viewed_at:'2026-12-09T02:00:00Z'},{id:'b',recipient_name:'Sam',recipient_email:'sam@example.com',expires_at:null,revoked_at:null,created_at:'2026-12-09T00:00:00Z',first_viewed_at:null,last_viewed_at:null}];
 const events=[{id:'e1',share_id:'a',event_type:'view',section_id:null,seconds:null,detail:{},created_at:'2026-12-09T01:00:00Z'},{id:'e2',share_id:'a',event_type:'view',section_id:null,seconds:null,detail:{},created_at:'2026-12-09T02:00:00Z'},{id:'e3',share_id:'a',event_type:'dwell',section_id:'sec-a',seconds:42,detail:{},created_at:'2026-12-09T01:30:00Z'}];
 const hub=share.hubModel(shares,events);
 assert.equal(hub.shares[0].viewed,true);
 assert.equal(hub.shares[1].viewed,false);
 assert.equal(hub.shares[0].totalDwellSeconds,42);
 assert.deepEqual(hub.shares[0].dwellBySection,{'sec-a':42});
 assert.ok(Date.parse(hub.feed[0].at)>=Date.parse(hub.feed[1].at));
 assert.ok(hub.feed.some(f=>f.kind==='created'&&f.recipientName==='Sam'));
});

// --- Feature 1: proposal-share handler ---

const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
let original,env,role,calls,shareRow,projectRow;
const event=body=>({httpMethod:'POST',headers:{'x-nf-client-connection-ip':'127.0.0.1',authorization:'Bearer <redacted>'},body:JSON.stringify(body)});
beforeEach(()=>{env={...process.env};process.env.PROPOSAL_WORKSPACE_ENABLED='true';original={};for(const key of ['rpc','project','db'])original[key]=S[key];original.config=S.kb.configuration;original.auth=S.kb.authenticate;original.kbRpc=S.kb.rpc;S.kb.configuration=()=>({});S.kb.rpc=async(c,n)=>{calls.push(n);};S.kb.authenticate=async e=>{if(!e.headers.authorization)S.kb.fail(401,'Sign in');return {user:{id},token:'test'};};calls=[];role='manager';shareRow={id:other,project_id:id,org_id:other,recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:null,first_viewed_at:null,last_viewed_at:null,created_at:'2026-12-09T00:00:00Z'};projectRow=projectFixture();
 S.rpc=async(c,n,args)=>{calls.push(n);if(n==='proposal_share_open')return [shareRow];if(n==='proposal_share_view')return {...shareRow,first_viewed_at:'2026-12-09T01:00:00Z',last_viewed_at:'2026-12-09T01:00:00Z'};if(n==='proposal_share_create')return {...shareRow,id:'44444444-4444-4444-8444-444444444444'};if(n==='proposal_share_list')return [shareRow];if(n==='proposal_share_events')return [];if(n==='proposal_share_revoke')return {...shareRow,revoked_at:'2026-12-09T03:00:00Z'};if(n==='ft_admit'||n==='proposal_share_dwell')return;throw Error('unexpected rpc '+n);};
 S.project=async(c,u,x,roles)=>{if(x!==id)S.kb.fail(403,'Denied');if(roles&&!roles.includes(role))S.kb.fail(403,'Denied');return projectRow;};
 S.db=async()=> [projectRow];});
afterEach(()=>{for(const [k,v]of Object.entries(original)){if(k==='config')S.kb.configuration=v;else if(k==='auth')S.kb.authenticate=v;else if(k==='kbRpc')S.kb.rpc=v;else S[k]=v;}process.env=env;});
const run=body=>createHandler()(event(body));
test('feature 1: public view returns the public model and records one open',async()=>{
 const token=share.sign(other);const r=await run({action:'view',token});assert.equal(r.statusCode,200);const v=JSON.parse(r.body).view;assert.equal(v.sections.length,1);assert.equal(v.recipientName,'Pat');assert.ok(calls.includes('proposal_share_view'));assert.ok(calls.includes('ft_admit'));
});
test('feature 1: expired and revoked links return 410, bad tokens 401',async()=>{
 shareRow.expires_at='2020-01-01T00:00:00Z';let r=await run({action:'view',token:share.sign(other)});assert.equal(r.statusCode,410);
 shareRow.expires_at=null;shareRow.revoked_at='2026-12-09T00:00:00Z';r=await run({action:'view',token:share.sign(other)});assert.equal(r.statusCode,410);
 shareRow.revoked_at=null;r=await run({action:'view',token:'bad.token'});assert.equal(r.statusCode,401);
});
test('feature 1: create validates recipient and expiry; viewer cannot create or revoke',async()=>{
 let r=await run({action:'create',projectId:id,recipientName:'Pat',recipientEmail:'not-an-email'});assert.equal(r.statusCode,400);
 r=await run({action:'create',projectId:id,recipientName:'Pat',recipientEmail:'pat@example.com',expiresAt:'2020-01-01'});assert.equal(r.statusCode,400);
 r=await run({action:'create',projectId:id,recipientName:'Pat',recipientEmail:'pat@example.com'});assert.equal(r.statusCode,200);const created=JSON.parse(r.body);assert.equal(share.verifyShareToken(created.token),'44444444-4444-4444-8444-444444444444');
 role='viewer';r=await run({action:'create',projectId:id,recipientName:'Pat',recipientEmail:'pat@example.com'});assert.equal(r.statusCode,403);
 r=await run({action:'revoke',projectId:id,shareId:other});assert.equal(r.statusCode,403);
 role='manager';r=await run({action:'revoke',projectId:id,shareId:other});assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).revoked,true);
 r=await run({action:'list',projectId:id});assert.equal(r.statusCode,200);assert.equal(JSON.parse(r.body).hub.shares.length,1);
});
test('feature 1: dwell event validates seconds and section id',async()=>{
 const token=share.sign(other);let r=await run({action:'event',token,type:'dwell',sectionId:'sec-a',seconds:42});assert.equal(r.statusCode,200);assert.ok(calls.includes('proposal_share_dwell'));
 r=await run({action:'event',token,type:'dwell',sectionId:'sec-a',seconds:99999});assert.equal(r.statusCode,400);
 r=await run({action:'event',token,type:'select'});assert.equal(r.statusCode,400);
});
