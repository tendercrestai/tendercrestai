// Template gallery (Proposal top 10, Feature 8, Dec 9, 2026).
//
// A template is a starting draft: an ordered list of sections with
// starter text. Choosing one creates a new draft project pre-filled with
// that structure; nothing is sent until the user edits and sends it.
// Built-in templates live in public.proposal_templates with org_id null
// (seeded by the migration); an organization can also save one of its
// own projects as a template (org_id set). Templates carry no pricing
// totals, no evidence and no approval state — a new project starts
// clean, with every section unverified.
const {randomUUID} = require('node:crypto');
const kb = require('./knowledge-base');

const TEMPLATE_TYPES = ['rfp-response', 'cover', 'executive-summary', 'pricing', 'terms'];
const TEMPLATE_TYPE_LABELS = {'rfp-response': 'RFP response', cover: 'Cover', 'executive-summary': 'Executive summary', pricing: 'Pricing', terms: 'Terms'};
const TEMPLATE_MAX_SECTIONS = 50;
function normalizeTemplateType(value) {
  if (!TEMPLATE_TYPES.includes(value)) kb.fail(400, 'Choose a template type: RFP response, cover, executive summary, pricing or terms.');
  return value;
}
function normalizeTemplateSections(value) {
  if (!Array.isArray(value) || !value.length || value.length > TEMPLATE_MAX_SECTIONS) kb.fail(400, 'A template needs 1 to 50 sections.');
  return value.map(section => {
    if (!section || typeof section !== 'object' || Array.isArray(section)) kb.fail(400, 'Each template section needs a title and text.');
    return {title: kb.text(section.title, 200), text: kb.text(section.text, 60000, true)};
  });
}
function normalizeTemplate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Invalid template.');
  return {name: kb.text(input.name, 200), type: normalizeTemplateType(input.type), sections: normalizeTemplateSections(input.sections)};
}
function structureFromTemplate(row) {
  const structure = row && row.structure && typeof row.structure === 'object' && !Array.isArray(row.structure) ? row.structure : {};
  return normalizeTemplateSections(structure.sections || []);
}
function sectionsFromTemplate(sections, user) {
  return sections.map(section => ({
    id: randomUUID(), title: section.title, text: section.text, requirementIds: [],
    revision: 0, status: 'draft', claims: [], unverified: true,
    editedBy: user || null, reviewReason: 'Started from a template; needs evidence verification.',
  }));
}
function structureFromSections(sections) {
  return {sections: (Array.isArray(sections) ? sections : []).map(s => ({title: String(s.title || '').slice(0, 200), text: String(s.text || '').slice(0, 60000)}))};
}
function toTemplate(row) {
  if (!row || typeof row !== 'object') return row;
  let sections = [];
  try { sections = structureFromTemplate(row); } catch { sections = []; }
  return {id: row.id, orgId: row.org_id || null, name: row.name, type: row.type, typeLabel: TEMPLATE_TYPE_LABELS[row.type] || row.type, sections, createdAt: row.created_at || null};
}
module.exports = {TEMPLATE_TYPES, TEMPLATE_TYPE_LABELS, TEMPLATE_MAX_SECTIONS, normalizeTemplateType, normalizeTemplateSections, normalizeTemplate, structureFromTemplate, sectionsFromTemplate, structureFromSections, toTemplate};
