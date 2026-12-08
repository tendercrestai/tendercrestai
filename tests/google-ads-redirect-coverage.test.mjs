// Completeness guard for the Google tag scope (Dec 5): every clean-URL
// landing-page redirect in netlify.toml must be covered by PUBLIC_PAGES in
// assets/google-ads.mjs, or be an explicitly excluded non-page. Without
// this, a new clean-URL alias silently leaves a page untagged — exactly
// what happened to '/pricing' (live check Dec 5, 8:42 AM: the pricing page
// showed no Google advertising setting while /opportunities did, because
// PUBLIC_PAGES listed '/pricing.html' but not '/pricing', the URL the
// browser actually sees). The build injection is not the gate: dist
// pages carry the script tag regardless; publicPage() decides.
import {test} from 'node:test';import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root=new URL('../',import.meta.url);
// Non-pages served by serverless functions, not landing pages: the MCP
// endpoint and its OAuth discovery/authorization routes. They must stay
// untagged, so they are listed here rather than in PUBLIC_PAGES.
const EXCLUDED=new Set(['/mcp','/.well-known/oauth-authorization-server','/oauth/*']);
// Mirror of publicPage() in assets/google-ads.mjs: homepage/demo are
// special-cased (hash allowlist) and teardowns match by prefix, so neither
// needs a PUBLIC_PAGES entry. Trailing slashes are stripped the same way.
function coveredByGate(path,pages){
 const p=path.length>1?path.replace(/\/$/,''):path;
 if(p==='/'||p==='/index.html'||p==='/demo.html')return true;
 if(p==='/teardowns'||p.startsWith('/teardowns/'))return true;
 return pages.has(p);
}

test('every clean-URL redirect is covered by PUBLIC_PAGES or explicitly excluded',async()=>{
 const toml=await readFile(new URL('netlify.toml',root),'utf8');
 const ads=await readFile(new URL('assets/google-ads.mjs',root),'utf8');
 const pagesMatch=ads.match(/const PUBLIC_PAGES=\[([^\]]+)\]/);
 assert.ok(pagesMatch,'PUBLIC_PAGES must be parseable from assets/google-ads.mjs');
 const pages=new Set([...pagesMatch[1].matchAll(/'([^']+)'/g)].map(m=>m[1]));
 const blocks=[...toml.matchAll(/\[\[redirects\]\]\s*([\s\S]*?)(?=\n\[|\s*$)/g)].map(m=>m[1]);
 assert.ok(blocks.length>0,'netlify.toml must contain redirect blocks');
 const missing=[];
 for(const block of blocks){
  const from=(block.match(/from\s*=\s*"([^"]+)"/)||[])[1];
  const status=(block.match(/status\s*=\s*(\d+)/)||[])[1];
  if(!from||status!=='200')continue;
  if(!from.startsWith('/'))continue; // external 301 (tendercrestai.netlify.app)
  if(EXCLUDED.has(from))continue;
  if(!coveredByGate(from,pages))missing.push(from);
 }
 assert.deepEqual(missing,[],'clean-URL redirects missing from PUBLIC_PAGES: '+missing.join(', '));
});
