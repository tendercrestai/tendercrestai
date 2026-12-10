// Auth and session regressions for the Dec 9 E2E audit (slice C):
// #2 logout restores, B1/#6 "Account changed" kickouts, #12 three header
// auth states, #10 header/footer chrome, #16 unexplained auth-footer
// buttons, grants #20 /account.html 404, and the LA "Sort this results
// page" typo handed off from slice A. Each test fails on the old code:
// the old header sync ran once and only in the signed-in direction, the
// old workspace handler gated on any event without the signed-in user,
// and the old logout called signOut once and trusted it.
import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {dirname,join} from 'node:path';import {fileURLToPath} from 'node:url';
const root=join(dirname(fileURLToPath(import.meta.url)),'..');
const {syncSiteHeaderSession,hasStoredSession,clearStoredSessions}=await import('../assets/site-session.mjs');
const {resolveAuthChange,signOutCompletely}=await import('../assets/auth-journey.mjs');
const {siteHeader,siteFooter}=await import('../scripts/lib/site-chrome.mjs');
class FakeStorage{
 constructor(entries=[]){this.map=new Map(entries);}
 get length(){return [...this.map.keys()].length;}
 key(i){return [...this.map.keys()][i]??null;}
 getItem(k){return this.map.has(k)?this.map.get(k):null;}
 setItem(k,v){this.map.set(k,String(v));}
 removeItem(k){this.map.delete(k);}
}
const TOKEN_KEY='sb-vfdwaqgfepvoujprtuww-auth-token';
const token=()=>JSON.stringify({access_token:'eyJ.test',refresh_token:'rt.test',expires_at:9999999999});
function fakeDoc(link,trial){return {querySelector:(sel)=>sel==='.site-login-link'?link:sel==='.site-trial-link'?trial??null:null};}
const user=(id,email)=>({id,email});

test('clearStoredSessions removes every Supabase session key and nothing else',()=>{
 const storage=new FakeStorage([[TOKEN_KEY,token()],[TOKEN_KEY+'-user',JSON.stringify({user:user('u1','a@example.invalid')})],[TOKEN_KEY+'-code-verifier','pkce'],['tendercrest.usage.choice.v1','{}'],['sb-other-auth-token',token()]]);
 assert.equal(clearStoredSessions(storage),4);
 assert.equal(storage.getItem(TOKEN_KEY),null);
 assert.equal(storage.getItem(TOKEN_KEY+'-user'),null);
 assert.equal(storage.getItem(TOKEN_KEY+'-code-verifier'),null);
 assert.equal(storage.getItem('sb-other-auth-token'),null);
 assert.equal(storage.getItem('tendercrest.usage.choice.v1'),'{}');
 assert.equal(clearStoredSessions(null),0);
});

test('header sync is deterministic in both directions, not one-shot',()=>{
 const link={textContent:'Log in',href:'/auth.html'};
 const trial={textContent:'Start trial',href:'/pricing'};
 const storage=new FakeStorage([[TOKEN_KEY,token()]]);
 assert.equal(syncSiteHeaderSession(fakeDoc(link,trial),storage),true);
 assert.equal(link.textContent,'My account');
 assert.equal(trial.textContent,'Open workspace');
 assert.equal(trial.href,'/workspace.html');
 // The sign-out case the old code never handled: the same page, after
 // the token is gone, must flip back to the logged-out labels instead
 // of keeping "My account" for the life of the page.
 storage.removeItem(TOKEN_KEY);
 assert.equal(syncSiteHeaderSession(fakeDoc(link,trial),storage),true);
 assert.equal(link.textContent,'Log in');
 assert.equal(link.href,'/auth.html');
 assert.equal(trial.textContent,'Start trial');
 assert.equal(trial.href,'/pricing');
});

test('resolveAuthChange ignores same-user events and spurious sign-outs',async()=>{
 const current=user('u1','one@example.invalid');
 assert.deepEqual(await resolveAuthChange('SIGNED_IN',{user:current},current,async()=>({data:{session:null}})),{kind:'ignore'});
 assert.deepEqual(await resolveAuthChange('TOKEN_REFRESHED',{user:current},current,async()=>({data:{session:null}})),{kind:'ignore'});
 // A SIGNED_OUT broadcast from another tab while this tab's session is
 // alive in storage (refresh-rotation loser) must not gate the page.
 assert.deepEqual(await resolveAuthChange('SIGNED_OUT',null,current,async()=>({data:{session:{user:current}}})),{kind:'ignore'});
 // A stale broadcast naming the old user while the live session is the
 // same user is also ignored.
 assert.deepEqual(await resolveAuthChange('SIGNED_IN',{user:user('u2','two@example.invalid')},current,async()=>({data:{session:{user:current}}})),{kind:'ignore'});
 assert.deepEqual(await resolveAuthChange('SIGNED_OUT',null,null,async()=>({data:{session:null}})),{kind:'ignore'});
});

test('resolveAuthChange names a real account change and a real session end',async()=>{
 const current=user('u1','one@example.invalid');
 const other=user('u2','two@example.invalid');
 // Live session for a different user: a real account change, named.
 assert.deepEqual(await resolveAuthChange('SIGNED_IN',{user:other},current,async()=>({data:{session:{user:other}}})),{kind:'account-changed',user:other});
 // No live session and no incoming user: the session ended, not an
 // account change.
 assert.deepEqual(await resolveAuthChange('SIGNED_OUT',null,current,async()=>({data:{session:null}})),{kind:'session-ended'});
 // No live session but the event names a different signed-in user.
 assert.deepEqual(await resolveAuthChange('SIGNED_IN',{user:other},current,async()=>({data:{session:null}})),{kind:'account-changed',user:other});
 // A getSession failure reads as a session end, never as an account change.
 assert.deepEqual(await resolveAuthChange('SIGNED_OUT',null,current,async()=>{throw Error('network down');}),{kind:'session-ended'});
});

test('signOutCompletely revokes server-side and verifies the token is gone',async()=>{
 const storage=new FakeStorage([[TOKEN_KEY,token()]]);
 const sessionStorage=new FakeStorage([[TOKEN_KEY,token()]]);
 let signOutCalls=0;
 const auth={signOut:async(scope)=>{signOutCalls++;assert.deepEqual(scope,{scope:'global'});return {error:null};},getSession:async()=>({data:{session:null}})};
 const outcome=await signOutCompletely(auth,[storage,sessionStorage],3,async()=>{});
 assert.deepEqual(outcome,{revoked:true,error:null});
 assert.equal(signOutCalls,1);
 assert.equal(hasStoredSession(storage),false);
 assert.equal(hasStoredSession(sessionStorage),false);
});

test('signOutCompletely retries when another tab restores the token mid-logout',async()=>{
 const storage=new FakeStorage([[TOKEN_KEY,token()]]);
 let signOutCalls=0,restored=false;
 const auth={
  signOut:async()=>{signOutCalls++;return {error:null};},
  getSession:async()=>{
   // First verify: a background tab's in-flight refresh lands a fresh
   // token after the sweep. The helper must sign out again to revoke
   // that restored session instead of reporting success.
   if(!restored){restored=true;storage.setItem(TOKEN_KEY,token());return {data:{session:{user:user('u1','one@example.invalid')}}};}
   return {data:{session:null}};
  }};
 const outcome=await signOutCompletely(auth,[storage],3,async()=>{});
 assert.equal(outcome.restored,undefined);
 assert.equal(outcome.revoked,true);
 assert.equal(signOutCalls,2);
 assert.equal(hasStoredSession(storage),false);
});

test('signOutCompletely still clears local keys when server revocation fails',async()=>{
 const storage=new FakeStorage([[TOKEN_KEY,token()]]);
 const auth={signOut:async()=>({error:Error('revocation failed')}),getSession:async()=>({data:{session:null}})};
 const outcome=await signOutCompletely(auth,[storage],3,async()=>{});
 assert.equal(outcome.revoked,false);
 assert.equal(outcome.error.message,'revocation failed');
 assert.equal(hasStoredSession(storage),false);
});

test('signOutCompletely reports restored when the token keeps coming back',async()=>{
 const storage=new FakeStorage([[TOKEN_KEY,token()]]);
 const auth={signOut:async()=>({error:null}),getSession:async()=>{storage.setItem(TOKEN_KEY,token());return {data:{session:{user:user('u1','one@example.invalid')}}};}};
 const outcome=await signOutCompletely(auth,[storage],2,async()=>{});
 assert.equal(outcome.restored,true);
 assert.equal(outcome.revoked,false);
});

test('every header variant carries a working Log in link',()=>{
 for(const page of ['index.html','about.html','pricing.html']){
  const header=siteHeader(page);
  assert.match(header,/href="\/auth\.html" class="site-login-link">Log in</);
  assert.match(header,/\/assets\/site-session\.mjs/);
 }
});

test('footer names the compare product XaitPorter, matching the compare hub',()=>{
 assert.match(siteFooter('about.html'),/>XaitPorter</);
 assert.ok(!/>Xait</.test(siteFooter('about.html')),'footer must not shorten the product name to Xait');
 assert.equal(siteFooter('index.html').match(/>XaitPorter</g).length,1);
});

test('footer link columns are identical on every page, with consistent casing',()=>{
 const columns=(html)=>html.match(/<div class="site-footer-cols">[\s\S]*?<\/div><div id="privacy-choices">/)[0];
 assert.equal(columns(siteFooter('index.html')),columns(siteFooter('about.html')));
 assert.equal(columns(siteFooter('pricing.html')),columns(siteFooter('about.html')));
 assert.match(siteFooter('about.html'),/>My account</);
 assert.ok(!siteFooter('about.html').includes('My Account'),'footer must not use capital-A My Account');
});

test('footer has no dead anchors',()=>{
 for(const page of ['index.html','about.html']){
  const footer=siteFooter(page);
  assert.ok(!/href="#/.test(footer),page+' footer must not link to a bare # anchor');
 }
 assert.match(siteFooter('index.html'),/href="\/auth\.html\?next=email-draft"[^>]*>Email a draft</);
 assert.ok(!siteFooter('index.html').includes('href="#portal"'),'Portal dead anchor must be gone');
});

test('netlify redirects /account.html to /auth',()=>{
 const toml=readFileSync(join(root,'netlify.toml'),'utf8');
 assert.match(toml,/from = "\/account\.html"\s*\n\s*to = "\/auth"\s*\n\s*status = 301/);
});

test('auth page explains the privacy-choices buttons in plain words',()=>{
 const html=readFileSync(join(root,'auth.html'),'utf8');
 assert.match(html,/id="privacy-choices"/);
 assert.match(html,/Rewardful affiliate attribution credits the partner who referred you/);
 assert.match(html,/Usage analytics counts visits with a random browser ID/);
 assert.match(html,/Neither choice is required to sign in/);
 assert.match(html,/signOutCompletely\(supabase\.auth\)/);
});

test('workspace gates through the classifier, never the bare user-id check',()=>{
 const source=readFileSync(join(root,'assets/workspace.mjs'),'utf8');
 assert.match(source,/resolveAuthChange\(event,s,current/);
 assert.ok(!source.includes('Account changed. Sign in and reload.'),'old mislabelled message must be gone');
 assert.match(source,/Your session ended\. Sign in again to continue\./);
 assert.match(source,/You are now signed in as /);
});

test('customer hub gates through the classifier, never the bare epoch check',()=>{
 const source=readFileSync(join(root,'assets/customer-hub.mjs'),'utf8');
 assert.match(source,/resolveAuthChange\('SIGNED_OUT',null,owner,getSession\)/);
 assert.ok(!source.includes("throw Error('Account changed.');"),'old mislabelled throw must be gone');
 assert.match(source,/Your session ended\. Sign in again\./);
 assert.match(source,/Account changed\. Sign in again\./);
});

test('mode=signup shows the create-account form with plan, trial, next steps and terms',()=>{
 const html=readFileSync(join(root,'auth.html'),'utf8');
 assert.match(html,/initialAuthView\(location\.search/);
 assert.match(html,/id="signupPlan"/);
 assert.match(html,/Your 14-day trial starts when you create your account/);
 assert.match(html,/What happens next: create your account, confirm your email, then sign in to start your trial/);
 assert.match(html,/id="signupTerms" type="checkbox" required/);
 assert.match(html,/I agree to the <a href="\/terms\.html">Terms of Service<\/a> and <a href="\/privacy\.html">Privacy Policy<\/a>/);
 assert.match(html,/signupPlan\(location\.search\)/);
 assert.match(html,/document\.title = view === "account" \? "My account \| TenderCrest AI" : view === "signup" \? "Create account \| TenderCrest AI"/);
});

test('lane sort label reads Sort these results in all seven lane files',()=>{
 for(const page of ['dc-opportunities.html','delaware-opportunities.html','grants-opportunities.html','la-opportunities.html','montgomery-opportunities.html','nyc-opportunities.html','opportunities.html']){
  const html=readFileSync(join(root,page),'utf8');
  assert.ok(html.includes('Sort these results'),page+' must read Sort these results');
  assert.ok(!html.includes('Sort this results page'),page+' must not keep the typo');
 }
});
