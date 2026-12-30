import {api,node}from './free-tools.mjs';
const $=id=>document.getElementById(id);
let page=0,data=null,run=0;
function sourceDate(v){const s=String(v||'');const m=s.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/);if(m){const d=new Date(m[1]+'T12:00:00Z');return Number.isNaN(d.getTime())?s:d.toLocaleDateString(undefined,{timeZone:'UTC'});}const d=new Date(s);return Number.isNaN(d.getTime())?(s||'Not supplied'):d.toLocaleDateString();}
function closeLine(item){return item.deadline?('Deadline: '+sourceDate(item.deadline)+' · verify the exact closing time on the source.'):'Deadline not stated.';}
function render(){
 const box=$('world-bank-notices');box.replaceChildren();const rows=[...(data?.items||[])];
 rows.sort((a,b)=>$('world-bank-sort').value==='deadline'?(a.deadline||'9999').localeCompare(b.deadline||'9999'):b.posted.localeCompare(a.posted));
 if(!rows.length)box.append(node('p','No World Bank opportunities match this page and keyword. Try another keyword or page.'));
 for(const item of rows){const card=node('article');card.className='notice-card';card.append(node('p','Global · World Bank'),node('h2',item.title),node('p','Agency: '+item.agency),node('p','Reference: '+(item.reference||'Not supplied')),node('p','Updated: '+sourceDate(item.posted)),node('p',closeLine(item)));
  for(const line of [item.category?('Category: '+item.category):null,item.region?('Region: '+item.region):null]) if(line) card.append(node('p',line));
  const original=node('a','View original notice');original.href=item.url;original.target='_blank';original.rel='noopener noreferrer';
  const breakdown=node('a','Break into requirements');breakdown.className='button secondary';breakdown.href='/tools/shredder?provider=world-bank&notice='+encodeURIComponent(item.id);
  const actions=node('div');actions.className='actions';actions.append(original,breakdown);card.append(actions);box.append(card);}
 $('world-bank-previous').disabled=page===0;$('world-bank-next').disabled=page>=9||data?.hasMore!==true;
 $('world-bank-source-status').textContent=(data?.notice||'')+' Checked: '+(data?.checkedAt?new Date(data.checkedAt).toLocaleString():'not available')+(data?.cached?' · Cached response.':'')+(data?.total!==undefined?' Total open: '+data.total+'.':'');
}
async function search(){const current=++run;$('world-bank-status').textContent='Loading World Bank opportunities…';try{const d=await api({action:'search',keyword:$('world-bank-keyword').value.trim(),page},'world-bank-opportunities');if(current!==run)return;data=d;$('world-bank-status').textContent=d.items.length+' World Bank opportunities on page '+(page+1);render();}catch(error){if(current!==run)return;data=null;$('world-bank-notices').replaceChildren();$('world-bank-status').textContent=error.message;$('world-bank-source-status').textContent='No live data is shown. Use the official source or paste a solicitation into the free shredder.';$('world-bank-previous').disabled=true;$('world-bank-next').disabled=true;}}
$('world-bank-form').onsubmit=e=>{e.preventDefault();page=0;void search();};$('world-bank-sort').onchange=render;$('world-bank-previous').onclick=()=>{page--;void search();};$('world-bank-next').onclick=()=>{page++;void search();};void search();
