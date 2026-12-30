// Account-only rendering. Never accepts a client company ID or billing email.
import {withTimeout} from './customer-request.mjs';
export function createAccountUsage(container,getSession){
 let epoch=0,current=null;
 const node=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;return e;};
 // Dec 9, 2026 My Account simplification: the Plan & usage card shows one
 // headline number plus a thin progress bar. The usage history and the
 // paragraphs explaining how credits work live behind <details> so the
 // page is about half its old scroll length on a phone. Every paragraph
 // and control from before is still rendered, only collapsed.
 const details=(summaryText)=>{const d=document.createElement('details');d.className='allowance-details';const s=document.createElement('summary');s.textContent=summaryText;d.append(s);return d;};
 function clear(){epoch++;current=null;container.replaceChildren();}
 async function show(user){
  const run=++epoch;current=user;container.replaceChildren(node('p','Loading your current allowance…'));
  const refresh=node('button','Refresh allowance');refresh.type='button';refresh.className='secondary';refresh.onclick=()=>{if(current)void show(current);};
  try{
   const {data,error}=await withTimeout(getSession(),15000,'Sign-in check timed out. Reload to retry.');if(error||!data.session||data.session.user.id!==user.id)throw Error('Please sign in again to view your allowance.');
   const r=await fetch('/.netlify/functions/account-usage',{headers:{Authorization:'Bearer '+data.session.access_token},cache:'no-store',signal:AbortSignal.timeout(20000)});
   const usage=await r.json();if(!r.ok)throw Error(usage.error||'Your allowance is temporarily unavailable.');if(run!==epoch)return;
   container.replaceChildren();
   if(usage.plan){const planLine=node('p','Plan: '+usage.plan.replace(/^Team(?=\s|\(|$)/,'Enterprise'));planLine.className='allowance-plan';container.append(planLine);}
   if(usage.viaOrgOwner)container.append(node('p','Team plan: this allowance comes from your organization owner.'));
   if(!usage.available){container.append(node('p',usage.message));
    // Direct portal link for past due (allowlisted target only); pricing
    // for no plan; support for billing review. Never a client-supplied URL.
    const target=typeof usage.billingUrl==='string'&&(usage.billingUrl.startsWith('https://billing.stripe.com/')||usage.billingUrl.startsWith('/#')||usage.billingUrl==='/pricing'||usage.billingUrl==='/contact.html')?usage.billingUrl:null;
    if(usage.state==='past_due'&&target){const a=node('a',usage.viaOrgOwner?'Contact support':'Open billing portal to update your card');a.href=target;if(target.startsWith('https://')){a.target='_blank';a.rel='noopener noreferrer';}container.append(a);}
    else if(usage.state==='no_plan'){const a=node('a','View plans and trial terms');a.href='/#pricing';container.append(a);}
    else if(target){const a=node('a','Get billing help');a.href=target;container.append(a);}}
   else{
    const period=usage.state==='trial'?'trial':'billing period';
    const resetShort=usage.periodEnd?new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'}).format(new Date(usage.periodEnd)):null;
    const headline=node('p',usage.remaining+' of '+usage.allowance+' proposals left'+(resetShort?(usage.state==='trial'?' · trial ends '+resetShort:' · resets '+resetShort):''));headline.className='allowance-headline';container.append(headline);
    const bar=document.createElement('div');bar.className='allowance-bar';bar.setAttribute('role','progressbar');bar.setAttribute('aria-valuemin','0');bar.setAttribute('aria-valuemax',String(usage.allowance));bar.setAttribute('aria-valuenow',String(usage.used));bar.setAttribute('aria-label',usage.used+' of '+usage.allowance+' proposals used');
    const fill=document.createElement('div');fill.className='allowance-bar-fill';fill.style.width=(usage.allowance?Math.round(100*usage.used/usage.allowance):0)+'%';bar.append(fill);container.append(bar);
    if(!usage.remaining)container.append(node('p','Your proposal allowance has been reached.'));
    const usedDetails=details(usage.used+' used this '+period+' — view');
    usedDetails.append(node('h3','Usage history'),node('p','Review proposal credits by job or project.'));
    const ledgerStatus=node('p','Loading your usage history…');ledgerStatus.setAttribute('role','status');const ledgerList=node('div');usedDetails.append(ledgerStatus,ledgerList);
    container.append(usedDetails);
    const howDetails=details('How credits work');
    const date=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(usage.periodEnd));
    howDetails.append(node('p',usage.state==='trial'?'Trial ends: '+date+'. The allowance does not reset during the trial.':'Next billing reset: '+date+' (after successful renewal).'));
    if(usage.periodStart)howDetails.append(node('p',usage.state==='trial'?'Trial started: '+new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(usage.periodStart))+'.':'This billing period started '+new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(usage.periodStart))+'. Submissions before then were in the previous period.'));
    howDetails.append(node('p','This balance covers the emailed AI-draft service. Workspace editing and exports do not use these credits. Grant projects in the workspace do not draw on this balance; it covers emailed AI drafts only.'));
    // Nov 25 full-site review, logged-in #9: the pricing FAQ used to say a
    // customer holds either a grant plan or an RFP plan, which reads as a
    // contradiction for an RFP-plan account that holds a grant project.
    // One subscription covers emailed drafts of either kind; grant-priced
    // plans are the lower-volume options.
    if(usage.plan&&!usage.plan.startsWith('Grant'))howDetails.append(node('p','Your plan covers emailed drafts for RFP and grant projects alike; grant-priced plans (Grant Starter $19, Grant Plus $49, Grant Pro $99 per month) are the lower-volume options.'));
    howDetails.append(node('p','Checked '+new Intl.DateTimeFormat(undefined,{timeStyle:'short'}).format(new Date(usage.asOf))+'. Pending proposals count toward usage; failed proposals are excluded.'));
    container.append(howDetails);
    let ledgerPage=0,ledgerLoading=false;const ledgerButton=node('button','View the complete ledger');ledgerButton.type='button';ledgerButton.className='secondary';
    const ledgerDate=value=>{const at=Date.parse(value||'');return Number.isFinite(at)?new Date(at).toLocaleString():null;};
    const ledgerRef=id=>{const v=String(id||'');return v.length>8?v.slice(0,8)+'…':v;};
    async function loadLedger(page){
     if(ledgerLoading)return;ledgerLoading=true;ledgerButton.disabled=true;
     try{
      const {data:sessionData,error:sessionError}=await withTimeout(getSession(),15000,'Sign-in check timed out. Reload to retry.');if(sessionError||!sessionData.session||sessionData.session.user.id!==user.id)throw Error('Please sign in again to view your usage history.');
      const r=await fetch('/.netlify/functions/account-ledger?page='+page,{headers:{Authorization:'Bearer '+sessionData.session.access_token},cache:'no-store',signal:AbortSignal.timeout(20000)});
      const d=await r.json();if(!r.ok)throw Error(d.error||'Usage history is temporarily unavailable.');if(run!==epoch)return;
      if(page===0){ledgerList.replaceChildren();if(d.missingLinkedRecords)ledgerList.append(node('p',d.missingLinkedRecords+' linked proposal record(s) could not be found. The entries below count the records that exist.'));}
      if(!d.entries.length&&page===0)ledgerStatus.textContent='No proposal credits have been used yet.';
      else ledgerStatus.textContent=d.total+' proposal credit '+(d.total===1?'entry':'entries')+' in your usage history.';
      for(const e of d.entries){const row=node('article');row.append(node('p',[ledgerDate(e.date),e.label,e.status,e.inCurrentPeriod===false?'(earlier billing period)':null,e.reference?'reference '+ledgerRef(e.reference):null].filter(Boolean).join(' · ')));ledgerList.append(row);}
      ledgerPage=page;
      if(d.hasMore){ledgerButton.disabled=false;if(!ledgerButton.parentNode)usedDetails.append(ledgerButton);}
      else ledgerButton.remove();
     }catch(e){if(run!==epoch)return;ledgerStatus.textContent=e.message||'Usage history is temporarily unavailable.';ledgerButton.disabled=false;}
     finally{ledgerLoading=false;}
    }
    ledgerButton.onclick=()=>{void loadLedger(ledgerPage+1);};
    void loadLedger(0);
   }
  }catch(e){if(run!==epoch)return;container.replaceChildren(node('p',e.message||'Your allowance is temporarily unavailable.'));}
  if(run===epoch)container.append(refresh);
 }
 return {show,clear};
}
