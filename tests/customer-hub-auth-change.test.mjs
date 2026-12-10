// Finding B1: the customer hub blamed every interrupted request on an
// account change. The epoch bump fires on clear(), which auth.html calls
// on sign-out, so a request in flight while the user signs out was
// reported as "Account changed." even though no account changed. The
// fix classifies against the live session with resolveAuthChange(),
// exactly as workspace.mjs does. Each test fails on the old code: the
// old api() threw the bare 'Account changed.' for all three outcomes.
import {test} from 'node:test';
import assert from 'node:assert/strict';

class FakeEl{
 constructor(tag){this.tagName=tag;this.children=[];this.textContent='';this.className='';this.type='';this.disabled=false;this.onclick=null;this.hidden=false;this.attrs={};}
 setAttribute(k,v){this.attrs[k]=v;}
 append(...kids){this.children.push(...kids);}
 replaceChildren(...kids){this.children=kids;}
 click(){return this.onclick?this.onclick():undefined;}
}
globalThis.document={createElement:(tag)=>new FakeEl(tag)};
const {createCustomerHub}=await import('../assets/customer-hub.mjs');
const user=(id,email)=>({id,email});

function setup(){
 let liveSession={user:user('u1','one@example.invalid')};
 let careCalled=false,careResolve=null;
 globalThis.fetch=async(url)=>{
  if(String(url).includes('/auth-config'))return {ok:true,json:async()=>({customerCare:true,authenticatedCheckout:false})};
  if(String(url).includes('/account-usage'))return {ok:false,json:async()=>({})};
  if(String(url).includes('/customer-care')){careCalled=true;return new Promise((resolve)=>{careResolve=()=>resolve({ok:true,json:async()=>({notice:'',deliveries:[],submissions:[],hasMore:false})});});}
  throw Error('unexpected fetch '+url);
 };
 const getSession=async()=>({data:{session:liveSession}});
 const container=new FakeEl('section');
 const hub=createCustomerHub(container,getSession);
 const status=()=>container.children.find((el)=>el.tagName==='p'&&el.attrs.role==='status');
 const loadButton=()=>container.children.find((el)=>el.tagName==='button'&&el.textContent==='Load proposal history');
 return {hub,container,status,loadButton,get careCalled(){return careCalled;},resolveCare:()=>careResolve(),setLiveSession:(session)=>{liveSession=session;}};
}

async function interruptLoad(t){
 const s=setup();
 await s.hub.show(user('u1','one@example.invalid'));
 const button=s.loadButton();
 assert.ok(button,'hub must offer Load proposal history');
 // Capture the status element now: clear() replaces the container
 // children, so the element must be held by reference afterwards.
 const statusEl=s.status();
 assert.ok(statusEl,'hub must render a status line');
 const done=button.click();
 for(let i=0;i<100&&!s.careCalled;i++)await new Promise((r)=>setTimeout(r,0));
 assert.ok(s.careCalled,'customer-care request must be in flight before the interruption');
 return {s,done,statusEl};
}

test('an interrupted hub request after sign-out says the session ended, not that the account changed',async()=>{
 const {s,done,statusEl}=await interruptLoad();
 s.hub.clear();
 s.setLiveSession(null);
 s.resolveCare();
 await done;
 assert.equal(statusEl.textContent,'Your session ended. Sign in again.');
});

test('an interrupted hub request names a real account change when a different user is live',async()=>{
 const {s,done,statusEl}=await interruptLoad();
 s.hub.clear();
 s.setLiveSession({user:user('u2','two@example.invalid')});
 s.resolveCare();
 await done;
 assert.equal(statusEl.textContent,'Account changed. Sign in again.');
});

test('an interrupted hub request for the same live user says the view was replaced',async()=>{
 const {s,done,statusEl}=await interruptLoad();
 s.hub.clear();
 s.resolveCare();
 await done;
 assert.equal(statusEl.textContent,'This request was replaced by a newer view. Try again.');
});
