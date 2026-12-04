import {test} from 'node:test';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {readdirSync,readFileSync,mkdtempSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,dirname} from 'node:path';import {fileURLToPath} from 'node:url';
// Regression test for the Dec 3 workspace outage: a syntax error in
// assets/workspace.mjs shipped in PR #125 and no test loaded the module,
// so the whole workspace module never ran and the page stuck at
// "Loading secure workspace..." with no error shown. Every browser module
// and inline module script must at least parse.
const root=join(dirname(fileURLToPath(import.meta.url)),'..');
function checkSyntax(label,source){const dir=mkdtempSync(join(tmpdir(),'tc-syntax-'));const tmp=join(dir,'check.mjs');writeFileSync(tmp,source);try{execFileSync(process.execPath,['--check',tmp],{stdio:'pipe'});}catch(error){assert.fail(label+' has a syntax error: '+((error.stderr&&error.stderr.toString())||error.message));}}
test('every browser module and inline module script parses',()=>{
 for(const name of readdirSync(join(root,'assets')).filter(file=>file.endsWith('.mjs')))checkSyntax('assets/'+name,readFileSync(join(root,'assets',name),'utf8'));
 for(const name of readdirSync(root).filter(file=>file.endsWith('.html'))){
  const html=readFileSync(join(root,name),'utf8');
  [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].forEach((match,index)=>checkSyntax(name+' inline module '+(index+1),match[1]));
 }
});
