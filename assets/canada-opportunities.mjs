import {api,node}from './free-tools.mjs';
const $=id=>document.getElementById(id);
let page=0,data=null,run=0;
function sourceDate(v){const s=String(v||'');const m=s.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/);if(m){const d=new Date(m[1]+'T12:00:00Z');return Number.isNaN(d.getTime())?s:d.toLocaleDateString(undefined,{timeZone:'UTC'});}const d=new Date(s);return Number.isNaN(d.getTime())?(s||'Not supplied'):d.toLocaleDateString();}
function closeLine(item){return item.deadline?('Deadline: '+sourceDate(item.deadline)+' · verify the exact closing time on the source.'):'Deadline not stated.';}
function render(){
 const box=$('canada-notices');box.replaceChildren();const rows=[...(data?.items||[])];
 rows.sort((a,b)=>$('canada-sort').value==='deadline'?(a.deadline||'9999').localeCompare(b.deadline||'9999'):b.posted.localeCompare(a.posted));
 if(!rows.length)box.append(node('p','No CanadaBuys opportunities match this page and keyword. Try another keyword or page.'));
 for(const item of rows){const card=node('article');card.className='notice-card';card.append(node('p','Canada · CanadaBuys'),node('h2',item.title),node('p','Agency: '+item.agency),node('p','Reference: '+(item.reference||'Not supplied')),node('p','Updated: '+sourceDate(item.posted)),node('p',closeLine(item)));
  for(const line of [item.category?('Category: '+item.category):null,item.region?('Region: '+item.region):null]) if(line) card.append(node('p',line));
  const original=node('a','View original notice');original.href=item.url;original.target='_blank';original.rel='noopener noreferrer';
  const breakdown=node('a','Break into requirements');breakdown.className='button secondary';breakdown.href='/tools/shredder?provider=canada&notice='+encodeURIComponent(item.id);
  const actions=node('div');actions.className='actions';actions.append(original,breakdown);card.append(actions);box.append(card);}
 $('canada-previous').disabled=page===0;$('canada-next').disabled=page>=9||data?.hasMore!==true;
 $('canada-source-status').textContent=(data?.notice||'')+' Checked: '+(data?.checkedAt?new Date(data.checkedAt).toLocaleString():'not available')+(data?.cached?' · Cached response.':'')+(data?.total!==undefined?' Total open: '+data.total+'.':'');
}
async function search(){const current=++run;$('canada-status').textContent='Loading CanadaBuys opportunities…';try{const d=await api({action:'search',keyword:$('canada-keyword').value.trim(),page},'canada-opportunities');if(current!==run)return;data=d;$('canada-status').textContent=d.items.length+' CanadaBuys opportunities on page '+(page+1);render();}catch(error){if(current!==run)return;data=null;$('canada-notices').replaceChildren();$('canada-status').textContent=error.message;$('canada-source-status').textContent='No live data is shown. Use the official source or paste a solicitation into the free shredder.';$('canada-previous').disabled=true;$('canada-next').disabled=true;}}
$('canada-form').onsubmit=e=>{e.preventDefault();page=0;void search();};$('canada-sort').onchange=render;$('canada-previous').onclick=()=>{page--;void search();};$('canada-next').onclick=()=>{page++;void search();};void search();
