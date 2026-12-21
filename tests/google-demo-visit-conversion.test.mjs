// Demo-visit conversion (Dec 20): fires only with advertising consent on
// the demo route (/demo or /demo.html), once per browser session, with
// the Ads-tag destination and nominal $1 value. No GA4, no page_view.
import {test} from 'node:test';import assert from 'node:assert/strict';

function makeElement(tag){const el={tagName:tag.toUpperCase(),id:'',children:[],style:{cssText:'',display:''},attributes:{},textContent:'',hidden:false,disabled:false,type:'',href:'',src:'',async:false,onerror:null,onclick:null,append(...nodes){for(const n of nodes)el.children.push(n);return el;},removeChild(node){const i=el.children.indexOf(node);if(i>=0)el.children.splice(i,1);return node;},setAttribute(k,v){el.attributes[k]=String(v);},getAttribute(k){return el.attributes[k]??null;},querySelector(){return null;},focus(){}};Object.defineProperty(el,'firstChild',{get(){return el.children[0]||null;}});return el;}
const store=new Map();const session=new Map();
function defineGlobal(name,value){Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});}
defineGlobal('localStorage',{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>{store.set(k,String(v));},removeItem:k=>{store.delete(k);}});
defineGlobal('sessionStorage',{getItem:k=>session.has(k)?session.get(k):null,setItem:(k,v)=>{session.set(k,String(v));},removeItem:k=>{session.delete(k);}});
defineGlobal('navigator',{});
const locationStub={pathname:'/demo.html',hash:'',search:'',href:'https://www.tendercrestai.com/demo.html',origin:'https://www.tendercrestai.com',reload(){}};
defineGlobal('location',locationStub);
const gtagCalls=[];
defineGlobal('window',{addEventListener(){},dataLayer:[],gtag:(...args)=>{gtagCalls.push(args);}});
const head=makeElement('head');const body=makeElement('body');
defineGlobal('document',{createElement:tag=>makeElement(tag),body,head,querySelector:()=>null,readyState:'complete'});
defineGlobal('fetch',async()=>{throw new Error('no network in this test');});
const KEY='tendercrest.google-ads-consent.v1';
const tick=()=>new Promise(r=>setTimeout(r,10));
function setLocation(pathname,search='',hash=''){locationStub.pathname=pathname;locationStub.search=search;locationStub.hash=hash;locationStub.href='https://www.tendercrestai.com'+pathname+search+hash;}
function grantConsent(){store.set(KEY,JSON.stringify({allowed:true,since:Date.now(),expires:Date.now()+86400000}));}
function reset(){store.clear();session.clear();gtagCalls.length=0;head.children.length=0;body.children.length=0;}
function demoEvents(){return gtagCalls.filter(a=>a[0]==='event'&&a[1]==='conversion'&&a[2]?.send_to==='AW-18539401980/VlsbCL-R6NAdEPylo4hF');}
let n=0;
async function loadModule(){return import('../assets/google-ads.mjs?demo-visit-'+(n++));}

test('demo visit fires once with consent on /demo.html and /demo',async()=>{
 for(const pathname of ['/demo.html','/demo']){
  reset();setLocation(pathname);grantConsent();await loadModule();await tick();
  const events=demoEvents();
  assert.equal(events.length,1,pathname+' must fire exactly one demo conversion');
  assert.equal(events[0][2].value,1.0);
  assert.equal(events[0][2].currency,'USD');
  assert.ok(!gtagCalls.some(a=>a[0]==='config'&&a[2]?.send_page_view!==false),'page_view must stay disabled');
 }
});

test('demo visit does not fire without consent or off the demo route',async()=>{
 reset();setLocation('/demo.html');await loadModule();await tick();
 assert.equal(demoEvents().length,0,'no consent, no demo conversion');
 reset();setLocation('/pricing.html');grantConsent();await loadModule();await tick();
 assert.equal(demoEvents().length,0,'non-demo page must not fire demo conversion');
 reset();setLocation('/demo.html','?foo=bar');grantConsent();await loadModule();await tick();
 assert.equal(demoEvents().length,0,'unsafe URL must not fire demo conversion');
});

test('demo visit is deduplicated within a browser session',async()=>{
 reset();setLocation('/demo.html');grantConsent();await loadModule();await tick();
 assert.equal(demoEvents().length,1);
 // Simulate refresh/re-import in the same session: session flag persists.
 await loadModule();await tick();
 assert.equal(demoEvents().length,1,'second load in same session must not re-fire');
});
