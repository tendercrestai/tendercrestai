// Conversion fix: the Google tag may load on /auth.html?checkout=complete
// only (the Stripe success URL), still consent-gated, so a first paid
// subscription is counted even when the buyer never revisits the homepage.
// It must NOT load on any other auth URL.
import {test} from 'node:test';import assert from 'node:assert/strict';

function makeElement(tag){const el={tagName:tag.toUpperCase(),id:'',children:[],style:{cssText:'',display:''},attributes:{},textContent:'',hidden:false,disabled:false,type:'',href:'',src:'',async:false,onerror:null,onclick:null,append(...nodes){for(const n of nodes)el.children.push(n);return el;},setAttribute(k,v){el.attributes[k]=String(v);},getAttribute(k){return el.attributes[k]??null;},querySelector(){return null;},focus(){}};Object.defineProperty(el,'firstChild',{get(){return el.children[0]||null;}});return el;}
const store=new Map();
function defineGlobal(name,value){Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});}
defineGlobal('localStorage',{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>{store.set(k,String(v));},removeItem:k=>{store.delete(k);}});
defineGlobal('navigator',{});
const locationStub={pathname:'/auth.html',hash:'',search:'?checkout=complete',href:'https://www.tendercrestai.com/auth.html?checkout=complete'};
defineGlobal('location',locationStub);
const gtagCalls=[];
defineGlobal('window',{addEventListener(){},dataLayer:[],gtag:(...args)=>{gtagCalls.push(args);}});
const head=makeElement('head');const body=makeElement('body');
defineGlobal('document',{createElement:tag=>makeElement(tag),body,head,querySelector:()=>null,readyState:'complete'});
const fetchCalls=[];
defineGlobal('fetch',async url=>{fetchCalls.push(String(url));return {ok:true,json:async()=>({conversion:{transaction_id:'a'.repeat(64),value:299,currency:'USD'}})};});
const KEY='tendercrest.google-ads-consent.v1';
const tick=()=>new Promise(r=>setTimeout(r,10));
function setLocation(pathname,search){locationStub.pathname=pathname;locationStub.search=search;locationStub.hash='';locationStub.href='https://www.tendercrestai.com'+pathname+search;}
function grantConsent(){store.set(KEY,JSON.stringify({allowed:true,since:Date.now(),expires:Date.now()+86400000}));}

test('identifyGooglePurchase fires the conversion on /auth.html?checkout=complete',async()=>{
 setLocation('/auth.html','?checkout=complete');grantConsent();
 const m=await import('../assets/google-ads.mjs?checkout-page');
 await m.identifyGooglePurchase('session-token');
 await tick();
 assert.equal(fetchCalls.filter(u=>u.includes('google-ads-conversion')).length,1,'conversion check requested once');
 const event=gtagCalls.find(a=>a[0]==='event'&&a[1]==='conversion');
 assert.ok(event,'gtag conversion event fired');
 assert.equal(event[2].send_to,'AW-18539401980/5KPpCP7TuK0dEPylo4hF');
 assert.equal(event[2].value,299);assert.equal(event[2].currency,'USD');assert.equal(event[2].transaction_id,'a'.repeat(64));
});

test('identifyGooglePurchase does nothing on other auth URLs',async()=>{
 for(const [pathname,search,query] of [['/auth.html','','plain-auth'],['/auth.html','?checkout=cancelled','cancelled'],['/auth.html','?checkout=complete&next=workspace','extra-param']]){
  setLocation(pathname,search);grantConsent();fetchCalls.length=0;gtagCalls.length=0;
  const m=await import('../assets/google-ads.mjs?'+query);
  await m.identifyGooglePurchase('session-token');await tick();
  assert.equal(fetchCalls.length,0,pathname+search+' must not request the conversion check');
  assert.equal(gtagCalls.filter(a=>a[0]==='event'&&a[1]==='conversion').length,0,pathname+search+' must not fire a conversion');
 }
});
