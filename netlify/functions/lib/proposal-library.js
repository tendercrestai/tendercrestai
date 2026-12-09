// Reusable content library (Proposal top 10, Feature 8, Dec 9, 2026).
//
// The library is built on the same pattern as the grant answers library
// (grant-answers.js, kb_answers with in_library): per-organisation
// entries, at most 200 per organisation (LIBRARY_LIMIT, matching the
// grant library cap), written directly in the library or saved from a
// draft, inserted into a draft from a picker. The tables differ because
// the content differs: a block is {sections: [{title, text}]} with an
// optional structured pricing payload, not a question/answer pair, so it
// lives in its own table (public.proposal_content_blocks) rather than
// reusing kb_answers.
//
// Inserting a block adds its sections as new draft sections through the
// existing evidence review (see the insertContentBlock core action): the
// sections start unverified with no claims, and a reviewer must still
// accept them. Nothing is auto-inserted and nothing bypasses review.
// A block that carries a pricing payload applies it through the same
// normalizePricing validation the pricing save uses; totals are still
// computed server-side on every read, never stored.
//
// Matching mirrors the grant library's keyword ranking
// (grant-answers.matchLibraryAnswers): words of at least 3 letters,
// stopwords dropped, a name hit counts double, only entries sharing at
// least one keyword are ranked; with no hit the most recently updated
// entries are returned so the picker shows what exists instead of
// nothing.
const kb = require('./knowledge-base');

const BLOCK_TYPES = ['pricing-table', 'signature-block', 'multi-column', 'product-table', 'full-width-image', 'standard-section'];
const BLOCK_TYPE_LABELS = {'pricing-table': 'Pricing table', 'signature-block': 'Signature block', 'multi-column': 'Multi-column layout', 'product-table': 'Product table', 'full-width-image': 'Full-width image', 'standard-section': 'Standard section'};
const LIBRARY_LIMIT = 200;
const MAX_BLOCK_MATCHES = 10;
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
function normalizeBlockType(value) {
  if (!BLOCK_TYPES.includes(value)) kb.fail(400, 'Choose a block type: pricing table, signature block, multi-column layout, product table, full-width image or standard section.');
  return value;
}
function normalizeBlockContent(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Invalid block content.');
  const sections = input.sections;
  if (!Array.isArray(sections) || sections.length > 50) kb.fail(400, 'A block needs at most 50 sections.');
  const clean = sections.map(section => {
    if (!section || typeof section !== 'object' || Array.isArray(section)) kb.fail(400, 'Each block section needs a title and text.');
    return {title: kb.text(section.title, 200), text: kb.text(section.text, 60000, true)};
  });
  let pricing = null;
  if (input.pricing !== undefined && input.pricing !== null) {
    pricing = require('./proposal-core').normalizePricing(input.pricing);
  }
  if (!clean.length && !pricing) kb.fail(400, 'A block needs at least one section or a pricing table.');
  return {sections: clean, ...(pricing ? {pricing} : {})};
}
function normalizeBlock(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Invalid library block.');
  return {name: kb.text(input.name, 200), type: normalizeBlockType(input.type), content: normalizeBlockContent(input.content)};
}
function blockText(block) {
  const content = block && block.content && typeof block.content === 'object' ? block.content : {};
  return [...(content.sections || []).map(s => (s.title || '') + ' ' + (s.text || ''))].join('\n');
}
function matchBlocks(query, entries, limit = MAX_BLOCK_MATCHES) {
  const keywords = deriveKeywords(query);
  if (!Array.isArray(entries)) return [];
  if (!keywords.length) {
    return [...entries].sort((x, y) => String(y.updatedAt || '').localeCompare(String(x.updatedAt || '')) || String(x.name || '').localeCompare(String(y.name || ''))).slice(0, limit)
      .map(e => ({...e, score: 0, matchedKeywords: []}));
  }
  const ranked = [];
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    const name = String(e.name || '').toLowerCase(), text = blockText(e).toLowerCase();
    const matched = [], nameHits = [];
    for (const k of keywords) {
      const re = new RegExp('\\b' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      if (re.test(name)) { matched.push(k); nameHits.push(k); }
      else if (re.test(text)) matched.push(k);
    }
    if (!matched.length) continue;
    ranked.push({...e, score: matched.length + nameHits.length, matchedKeywords: matched, nameHits});
  }
  ranked.sort((x, y) => y.score - x.score || y.nameHits.length - x.nameHits.length || String(y.updatedAt || '').localeCompare(String(x.updatedAt || '')) || String(x.name || '').localeCompare(String(y.name || '')));
  if (ranked.length) return ranked.slice(0, limit);
  return [...entries].sort((x, y) => String(y.updatedAt || '').localeCompare(String(x.updatedAt || '')) || String(x.name || '').localeCompare(String(y.name || ''))).slice(0, limit)
    .map(e => ({...e, score: 0, matchedKeywords: []}));
}
function toBlock(row) {
  if (!row || typeof row !== 'object') return row;
  let content = {sections: []};
  try { content = normalizeBlockContent(row.content || {}); } catch { content = {sections: []}; }
  return {id: row.id, orgId: row.org_id, name: row.name, type: row.type, typeLabel: BLOCK_TYPE_LABELS[row.type] || row.type, content, createdAt: row.created_at || null, updatedAt: row.updated_at || null};
}
module.exports = {BLOCK_TYPES, BLOCK_TYPE_LABELS, LIBRARY_LIMIT, MAX_BLOCK_MATCHES, normalizeBlockType, normalizeBlockContent, normalizeBlock, matchBlocks, toBlock, blockText};
