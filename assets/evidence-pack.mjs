// Guided evidence pack (seed-the-library, slice 2, Dec 10, 2026): the
// five documents that cover most RFPs. Pure module: no DOM, no network,
// no AI/model call. Classification is deterministic filename + short
// content-sample heuristics, re-derived from the org's Ready KB sources
// every time the Knowledge Base page loads; no pack progress is stored
// server-side. A manual override is a local correction only (stored in
// the browser by assets/knowledge.mjs); it never changes the stored
// sources, and it never gates drafting or any other flow.
export const PACK_KINDS=[
 {id:'capability',label:'Capability statement',example:'Who you are, what you do, and who you do it for: core services, what sets you apart, NAICS codes, and company size and status.'},
 {id:'past-performance',label:'Past performance',example:'Proof you have done this work before: similar projects, client names, contract values, and periods of performance.'},
 {id:'rate-card',label:'Rate card',example:'What the work costs: labor categories, hourly rates, and any standard pricing or fee schedule.'},
 {id:'team-bios',label:'Team bios',example:'Who does the work: short bios or resumes for key people, with roles, experience, and education.'},
 {id:'compliance',label:'Compliance / certifications',example:'Proof you are qualified to bid: certifications (ISO, SOC 2, CMMI), registrations such as SAM.gov, and insurance.'},
];
export const PACK_OVERRIDE_NONE='__none';
const KIND_IDS=new Set(PACK_KINDS.map(k=>k.id));
// Filename keywords are regular-expression sources matched against the
// lowercased basename with separators (- _ .) folded to spaces. A match
// is the matched text; the longest match wins, so "capability statement"
// beats a bare "profile" and "rate card" beats "rates". Short generic
// words carry word boundaries so "bio" does not match "biotech" and
// "iso" does not match "isolated". Order is PACK_KINDS order: ties keep
// the earlier kind, so classification is fully deterministic.
const FILENAME_PATTERNS={
 'capability':['capabilit\\w*','company profile','corporate profile','company overview','about us','about our company','who we are'],
 'past-performance':['past performance','project experience','case stud\\w*','client references?','previous work','relevant experience','track record','project portfolio','\\bportfolio\\b'],
 'rate-card':['rate cards?','ratecard','\\brates\\b','\\bpricing\\b','price lists?','fee schedule','hourly rates?','labor rates?','labour rates?','rate sheets?','price schedule','billing rates?'],
 'team-bios':['team bios?','\\bbios?\\b','\\bresumes?\\b','curriculum vitae','key personnel','\\bpersonnel\\b','leadership team','meet the team','staff bios?','staff profile'],
 'compliance':['\\bcompliance\\b','certifications?','certificates?','\\biso\\b','iso 9001','iso 27001','soc 2','soc2','\\bcmmi\\b','sam registration','sam\\.gov','\\binsurance\\b','accreditations?'],
};
// Content phrases are weighted substring signals over a short sample
// (the first excerpt of the document). A distinctive phrase is worth 2
// and classifies on its own; a generic phrase is worth 1, so two generic
// signals are needed. A document whose filename already classified is
// never re-judged from content: filename wins, and the user can correct
// either with a manual override.
const CONTENT_PHRASES={
 'capability':[['capability statement',2],['statement of capabilities',2],['core competencies',2],['core competency',2],['our capabilities',1],['what we do',1],['company overview',1],['naics',1]],
 'past-performance':[['past performance',2],['project experience',2],['period of performance',2],['client reference',2],['similar projects',1],['contract value',1],['relevant experience',1],['completed projects',1]],
 'rate-card':[['rate card',2],['hourly rate',2],['labor category',2],['labour category',2],['fully burdened',2],['billing rate',2],['per hour',1],['price per',1],['unit price',1],['hourly',1]],
 'team-bios':[['curriculum vitae',2],['key personnel',2],['resume',2],['years of experience',1],['professional experience',1],['education',1],['bachelor',1],['biography',1]],
 'compliance':[['iso 9001',2],['iso 27001',2],['soc 2',2],['cmmi',2],['registered in sam',2],['certified',1],['certification',1],['compliance',1],['sam.gov',1],['accredited',1],['insurance',1]],
};
const CONTENT_THRESHOLD=2;
function normalizeFileName(fileName){
 if(typeof fileName!=='string')return '';
 return fileName.replace(/\.[^.]*$/,'').toLowerCase().replace(/[-_.]+/g,' ').replace(/\s+/g,' ').trim();
}
function normalizeText(text){
 if(typeof text!=='string')return '';
 return text.toLowerCase().replace(/\s+/g,' ');
}
// Returns {kind,basis:'filename'|'content'} or null when neither the
// filename nor the content sample identifies one of the five kinds.
export function classifySource({fileName,text}={}){
 const name=normalizeFileName(fileName);
 let bestKind=null,bestLength=0;
 for(const kind of PACK_KINDS){
  for(const pattern of FILENAME_PATTERNS[kind.id]){
   const match=name.match(new RegExp(pattern));
   if(match&&match[0].length>bestLength){bestKind=kind.id;bestLength=match[0].length;}
  }
 }
 if(bestKind)return {kind:bestKind,basis:'filename'};
 const sample=normalizeText(text);
 if(!sample)return null;
 let contentKind=null,contentScore=0;
 for(const kind of PACK_KINDS){
  let score=0;
  for(const [phrase,weight] of CONTENT_PHRASES[kind.id])if(sample.includes(phrase))score+=weight;
  if(score>contentScore){contentKind=kind.id;contentScore=score;}
 }
 if(contentKind&&contentScore>=CONTENT_THRESHOLD)return {kind:contentKind,basis:'content'};
 return null;
}
// Builds the checklist state from Ready sources. Each source is
// {id,fileName,status,text?}; only status 'Ready' counts, because a
// source is not usable evidence until indexing finishes. overrides is
// {documentId: kindId | PACK_OVERRIDE_NONE}: an explicit kind wins over
// classification, PACK_OVERRIDE_NONE excludes the document from the
// pack, and an unknown override value is ignored (auto-detect). One
// document covers at most one kind; when several cover the same kind the
// first in input order is the primary. The result names the next missing
// kind in PACK_KINDS order, or null when the pack is complete.
export function buildPackState(sources,overrides={}){
 const byKind={},byDocument={},unknown=[];
 for(const kind of PACK_KINDS)byKind[kind.id]=[];
 for(const source of Array.isArray(sources)?sources:[]){
  if(!source||source.status!=='Ready'||typeof source.id!=='string')continue;
  const override=overrides?overrides[source.id]:undefined;
  if(override===PACK_OVERRIDE_NONE){byDocument[source.id]={kind:null,basis:'excluded'};continue;}
  let kind=null,basis=null;
  if(typeof override==='string'&&KIND_IDS.has(override)){kind=override;basis='override';}
  else{
   const classified=classifySource({fileName:source.fileName,text:source.text});
   if(classified){kind=classified.kind;basis=classified.basis;}
  }
  if(kind){byKind[kind].push({id:source.id,fileName:source.fileName,basis});byDocument[source.id]={kind,basis};}
  else{unknown.push({id:source.id,fileName:source.fileName});byDocument[source.id]={kind:null,basis:'unknown'};}
 }
 const covered=PACK_KINDS.filter(k=>byKind[k.id].length>0).map(k=>k.id);
 const nextKind=PACK_KINDS.find(k=>byKind[k.id].length===0)||null;
 return {byKind,byDocument,unknown,covered,presentCount:covered.length,total:PACK_KINDS.length,next:nextKind?nextKind.id:null,complete:covered.length===PACK_KINDS.length};
}
