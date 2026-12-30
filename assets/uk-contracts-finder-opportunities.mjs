import {api,node}from './free-tools.mjs';
const $=id=>document.getElementById(id);
let page=0,data=null,run=0;
function sourceDate(v){const s=String(v||'');const m=s.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/);if(m){const d=new Date(m[1]+'T12:00:00Z');return Number.isNaN(d.getTime())?s:d.toLocaleDateString(undefined,{timeZone:'UTC'});}const d=new Date(s);return Number.isNaN(d.getTime())?(s||'Not supplied'):d.toLocaleDateString();}
function closeLine(item){return item.deadline?('Deadline: '+sourceDate(item.deadline)+' · verify the exact closing time on the source.'):'Deadline not stated.';}
function render(){
 const box=$('uk-contracts-finder-notices');box.replaceChildren();const rows=[...(data?.items||[])];
 rows.sort((a,b)=>$('uk-contracts-finder-sort').value==='deadline'?(a.deadline||'9999').localeCompare(b.deadline||'9999'):b.posted.localeCompare(a.posted));
 if(!rows.length)box.append(node('p','No UK Contracts Finder opportunities match this page and keyword. Try another keyword or page.'));
 for(const item of rows){const card=node('article');card.className='notice-card';card.append(node('p','United Kingdom · UK Contracts Finder'),node('h2',item.title),node('p','Agency: '+item.agency),node('p','Reference: '+(item.reference||'Not supplied')),node('p','Updated: '+sourceDate(item.posted)),node('p',closeLine(item)));
  for(const line of [item.category?('Category: '+item.category):null,item.region?('Region: '+item.region):null]) if(line) card.append(node('p',line));
  const original=node('a','View original notice');original.href=item.url;original.target='_blank';original.rel='noopener noreferrer';
  const breakdown=node('a','Break into requirements');breakdown.className='button secondary';breakdown.href='/tools/shredder?provider=uk-contracts-finder&notice='+encodeURIComponent(item.id);
  const actions=node('div');actions.className='actions';actions.append(original,breakdown);card.append(actions);box.append(card);}
 $('uk-contracts-finder-previous').disabled=page===0;$('uk-contracts-finder-next').disabled=page>=9||data?.hasMore!==true;
 $('uk-contracts-finder-source-status').textContent=(data?.notice||'')+' Checked: '+(data?.checkedAt?new Date(data.checkedAt).toLocaleString():'not available')+(data?.cached?' · Cached response.':'')+(data?.total!==undefined?' Total open: '+data.total+'.':'');
}
async function search(){const current=++run;$('uk-contracts-finder-status').textContent='Loading UK Contracts Finder opportunities…';try{const d=await api({action:'search',keyword:$('uk-contracts-finder-keyword').value.trim(),page},'uk-contracts-finder-opportunities');if(current!==run)return;data=d;$('uk-contracts-finder-status').textContent=d.items.length+' UK Contracts Finder opportunities on page '+(page+1);render();}catch(error){if(current!==run)return;data=null;$('uk-contracts-finder-notices').replaceChildren();$('uk-contracts-finder-status').textContent=error.message;$('uk-contracts-finder-source-status').textContent='No live data is shown. Use the official source or paste a solicitation into the free shredder.';$('uk-contracts-finder-previous').disabled=true;$('uk-contracts-finder-next').disabled=true;}}
$('uk-contracts-finder-form').onsubmit=e=>{e.preventDefault();page=0;void search();};$('uk-contracts-finder-sort').onchange=render;$('uk-contracts-finder-previous').onclick=()=>{page--;void search();};$('uk-contracts-finder-next').onclick=()=>{page++;void search();};void search();
