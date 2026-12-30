// California Grants Portal + CanadaBuys lanes (Dec 29, 2026).
// CA: CKAN datastore, license other-pd (Other Public Domain), rights
// "No restrictions" in package metadata, citation to California State
// Library. Canada: open CSV under Open Government Licence Canada,
// attribution to Public Services and Procurement Canada (PSPC).
// Personal contact fields from both sources are never stored or shown.
const kb = require('./knowledge-base');
const F = require('./free-tools');
const LANES = {
  'california-grants': {slug:'california-grants',label:'California Grants',provider:'ca-grants',
    url:'https://data.ca.gov/api/3/action/datastore_search?resource_id=111c8c88-21f6-453c-ae2c-b4785a0624f5&limit=1000&filters='+encodeURIComponent(JSON.stringify({Status:'active'}))},
  'canada': {slug:'canada',label:'CanadaBuys',provider:'canadabuys',
    url:'https://canadabuys.canada.ca/opendata/pub/openTenderNotice-ouvertAvisAppelOffres.csv'},
  'usac-erate': {slug:'usac-erate',label:'USAC E-Rate',provider:'usac-erate',url:'https://opendata.usac.org/resource/jp7a-89nd.json'},
  'uk-find-a-tender': {slug:'uk-find-a-tender',label:'UK Find a Tender',provider:'uk-fts',url:'https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages'},
  'uk-contracts-finder': {slug:'uk-contracts-finder',label:'UK Contracts Finder',provider:'uk-cf',url:'https://www.contractsfinder.service.gov.uk/Published/Notices/OCDS/Search'},
  'world-bank': {slug:'world-bank',label:'World Bank',provider:'world-bank',url:'https://search.worldbank.org/api/v2/procnotices'},
};
const NOTICES = {
  'california-grants':'California state grant and loan opportunities from the California Grants Portal, published by the California State Library on data.ca.gov under Other (Public Domain), no restrictions. Source: California State Library, California Grants Portal Data, available at https://data.ca.gov/dataset/california-grants-portal. Updated daily. Ongoing deadlines stay open until the agency closes them. Results are cached for up to one hour. Verify deadline, eligibility, matching funds and documents on the original notice before you act.',
  'uk-find-a-tender':'UK above-threshold tender notices from Find a Tender, Cabinet Office. Contains public sector information licensed under the Open Government Licence v3.0. Recent active tenders only, contact details stripped. Cached up to one hour. Verify deadline, amendments, eligibility and documents on the original notice.',
  'uk-contracts-finder':'UK contract opportunities from Contracts Finder, Cabinet Office. Contains public sector information licensed under the Open Government Licence v3.0. Recent active tenders only, contact details stripped. Cached up to one hour. Verify deadline, amendments, eligibility and documents on the original notice.',
  'world-bank':'World Bank procurement notices, CC BY 4.0, attribution to the World Bank. Invitations for bids, expressions of interest and prequalification with future submission deadlines. Contact details stripped and never shown here. Cached up to one hour. Verify deadline, eligibility and documents on the original notice.',
  'usac-erate':'US schools and libraries E-Rate FCC Form 470 competitive bidding notices from USAC Open Data, Public Domain, attribution to Universal Service Administrative Company. Contact names, emails, phones and addresses are stripped and never shown here. Allowable contract date is the earliest contract date, verify bidding deadlines and documents in EPC and on the original Form 470. Results are cached for up to one hour.',
  'canada':'Canadian federal tender notices from CanadaBuys. Contains information licensed under the Open Government Licence - Canada, attribution to Public Services and Procurement Canada. Expired closing dates are filtered out here even when the source status still says Open. Results are cached for up to one hour. Verify closing time, amendments, eligibility and documents on the original notice before you act.',
};
const DETAIL = {
  'california-grants':'The California Grants Portal feed publishes the title, agency, purpose, eligibility, funding and deadline. Attachments are not imported. Paste or upload the full notice and verify the deadline and eligibility.',
  'uk-find-a-tender':'The Find a Tender feed publishes title, buyer, value and deadline. Attachments and contacts are not imported. Paste or upload the full notice and verify amendments.',
  'uk-contracts-finder':'The Contracts Finder feed publishes title, buyer, value and deadline. Attachments and contacts are not imported. Paste or upload the full notice and verify amendments.',
  'world-bank':'The World Bank feed publishes project, description, method and submission deadline. Contact details and attachments are not imported. Paste or upload the full notice and verify eligibility.',
  'usac-erate':'The USAC feed publishes applicant, funding year, service descriptions and allowable contract date only. Contact details and attachments are not imported. Paste or upload the full Form 470/RFP and verify deadlines in EPC.',
  'canada':'The CanadaBuys feed publishes the notice title, contracting entity, dates and link. Attachments and contact details are not imported. Paste or upload the full solicitation and verify the deadline, eligibility and all amendments.',
};
const MAX = {'california-grants':2*1024*1024,'canada':12*1024*1024,'usac-erate':2*1024*1024,'uk-find-a-tender':8*1024*1024,'uk-contracts-finder':8*1024*1024,'world-bank':4*1024*1024};
const ID_RE = {'california-grants':/^\d{1,12}$/,'canada':/^[A-Za-z0-9][A-Za-z0-9-]{2,60}$/,'usac-erate':/^\d{6,12}$/,'uk-find-a-tender':/^[A-Za-z0-9][A-Za-z0-9-]{2,80}$/,'uk-contracts-finder':/^[A-Za-z0-9][A-Za-z0-9-]{2,80}$/,'world-bank':/^OP\d{6,12}$/};
function laneConfig(s){ if(!LANES[s]) kb.fail(400,'Unknown opportunity lane.'); return LANES[s]; }
const text=v=>typeof v==='number'&&Number.isFinite(v)?String(v):(typeof v==='string'&&v.trim()?v.trim():null);
const clean=v=>{const t=text(v);return t?t.replace(/[\x00-\x1f\x7f]+/g,' ').replace(/\s+/g,' ').trim()||null:null;};
function dateValue(v){
  if(typeof v!=='string'||!v.trim()||/^ongoing$/i.test(v.trim())) return null;
  let s=v.trim().replace(' ','T');
  if(/^\d{4}-\d{2}-\d{2}$/.test(s)) s+='T00:00:00Z';
  else if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) s+='Z';
  const ms=Date.parse(s); return Number.isFinite(ms)?new Date(ms).toISOString():null;
}
const link=v=>typeof v==='string'&&v.startsWith('https://')?v:null;
function normalizeCa(r){
  if(!r||typeof r!=='object'||r.Status!=='active') return null;
  const id=text(r.PortalID),title=clean(r.Title),url=link(r.GrantURL);
  if(!id||!title||!url) return null;
  const ongoing=/^ongoing$/i.test(String(r.ApplicationDeadline||'').trim());
  return {id,reference:id,title:title.slice(0,500),agency:(clean(r.AgencyDept)||'California agency').slice(0,300),
    posted:dateValue(r.LastUpdated)||new Date(0).toISOString(),deadline:ongoing?null:dateValue(r.ApplicationDeadline),
    ongoing,url,provider:'ca-grants',category:clean(r.Categories),applicantType:clean(r.ApplicantType),
    funds:clean(r.EstAvailFunds),purpose:clean(r.Purpose)?.slice(0,1000)||null};
}
function normalizeCanada(r){
  if(!r||typeof r!=='object') return null;
  if(clean(r['tenderStatus-appelOffresStatut-eng'])!=='Open') return null;
  const id=text(r['referenceNumber-numeroReference']),title=clean(r['title-titre-eng'])||clean(r['title-titre-fra']);
  const url=link(r['noticeURL-URLavis-eng'])||link(r['noticeURL-URLavis-fra']);
  const posted=dateValue(r['publicationDate-datePublication']),deadline=dateValue(r['tenderClosingDate-appelOffresDateCloture']);
  if(!id||!title||!url||!posted||!deadline) return null;
  return {id:id.slice(0,80),reference:(clean(r['solicitationNumber-numeroSollicitation'])||id).slice(0,120),
    title:title.slice(0,500),agency:(clean(r['contractingEntityName-nomEntitContractante-eng'])||'Canadian federal entity').slice(0,300),
    posted,deadline,url,provider:'canadabuys',
    category:clean(r['procurementCategory-categorieApprovisionnement']),
    region:clean(r['regionsOfDelivery-regionsLivraison-eng'])||clean(r['regionsOfOpportunity-regionAppelOffres-eng'])};
}
const USAC_SELECT='application_number,form_nickname,funding_year,f470_status,allowable_contract_date,certified_datetime,ben,billed_entity_name,applicant_type,billed_entity_state,category_one_description,category_two_description,rfp_identifier,form_version';
function normalizeUsac(r){
  if(!r||typeof r!=='object'||r.f470_status!=='Certified') return null;
  const id=text(r.application_number),entity=clean(r.billed_entity_name);
  const posted=dateValue(r.certified_datetime),deadline=dateValue(r.allowable_contract_date);
  if(!id||!entity||!posted||!deadline) return null;
  const desc=[clean(r.category_one_description),clean(r.category_two_description)].filter(Boolean).join(' ');
  return {id,reference:id,title:(clean(r.form_nickname)||('E-Rate Form 470, '+entity)).slice(0,500),
    agency:entity.slice(0,300),posted,deadline,url:'https://opendata.usac.org/E-Rate/E-Rate-Open-Competitive-Bidding-Basic-Information-/jp7a-89nd',
    provider:'usac-erate',category:desc?desc.slice(0,300):null,
    region:[clean(r.applicant_type),clean(r.billed_entity_state),'Funding year '+clean(r.funding_year)].filter(Boolean).join(' · ')};
}
function usacUrl(keyword,page,id){
  const today=new Date().toISOString().slice(0,10);
  let where="f470_status='Certified' AND allowable_contract_date>='"+today+"T00:00:00'";
  if(id) where+=" AND application_number='"+id+"'";
  else if(keyword) where+=" AND upper(form_nickname||' '||billed_entity_name||' '||coalesce(category_one_description,'')||' '||coalesce(category_two_description,'')) like '%"+keyword.toUpperCase().replace(/'/g,"''").replace(/[%_]/g,'')+"%'";
  const q=new URLSearchParams({$select:USAC_SELECT,$where:where,$order:'allowable_contract_date ASC,certified_datetime DESC',$limit:'26',$offset:String(page*25)});
  return LANES['usac-erate'].url+'?'+q;
}
async function usacSearch(c,event,keyword,page){
  return cached(c,F.mac('open-feed:usac-erate:search:'+keyword.toLowerCase()+':'+page),async()=>{
    const lane=laneConfig('usac-erate');
    await kb.rpc(c,'ft_admit',{p_ip:F.ip(event),p_kind:'open-feed',p_limit:10,p_global:50});
    let r; try{r=await fetch(usacUrl(keyword,page),{headers:{Accept:'application/json','User-Agent':'TenderCrestAI/1.0 (+https://www.tendercrestai.com)'},redirect:'error',signal:AbortSignal.timeout(20000)});}
    catch{kb.fail(503,'The USAC E-Rate feed could not be reached. Please retry later or visit USAC Open Data.');}
    if(!r.ok) kb.fail(r.status===429?429:503,'The USAC E-Rate feed could not return notices right now (HTTP '+r.status+').');
    let rows; try{rows=await r.json();}catch{kb.fail(503,'The USAC E-Rate feed returned an unsupported response.');}
    if(!Array.isArray(rows)) kb.fail(503,'The USAC E-Rate feed returned an unsupported response.');
    const items=rows.map(normalizeUsac).filter(Boolean);
    return {items:items.slice(0,25),page,hasMore:items.length>25,total:undefined,checkedAt:new Date().toISOString(),notice:NOTICES['usac-erate']};
  });
}
function normalizeOcds(r,slug){
  const t=r?.tender; if(!t||t.status!=='active') return null;
  const title=clean(t.title),deadline=dateValue(t.tenderPeriod?.endDate),posted=dateValue(r.date);
  const id=text(r.ocid)||text(r.id);
  if(!id||!title||!deadline||!posted) return null;
  const buyer=clean(r.buyer?.name)||clean((r.parties||[]).find(p=>(p.roles||[]).includes('buyer'))?.name)||'UK buyer';
  const url=slug==='uk-find-a-tender'?'https://www.find-tender.service.gov.uk/Notice/'+encodeURIComponent(r.id||id)
    :'https://www.contractsfinder.service.gov.uk/Notice/'+encodeURIComponent((r.id||'').split('-').slice(0,5).join('-')||id);
  const val=t.value?.amount?('Value: '+t.value.amount.toLocaleString('en-GB')+' '+(t.value.currency||'GBP')):null;
  return {id:id.slice(0,100),reference:(clean(t.id)||id).slice(0,120),title:title.slice(0,500),agency:buyer.slice(0,300),
    posted,deadline,url,provider:slug==='uk-find-a-tender'?'uk-fts':'uk-cf',category:val,region:'United Kingdom'};
}
function normalizeWorldBank(r){
  const types=['Invitation for Bids','Request for Expression of Interest','Invitation for Prequalification'];
  if(!r||!types.includes(r.notice_type)) return null;
  const id=text(r.id),title=clean(r.bid_description)||clean(r.project_name);
  const deadline=dateValue(r.submission_deadline_date);
  const posted=dateValue(r.submission_date)||dateValue(r.noticedate);
  if(!id||!title||!deadline||!posted) return null;
  return {id,reference:(clean(r.bid_reference_no)||id).slice(0,120),title:title.slice(0,500),
    agency:(clean(r.project_name)||'World Bank project').slice(0,300),posted,deadline,
    url:'https://projects.worldbank.org/en/projects-operations/procurement-detail/'+encodeURIComponent(id),
    provider:'world-bank',category:clean(r.notice_type),region:clean(r.procurement_method_name)};
}
function laneFetchUrl(slug){
  const lane=laneConfig(slug);const now=new Date(),from=new Date(now-21*86400000);
  const iso=d=>d.toISOString().slice(0,19);
  if(slug==='uk-find-a-tender') return lane.url+'?updatedFrom='+iso(from)+'&updatedTo='+iso(now)+'&stages=tender&limit=100';
  if(slug==='uk-contracts-finder') return lane.url+'?publishedFrom='+iso(from)+'&publishedTo='+iso(now)+'&stages=tender&limit=100';
  if(slug==='world-bank') return lane.url+'?format=json&rows=500&os=0&fl=id,notice_type,noticedate,notice_status,submission_deadline_date,project_id,project_name,bid_reference_no,bid_description,procurement_method_name,submission_date';
  return lane.url;
}
// Minimal RFC4180 CSV parser for the CanadaBuys open file.
function parseCsv(s){
  const rows=[];let row=[],field='',q=false;
  for(let i=0;i<s.length;i++){const c=s[i];
    if(q){ if(c==='"'){ if(s[i+1]==='"'){field+='"';i++;} else q=false; } else field+=c; }
    else if(c==='"') q=true;
    else if(c===','){row.push(field);field='';}
    else if(c==='\n'){row.push(field);rows.push(row);row=[];field='';}
    else if(c!=='\r') field+=c;
  }
  if(field||row.length){row.push(field);rows.push(row);}
  const head=rows.shift()||[];
  return rows.filter(r=>r.length>1).map(r=>Object.fromEntries(head.map((h,i)=>[h,r[i]??''])));
}
async function cached(c,key,fetcher){
  let rows=[]; try{rows=await F.db(c,'ft_cache?key=eq.'+key+'&expires_at=gt.'+encodeURIComponent(new Date().toISOString()));}catch{}
  if(rows[0]) return {...rows[0].body,cached:true};
  const body=await fetcher();
  try{await kb.rpc(c,'ft_cache_put',{p_key:key,p_body:body});}catch{}
  return {...body,cached:false};
}
async function fetchText(c,event,slug){
  const lane=laneConfig(slug);
  await kb.rpc(c,'ft_admit',{p_ip:F.ip(event),p_kind:'open-feed',p_limit:10,p_global:50});
  let r; try{r=await fetch(laneFetchUrl(slug),{headers:{Accept:slug==='canada'?'text/csv':'application/json','User-Agent':'TenderCrestAI/1.0 (+https://www.tendercrestai.com)'},redirect:'error',signal:AbortSignal.timeout(20000)});}
  catch{kb.fail(503,'The '+lane.label+' feed could not be reached. Please retry later or visit the source portal.');}
  if(!r.ok) kb.fail(r.status===429?429:503,'The '+lane.label+' feed could not return notices right now (HTTP '+r.status+'). Please retry later or visit the source portal.');
  const body=await r.text();
  if(Buffer.byteLength(body)>MAX[slug]) kb.fail(503,'The '+lane.label+' feed exceeded the supported size. Visit the original source.');
  return body;
}
async function snapshot(c,event,slug){
  const lane=laneConfig(slug);
  return cached(c,F.mac('open-feed:'+slug+':snapshot:v1'),async()=>{
    const body=await fetchText(c,event,slug); let records;
    if(slug==='california-grants'){
      let d; try{d=JSON.parse(body);}catch{kb.fail(503,'The California Grants feed returned an unsupported response. No notices are implied.');}
      const rows=d?.result?.records;
      if(!d?.success||!Array.isArray(rows)) kb.fail(503,'The California Grants feed returned an unsupported response. No notices are implied.');
      records=rows.map(normalizeCa).filter(Boolean);
    } else if(slug==='canada') records=parseCsv(body).map(normalizeCanada).filter(Boolean);
    else { let d; try{d=JSON.parse(body);}catch{kb.fail(503,'The '+lane.label+' feed returned an unsupported response. No notices are implied.');}
      if(slug==='world-bank'){ if(!Array.isArray(d?.procnotices)) kb.fail(503,'The World Bank feed returned an unsupported response.');
        records=d.procnotices.map(normalizeWorldBank).filter(Boolean); }
      else { if(!Array.isArray(d?.releases)) kb.fail(503,'The '+lane.label+' feed returned an unsupported response.');
        records=d.releases.map(r=>normalizeOcds(r,slug)).filter(Boolean); } }
    const seen=new Set();
    records=records.filter(x=>seen.has(x.id)?false:(seen.add(x.id),true));
    return {records,checkedAt:new Date().toISOString()};
  });
}
async function search(c,event,p,slug){
  laneConfig(slug);
  const keyword=p.keyword??'',page=p.page??0;
  if(typeof keyword!=='string'||keyword.length>100||/[\x00-\x1f]/.test(keyword)||!Number.isInteger(page)||page<0||page>9)
    kb.fail(400,'Use a keyword up to 100 characters and a supported results page.');
  if(slug==='usac-erate'){const d=await usacSearch(c,event,keyword.trim(),page);return {...d,total:d.items.length+(d.hasMore?1:0)};}
  const data=await snapshot(c,event,slug);
  const today=new Date().toISOString().slice(0,10);
  // Canada: drop expired even if status Open. CA ongoing has no deadline.
  const open=data.records.filter(x=>x.ongoing||(x.deadline&&x.deadline.slice(0,10)>=today));
  const needle=keyword.trim().toLocaleLowerCase('en-US');
  const matched=open.filter(x=>!needle||[x.title,x.agency,x.reference,x.category||''].join(' ').toLocaleLowerCase('en-US').includes(needle));
  matched.sort((a,b)=>b.posted.localeCompare(a.posted)||b.id.localeCompare(a.id));
  return {items:matched.slice(page*25,page*25+25),page,hasMore:matched.length>(page+1)*25,total:matched.length,
    checkedAt:data.checkedAt,cached:data.cached,notice:NOTICES[slug]};
}
function detailId(v,slug){ laneConfig(slug);
  if(typeof v!=='string'||!ID_RE[slug].test(v.trim())) kb.fail(400,slug==='canada'?'Enter a CanadaBuys reference number.':slug==='usac-erate'?'Enter a USAC Form 470 application number.':slug==='world-bank'?'Enter a World Bank notice ID, e.g. OP00487859.':slug.startsWith('uk-')?'Enter the notice OCID.':'Enter a California Grants Portal ID.');
  return v.trim(); }
async function detail(c,event,value,slug){
  const id=detailId(value,slug);
  return cached(c,F.mac('open-feed:'+slug+':detail:'+id),async()=>{
    let item;
    if(slug==='usac-erate'){
      await kb.rpc(c,'ft_admit',{p_ip:F.ip(event),p_kind:'open-feed',p_limit:10,p_global:50});
      const r=await fetch(usacUrl('',0,id),{headers:{Accept:'application/json','User-Agent':'TenderCrestAI/1.0 (+https://www.tendercrestai.com)'},redirect:'error',signal:AbortSignal.timeout(20000)});
      if(!r.ok) kb.fail(503,'The USAC E-Rate feed could not return this notice right now.');
      item=(await r.json()).map(normalizeUsac).filter(Boolean)[0];
    } else item=(await snapshot(c,event,slug)).records.find(x=>x.id===id);
    if(!item) kb.fail(404,'This opportunity is not in the current feed. It may have closed or changed. Paste or upload the original notice instead.');
    return {item,text:item.purpose||'',notice:DETAIL[slug]};
  });
}
module.exports={laneConfig,normalizeCa,normalizeCanada,normalizeUsac,normalizeOcds,normalizeWorldBank,laneFetchUrl,usacUrl,USAC_SELECT,parseCsv,search,detail,detailId,LANES,NOTICES};
