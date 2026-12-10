// Sample proposal (UX first slice, change 6, Dec 9, 2026): a first run
// must not be an empty dashboard. The sample is the fictional IT
// services scenario already used by demo.html / samples.html (Fictional
// Harbor Borough buying a managed service desk from Fictional Cedar
// Support), with two sample requirements, drafted sections, and one
// honest gap (the ISO 27001 certificate is not supplied, so that
// section carries a [NEEDS INPUT] marker instead of invented text).
// Nothing here is a real solicitation, company, or certificate. The
// project title carries "(sample)" and state.sample is true so the UI
// can label it; deleting it is a normal project delete. No model call,
// no AI allowance, no email.
const C = require('./proposal-core');
const { randomUUID } = require('node:crypto');

const SAMPLE_TITLE = 'Sample proposal — Managed service desk (sample)';
const SAMPLE_COMPANY = 'Fictional Cedar Support';

function sampleRequirement(text, category, section, quote) {
  const r = {
    id: randomUUID(), text, mandatory: 'Yes', category, evaluationWeight: null,
    sources: [{ document_id: null, document: 'Sample RFP (fictional)', segment_id: null, page: null, section, quote }],
    status: 'Needs Review', reviewReason: '', support: 'needs review',
    trace: C.defaultTrace(), authorId: null, reviewerId: null, dueAt: null,
  };
  r.stableId = C.stableRequirementId(r);
  return r;
}

function sampleSection(title, requirementIds, text) {
  return { id: randomUUID(), title, requirementIds, text, revision: 0, status: 'draft', claims: [], unverified: true };
}

function sampleProjectState() {
  const s = C.initial(SAMPLE_TITLE, SAMPLE_COMPANY);
  s.sample = true;
  const sla = sampleRequirement(
    'The supplier shall acknowledge priority-one incidents within 30 minutes.',
    'Technical', 'Sample RFP §2.1', 'Priority-one incidents are acknowledged within 30 minutes.');
  const iso = sampleRequirement(
    'The supplier must hold a current ISO 27001 certificate.',
    'Eligibility', 'Sample RFP §3.2', '[NEEDS INPUT: current certificate and scope]');
  s.requirements = [sla, iso];
  s.sections = [
    sampleSection('Cover letter', [], 'Fictional Harbor Borough — thank you for inviting Fictional Cedar Support to propose a managed service desk. This is a fictional sample proposal: it shows what a finished draft looks like, and nothing in it is a real commitment.'),
    sampleSection('Executive summary', [sla.id, iso.id], 'Fictional Cedar Support will run a triaged service desk for Fictional Harbor Borough: priority-one incidents acknowledged within 30 minutes, a staged transition with weekly service reporting, and a monthly review against the agreed service levels.'),
    sampleSection('Proposed solution', [sla.id], 'Provide a triaged service desk, staged transition and weekly service reporting. Confirm the baseline, transition in stages, validate incident handling, then review monthly metrics.'),
    sampleSection('Relevant experience', [iso.id], 'The fictional team completed a staged onboarding with weekly service reporting. [NEEDS INPUT: current ISO 27001 certificate and scope]'),
    sampleSection('Pricing', [], '[NEEDS INPUT: build the pricing table from the draft, or replace this section with the structured pricing table.]'),
    sampleSection('Terms and conditions', [], '[NEEDS INPUT: state validity, assumptions, and payment terms.]'),
  ];
  return s;
}

module.exports = { sampleProjectState, SAMPLE_TITLE, SAMPLE_COMPANY };
