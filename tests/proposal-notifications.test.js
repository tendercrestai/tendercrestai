const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const S=require('../netlify/functions/lib/proposal-service'),maintenance=require('../netlify/functions/proposal-maintenance');
const id='11111111-1111-4111-8111-111111111111';const budget=require('../netlify/functions/lib/reminder-budget');let original,env,row,state,sends;
beforeEach(()=>{env={...process.env};process.env.PROPOSAL_WORKSPACE_ENABLED='true';process.env.PROPOSAL_COLLABORATION_ENABLED='true';process.env.PROPOSAL_EMAIL_LIVE='false';process.env.PROPOSAL_EMAIL_TEST_RECIPIENTS='delivered@resend.dev';process.env.PROPOSAL_PUBLIC_ORIGIN='https://test.netlify.app';process.env.RESEND_API_KEY='server-only';original={db:S.db,rpc:S.rpc,project:S.project};budget.admit=async()=>true;row={id,project_id:id,user_id:id,email_state:'Pending'};state='Pending';sends=[];S.db=async(c,path,opts)=>{if(path.startsWith('pw_files'))return [];if(path.startsWith('pw_projects'))return [];if(opts?.method==='PATCH'){state=opts.body.email_state;return [];}return ['Sent','Suppressed','Uncertain'].includes(state)?[]:[row];};S.project=async()=>({});S.rpc=async(c,name,args)=>{if(name==='orphan_files')return [];if(name==='reminders')return 0;assert.equal(name,'notification_targets');assert.equal(args.p_claim,true);return {id,projectId:id,email:'delivered@resend.dev',kind:'mention'};};});
afterEach(()=>{Object.assign(S,original);process.env=env;});
const send=async(url,init)=>{sends.push({url,...init});return new Response(JSON.stringify({id:'sandbox-delivery'}),{status:200});};
test('opt-in sandbox message has stable provider idempotency and contains no customer content',async()=>{await maintenance.run({}, {send});assert.equal(state,'Sent');assert.equal(sends.length,1);assert.equal(sends[0].headers['Idempotency-Key'],'pw-'+id);const body=JSON.parse(sends[0].body);assert.deepEqual(body.to,['delivered@resend.dev']);assert.ok(body.text.includes('/workspace.html#'+id));assert.ok(!body.text.includes('proposal title'));await maintenance.run({}, {send});assert.equal(sends.length,1);});
test('a retry after uncertain provider response uses the same request identity',async()=>{let first;await maintenance.run({}, {send:async(u,x)=>{first=x;throw Error('timeout');}});assert.equal(state,'Failed');await maintenance.run({}, {send});assert.equal(state,'Sent');assert.equal(first.headers['Idempotency-Key'],sends[0].headers['Idempotency-Key']);assert.equal(first.body,sends[0].body);});
test('test mode suppresses recipients outside explicit sandbox allowlist',async()=>{process.env.PROPOSAL_EMAIL_TEST_RECIPIENTS='another@resend.dev';await maintenance.run({}, {send});assert.equal(state,'Suppressed');assert.equal(sends.length,0);});
test('removed members do not receive email even after a queued notification exists',async()=>{S.rpc=async(c,name)=>name==='orphan_files'?[]:null;await maintenance.run({}, {send});assert.equal(sends.length,0);});
test('membership is rechecked immediately before provider delivery',async()=>{S.project=async()=>{throw Error('removed');};await maintenance.run({}, {send});assert.equal(sends.length,0);});
test('HTTP callers cannot trigger scheduled maintenance without the private worker secret',async()=>{const r=await maintenance.handler({httpMethod:'POST',headers:{}});assert.equal(r.statusCode,403);});
test('live reminders require a valid future-only activation boundary',async()=>{process.env.PROPOSAL_EMAIL_LIVE='true';delete process.env.PROPOSAL_EMAIL_START_AT;await assert.rejects(()=>maintenance.run({}, {send}),/activation time/);assert.equal(sends.length,0);});
test('live queries exclude the old notification backlog and use the approved sender',async()=>{process.env.PROPOSAL_EMAIL_LIVE='true';process.env.PROPOSAL_EMAIL_START_AT='2026-10-26T07:00:00Z';const db=S.db;let query;S.db=async(c,p,o)=>{if(p.startsWith('pw_notifications?email_state'))query=p;return db(c,p,o);};await maintenance.run({}, {send});assert.ok(query.includes('created_at=gte.2026-10-26T07%3A00%3A00.000Z'));assert.equal(JSON.parse(sends[0].body).from,'TenderCrest AI <hello@tendercrestai.com>');});
test('a preference revoked after claiming prevents a provider send',async()=>{const db=S.db;S.db=async(c,p,o)=>p.startsWith('pw_members?')?[]:db(c,p,o);await maintenance.run({}, {send});assert.equal(sends.length,0);assert.equal(state,'Suppressed');});

test('exhausted daily reminder budget defers without a provider send',async()=>{process.env.PROPOSAL_EMAIL_LIVE='true';process.env.PROPOSAL_EMAIL_START_AT='2026-10-26T07:00:00Z';budget.admit=async()=>false;await maintenance.run({}, {send});assert.equal(sends.length,0);assert.equal(state,'Pending');});

// Grant deadline reminders (Feature 4, Dec 8, 2026): a grant-due
// notification goes out through the same hourly run and Resend path, with
// its own subject and threshold wording, still with no project or grant
// title in the email, and a link back to the project Overview where the
// organization toggle lives.
test('grant close date reminder email names the threshold and links to the workspace, with no title',async()=>{
 row.kind='grant-due';row.event_key='grant-due:'+id+':7';
 S.rpc=async(c,name)=>{if(name==='orphan_files')return [];if(name==='reminders')return 0;return {id,projectId:id,email:'delivered@resend.dev',kind:'grant-due'};};
 await maintenance.run({}, {send});
 assert.equal(state,'Sent');assert.equal(sends.length,1);
 const body=JSON.parse(sends[0].body);
 assert.equal(body.subject,'TenderCrest AI: grant close date reminder');
 assert.equal(body.from,'TenderCrest AI <hello@tendercrestai.com>');
 assert.ok(body.text.includes('is 7 days away'));
 assert.ok(body.text.includes('/workspace.html#'+id));
 assert.ok(body.text.includes('turn off grant deadline reminders for this organization in the project Overview'));
 assert.ok(!body.text.includes('Grant X'));
 assert.equal(sends[0].headers['Idempotency-Key'],'pw-'+id);
});

test('grant close date reminder email uses singular wording at 1 day and passed wording after the close date',async()=>{
 for(const [key,phrase] of [['grant-due:'+id+':1','is 1 day away'],['grant-due:'+id+':3','is 3 days away'],['grant-due:'+id+':passed','has passed']]){
  row.kind='grant-due';row.event_key=key;state='Pending';sends=[];
  S.rpc=async(c,name)=>{if(name==='orphan_files')return [];if(name==='reminders')return 0;return {id,projectId:id,email:'delivered@resend.dev',kind:'grant-due'};};
  await maintenance.run({}, {send});
  assert.equal(sends.length,1);
  const body=JSON.parse(sends[0].body);
  assert.equal(body.subject,'TenderCrest AI: grant close date reminder');
  assert.ok(body.text.includes(phrase),key);
 }
});
