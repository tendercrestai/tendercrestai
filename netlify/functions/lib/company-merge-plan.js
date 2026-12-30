'use strict';
// Dry-run duplicate Companies merge planner. Pure: no I/O, no writes, no delete path.
// Apply/repoint is a separate separately-approved step that does not exist yet.
const crypto=require('crypto');
function hash(v){return crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,16)}
function planCompanyMerge(input={}){
 const companies=Array.isArray(input.companies)?input.companies:[];
 const bindings=Array.isArray(input.bindings)?input.bindings:[];
 const blockers=[];const warnings=[];
 if(companies.length>10)blockers.push('group_too_large');
 if(companies.length<2)blockers.push('not_a_duplicate_group');
 const subs=new Set(companies.map(c=>c.fields&&c.fields['Stripe Subscription ID']).filter(Boolean));
 const custs=new Set(companies.map(c=>c.fields&&c.fields['Stripe Customer ID']).filter(Boolean));
 if(subs.size>1)blockers.push('distinct_live_subscriptions');
 if(custs.size>1)blockers.push('distinct_stripe_customers');
 const comp=companies.some(c=>c.fields&&c.fields['Complimentary Access']===true);
 if(comp&&subs.size)blockers.push('complimentary_plus_paid');
 const digests=new Set(companies.map(c=>c.fields&&c.fields['Company Credentials Digest']).filter(Boolean));
 if(digests.size>1)blockers.push('credentials_digest_conflict');
 companies.forEach(c=>{const f=c.fields||{};if(f['Complimentary Access']===true&&!f['Complimentary Expires At'])warnings.push('complimentary_without_expiry:'+c.id)});
 let canonicalId=input.canonicalId||null;let canonicalReason=canonicalId?'operator_supplied':null;
 if(canonicalId&&!companies.some(c=>c.id===canonicalId)){blockers.push('canonical_not_in_group');canonicalId=null;canonicalReason=null}
 if(!canonicalId){const bound=bindings.map(b=>b.company_id).find(id=>companies.some(c=>c.id===id));if(bound){canonicalId=bound;canonicalReason='billing_binding'}}
 if(!canonicalId&&subs.size===1){const row=companies.find(c=>c.fields&&c.fields['Stripe Subscription ID']);if(row){canonicalId=row.id;canonicalReason='live_subscription_row'}}
 if(!canonicalId&&companies.length){const sorted=[...companies].sort((a,b)=>String(a.createdTime||'').localeCompare(String(b.createdTime||''))||String(a.id).localeCompare(String(b.id)));canonicalId=sorted[0].id;canonicalReason='earliest_created_anchor'}
 const pipeline=new Set();companies.forEach(c=>{((c.fields&&c.fields['Proposals Pipeline'])||[]).forEach(id=>pipeline.add(id))});
 const planId=hash(companies.map(c=>[c.id,c.createdTime||'',c.fields||{}]).sort());
 return Object.freeze({planId,canonicalId,canonicalReason,blockers,warnings,preserve:companies.map(c=>c.id),repoint:{pipelineIds:[...pipeline].sort()},actions:[]});
}
module.exports={planCompanyMerge};
