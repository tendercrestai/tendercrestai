// Sample library (seed-the-library, Slice 3, Dec 10, 2026): a curated
// fictional evidence set a trial user can load in one click and draft
// end-to-end with, before uploading anything real.
//
// The company, people, places, contracts, rates and certificates below
// are invented for demonstration. Nothing here is a real company, a real
// contract, or a real certificate. Every document title and every sample
// answer contains "SAMPLE", and every body carries a "[SAMPLE - fictional
// demo data]" banner line, so sample content is recognizable even outside
// the app (for example pasted into an emailed-draft qualifications field,
// which submit-proposal.js refuses on the same marker).
//
// APPROVAL BYPASS, DOCUMENTED: sample answers are created APPROVED by
// kb_sample_load (see the migration). That is the only approval bypass in
// the product, and only for this fictional demo data: the answers cite
// real (sample) source chunks, the approval is recorded by the loader,
// and the is_sample flag travels with the answer, its citations, every
// evidence mapping built from it, and every section drafted from it.
// Sample content can draft; it can never be submitted (see
// sampleBlockers, enforced at sign-off, final export, the send wizard
// and emailed-draft submission).
const SAMPLE_COMPANY = 'Fictional Aldergrove Advisory';
const SAMPLE_MARKER = '[SAMPLE - fictional demo data]';
const SAMPLE_DISCLAIMER = 'All facts in this document are fictional and for demonstration only. Do not submit them as a real proposal.';

const SAMPLE_DOCUMENTS = [
  {
    kind: 'capability',
    fileName: 'SAMPLE - Capability Statement (Fictional Aldergrove Advisory).txt',
    title: 'SAMPLE - Capability Statement',
    body: [
      SAMPLE_MARKER + ' Capability statement for Fictional Aldergrove Advisory. ' + SAMPLE_DISCLAIMER,
      'Fictional Aldergrove Advisory is a fictional 24-person consulting firm based in the fictional town of Aldergrove. Founded in 2019 (fictional), it provides managed service desks, cloud migration support, and IT service management for fictional local-government and nonprofit clients.',
      'Services (fictional): a triaged service desk with 30-minute acknowledgement of priority-one incidents; staged cloud migration with weekly reporting; and service-level reviews every month. The firm reports (fictionally) 98 percent customer satisfaction across its fictional engagements.',
      'The firm is fictional. Its address, staff count, founding year, services and satisfaction figure are invented for this demo and must not be presented as a real company capability statement.',
    ].join('\n\n'),
  },
  {
    kind: 'past-performance',
    fileName: 'SAMPLE - Past Performance (Fictional Aldergrove Advisory).txt',
    title: 'SAMPLE - Past Performance',
    body: [
      SAMPLE_MARKER + ' Past performance for Fictional Aldergrove Advisory. ' + SAMPLE_DISCLAIMER,
      'Fictional Harbor Borough managed service desk transition, 2023 (fictional contract, $412,000 fictional value): Fictional Aldergrove Advisory ran a triaged service desk for the fictional borough, acknowledging priority-one incidents within 30 minutes and reporting service levels weekly. The fictional borough renewed the fictional contract for a second year.',
      'Fictional Millbrook County records digitization, 2024 (fictional contract, $268,000 fictional value): the fictional firm digitized 41,000 fictional county records in eleven weeks with weekly progress reporting and a fictional 99.1 percent accuracy check.',
      'Both engagements above are fictional. No real client, contract value, date or outcome is stated here.',
    ].join('\n\n'),
  },
  {
    kind: 'team-bios',
    fileName: 'SAMPLE - Team Bios (Fictional Aldergrove Advisory).txt',
    title: 'SAMPLE - Team Bios',
    body: [
      SAMPLE_MARKER + ' Team biographies for Fictional Aldergrove Advisory. ' + SAMPLE_DISCLAIMER,
      'Jordan Ellis (fictional) is delivery lead, with a fictional 12 years running service desks for fictional local-government clients. Jordan (fictional) led the fictional Harbor Borough transition and owns service-level reporting.',
      'Casey Morgan (fictional) is service desk manager, with a fictional 9 years in triaged support and a fictional ITIL 4 Managing Professional certificate. Casey (fictional) runs the fictional weekly service review.',
      'Robin Okafor (fictional) is cloud engineer, with a fictional 7 years migrating fictional workloads and a fictional AWS Solutions Architect Associate certificate. Robin (fictional) owns migration staging and validation.',
      'All three people are fictional. None of them works for a real company and none of the credentials above is real.',
    ].join('\n\n'),
  },
  {
    kind: 'rate-card',
    fileName: 'SAMPLE - Rate Card (Fictional Aldergrove Advisory).txt',
    title: 'SAMPLE - Rate Card',
    body: [
      SAMPLE_MARKER + ' Rate card for Fictional Aldergrove Advisory. ' + SAMPLE_DISCLAIMER,
      'Standard fictional hourly rates, valid through December 31, 2027 (fictional): Delivery Lead $185 per hour; Service Desk Manager $145 per hour; Cloud Engineer $165 per hour; Analyst $95 per hour.',
      'Fictional rates are billed monthly in arrears against the fictional service-level report. Travel inside the fictional Aldergrove area is included; travel outside it is billed at the fictional cost of $0.62 per mile.',
      'Every rate above is fictional. Do not quote these rates to a real buyer.',
    ].join('\n\n'),
  },
  {
    kind: 'compliance',
    fileName: 'SAMPLE - Compliance and Certifications (Fictional Aldergrove Advisory).txt',
    title: 'SAMPLE - Compliance and Certifications',
    body: [
      SAMPLE_MARKER + ' Compliance and certifications for Fictional Aldergrove Advisory. ' + SAMPLE_DISCLAIMER,
      'Fictional Aldergrove Advisory holds a fictional ISO 27001 certificate, number FIC-27001-0001 (fictional, for demo only), covering its fictional service desk and cloud migration work, valid through June 30, 2027 (fictional).',
      'The fictional firm also holds a fictional SOC 2 Type II report covering January to December 2025 (fictional) and fictional cyber insurance of $2,000,000 per occurrence (fictional policy number FIC-CYB-7781).',
      'Every certificate, report and policy above is fictional. Do not present any of them as a real compliance claim.',
    ].join('\n\n'),
  },
];

const SAMPLE_ANSWERS = [
  {
    documentKind: 'capability',
    category: 'Programs',
    question: 'SAMPLE - What services does Fictional Aldergrove Advisory provide?',
    answer: SAMPLE_MARKER + ' Fictional Aldergrove Advisory (fictional) provides a managed service desk with 30-minute acknowledgement of priority-one incidents, staged cloud migration support with weekly reporting, and monthly service-level reviews. It is a fictional 24-person firm founded in 2019 (fictional).',
    chunkOrdinals: [0],
  },
  {
    documentKind: 'past-performance',
    category: 'Outcomes',
    question: 'SAMPLE - Describe a past performance example from Fictional Aldergrove Advisory.',
    answer: SAMPLE_MARKER + ' In 2023 (fictional), Fictional Aldergrove Advisory ran a managed service desk transition for Fictional Harbor Borough (fictional contract, $412,000 fictional value), acknowledging priority-one incidents within 30 minutes with weekly service-level reporting. The fictional borough renewed for a second year.',
    chunkOrdinals: [0],
  },
  {
    documentKind: 'team-bios',
    category: 'Team',
    question: 'SAMPLE - Who leads service delivery at Fictional Aldergrove Advisory?',
    answer: SAMPLE_MARKER + ' Jordan Ellis (fictional) is delivery lead at Fictional Aldergrove Advisory, with a fictional 12 years running service desks. Casey Morgan (fictional) is service desk manager and Robin Okafor (fictional) is cloud engineer.',
    chunkOrdinals: [0],
  },
  {
    documentKind: 'rate-card',
    category: 'Budget',
    question: 'SAMPLE - What are Fictional Aldergrove Advisory\'s standard rates?',
    answer: SAMPLE_MARKER + ' Fictional Aldergrove Advisory\'s fictional standard hourly rates, valid through December 31, 2027 (fictional): Delivery Lead $185, Service Desk Manager $145, Cloud Engineer $165, Analyst $95 per hour.',
    chunkOrdinals: [0],
  },
  {
    documentKind: 'compliance',
    category: 'Compliance',
    question: 'SAMPLE - What compliance certifications does Fictional Aldergrove Advisory hold?',
    answer: SAMPLE_MARKER + ' Fictional Aldergrove Advisory holds a fictional ISO 27001 certificate (number FIC-27001-0001, fictional, for demo only) valid through June 30, 2027 (fictional), a fictional SOC 2 Type II report, and fictional cyber insurance of $2,000,000 per occurrence.',
    chunkOrdinals: [0],
  },
];

// The five evidence-pack kinds the guided checklist names. A sample
// library is complete only when every kind is present.
const SAMPLE_KINDS = ['capability', 'past-performance', 'team-bios', 'rate-card', 'compliance'];

function sampleDocuments() {
  return structuredClone(SAMPLE_DOCUMENTS);
}
function sampleAnswers() {
  return structuredClone(SAMPLE_ANSWERS);
}

// Pack a sample document body into citation segments of at most 1400
// characters, joining short paragraphs and splitting only an over-long
// paragraph at sentence boundaries. The knowledge worker's citation
// chunker then turns segments into <=1500-char chunks; five documents
// of this size yield about five chunks, inside one 16-input embedding
// batch.
function segmentsFor(body, fileName) {
  if (typeof body !== 'string' || !body.trim()) return [];
  const segments = [];
  const push = (text) => {
    const t = String(text || '').trim();
    if (t) segments.push({ id: 'sample:' + segments.length, text: t, page: null, section: fileName });
  };
  let current = '';
  const flush = () => { if (current.trim()) push(current); current = ''; };
  for (const paragraph of body.split(/\n\n+/)) {
    const p = paragraph.trim();
    if (!p) continue;
    if (p.length > 1400) {
      flush();
      let rest = p;
      while (rest.length > 1400) {
        const window = rest.slice(0, 1400);
        const cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('; '), window.lastIndexOf(', '));
        const at = cut > 200 ? cut + 1 : 1400;
        push(rest.slice(0, at));
        rest = rest.slice(at).trim();
      }
      push(rest);
      continue;
    }
    if (current && (current.length + 2 + p.length) > 1400) flush();
    current = current ? current + '\n\n' + p : p;
  }
  flush();
  return segments;
}

// --- Submission safety ---------------------------------------------------
// A mapping is sample-derived when it was built from sample content.
// The flag is stamped on the mapping at link/match time (proposal-core
// linkEvidence, sourceEvidence) from the source answer/document
// is_sample value, so it survives even if the KB row is later removed:
// removal rejects the mapping but the section it drafted stays flagged.
function isSampleMapping(e) {
  return !!e && e.sample === true;
}

// The hard submission block, shared by every gate. A project is blocked
// when any ACCEPTED sample mapping exists (suggested or rejected mappings
// cannot draft, so they do not block) or when any section was drafted
// from sample evidence (sampleDerived is stamped at acceptDraft time and
// survives mapping removal, so an in-flight draft can never go silent
// and look real). The server (proposal-core) is the source of truth;
// assets/sample-library.mjs mirrors this for UI display only.
function sampleBlockers(state) {
  const s = state && typeof state === 'object' ? state : {};
  const out = [];
  for (const e of Array.isArray(s.evidence) ? s.evidence : []) {
    if (e && e.decision === 'accepted' && e.sample === true) {
      out.push({
        type: 'evidence',
        requirementId: e.requirementId || null,
        answerId: e.answerId || null,
        label: (e.kind === 'source' ? 'Sample source passage' : 'Sample answer') +
          (e.question ? ' - ' + String(e.question).slice(0, 200) : ''),
      });
    }
  }
  for (const section of Array.isArray(s.sections) ? s.sections : []) {
    if (section && section.sampleDerived === true) {
      out.push({ type: 'section', sectionId: section.id || null, label: 'Sample-drafted section - ' + String(section.title || '').slice(0, 200) });
    }
  }
  return out;
}
function sampleBlockerMessage(state) {
  const blockers = sampleBlockers(state);
  if (!blockers.length) return null;
  const names = blockers.slice(0, 5).map((b) => b.label).filter(Boolean);
  return 'This proposal contains SAMPLE (fictional demo) content that cannot be submitted as a real proposal: ' +
    names.join('; ') + (blockers.length > 5 ? '; and ' + (blockers.length - 5) + ' more' : '') +
    '. Remove the sample library from the Knowledge Base, or reject the sample evidence and regenerate the affected sections from real company evidence.';
}

// Free-text guard for the emailed-draft submission (submit-proposal.js):
// sample content always carries the fictional company name and the
// [SAMPLE - ...] banner, so either marker in pasted qualifications means
// the submission would email fictional facts as if they were the
// submitter's. This is defense in depth only - free text can be
// reworded, and the workspace gates above are authoritative.
function containsSampleContent(text) {
  if (typeof text !== 'string' || !text) return false;
  return text.includes(SAMPLE_COMPANY) || /\[SAMPLE[^\]]*\]/i.test(text);
}

module.exports = {
  SAMPLE_COMPANY,
  SAMPLE_MARKER,
  SAMPLE_DISCLAIMER,
  SAMPLE_KINDS,
  SAMPLE_DOCUMENTS,
  SAMPLE_ANSWERS,
  sampleDocuments,
  sampleAnswers,
  segmentsFor,
  isSampleMapping,
  sampleBlockers,
  sampleBlockerMessage,
  containsSampleContent,
};
