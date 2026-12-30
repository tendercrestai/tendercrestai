// Google measurement is independent of first-party usage and OpenAI consent.
// First-visit choice is collected through the shared consent banner
// (./consent-banner.mjs); this module only registers its option there.
import { registerConsentOption, showConsentBanner, setConsentStatus } from './consent-banner.mjs';
const KEY='tendercrest.google-ads-consent.v1',DAYS=30*86400000,ID='AW-18539401980',DEST=ID+'/5KPpCP7TuK0dEPylo4hF',DEMO_DEST=ID+'/VlsbCL-R6NAdEPylo4hF',DEMO_KEY='tendercrest.google-demo-visit.v1';
let loaded=false,token=null,busy=false,demoQueued=false;const queued=new Set();
const privacy=()=>navigator.globalPrivacyControl===true||navigator.doNotTrack==='1';
function read(k){try{return JSON.parse(localStorage.getItem(k));}catch{return null;}}
function write(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch{}}
const choice=()=>{const c=read(KEY);return c?.allowed===true&&Number.isSafeInteger(c.since)&&c.since<=Date.now()&&c.expires>Date.now()?c:null;};
// Public landing pages where the tag may load once consent is granted.
// Listed by both their .html path and their clean redirect URL (the
// netlify.toml rewrites are status 200, so the clean URL is what the
// browser sees). Teardowns match by prefix so future slugs are covered.
// Sign-in, account and document-workspace pages are never public pages:
// auth.html (except the checkout-complete conversion page, handled
// separately), workspace.html, knowledge.html, compliance.html and
// rfp-upload.html are excluded, so the tag never loads there.
const PUBLIC_PAGES=['/','/index.html','/demo.html','/demo','/pricing','/pricing.html','/product.html','/samples.html','/opportunities.html','/opportunities','/opportunities/all','/nyc-opportunities.html','/opportunities/nyc','/grants-opportunities.html','/opportunities/grants','/la-opportunities.html','/opportunities/los-angeles','/delaware-opportunities.html','/opportunities/delaware','/montgomery-opportunities.html','/opportunities/montgomery-county','/dc-opportunities.html','/opportunities/dc','/webs-opportunities.html','/opportunities/washington','/california-grants-opportunities.html','/opportunities/california-grants','/canada-opportunities.html','/opportunities/canada','/usac-erate-opportunities.html','/opportunities/usac-erate','/uk-find-a-tender-opportunities.html','/opportunities/uk-find-a-tender','/uk-contracts-finder-opportunities.html','/opportunities/uk-contracts-finder','/world-bank-opportunities.html','/opportunities/world-bank','/bid-check.html','/tools/bid-check','/shredder.html','/tools/shredder','/ocr.html','/compare.html','/compare','/compare-responsive.html','/compare/responsive','/compare-loopio.html','/compare/loopio','/compare-qvidian.html','/compare/qvidian','/compare-xait.html','/compare/xait','/compare-chatgpt.html','/compare/chatgpt','/compare-grantable.html','/compare/grantable','/compare-granted-ai.html','/compare/granted-ai','/compare-grantparty.html','/compare/grantparty','/partners.html','/partners','/affiliates.html','/affiliates','/about.html','/about','/contact.html','/security.html','/privacy.html','/terms.html','/terms','/knowledge-base.html','/knowledge-base','/consultant.html','/consultant','/grants.html','/grants','/grants/','/compare-deeprfp.html','/compare/deeprfp','/compare-1up.html','/compare/1up','/compare-instrumentl.html','/compare/instrumentl','/compare-autorfp.html','/compare/autorfp','/compare-pandadoc.html','/compare/pandadoc','/compare-proposify.html','/compare/proposify','/guides.html','/guides','/guide-compliance-matrix.html','/guides/compliance-matrix','/guide-bid-no-bid-checklist.html','/guides/bid-no-bid-checklist','/guide-how-to-shred-an-rfp.html','/guides/how-to-shred-an-rfp','/guide-nofo-requirements-checklist.html','/guides/nofo-requirements-checklist','/guide-section-l-and-m-explained.html','/guides/section-l-and-m-explained','/guide-ai-grant-writing-funder-rules.html','/guides/ai-grant-writing-funder-rules','/usecase-govcon-small-business.html','/for/govcon-small-business','/usecase-nonprofits.html','/for/nonprofits','/usecase-spanish-grant-writing.html','/for/spanish-grant-writing'];
function publicPage(){const p=location.pathname.length>1?location.pathname.replace(/\/$/,''):location.pathname;
 if(p==='/'||p==='/index.html'||p==='/demo.html'||p==='/demo') return ['','#overview','#home','#features','#pricing','#product-film','#interactive-demo'].includes(location.hash);
 if(p==='/teardowns'||p.startsWith('/teardowns/')) return true;
 return PUBLIC_PAGES.includes(p);}
// Stripe checkout returns here after payment: the only auth page where
// measurement may load, and only with exactly this query string.
function conversionPage(){return location.pathname==='/auth.html'&&location.hash===''&&location.search==='?checkout=complete';}
function safe(){const conversion=conversionPage();return (publicPage()||conversion)&&[...new URLSearchParams(location.search)].every(([k,v])=>conversion&&k==='checkout'?v==='complete':k==='gtm_debug'?/^[A-Za-z0-9_-]{1,32}$/.test(v):(/^utm_(source|medium|campaign|content|term)$/.test(k)||['gclid','gbraid','wbraid','fbclid','msclkid','ttclid','li_fat_id'].includes(k))&&/^[A-Za-z0-9_.~-]{1,250}$/.test(v));}
function measurementLocation(){const u=new URL(location.href);u.searchParams.delete('gtm_debug');u.hash='';return u.href;}

const allowed=()=>safe()&&!privacy()&&!!choice();
function load(){if(loaded||!allowed())return;loaded=true;window.dataLayer=window.dataLayer||[];window.gtag=window.gtag||function(){window.dataLayer.push(arguments);};
 window.gtag('consent','default',{ad_storage:'denied',analytics_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'});
 window.gtag('js',new Date());window.gtag('consent','update',{ad_storage:'granted',ad_user_data:'granted',ad_personalization:'denied',analytics_storage:'denied'});
 window.gtag('config',ID,{send_page_view:false,allow_google_signals:false,allow_enhanced_conversions:false,allow_ad_personalization_signals:false,page_location:measurementLocation(),page_referrer:''});
 const s=document.createElement('script');s.async=true;s.src='https://www.googletagmanager.com/gtag/js?id='+ID;s.onerror=()=>{setConsentStatus('google','Google measurement could not load. Browser or network blocking may prevent it. Reload the page to retry; your consent choice is saved.');showConsentBanner('google');};document.head.append(s);
}
// Demo-visit conversion: same consent gate as Purchase (allowed() covers
// safe URL, GPC/DNT and a saved advertising-consent choice), demo route
// only, once per browser session so refresh/re-render cannot spam it.
function demoPage(){const p=location.pathname.length>1?location.pathname.replace(/\/$/,''):location.pathname;return p==='/demo'||p==='/demo.html';}
function identifyDemoVisit(){if(demoQueued||!demoPage()||!allowed())return;try{if(sessionStorage.getItem(DEMO_KEY))return;}catch{}
 load();if(!loaded)return;demoQueued=true;try{sessionStorage.setItem(DEMO_KEY,'1');}catch{}
 window.gtag('event','conversion',{send_to:DEMO_DEST,value:1.0,currency:'USD',page_location:location.origin+location.pathname,page_referrer:''});}
export async function identifyGooglePurchase(value){token=value||null;if(!token||busy||!allowed())return;load();busy=true;const current=token,c=choice();try{
 const r=await fetch('/.netlify/functions/google-ads-conversion',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+current},body:JSON.stringify({consent:true,since:c.since}),signal:AbortSignal.timeout(8000)});if(!r.ok)return;const d=(await r.json()).conversion;
 if(!allowed()||token!==current||!d||!/^[a-f0-9]{64}$/.test(d.transaction_id)||typeof d.value!=='number'||!Number.isFinite(d.value)||d.value<=0||d.currency!=='USD')return;
 const key='tendercrest.google-paid.'+d.transaction_id;if(read(key)||queued.has(key))return;queued.add(key);
 window.gtag('event','conversion',{send_to:DEST,value:d.value,currency:d.currency,transaction_id:d.transaction_id,event_callback:()=>write(key,{processedAt:Date.now()}),page_location:location.origin+location.pathname,page_referrer:''});
 }catch{/* Optional advertising must not interrupt the product. */}finally{busy=false;}}
function init(){if(!publicPage())return;
 // A saved choice must stop prompting even on an unsafe URL: measurement
 // is disabled there anyway, and Allow is not offered there (canAllow is
 // false), so prompting on !safe() meant the banner could never dismiss on
 // such a URL — Allow all skipped Google and Decline all still prompted.
 registerConsentOption({id:'google',title:'Google advertising measurement',summary:'Allow Google advertising measurement? Google may use page visits, ad click identifiers and cookies to attribute your demo visit and first paid subscription. If you return signed in after payment, we send a pseudonymous transaction ID, amount and currency. No proposal content or email address is sent. This is separate from usage analytics and OpenAI tracking.',detailsHref:'/security.html#google-advertising',detailsText:'Google measurement details',readChoice:()=>{const c=read(KEY);return c&&c.expires>Date.now()?c:null;},saveChoice:(allowed)=>{const existing=choice();write(KEY,{allowed,since:allowed&&existing&&existing.since>Date.now()-DAYS?existing.since:Date.now(),expires:Date.now()+DAYS});},onDecision:(allowed)=>{if(loaded&&!allowed){location.reload();return;}if(allowed){load();identifyDemoVisit();void identifyGooglePurchase(token);}},shouldPrompt:()=>{const c=read(KEY);const saved=!!(c&&c.expires>Date.now());return !privacy()&&!saved;},canAllow:()=>safe()&&!privacy(),getStatus:()=>{if(!safe())return 'Measurement is disabled for this URL because it contains unsupported parameters.';if(privacy())return 'Your browser privacy signal prevents Google measurement from loading.';return '';},statusLink:{href:'/',text:'Open standard homepage'},showStatusLink:()=>!safe()});
 const settings=document.createElement('button');settings.type='button';settings.textContent='Google advertising settings';settings.style.cssText='font:inherit;display:inline-block;width:auto;background:transparent;border:1px solid currentColor;border-radius:6px;padding:8px;color:inherit;cursor:pointer';settings.onclick=()=>showConsentBanner('google');(document.querySelector('footer')||document.body).append(settings);
 if(allowed()){load();identifyDemoVisit();}
 window.addEventListener('hashchange',()=>{if(loaded&&!safe())location.reload();else identifyDemoVisit();});window.addEventListener('storage',e=>{if(e.key===KEY&&loaded&&!allowed())location.reload();});
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
