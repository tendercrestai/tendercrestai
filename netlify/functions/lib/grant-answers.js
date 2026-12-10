// Reusable answers library (Feature 6, Dec 8, 2026).
//
// The library reuses the knowledge base's approved-answer storage:
// public.kb_answers is already org-level (org_id, question, answer,
// revision, approved_revision, citations via kb_answer_citations), so
// no parallel table is created. The migration adds only what that
// storage lacks for a library: a category, an optional expiry/review
// date, and the in_library flag that marks a curated library entry.
// Entries are created from an approved answer ("Save to my answers",
// which promotes it without bumping its revision) or written directly
// in the library (citation-free, approved by the author at write
// time). Editing an entry creates a new revision; projects already
// using the old revision keep it, and the workspace shows that a
// newer revision exists.
//
// Inserting a library entry into a grant project adds it as a
// suggested evidence mapping through the existing linkEvidence core
// action, so it still goes through the accept/reject evidence review.
// Nothing is auto-inserted and nothing bypasses review. The insert
// commits as operation 'evidence.suggested', already allowlisted by
// pw_commit, so no pw_commit migration is needed for this feature.
//
// Included in all three Grant plans with no per-plan gating and no
// separate add-on. No allowance or quota change: library saves, edits
// and inserts are ordinary workspace saves, not AI-draft submissions.
const kb = require('./knowledge-base');

const ANSWER_CATEGORIES = ['Mission', 'Programs', 'Budget', 'Team', 'Outcomes', 'Compliance', 'Other'];
const LIBRARY_LIMIT = 200;
const MAX_LIBRARY_MATCHES = 10;
// Keyword derivation mirrors the prospecting assistant's (Feature 1):
// words of at least 3 letters, stopwords dropped, deduped, capped.
const STOPWORDS = new Set('a an and are as at be by can could do for from has have how in into is it its of on or our should the their they this to was we what when where which who will with would you your'.split(' '));
function deriveKeywords(text) {
 const words = String(text || '').toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || [];
 const seen = new Set(), out = [];
 for (const w of words) {
  if (w.length < 3 || STOPWORDS.has(w) || seen.has(w)) continue;
  seen.add(w); out.push(w);
  if (out.length >= 8) break;
 }
 return out;
}
function normalizeLibraryCategory(value) {
 if (value === undefined || value === null) return 'Other';
 if (!ANSWER_CATEGORIES.includes(value)) kb.fail(400, 'Choose a library category.');
 return value;
}
function normalizeReviewDate(value) {
 if (value === undefined || value === null || value === '') return null;
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) kb.fail(400, 'Review date must be a date like 2027-01-15, or empty to clear it.');
 const d = new Date(value + 'T00:00:00Z');
 if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) kb.fail(400, 'Review date must be a real calendar date, or empty to clear it.');
 return value;
}
function normalizeLibraryEntry(input) {
 if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Invalid library entry.');
 return {
  question: kb.text(input.question, 1000),
  answer: kb.text(input.answer, 12000),
  category: normalizeLibraryCategory(input.category),
  reviewAt: normalizeReviewDate(input.reviewAt),
 };
}
// Rank library entries against requirement text by keyword overlap
// with the question and the answer text. A question hit counts double:
// the question is the short prompt the writer matches against ("Describe
// your organization's mission"), while the answer is long prose where a
// shared word proves little. Only entries sharing at least one keyword
// are returned, best first; ties break on the most recent update, then
// question text, so the order is deterministic.
function matchLibraryAnswers(requirementText, entries, limit = MAX_LIBRARY_MATCHES) {
 const keywords = deriveKeywords(requirementText);
 if (!keywords.length || !Array.isArray(entries)) return [];
 const haystack = e => ({q: String(e.question || '').toLowerCase(), a: String(e.answer || '').toLowerCase()});
 const ranked = [];
 for (const e of entries) {
  if (!e || typeof e !== 'object') continue;
  const h = haystack(e);
  const matched = [], questionHits = [];
  for (const k of keywords) {
   const re = new RegExp('\\b' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
   if (re.test(h.q)) { matched.push(k); questionHits.push(k); }
   else if (re.test(h.a)) matched.push(k);
  }
  if (!matched.length) continue;
  ranked.push({...e, score: matched.length + questionHits.length, matchedKeywords: matched, questionHits});
 }
 ranked.sort((x, y) => y.score - x.score || y.questionHits.length - x.questionHits.length || String(y.updatedAt || '').localeCompare(String(x.updatedAt || '')) || String(x.question || '').localeCompare(String(y.question || '')));
 if (ranked.length) return ranked.slice(0, limit);
 // No keyword hit is a silent picker, not proof the library is empty:
 // fall back to the most recently updated entries, clearly marked with
 // no matched keywords, so the writer sees what exists instead of
 // nothing. Entries with no keywords in the requirement text still get
 // nothing here; the caller handles the empty library.
 const fallback = entries.filter(e => e && typeof e === 'object')
  .sort((x, y) => String(y.updatedAt || '').localeCompare(String(x.updatedAt || '')) || String(x.question || '').localeCompare(String(y.question || '')))
  .slice(0, limit);
 return fallback.map(e => ({...e, score: 0, matchedKeywords: [], questionHits: []}));
}
function toLibraryEntry(row) {
 if (!row || typeof row !== 'object') return row;
 return {
  id: row.id, question: row.question, answer: row.answer,
  revision: row.revision, approved: row.approved_revision === row.revision,
  approvedBy: row.approved_by || null, approvedAt: row.approved_at || null,
  category: ANSWER_CATEGORIES.includes(row.category) ? row.category : 'Other',
  reviewAt: row.review_at ? String(row.review_at).slice(0, 10) : null,
  inLibrary: row.in_library === true,
  sample: row.is_sample === true,
  updatedAt: row.updated_at || null,
 };
}
function libraryEntryApproved(row) {
 return !!row && row.approved_revision === row.revision;
}
module.exports = {ANSWER_CATEGORIES, LIBRARY_LIMIT, MAX_LIBRARY_MATCHES, normalizeLibraryCategory, normalizeReviewDate, normalizeLibraryEntry, matchLibraryAnswers, toLibraryEntry, libraryEntryApproved};
