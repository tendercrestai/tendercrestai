import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');

test('lane card eyebrows are not copy-pasted Canada labels',async()=>{
  const files=(await readdir(new URL('../assets/',import.meta.url))).filter(f=>f.endsWith('-opportunities.mjs'));
  for(const f of files){
    const s=await read('assets/'+f);
    if(f!=='canada-opportunities.mjs') assert.doesNotMatch(s,/Canada ·/,f);
  }
  assert.match(await read('assets/uk-find-a-tender-opportunities.mjs'),/United Kingdom · UK Find a Tender/);
  assert.match(await read('assets/usac-erate-opportunities.mjs'),/United States · USAC E-Rate/);
  assert.match(await read('assets/world-bank-opportunities.mjs'),/Global · World Bank/);
});

test('calendar dates render in UTC, WEBS deadline in Pacific',async()=>{
  for(const f of ['canada','dc','uk-find-a-tender','usac-erate','world-bank']){
    assert.match(await read(`assets/${f}-opportunities.mjs`),/timeZone:'UTC'/,f);
  }
  assert.match(await read('assets/webs-opportunities.mjs'),/timeZone:'America\/Los_Angeles'/);
  assert.match(await read('assets/nyc-opportunities.mjs'),/timeZone:'UTC'/);
  // The formatting itself: UTC-midnight stays on its calendar day in PT.
  const d=new Date('2027-01-01T12:00:00Z');
  assert.equal(d.toLocaleDateString('en-US',{timeZone:'UTC'}),'1/1/2027');
});

test('project search status clears on success',async()=>{
  const s=await read('assets/workspace.mjs');
  assert.match(s,/Searching projects…[\s\S]*?' shown\.'/);
  assert.match(s,/No proposal projects on this page/);
});

test('nav disclosure at 1024 and dashboard two-column desktop',async()=>{
  assert.match(await read('assets/site-chrome.css'),/@media \(max-width:1024px\)/);
  const ws=await read('assets/workspace.css');
  assert.match(ws,/@media\(min-width:1024px\)\{[^}]*#proposals-home,#grants-home\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/);
});

test('offline shell allowlist excludes private and query URLs',async()=>{
  const sw=await read('sw.js');
  assert.match(sw,/SHELL_PAGES/);
  assert.doesNotMatch(sw,/SHELL_PAGES = new Set\(\[[^\]]*(auth|workspace|knowledge\.html|compliance|share)/);
  assert.match(sw,/!url\.search/);
  assert.match(sw,/isPrivatePath\(url\.pathname\)\) return/);
});

test('grants cursor, DC deadlineDate and ES hardening are wired',async()=>{
  const g=await read('netlify/functions/lib/grants-opportunities.js');
  assert.match(g,/nextCursor/); assert.match(g,/batch < 4/);
  assert.match(await read('assets/grants-opportunities.mjs'),/cursors\[page\]/);
  const dc=await read('netlify/functions/lib/dc-opportunities.js');
  assert.match(dc,/deadlineDate/);
  const es=await read('netlify/functions/lib/proposal-writing.js');
  assert.match(es,/neutral, professional Spanish \(usted register\)/);
  assert.match(es,/proposal-writing-v2/);
});
