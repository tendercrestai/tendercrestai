import {test} from 'node:test';import assert from 'node:assert/strict';import {scenarios,proposalFor,bidBreakdown,weightedScore,sampleSolicitationText} from '../assets/demo-data.mjs';

test('fictional sample text reuses the demo scenario without new claims',()=>{
 const text=sampleSolicitationText(scenarios[0]);
 assert.match(text,/Fictional/);
 assert.ok(text.includes(scenarios[0].requirements[0].text));
 assert.ok(text.includes(scenarios[0].requirements[1].text));
 assert.ok(text.length>=40);
});

test('fictional sample works for every scenario',()=>{
 for(const scenario of scenarios){
  const text=sampleSolicitationText(scenario);
  assert.ok(text.includes(scenario.buyer));
  assert.ok(text.includes(scenario.title));
 }
});
test('four fictional scenarios include evidence gaps, source references and six proposal sections',()=>{assert.equal(scenarios.length,4);for(const s of scenarios){assert.match(s.company,/Fictional/);assert.match(s.buyer,/Fictional/);assert.equal(proposalFor(s).length,6);assert.ok(s.requirements.some(r=>r.status==='Missing'));assert.ok(s.requirements.every(r=>r.source&&r.action&&r.evidence));assert.equal(Math.floor(bidBreakdown(s).reduce((n,f)=>n+f.score*f.weight,0)/100),s.score);}});

test('grant scenario reuses the demo framework with NOFO content',()=>{
 const grant=scenarios.find(s=>s.id==='grant');
 assert.ok(grant,'grant scenario exists');
 assert.match(grant.name,/Grant/);
 assert.ok(grant.requirements.every(r=>/NOFO/.test(r.source)));
 assert.ok(grant.requirements.some(r=>/budget/i.test(r.text)));
 assert.equal(weightedScore(grant),65);
});

test('weighted score is shown, not silently rounded: 68.5 rounds down to 68',()=>{
 assert.equal(weightedScore(scenarios[0]),68.5);
 assert.equal(scenarios[0].score,68);
 assert.equal(Math.floor(weightedScore(scenarios[0])),scenarios[0].score);
 for(const s of scenarios)assert.equal(Math.floor(weightedScore(s)),s.score);
});

test('compliance summary labels requirements by source reference, never by raw id',()=>{
 for(const s of scenarios){
  const summary=proposalFor(s).find(([title])=>title==='Compliance summary')[1];
  assert.ok(!/\bsla:/.test(summary),'no raw sla: code');
  assert.ok(!/\biso:/.test(summary),'no raw iso: code');
  for(const r of s.requirements)assert.ok(summary.includes(r.source),'summary cites '+r.source);
 }
});
