// Sentence-level compliance shred (Proposal top 10, Feature 3, Dec 9, 2026).
//
// One row per sentence of the uploaded RFP: page, sentence, Is Requirement
// yes/no, category, one-line justification. The matrix classifies RFP
// sentences; it does NOT map requirements to proposal answers — that
// mapping stays in the existing compliance matrix, and a shred row links
// to the corresponding requirement (by stable ID) where the sentence
// matches one.
//
// Which worker it uses: the shred reuses the sentence segmentation of the
// existing compliance AI setup — `excerptCatalog` in compliance-ai.js,
// the exact splitter the compliance worker (compliance-worker.js, via
// ai.analyzeChunk) runs over the same stored analysis segments. It does
// NOT call analyzeChunk and makes no model call of its own: classification
// is deterministic keyword rules over those sentences, mirroring the
// mandatory-detection heuristics already in compliance-ai.validateOutput
// (modal verbs, imperative obligations, due-date statements, explicit
// optionality). It therefore never inherits the compliance worker's
// RFP-prompt fallback, consumes no AI allowance, and needs no new AI
// vendor. The rows are stored on the project state as
// state.sentenceShred, so the Requirements-tab view and the XLSX export
// both read the same saved shred.
//
// No claim about deterministic counts is made anywhere: the shred
// classifies the sentences of the stored analysis, and a re-analysis of
// the same RFP can segment or extract differently (the known extraction
// variance). Acceptance checks shape and correctness on a fixed sample,
// not exact counts across runs.
const {excerptCatalog, normalize, sectionHint} = require('./compliance-ai');

const SHRED_CATEGORIES = ['administrative', 'technical', 'eligibility', 'management', 'financial', 'legal', 'operational'];
const SHRED_MAX_ROWS = 2000;
// A sentence the catalog split into 3000-character continuation chunks:
// the catalog slices long sentences into exact 3000-character pieces,
// so a chunk of exactly 3000 characters followed by another excerpt
// from the same segment is a continuation of the same sentence, not a
// new sentence. Merging keeps one row per sentence.
const SHRED_CHUNK_SIZE = 3000;

// Obligation language. Imperative verbs mirror the imperativeObligation
// check in compliance-ai.validateOutput; the modal list mirrors its
// mandatory check. A due-date statement ("All quotes are due
// December 31, 2026.") is an obligation even without a modal verb.
const OBLIGATION_MODALS = /\b(shall|must|required|mandatory|is required to|are required to|will be required to)\b/i;
const IMPERATIVE_VERBS = /^(?:\d+[.)]\s*)?(?:submit|provide|furnish|include|attach|deliver|demonstrate|maintain|obtain|ensure|comply with|complete|prepare|present|supply|file|upload)\b/i;
const DUE_DATE = /\bdue\b/i;
const DATE_TOKEN = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\b/i;
const OPTIONAL_MARKERS = /\b(not required|not mandatory|optional|may submit|may provide|at the bidder'?s (?:option|discretion)|if (?:requested|required|applicable))\b/i;
const CONDITIONAL_MARKERS = /\b(if|unless|except|when|where applicable|as applicable)\b/i;
// Blank or placeholder text states no obligation: too short to carry a
// requirement, or a fill-in marker rather than a sentence.
const PLACEHOLDER = /^\s*(?:\[[^\]]*\]|\([^)]*\)|tbd|n\/a|none|—|-)?\s*$/i;

// Category keyword maps. Scored by hits; ties break on the scope's
// listed category order, so the result is stable for a fixed sample.
const CATEGORY_KEYWORDS = {
  administrative: ['submission', 'submit', 'deadline', 'due date', 'format', 'page limit', 'copies', 'envelope', 'proposal submission', 'forms', 'signature', 'contact', 'questions', 'address', 'delivery instructions', 'packaging'],
  technical: ['technical', 'system', 'software', 'hardware', 'performance', 'specification', 'architecture', 'integration', 'cybersecurity', 'data', 'platform', 'functionality', 'uptime', 'service level', 'interface', 'database', 'network', 'cloud', 'hosting', 'saas', 'api'],
  // Eligibility/qualifications: experience, certifications, references.
  // "insurance" stays in legal only, so "Submit proof of insurance..."
  // still classifies legal. "security+" cannot be a keyword (a word
  // boundary never follows "+"), so it is covered by "certification".
  eligibility: ['eligibility', 'eligible', 'experience', 'certification', 'certifications', 'references', 'reference', 'qualifications', 'qualified', 'years of experience', 'staff holding', 'cissp', 'soc 2', 'municipal'],
  management: ['staffing', 'personnel', 'project management', 'schedule', 'timeline', 'manager', 'team', 'organization', 'project plan', 'reporting', 'milestone', 'governance', 'key personnel', 'resume', 'experience'],
  financial: ['price', 'pricing', 'cost', 'fee', 'payment', 'invoice', 'budget', 'dollar', 'rate', 'compensation', 'financial', 'audit', 'billing', 'reimbursement', 'tax'],
  legal: ['contract', 'legal', 'liability', 'indemnify', 'indemnification', 'warranty', 'termination', 'dispute', 'governing law', 'clause', 'regulation', 'compliance with law', 'far', 'certification of', 'insurance'],
  operational: ['delivery', 'operations', 'operational', 'maintenance', 'support', 'service delivery', 'logistics', 'facility', 'hours of operation', 'training', 'help desk', 'on-site'],
};
function categoryFor(sentence) {
  const text = ' ' + sentence.toLowerCase() + ' ';
  let best = null, bestHits = 0;
  for (const category of SHRED_CATEGORIES) {
    let hits = 0;
    for (const keyword of CATEGORY_KEYWORDS[category]) {
      // Word-boundary match, so "contract" never fires on "contractor"
      // and "data" never fires on "candidate".
      const re = new RegExp('\\b' + keyword.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
      if (re.test(text)) hits++;
    }
    if (hits > bestHits) { best = category; bestHits = hits; }
  }
  return best || 'administrative';
}
function classifySentence(sentence, section) {
  const text = String(sentence || '').trim();
  if (!text || PLACEHOLDER.test(text) || text.replace(/[^A-Za-z]/g, '').length < 3) {
    return {isRequirement: false, category: 'administrative', justification: 'Blank or placeholder text states no obligation.'};
  }
  if (OPTIONAL_MARKERS.test(text)) {
    const trigger = (text.match(OPTIONAL_MARKERS) || ['optional'])[0];
    return {isRequirement: false, category: categoryFor(text), justification: 'Optional ("' + trigger.trim() + '"); states no obligation.'};
  }
  const modal = text.match(OBLIGATION_MODALS);
  if (modal) return {isRequirement: true, category: categoryFor(text), justification: 'States an obligation ("' + modal[0].trim() + '").'};
  if (IMPERATIVE_VERBS.test(text)) {
    const verb = (text.match(IMPERATIVE_VERBS) || [''])[0].replace(/^\d+[.)]\s*/, '').trim();
    return {isRequirement: true, category: categoryFor(text), justification: 'Imperative obligation ("' + verb + '...").'};
  }
  if (DUE_DATE.test(text) && DATE_TOKEN.test(text)) {
    return {isRequirement: true, category: 'administrative', justification: 'States a submission deadline.'};
  }
  if (CONDITIONAL_MARKERS.test(text) && /\b(shall|must|required|provide|submit|deliver|include)\b/i.test(text)) {
    return {isRequirement: true, category: categoryFor(text), justification: 'Conditional obligation; applies when the stated condition holds.'};
  }
  // A numbered item in a scope/requirements/deliverables/activities
  // section is a scoped obligation even without a modal or imperative
  // verb ("(2) 24x7 network monitoring and a 15-minute alert response
  // time."). Without the section gate a numbered item is background.
  if (/^(?:\(\d+\)|\d+[.)]|[a-z][.)])\s/.test(text) && /scope|requirement|eligib|deliverab|activit|specificat|evaluation|criteria/i.test(String(section || ''))) {
    return {isRequirement: true, category: categoryFor(text), justification: 'Numbered item in the ' + String(section).trim() + ' section; states a scoped obligation.'};
  }
  return {isRequirement: false, category: categoryFor(text), justification: 'No obligation language; background description.'};
}
// Link a shred row to the requirement it restates, where one exists, so
// the Requirements tab can jump from the row to the requirement. The
// match is normalized containment either way between the sentence and
// the requirement's source quote or its text — the same comparison
// proposal-service.verifyAnalysis uses for import provenance.
function linkRequirement(sentence, requirements) {
  const norm = normalize(sentence);
  if (!norm) return null;
  for (const r of requirements || []) {
    const quotes = [...(r.sources || []).map(s => s.quote || ''), r.text || '', r.requirement || ''];
    for (const quote of quotes) {
      const nq = normalize(quote);
      if (!nq) continue;
      if (nq.includes(norm) || norm.includes(nq)) return {requirementId: r.id, stableId: r.stableId || null};
    }
  }
  return null;
}
function shredSentences(segments, documents, requirements) {
  const list = Array.isArray(segments) ? segments : [];
  const byId = new Map(list.map(s => [s.id, s]));
  const docName = new Map((Array.isArray(documents) ? documents : []).map(d => [d.id, d.name || 'Source unavailable']));
  // Merge 3000-character continuation chunks back into one sentence row.
  const excerpts = excerptCatalog(list);
  const merged = [];
  for (const e of excerpts) {
    const prev = merged[merged.length - 1];
    // A merged row stays open while its last appended chunk was exactly
    // one catalog slice long: the catalog only slices mid-sentence at
    // that length, so the next excerpt from the same segment continues
    // the same sentence.
    if (prev && prev.segment_id === e.segment_id && prev.open) {
      prev.text += e.text;
      prev.fragmented = true;
      prev.open = e.text.length === SHRED_CHUNK_SIZE;
    } else merged.push({segment_id: e.segment_id, text: e.text, fragmented: e.fragmented, open: e.text.length === SHRED_CHUNK_SIZE});
  }
  const rows = [];
  for (const e of merged) {
    const segment = byId.get(e.segment_id) || {};
    const sentence = String(e.text || '').trim();
    if (!sentence) continue;
    let classified = classifySentence(sentence, segment.section || sectionHint(segment.text, sentence));
    const link = linkRequirement(sentence, requirements);
    // A row linked to a requirement restates that requirement, so the
    // classification must agree with it: a linked "No" contradicts the
    // requirement it points at. The flip names the requirement so the
    // row stays auditable. Blank/placeholder text never flips.
    if (link && !classified.isRequirement && !PLACEHOLDER.test(sentence)) {
      classified = {isRequirement: true, category: classified.category, justification: 'Restates linked requirement ' + (link.stableId || link.requirementId) + '; states an obligation.'};
    }
    rows.push({
      sentence,
      page: segment.page ?? null,
      section: segment.section || null,
      document: segment.document || docName.get(segment.document_id) || 'Source unavailable',
      isRequirement: classified.isRequirement,
      category: classified.category,
      justification: classified.justification,
      requirementId: link ? link.requirementId : null,
      stableId: link ? link.stableId : null,
      fragmented: !!e.fragmented,
    });
    if (rows.length >= SHRED_MAX_ROWS) break;
  }
  const truncated = merged.length > rows.length;
  const counts = {
    total: rows.length,
    requirements: rows.filter(r => r.isRequirement).length,
    nonRequirements: rows.filter(r => !r.isRequirement).length,
    byCategory: Object.fromEntries(SHRED_CATEGORIES.map(c => [c, rows.filter(r => r.category === c).length])),
    linked: rows.filter(r => r.requirementId).length,
    unlinkedRequirements: rows.filter(r => r.isRequirement && !r.requirementId).length,
  };
  return {rows, truncated, counts};
}
module.exports = {SHRED_CATEGORIES, SHRED_MAX_ROWS, classifySentence, categoryFor, linkRequirement, shredSentences};
