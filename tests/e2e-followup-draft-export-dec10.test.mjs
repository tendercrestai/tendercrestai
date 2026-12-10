import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const C=require('../netlify/functions/lib/proposal-core');
const E=require('../netlify/functions/lib/proposal-export');
const {unzipSync,strFromU8}=require('fflate');
import {exportRows} from '../assets/compliance-export.mjs';
import {traceRow} from '../assets/compliance-model.mjs';

// E2E follow-up Dec 10, 2026 — draft/export slice (items 1, 6, 7, 8, 10,
// 12, 16, 23). Each test names the live E2E case it pins: the proposal
// run's empty-draft DOCX, the grant run's ignored evidence and "5, 10"
// page limit, and the comparison tables with no visible scroll cue.

const U='11111111-1111-4111-8111-111111111111',R='22222222-2222-4222-8222-222222222222';
const REQ_UUID='33333333-3333-4333-8333-333333333333';
function emptyState(){
 const s=C.initial('Fictional proposal','Fictional Co');
 s.requirements=[{id:REQ_UUID,text:'Provide three past performance references.',mandatory:'Yes',category:'Past Performance',status:'Needs Review',support:'needs review',sources:[]}];
 s.sections=[{id:R,title:'Past performance',requirementIds:[REQ_UUID],text:'',revision:0,status:'draft',claims:[],unverified:true}];
 return s;
}
const stableOf=s=>C.stableRequirementId(s.requirements[0]);
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');

// --- Item 1: comparison tables have a visible scroll cue ----------------
// The PR #149 pure-CSS scroll shadow proved too subtle on a phone, so
// each comparison table now also carries plain "Scroll →" hint text
// below 720px. The hint is a normal block element: no new sticky rule
// and no fixed element, so the finding-9 guard still allows exactly the
// one table-first-column stick in public-pages.css.
test('item 1: comparison tables show a visible Scroll hint below 720px, with no new sticky or fixed rule',()=>{
 const css=read('assets/public-pages.css');
 assert.match(css,/\.table-scroll-hint\s*\{\s*display\s*:\s*none\s*\}/,'hint is hidden where the table fits');
 assert.match(css,/\.table-scroll-hint\s*\{\s*display\s*:\s*block[^}]*font-weight\s*:\s*700/,'hint is bold and visible below 720px');
 assert.doesNotMatch(css,/position\s*:\s*fixed/,'no fixed element');
 const sticky=[...css.matchAll(/([^{}]*)\{([^{}]*position\s*:\s*sticky[^{}]*)\}/g)];
 assert.equal(sticky.length,1,'exactly one sticky rule remains');
 assert.match(sticky[0][1],/\.table-wrap/,'the one sticky rule is the table first column');
 assert.match(sticky[0][2],/left\s*:\s*0/,'the stick is horizontal');
 assert.doesNotMatch(sticky[0][2],/top\s*:/,'the stick has no top offset');
 const inline=read('index.html');
 assert.match(inline,/\.table-scroll-hint\s*\{[^}]*display\s*:\s*none/,'homepage inline style hides the hint on wide screens');
 assert.match(inline,/\.table-scroll-hint\s*\{[^}]*display\s*:\s*block/,'homepage inline style shows the hint below 720px');
 for(const [page,count] of [['index.html',1],['pricing.html',2]]){
  const html=read(page);
  assert.equal((html.match(/class="table-scroll-hint">Scroll → to see all columns<\/p>/g)||[]).length,count,page+' carries a Scroll hint for every comparison table');
  const hintAt=html.indexOf('class="table-scroll-hint"');
  const wrapAt=html.indexOf('<div class="table-wrap">',hintAt);
  assert.ok(hintAt!==-1&&wrapAt>hintAt,'the hint sits directly above its table, not inside the scroll container');
 }
});

// --- Item 7: section headings truncate at a word boundary ---------------
// The live exports cut titles mid-word ("…first-contact r", "…annual
// pene", "…staffing and certific") with .slice(0,100) / .slice(0,74).
test('item 7: truncateAtWord cuts at the last space before the limit and appends an ellipsis',()=>{
 assert.equal(C.truncateAtWord('short title',100),'short title');
 assert.equal(C.truncateAtWord('a'.repeat(100),100),'a'.repeat(100));
 const text='Scope (1) Help desk 7am-7pm, answer calls in less than 60 seconds with first-contact resolution above 70 percent for all callers';
 const cut=C.truncateAtWord(text,100);
 assert.ok(cut.endsWith('…'),'truncation is marked with an ellipsis');
 assert.ok(text.startsWith(cut.slice(0,-1)),'the kept text is a prefix of the original');
 assert.equal(text[cut.length-1],' ','the next original character after the cut is a space, so no word was split');
 assert.ok(cut.endsWith('resolution…'),'the cut ends at a whole word, not mid-word like the live "…first-contact r"');
 assert.equal(C.truncateAtWord('x'.repeat(150),100),'x'.repeat(100)+'…','a single over-long word falls back to a hard cut');
});
test('item 7: imported section titles never end mid-word, even past 100 characters',()=>{
 const s=C.initial('Fictional proposal','Fictional Co');
 const longText='Requirements: 5+ years municipal IT experience, at least 2 staff holding CompTIA Security+ certification, 1 staff holding CISSP certification, and SOC 2 Type II attestation for the service desk';
 const w={analysis:{id:R,status:'Completed',documents:[],warnings:[],facts:[],fingerprint:'fictional'},requirements:[{id:'new-uuid',revision:0,requirement:longText,mandatory:'Yes',category:'Eligibility',sources:[]}]};
 const next=C.imported(s,w,false);
 assert.ok(next.sections[0].title.endsWith('…'),'long title is truncated with an ellipsis');
 assert.ok(!next.sections[0].title.endsWith('CompTIA…')&&!next.sections[0].title.endsWith('certific…'),'no word is split');
 assert.ok(longText.startsWith(next.sections[0].title.replace(/^\d+\. /,'').slice(0,-1)),'the title keeps whole words from the requirement text');
});

// --- Items 6 + 8: one placeholder helper, stable REQ- codes everywhere --
// The preview, DOCX and PDF each rendered an empty section differently —
// the DOCX showed nothing at all — and placeholders leaked raw internal
// UUIDs that would have gone into an exported document.
test('item 8: sectionPlaceholder is the single source for both placeholder meanings',()=>{
 assert.equal(C.sectionPlaceholder('empty'),'[NEEDS INPUT: this section is empty.]');
 assert.equal(C.sectionPlaceholder('no-evidence','REQ-ABCDEF123456'),'[NEEDS INPUT: approved, current evidence for requirement REQ-ABCDEF123456]');
 assert.equal(C.sectionPlaceholder('procedural','Proposals due January 20, 2027.'),'[NEEDS INPUT: describe how this submission instruction is satisfied: Proposals due January 20, 2027.]');
 assert.equal(C.sectionPlaceholder('partial',{support:'partially supported',stableId:'REQ-ABCDEF123456'}),'[NEEDS REVIEW: evidence only partially supported for requirement REQ-ABCDEF123456]');
 assert.throws(()=>C.sectionPlaceholder('other','x'),/Unknown section placeholder/);
});
test('item 6: draftSection placeholders name the stable REQ- code, never the internal UUID',()=>{
 const s=emptyState();
 const d=C.draftSection(s,R);
 const stable=stableOf(s);
 assert.ok(d.text.includes(stable),'no-evidence placeholder uses the stable code');
 assert.ok(!d.text.includes(REQ_UUID),'no-evidence placeholder leaks no internal UUID');
 assert.deepEqual(d.gaps,[REQ_UUID],'gaps still track the internal id for the state machine');
 const proc=emptyState();
 proc.requirements[0].category='Submission';
 proc.requirements[0].text='Proposals due January 20, 2027, 2:00 PM local time.';
 const dp=C.draftSection(proc,R);
 assert.ok(dp.text.includes('Proposals due January 20, 2027'),'procedural placeholder keeps the instruction text');
 assert.ok(!dp.text.includes(REQ_UUID),'procedural placeholder leaks no internal UUID');
});
test('items 6 + 8: the exported DOCX shows the shared empty placeholder and the stable crosswalk ID',async()=>{
 const s=emptyState();
 const p={id:U,revision:6,evidence_epoch:0,state:s};
 const out=await E.packageFiles(p,{draft:true});
 const xml=strFromU8(unzipSync(new Uint8Array(out.files['proposal.docx']))['word/document.xml']);
 assert.ok(xml.includes('[NEEDS INPUT: this section is empty.]'),'empty DOCX section reads as empty, as the PDF does');
 assert.ok(xml.includes(stableOf(s)),'DOCX crosswalk uses the stable REQ- code');
 assert.ok(!xml.includes(REQ_UUID),'DOCX carries no raw internal requirement UUID');
 // The PDF renders from the same model and the same helper wording; its
 // text is subset-encoded by pdfkit, so byte search cannot read it back
 // — the render itself is asserted instead.
 assert.ok(out.manifest.renderedPDFPages>=1,'PDF renders');
 const provenance=JSON.parse(out.files['source-references.json'].toString());
 assert.equal(provenance.sections[0].stableRequirementIds[0],stableOf(s),'source references carry the stable code alongside the internal id');
});
test('item 6: complianceView labels trace evidence with the canonical label, never null rev null',()=>{
 const s=emptyState();
 s.evidence=[{id:'map-1',kind:'source',chunkId:'chunk-1',answerId:null,revision:null,requirementId:REQ_UUID,text:'Scanned, image-only PDFs are out of scope here.',decision:'suggested',stale:false,citations:[{id:'chunk-1',documentId:'doc-1',fileName:'kb-test-guide.pdf',page:1,section:'Scope',quote:'Scanned, image-only PDFs are out of scope here.',sha256:'a'.repeat(64)}]}];
 const view=E.complianceView({id:U,revision:1,evidence_epoch:0,state:s});
 const entry=view.requirements[0].traceEvidence[0];
 assert.equal(entry.label,'Unapproved source passage (kb-test-guide.pdf)');
 assert.equal(entry.kind,'source');
});

// --- Item 10: Document Checker on an empty draft -------------------------
test('item 10: an empty draft is never GOOD on readability or first-person consistency',()=>{
 const s=emptyState();
 const result=C.checkDocument(s,U);
 const item=id=>result.items.find(i=>i.id===id);
 assert.equal(item('readability').status,'NEEDS WORK');
 assert.equal(item('readability').detail,'No drafted text to check.');
 assert.ok(item('readability').fix.includes('Write the draft content first'));
 assert.equal(item('first-person').status,'NEEDS WORK');
 assert.equal(item('first-person').detail,'No drafted text to check.');
 assert.ok(item('first-person').fix.includes('Write the draft content first'));
 // A draft whose only section text is a placeholder is empty too:
 // strippedResponseText removes the marker before grading.
 s.sections[0].text='[NEEDS INPUT: approved, current evidence for requirement REQ-ABCDEF123456]';
 const placeholderOnly=C.checkDocument(s,U);
 assert.equal(placeholderOnly.items.find(i=>i.id==='readability').status,'NEEDS WORK');
 // …while a short real draft still grades readability GOOD.
 s.sections[0].text='We deliver the service. You get a named contact.';
 const real=C.checkDocument(s,U);
 assert.equal(real.items.find(i=>i.id==='readability').status,'GOOD');
});

// --- Item 12: irrelevant KB suggestions must not reach the matrix -------
// Live case: the compliance-matrix.csv Comments/Evidence References for
// R0007 (cybersecurity) carried a KB test-document excerpt labelled
// "null rev null (suggested)" — a passage about consent boxes and OCR
// that has nothing to do with cybersecurity — and R0004 was "AI-suggested".
test('item 12: unaccepted suggestions never reach the exported matrix, and no label renders null rev null',()=>{
 const irrelevant={answerId:null,revision:null,kind:'source',label:undefined,excerpt:'the consent box ticked. 5. Scanned, image-only PDFs are out of scope here: the knowledge page states scans require OCR elsewhere.',decision:'suggested'};
 const rejected={answerId:U,revision:1,excerpt:'An old answer that was rejected.',decision:'rejected'};
 const accepted={answerId:U,revision:2,excerpt:'Client A reference.',decision:'accepted'};
 const row={id:'row-1',stableId:'REQ-ABCDEF123456',requirement:'Cybersecurity controls.',original_requirement:'Cybersecurity controls.',category:'Technical',mandatory:'Yes',status:'Needs Review',evidence:'',evidence_reference:'Section 2',response_owner:'',comments:'',recommendation:'',sources:[],evaluation_weight:null,uncertain:false,duplicate_count:0,
  trace:{coverage:'missing-evidence',coverageSource:'ai-suggested',needsReconfirmation:false,responseApproval:{status:'not-approved'}},
  traceEvidence:[irrelevant,rejected,accepted]};
 const refs=traceRow(row).evidenceReferences;
 assert.ok(refs.includes('Client A reference.'),'accepted evidence still exports');
 assert.ok(!refs.includes('consent box ticked'),'irrelevant suggested passage does not export');
 assert.ok(!refs.includes('null rev null'),'no null answerId/revision label renders');
 assert.ok(!refs.includes('(suggested)'),'no suggested mapping is listed');
 assert.ok(!refs.includes('rejected'),'no rejected mapping is listed');
 // A row with only suggestions falls back to the stored evidence
 // reference (itself accepted-only in the server view), never to the
 // suggestion text.
 const onlySuggested=traceRow({...row,traceEvidence:[irrelevant]});
 assert.equal(onlySuggested.evidenceReferences,'Section 2');
 // The same gate applies through the full CSV export.
 const workspace={analysis:{id:'fictional-analysis',status:'Completed',processed:1,total_chunks:1,warnings:[],facts:[]},requirements:[row]};
 const rows=exportRows(workspace);
 assert.ok(!rows[1].join('\n').includes('consent box ticked'),'CSV carries no suggested KB excerpt');
 assert.ok(rows[1][20].includes('Client A reference.'),'CSV evidence references keep the accepted entry');
});
test('item 12: an accepted source passage is labelled as accepted, not unapproved',()=>{
 const e={kind:'source',decision:'accepted',citations:[{fileName:'kb-test-guide.pdf'}]};
 assert.equal(C.evidenceLabel(e),'Accepted source passage (kb-test-guide.pdf)');
 const undecided={kind:'source',citations:[{fileName:'kb-test-guide.pdf'}]};
 assert.equal(C.evidenceLabel(undecided),'Unapproved source passage (kb-test-guide.pdf)');
});

// --- Item 12 (slice-1 note): the ai-suggested flag must not outlive its suggestions ---
// Re-matching drops undecided suggestions (deliberate: fresh suggestions
// replace stale ones), but evidenceSuggested re-stamped coverageSource
// 'ai-suggested' even when the pass left no mapping at all — so the UI
// showed "Missing evidence" while the compliance matrix still said
// "AI-suggested", with no suggestion anywhere behind it. The flag now
// tracks what exists: it clears when the last mapping is dropped.
test('item 12: re-match with no fresh suggestions clears the ai-suggested flag; with fresh ones it stays',()=>{
 const s=C.initial('Fictional proposal','Fictional Co');
 s.requirements=[{id:REQ_UUID,text:'Provide three past performance references.',mandatory:'Yes',category:'Past Performance',status:'Needs Review',support:'needs review',sources:[]}];
 s.sections=[{id:R,title:'Past performance',requirementIds:[REQ_UUID],text:'',revision:0,status:'draft',claims:[],unverified:true}];
 const suggestion={id:'map-1',kind:'source',chunkId:'chunk-1',answerId:null,revision:null,requirementId:REQ_UUID,text:'Scanned, image-only PDFs are out of scope here.',decision:'suggested',stale:false,citations:[{id:'chunk-1',documentId:'doc-1',fileName:'kb-test-guide.pdf',page:1,section:'Scope',quote:'Scanned, image-only PDFs are out of scope here.',sha256:'a'.repeat(64)}]};
 s.evidence=[suggestion];
 C.evidenceSuggested(s,REQ_UUID,U);
 assert.equal(s.requirements[0].trace.coverage,'missing-evidence');
 assert.equal(s.requirements[0].trace.coverageSource,'ai-suggested','a live suggestion behind the verdict keeps the flag');
 // Re-match returns nothing: the undecided suggestion is dropped by
 // design, and the flag must go with it.
 C.mergeSuggestedEvidence(s,REQ_UUID,[]);
 assert.equal(s.evidence.filter(e=>e.requirementId===REQ_UUID).length,0,'re-match drops the undecided suggestion');
 C.evidenceSuggested(s,REQ_UUID,U);
 assert.equal(s.requirements[0].trace.coverage,'missing-evidence');
 assert.equal(s.requirements[0].trace.coverageSource,null,'no mapping left, no ai-suggested flag');
 const view=E.complianceView({id:U,revision:1,evidence_epoch:0,state:s});
 const row=traceRow(view.requirements[0]);
 assert.equal(row.coverageSource,'Unrecorded','the matrix no longer says AI-suggested with nothing behind it');
 assert.equal(row.reviewStatus,'Not assessed');
 // Control: a re-match that finds a fresh suggestion keeps the flag.
 const fresh={answerId:U,revision:1,question:'What cloud experience?',text:'Migrated 38 legacy applications to the cloud.',citations:[]};
 C.mergeSuggestedEvidence(s,REQ_UUID,[fresh]);
 C.evidenceSuggested(s,REQ_UUID,U);
 assert.equal(s.requirements[0].trace.coverageSource,'ai-suggested');
 assert.equal(s.evidence.filter(e=>e.requirementId===REQ_UUID&&e.decision==='suggested').length,1);
 // And a human-confirmed assessment is never cleared by a later match.
 const confirmed=C.apply(s,'assessCoverage',{requirementId:REQ_UUID,coverage:'missing-evidence',explanation:'Checked the library; nothing covers this.'},U,{reviewer:true});
 C.mergeSuggestedEvidence(confirmed,REQ_UUID,[]);
 C.evidenceSuggested(confirmed,REQ_UUID,U);
 assert.equal(confirmed.requirements[0].trace.coverageSource,'human-confirmed');
});

// --- Item 16: preview assembles accepted evidence for procedural requirements ---
// Live grant case: section 17 ("Need and service area, 20 points",
// category Evaluation) previewed as [NEEDS INPUT] despite accepted
// partially-supported evidence, because draftSection checked
// procedural() before evidence. Evaluation criteria are substantive
// content, not submission instructions, when evidence exists for them.
test('item 16: preview assembles accepted evidence even for a procedural-category requirement',()=>{
 const s=C.initial('Fictional grant','Fictional Co');
 s.requirements=[{id:REQ_UUID,text:'Need and service area, 20 points',mandatory:'Yes',category:'Evaluation',status:'Needs Review',support:'partially supported',sources:[]}];
 s.sections=[{id:R,title:'Need and service area',requirementIds:[REQ_UUID],text:'',revision:0,status:'draft',claims:[],unverified:true}];
 s.evidence=[{id:'map-1',answerId:U,revision:1,requirementId:REQ_UUID,text:'Harborview Community Development serves Los Angeles County.',decision:'accepted',stale:false,expired:false,conflicts:[],citations:[{id:'chunk-1',documentId:'doc-1',fileName:'kb-test-guide.pdf',quote:'We serve Los Angeles County.',page:null,section:'Service area',sha256:'a'.repeat(64)}]}];
 const d=C.draftSection(s,R);
 assert.ok(d.text.includes('serves Los Angeles County'),'accepted evidence text is assembled');
 assert.ok(d.text.includes('[NEEDS REVIEW: evidence only partially supported for requirement '+stableOf(s)+']'),'partial support is still flagged, with the stable code');
 assert.ok(!d.text.includes('describe how this submission instruction is satisfied'),'no procedural placeholder when evidence exists');
 assert.equal(d.claims.length,1);
 // The AI drafting gate is untouched: a procedural requirement with NO
 // accepted evidence still previews as a placeholder for a human.
 const noEvidence=C.initial('Fictional grant','Fictional Co');
 noEvidence.requirements=[{id:REQ_UUID,text:'Proposals due January 20, 2027, 2:00 PM local time.',mandatory:'Yes',category:'Submission',status:'Needs Review',support:'needs review',sources:[]}];
 noEvidence.sections=[{id:R,title:'Submission',requirementIds:[REQ_UUID],text:'',revision:0,status:'draft',claims:[],unverified:true}];
 const d2=C.draftSection(noEvidence,R);
 assert.equal(d2.gapReason,'procedural');
 assert.match(d2.text,/describe how this submission instruction is satisfied/);
});

// --- Item 23: the checker reports each stated page limit separately -----
// Live grant case: the NOFO states "a statement of need, maximum 5
// pages" AND "a work plan, maximum 10 pages". The 10 is a genuine second
// limit, not a parsing error — but the checker joined them as "a page
// limit of 5, 10", which reads as one garbled limit.
test('item 23: two per-section page limits are reported separately, each with its requirement',()=>{
 const s=C.initial('Fictional grant','Fictional Co');
 s.requirements=[
  {id:'req-need',text:'A statement of need, maximum 5 pages, describing the fair housing needs in the service area with local data.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]},
  {id:'req-plan',text:'A work plan, maximum 10 pages, with measurable objectives, timelines, and milestones for each activity.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 s.sections=[
  {id:'sec-need',title:'Need',requirementIds:['req-need'],text:'',revision:0,status:'draft',claims:[],unverified:true},
  {id:'sec-plan',title:'Work plan',requirementIds:['req-plan'],text:'',revision:0,status:'draft',claims:[],unverified:true}];
 const limits=C.explicitLimits(s);
 assert.deepEqual(limits.map(l=>l.limit).sort((a,b)=>a-b),[5,10],'both stated limits are parsed');
 const result=C.checkDocument(s,U);
 const length=result.items.find(i=>i.id==='length');
 assert.equal(length.status,'NEEDS WORK');
 assert.ok(length.detail.includes('5 pages'),'statement-of-need limit is named');
 assert.ok(length.detail.includes('10 pages'),'work-plan limit is named');
 assert.ok(length.detail.includes('per-section'),'the limits are scoped per section, not one document limit');
 assert.ok(!length.detail.includes('page limit of 5, 10'),'the garbled joined reading is gone');
 assert.ok(length.detail.includes('statement of need'),'each limit carries its requirement context');
 assert.ok(length.detail.includes('work plan'),'each limit carries its requirement context');
 // A single stated limit keeps its exact old wording.
 const single=C.initial('Fictional','Fictional');
 single.requirements=[{id:'r1',text:'Page limit: 20 pages maximum, excluding resumes.',mandatory:'Yes',category:'Technical',status:'Needs Review',support:'needs review',sources:[]}];
 single.sections=[{id:'sec-a',title:'Response',requirementIds:['r1'],text:'Draft text.',revision:0,status:'draft',claims:[],unverified:false}];
 const singleResult=C.checkDocument(single,U);
 assert.equal(singleResult.items.find(i=>i.id==='length').detail,'RFP states a page limit of 20; pages cannot be measured from draft text.');
});
