import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const share=require('../netlify/functions/lib/proposal-share');
const core=require('../netlify/functions/lib/proposal-core');

// Proposal top 10, PR 2: review, check, send, follow up (Dec 9, 2026).
// One section per feature; each section is independently readable.
// Share.html deploy fix (Commit 1): the public share page and its
// module were in the repo but missing from scripts/build-site.mjs, so
// every share link 404d in production. The build test asserts the files
// deploy; this file asserts the hub behaviour the same live run caught.

// --- Share.html fix: revoked links appear in the activity feed ---

test('share fix: a revoked link adds a revoked entry to the activity feed',()=>{
 const shares=[{id:'a',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:'2026-12-09T03:00:00Z',created_at:'2026-12-09T00:00:00Z',first_viewed_at:null,last_viewed_at:null}];
 const hub=share.hubModel(shares,[]);
 assert.ok(hub.feed.some(f=>f.kind==='revoked'&&f.recipientName==='Pat'&&f.text==='Link revoked for Pat'));
 assert.equal(hub.feed.filter(f=>f.kind==='revoked').length,1);
});
test('share fix: sent and sign events appear in the activity feed',()=>{
 const shares=[{id:'a',recipient_name:'Pat',recipient_email:'pat@example.com',expires_at:null,revoked_at:null,created_at:'2026-12-09T00:00:00Z',first_viewed_at:'2026-12-09T01:00:00Z',last_viewed_at:'2026-12-09T01:00:00Z'}];
 const events=[
  {id:'e1',share_id:'a',event_type:'sent',section_id:null,seconds:null,detail:{subject:'Proposal for review'},created_at:'2026-12-09T00:30:00Z'},
  {id:'e2',share_id:'a',event_type:'view',section_id:null,seconds:null,detail:{},created_at:'2026-12-09T01:00:00Z'},
  {id:'e3',share_id:'a',event_type:'sign',section_id:null,seconds:null,detail:{name:'Pat'},created_at:'2026-12-09T02:00:00Z'}];
 const hub=share.hubModel(shares,events);
 assert.ok(hub.feed.some(f=>f.kind==='sent'&&f.recipientName==='Pat'));
 assert.ok(hub.feed.some(f=>f.kind==='sign'&&f.recipientName==='Pat'));
 assert.equal(hub.feed[0].kind,'sign');
});
