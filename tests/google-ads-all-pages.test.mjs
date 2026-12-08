// Google tag scope (Dec 5): the tag loads on every public landing page
// once consent is granted, and never on sign-in, account or document
// workspace pages (except the checkout-complete conversion page, covered
// by google-ads-conversion-page.test.mjs). The consent gate, the GPC/DNT
// respect and the query-parameter allowlist still apply on every page.
import {test} from 'node:test';import assert from 'node:assert/strict';

function makeElement(tag){const el={tagName:tag.toUpperCase(),id:'',children:[],style:{cssText:'',display:''},attributes:{},textContent:'',hidden:false,disabled:false,type:'',href:'',src:'',async:false,onerror:null,onclick:null,append(...nodes){for(const n of nodes)el.children.push(n);return el;},removeChild(node){const i=el.children.indexOf(node);if(i>=0)el.children.splice(i,1);return node;},setAttribute(k,v){el.attributes[k]=String(v);},getAttribute(k){return el.attributes[k]??null;},querySelector(){return null;},focus(){}};Object.defineProperty(el,'firstChild',{get(){return el.children[0]||null;}});return el;}
const store=new Map();
function defineGlobal(name,value){Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});}
defineGlobal('localStorage',{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>{store.set(k,String(v));},removeItem:k=>{store.delete(k);}});
defineGlobal('navigator',{});
const locationStub={pathname:'/',hash:'',search:'',href:'https://www.tendercrestai.com/'};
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
function reset(){store.clear();gtagCalls.length=0;head.children.length=0;body.children.length=0;}
function tagLoaded(){return gtagCalls.some(a=>a[0]==='config'&&a[1]==='AW-18539401980')&&head.children.some(el=>el.tagName==='SCRIPT'&&String(el.src).includes('googletagmanager.com/gtag/js?id=AW-18539401980'));}
let n=0;
async function loadModule(){return import('../assets/google-ads.mjs?all-pages-'+(n++));}

test('tag loads on non-homepage landing pages after consent',async()=>{
 for(const pathname of ['/pricing.html','/opportunities.html','/opportunities/nyc','/tools/shredder','/compare/loopio','/teardowns','/teardowns/federal-it-services-47-requirements']){
  reset();setLocation(pathname);grantConsent();await loadModule();await tick();
  assert.ok(tagLoaded(),pathname+' must load the tag after consent');
 }
});

test('tag loads on the clean /pricing URL after consent (Dec 5 live-check defect)',async()=>{
 // PUBLIC_PAGES listed '/pricing.html' but not the clean '/pricing' alias
 // (netlify.toml rewrites /pricing to /pricing.html with status 200, so
 // the browser sees /pricing and publicPage() returned false). The tag,
 // the consent option and the footer settings button never loaded there.
 reset();setLocation('/pricing');grantConsent();await loadModule();await tick();
 assert.ok(tagLoaded(),'/pricing must load the tag after consent');
 reset();setLocation('/pricing.html');grantConsent();await loadModule();await tick();
 assert.ok(tagLoaded(),'/pricing.html must still load the tag after consent');
});

test('tag does not load on sign-in, account or workspace pages even with consent',async()=>{
 for(const pathname of ['/auth.html','/workspace.html','/knowledge.html','/compliance.html','/rfp-upload.html']){
  reset();setLocation(pathname);grantConsent();await loadModule();await tick();
  assert.ok(!tagLoaded(),pathname+' must never load the tag');
 }
});

test('consent gate still applies on a tagged landing page',async()=>{
 reset();setLocation('/pricing.html');await loadModule();await tick();
 assert.ok(!tagLoaded(),'/pricing.html must not load the tag without consent');
});

test('query-parameter guard still applies on a tagged landing page',async()=>{
 reset();setLocation('/pricing.html','?utm_source=google');grantConsent();await loadModule();await tick();
 assert.ok(tagLoaded(),'/pricing.html?utm_source=google must load the tag');
 reset();setLocation('/pricing.html','?fbclid=abc123');grantConsent();await loadModule();await tick();
 assert.ok(tagLoaded(),'/pricing.html?fbclid=… must load the tag (Meta ad clicks are measurable)');
 reset();setLocation('/pricing.html','?msclkid=abc123');grantConsent();await loadModule();await tick();
 assert.ok(tagLoaded(),'/pricing.html?msclkid=… must load the tag (Microsoft ad clicks are measurable)');
 reset();setLocation('/pricing.html','?foo=bar');grantConsent();await loadModule();await tick();
 assert.ok(!tagLoaded(),'/pricing.html?foo=bar must not load the tag');
});
