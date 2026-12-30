const {test}=require('node:test'),assert=require('node:assert/strict'),S=require('../netlify/functions/lib/open-feeds');
process.env.ANALYTICS_SIGNING_SECRET='test-secret-test-secret-test-secret-1234';
function harness(bodyByUrl){
 const kb=require('../netlify/functions/lib/knowledge-base'),F=require('../netlify/functions/lib/free-tools');
 const saved={fetch:global.fetch,rpc:kb.rpc,db:F.db};const state={cache:{},calls:[]};
 F.db=async(c,p)=>{const m=p.match(/key=eq\.([^&]+)/);return m&&state.cache[m[1]]?[{body:state.cache[m[1]]}]:[];};
 kb.rpc=async(c,n,p)=>{if(n==='ft_admit')return null;if(n==='ft_cache_put'){state.cache[p.p_key]=p.p_body;return null;}throw Error(n);};
 global.fetch=async(url,o)=>{state.calls.push(url);assert.match(o.headers['User-Agent'],/TenderCrestAI/);
   const body=typeof bodyByUrl==='function'?bodyByUrl(url):bodyByUrl;
   return new Response(body,{headers:{'Content-Type':'application/json'}});};
 return {state,c:{},e:{headers:{'x-nf-client-connection-ip':'192.0.2.1'}},restore(){global.fetch=saved.fetch;kb.rpc=saved.rpc;F.db=saved.db;}};
}
test('CA normalize ongoing/active, drops closed and contact info',()=>{
 const r={PortalID:196405,Status:'active',Title:'Grant X',AgencyDept:'Energy',LastUpdated:'2026-12-24T01:07:49.000',ApplicationDeadline:'Ongoing',GrantURL:'https://example.ca.gov/g',Categories:'Energy',ApplicantType:'Nonprofit',EstAvailFunds:'$1,000',Purpose:'Fund things',ContactInfo:'secret@example.com'};
 const x=S.normalizeCa(r);assert.equal(x.id,'196405');assert.equal(x.ongoing,true);assert.equal(x.deadline,null);
 assert.ok(!JSON.stringify(x).includes('secret@example.com'));
 assert.equal(S.normalizeCa({...r,Status:'closed'}),null);
 assert.equal(S.detailId('196405','california-grants'),'196405');
});
test('CA search filters expired, caches, attribution notice',async()=>{
 const rows=[{PortalID:1,Status:'active',Title:'Future grant',AgencyDept:'A',LastUpdated:'2026-12-01T00:00:00',ApplicationDeadline:'2099-01-01 23:59:00',GrantURL:'https://example.ca.gov/1'},
 {PortalID:2,Status:'active',Title:'Past grant',AgencyDept:'A',LastUpdated:'2026-12-01T00:00:00',ApplicationDeadline:'2001-01-01 23:59:00',GrantURL:'https://example.ca.gov/2'}];
 const h=harness(JSON.stringify({success:true,result:{records:rows}}));
 try{const d=await S.search(h.c,h.e,{},'california-grants');assert.equal(d.total,1);assert.match(d.notice,/Public Domain/);assert.match(d.notice,/California State Library/);
  const d2=await S.search(h.c,h.e,{},'california-grants');assert.equal(d2.cached,true);assert.equal(h.state.calls.length,1);
  const det=await S.detail(h.c,h.e,'1','california-grants');assert.equal(det.item.title,'Future grant');
 }finally{h.restore();}
});
const CANADA_CSV='title-titre-eng,title-titre-fra,referenceNumber-numeroReference,solicitationNumber-numeroSollicitation,publicationDate-datePublication,tenderClosingDate-appelOffresDateCloture,tenderStatus-appelOffresStatut-eng,contractingEntityName-nomEntitContractante-eng,noticeURL-URLavis-eng,noticeURL-URLavis-fra,contactInfoEmail-informationsContactCourriel,procurementCategory-categorieApprovisionnement,regionsOfDelivery-regionsLivraison-eng\n'
+'"Future, tender","Futur",MX-111,ABC-1,2026-12-01,2099-01-04T13:00:00,Open,Entity A,https://example.ca/1,,secret@example.ca,*SRV,Ontario\n'
+'Expired tender,Expire,MX-222,ABC-2,2026-12-01,2001-01-04T13:00:00,Open,Entity B,https://example.ca/2,,secret@example.ca,*SRV,Ontario\n';
test('Canada CSV parse, normalize strips contact, search drops expired Open rows',async()=>{
 const rows=S.parseCsv(CANADA_CSV);assert.equal(rows.length,2);assert.equal(rows[0]['title-titre-eng'],'Future, tender');
 const x=S.normalizeCanada(rows[0]);assert.equal(x.id,'MX-111');assert.ok(!JSON.stringify(x).includes('secret@'));
 const h=harness(CANADA_CSV);
 try{const d=await S.search(h.c,h.e,{},'canada');assert.equal(d.total,1);assert.equal(d.items[0].id,'MX-111');
  assert.match(d.notice,/Open Government Licence - Canada/);assert.match(d.notice,/Public Services and Procurement Canada/);
 }finally{h.restore();}
});
test('USAC select has no contact fields, normalize strips contacts, search/detail',async()=>{
 assert.ok(!/contact|email|phone|address|authorized|technical/i.test(S.USAC_SELECT));
 const row={application_number:'270006326',form_nickname:'Skamania 470',funding_year:'2027',f470_status:'Certified',allowable_contract_date:'2099-12-29T00:00:00.000',certified_datetime:'2026-12-01T21:17:00.000',billed_entity_name:'Skamania SD',applicant_type:'School District',billed_entity_state:'WA',category_one_description:'Internet access',contact_email:'secret@example.com',contact_name:'Secret Person'};
 const x=S.normalizeUsac(row);assert.equal(x.id,'270006326');assert.ok(!JSON.stringify(x).includes('secret'));
 const h=harness(JSON.stringify([row]));
 try{const d=await S.search(h.c,h.e,{keyword:'skamania'},'usac-erate');assert.equal(d.items.length,1);
  assert.match(d.notice,/Public Domain/);assert.match(d.notice,/stripped/);
  assert.ok(!decodeURIComponent(h.state.calls[0]).includes('contact'));
  const det=await S.detail(h.c,h.e,'270006326','usac-erate');assert.equal(det.item.agency,'Skamania SD');
 }finally{h.restore();}
});
test('bad inputs rejected',async()=>{
 await assert.rejects(S.search({},{},{keyword:'x'.repeat(101)},'canada'),e=>e.status===400);
 assert.throws(()=>S.detailId('bad id!','canada'),e=>e.status===400);
 assert.throws(()=>S.detailId('abc','usac-erate'),e=>e.status===400);
});
test('UK OCDS normalize active only, strips contacts, OGL notice',async()=>{
 const rel={id:'122414-2026',ocid:'ocds-h6vhtk-07db34',date:'2026-12-24T16:11:50Z',buyer:{name:'Merton'},tender:{id:'T1',title:'Restoration',status:'active',tenderPeriod:{endDate:'2099-01-14'},value:{amount:500000,currency:'GBP'}},parties:[{name:'Secret',roles:['buyer'],contactPoint:{email:'secret@example.uk'}}]};
 const x=S.normalizeOcds(rel,'uk-find-a-tender');assert.equal(x.agency,'Merton');assert.ok(!JSON.stringify(x).includes('secret@'));
 assert.equal(S.normalizeOcds({...rel,tender:{...rel.tender,status:'complete'}},'uk-find-a-tender'),null);
 const h=harness(JSON.stringify({license:'http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',releases:[rel]}));
 try{const d=await S.search(h.c,h.e,{},'uk-find-a-tender');assert.equal(d.total,1);assert.match(d.notice,/Open Government Licence v3/);}finally{h.restore();}
});
test('World Bank normalize future types, strips contacts, CC BY notice',async()=>{
 const row={id:'OP00487859',notice_type:'Invitation for Bids',noticedate:'16-Dec-2026',submission_date:'2026-12-16T00:00:00Z',submission_deadline_date:'2099-01-28T00:00:00Z',project_name:'Malawi Energy',bid_reference_no:'MW-1',bid_description:'Build lines',procurement_method_name:'Request for Bids',contact_email:'secret@example.com'};
 const x=S.normalizeWorldBank(row);assert.equal(x.id,'OP00487859');assert.ok(!JSON.stringify(x).includes('secret@'));
 assert.equal(S.normalizeWorldBank({...row,notice_type:'Contract Award'}),null);
 const h=harness(JSON.stringify({procnotices:[row]}));
 try{const d=await S.search(h.c,h.e,{},'world-bank');assert.equal(d.total,1);assert.match(d.notice,/CC BY 4.0/);
  assert.ok(!decodeURIComponent(h.state.calls[0]).includes('contact'));}finally{h.restore();}
});
