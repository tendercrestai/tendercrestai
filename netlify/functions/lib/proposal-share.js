const crypto=require('node:crypto'),kb=require('./knowledge-base'),core=require('./proposal-core');
// Proposal share links (Feature 1, Dec 9, 2026): signed, unguessable
// URLs for a read-only hosted proposal view. The token is
// <share-id>.<hmac>; the HMAC key is ANALYTICS_SIGNING_SECRET and the
// domain string 'proposal-share:' separates this use from the free-tools
// job tokens, so a token from one surface never verifies on the other.
// Nothing secret is stored in the database: the share row holds only
// the recipient, expiry and view timestamps, and the token is recomputed
// from the share id on every request. Expiry and revocation are enforced
// server-side on every public action, and again in SQL on every event
// write, so a link that is expired or revoked stops working immediately.
// The token is <share-id>.<hmac>: the bare row id alone is NOT a valid
// token. A bare id (the link was truncated, or rebuilt from the database
// id instead of copied from the issued link) fails verification before
// any database call, so it reads as 401 'invalid' with no view recorded
// even though the share itself is active. That case gets its own
// message so the recipient knows the link is incomplete, not forged:
// use the full link from the email, or copy it again from the workspace.
function mac(value){const s=process.env.ANALYTICS_SIGNING_SECRET;if(!s||s.length<32)kb.fail(503,'Proposal sharing is temporarily unavailable.');return crypto.createHmac('sha256',s).update('proposal-share:'+value).digest('hex');}
function sign(id){return id+'.'+mac('share:'+id);}
function verifyShareToken(token){if(typeof token!=='string'||token.length>150)kb.fail(401,'Share link is invalid.');const [id,sig,...extra]=token.split('.');if(kb.UUID.test(id)&&!sig&&!extra.length)kb.fail(401,'This share link is incomplete. Use the full link from the email you received, or ask the sender to copy the link again from the workspace.');if(!kb.UUID.test(id)||extra.length||!sig||!/^[a-f0-9]{64}$/.test(sig)||!crypto.timingSafeEqual(Buffer.from(sig),Buffer.from(mac('share:'+id))))kb.fail(401,'Share link is invalid.');return id;}
function isRevoked(share){return Boolean(share&&share.revoked_at);}
function isExpired(share){return Boolean(share&&share.expires_at&&Date.parse(share.expires_at)<=Date.now());}
function shareState(share){if(!share)return 'not-found';if(isRevoked(share))return 'revoked';if(isExpired(share))return 'expired';return 'active';}
// The public view model: only what a recipient may see. Sections with
// no drafted text are omitted entirely (the sender is told how many of
// the proposal's sections are shared); [NEEDS INPUT...] markers never
// reach a recipient. No evidence, comments, assessments, internal
// fields, prices-in-progress or workspace data is included.
function publicView(project,share){const s=core.refresh(project.state,project.evidence_epoch||0);const sections=[];for(const sec of s.sections||[]){const text=core.strippedResponseText(sec.text||'');if(core.words(text)>0)sections.push({id:sec.id,title:sec.title,text});}const pricing=core.pricingState(s);return {shareId:share.id,recipientName:share.recipient_name,expiresAt:share.expires_at||null,createdAt:share.created_at,title:s.title,company:s.company&&s.company.name||'',accent:s.company&&s.company.accent||'#1d4ed8',revision:project.revision,sections,sectionsShared:sections.length,sectionsTotal:(s.sections||[]).length,pricing,pricingTotals:pricing.rows.length?core.pricingTotals(pricing,null):null,selections:null};}
// The tracking hub model for one project: per-share status plus the
// activity feed. Views are counted per recipient: one open updates
// first/last viewed and never inflates a count, so the hub shows
// "Viewed" and "Last viewed", not a view count. The feed is built from
// the events table (opens, dwell reports, selections) plus share
// creation, newest first, capped at the 200 events the SQL function
// returns. Dwell is aggregated per recipient per section (Feature 10);
// this helper returns the raw per-event feed and per-share totals.
function hubModel(shares,events){const byShare=new Map(shares.map(s=>[s.id,{...s,events:[],dwellBySection:{},totalDwellSeconds:0,latestSelection:null,signed:false,signedBy:null,signedAt:null}]));for(const e of events){const s=byShare.get(e.share_id);if(!s)continue;s.events.push(e);if(e.event_type==='dwell'&&e.section_id){s.dwellBySection[e.section_id]=(s.dwellBySection[e.section_id]||0)+(e.seconds||0);s.totalDwellSeconds+=(e.seconds||0);}if(e.event_type==='select'&&e.detail)s.latestSelection=e.detail;if(e.event_type==='sign'){s.signed=true;s.signedBy=e.detail&&e.detail.name||null;s.signedAt=e.created_at;}}const feed=[];for(const s of shares){feed.push({at:s.created_at,kind:'created',shareId:s.id,recipientName:s.recipient_name,text:'Link created for '+s.recipient_name});if(s.revoked_at)feed.push({at:s.revoked_at,kind:'revoked',shareId:s.id,recipientName:s.recipient_name,text:'Link revoked for '+s.recipient_name});for(const e of byShare.get(s.id).events){if(e.event_type==='view')feed.push({at:e.created_at,kind:'view',shareId:s.id,recipientName:s.recipient_name,text:s.recipient_name+' opened the proposal'});else if(e.event_type==='dwell')feed.push({at:e.created_at,kind:'dwell',shareId:s.id,recipientName:s.recipient_name,sectionId:e.section_id,text:s.recipient_name+' spent '+(e.seconds||0)+' seconds on a section'});else if(e.event_type==='select')feed.push({at:e.created_at,kind:'select',shareId:s.id,recipientName:s.recipient_name,text:s.recipient_name+' updated pricing selections'});else if(e.event_type==='sent')feed.push({at:e.created_at,kind:'sent',shareId:s.id,recipientName:s.recipient_name,text:'Proposal sent to '+s.recipient_name});else if(e.event_type==='sign')feed.push({at:e.created_at,kind:'sign',shareId:s.id,recipientName:s.recipient_name,text:s.recipient_name+' signed the proposal'});}}feed.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)||0);return {shares:[...byShare.values()].map(s=>({id:s.id,recipientName:s.recipient_name,recipientEmail:s.recipient_email,expiresAt:s.expires_at,revokedAt:s.revoked_at,createdAt:s.created_at,viewed:!!s.first_viewed_at,firstViewedAt:s.first_viewed_at,lastViewedAt:s.last_viewed_at,totalDwellSeconds:s.totalDwellSeconds,dwellBySection:s.dwellBySection,latestSelection:s.latestSelection,signed:s.signed,signedBy:s.signedBy,signedAt:s.signedAt})),feed:feed.slice(0,100)};}
// New share links expire by default (Dec 27, 2026 audit #11: links
// never expired by default). An explicit future expiry within one
// year is kept; blank/missing means the 30-day default, not forever.
// Existing links are untouched. Snapshot-on-send is deferred: the
// proposal_shares schema has no snapshot column, so the public view
// still reads live project state until a migration adds one.
const DEFAULT_EXPIRY_DAYS=30;
function defaultExpiresAt(now=Date.now()){return new Date(now+DEFAULT_EXPIRY_DAYS*86400000).toISOString();}
function resolveExpiresAt(value,now=Date.now()){if(value===null||value===undefined||value==='')return defaultExpiresAt(now);const t=Date.parse(value);if(Number.isNaN(t)||t<=now||t>now+365*86400000)kb.fail(400,'Expiry must be a future date within one year.');return new Date(t).toISOString();}
module.exports={sign,verifyShareToken,isRevoked,isExpired,shareState,publicView,hubModel,DEFAULT_EXPIRY_DAYS,defaultExpiresAt,resolveExpiresAt};
