import {api,node}from './free-tools.mjs';
const $=id=>document.getElementById(id);
let page=0,data=null,run=0;
function sourceDate(v){const s=String(v||'');const m=s.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/);if(m){const d=new Date(m[1]+'T12:00:00Z');return Number.isNaN(d.getTime())?s:d.toLocaleDateString(undefined,{timeZone:'UTC'});}const d=new Date(s);return Number.isNaN(d.getTime())?(s||'Not supplied'):d.toLocaleDateString();}
function closeLine(item){return item.deadline?('Deadline: '+sourceDate(item.deadline)+' · verify the exact closing time on the source.'):'Deadline not stated.';}
function render(){
 const box=$('uk-find-a-tender-notices');box.replaceChildren();const rows=[...(data?.items||[])];
 rows.sort((a,b)=>$('uk-find-a-tender-sort').value==='deadline'?(a.deadline||'9999').localeCompare(b.deadline||'9999'):b.posted.localeCompare(a.posted));
 if(!rows.length)box.append(node('p','No UK Find a Tender opportunities match this page and keyword. Try another keyword or page.'));
 for(const item of rows){const card=node('article');card.className='notice-card';card.append(node('p','United Kingdom · UK Find a Tender'),node('h2',item.title),node('p','Agency: '+item.agency),node('p','Reference: '+(item.reference||'Not supplied')),node('p','Updated: '+sourceDate(item.posted)),node('p',closeLine(item)));
  for(const line of [item.category?('Category: '+item.category):null,item.region?('Region: '+item.region):null]) if(line) card.append(node('p',line));
  const original=node('a','View original notice');original.href=item.url;original.target='_blank';original.rel='noopener noreferrer';
  const breakdown=node('a','Break into requirements');breakdown.className='button secondary';breakdown.href='/tools/shredder?provider=uk-find-a-tender&notice='+encodeURIComponent(item.id);
  const actions=node('div');actions.className='actions';actions.append(original,breakdown);card.append(actions);box.append(card);}
 $('uk-find-a-tender-previous').disabled=page===0;$('uk-find-a-tender-next').disabled=page>=9||data?.hasMore!==true;
 $('uk-find-a-tender-source-status').textContent=(data?.notice||'')+' Checked: '+(data?.checkedAt?new Date(data.checkedAt).toLocaleString():'not available')+(data?.cached?' · Cached response.':'')+(data?.total!==undefined?' Total open: '+data.total+'.':'');
}
async function search(){const current=++run;$('uk-find-a-tender-status').textContent='Loading UK Find a Tender opportunities…';try{const d=await api({action:'search',keyword:$('uk-find-a-tender-keyword').value.trim(),page},'uk-find-a-tender-opportunities');if(current!==run)return;data=d;$('uk-find-a-tender-status').textContent=d.items.length+' UK Find a Tender opportunities on page '+(page+1);render();}catch(error){if(current!==run)return;data=null;$('uk-find-a-tender-notices').replaceChildren();$('uk-find-a-tender-status').textContent=error.message;$('uk-find-a-tender-source-status').textContent='No live data is shown. Use the official source or paste a solicitation into the free shredder.';$('uk-find-a-tender-previous').disabled=true;$('uk-find-a-tender-next').disabled=true;}}
$('uk-find-a-tender-form').onsubmit=e=>{e.preventDefault();page=0;void search();};$('uk-find-a-tender-sort').onchange=render;$('uk-find-a-tender-previous').onclick=()=>{page--;void search();};$('uk-find-a-tender-next').onclick=()=>{page++;void search();};void search();
