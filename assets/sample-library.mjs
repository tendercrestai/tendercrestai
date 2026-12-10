// Sample library, client mirror (seed-the-library, Slice 3, Dec 10, 2026).
// Display-only: the server (netlify/functions/lib/sample-library.js and
// proposal-core.js) is the source of truth for what counts as sample and
// for every submission block. This module only labels sample content in
// the workspace UI and shows the same blocker list the server enforces.
// Keep the two sampleBlockers implementations in sync: an accepted sample
// mapping, or a section stamped sampleDerived at acceptDraft time.
export const SAMPLE_BADGE = 'Sample';
export const SAMPLE_NOTE = 'SAMPLE - fictional demo data. It can be drafted but never submitted as a real proposal.';
export function isSampleMapping(e) {
  return !!e && e.sample === true;
}
export function sampleBlockers(state) {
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
export function sampleBlockerMessage(state) {
  const blockers = sampleBlockers(state);
  if (!blockers.length) return null;
  const names = blockers.slice(0, 5).map((b) => b.label).filter(Boolean);
  return 'This proposal contains SAMPLE (fictional demo) content that cannot be submitted as a real proposal: ' +
    names.join('; ') + (blockers.length > 5 ? '; and ' + (blockers.length - 5) + ' more' : '') +
    '. Remove the sample library from the Knowledge Base, or reject the sample evidence and regenerate the affected sections from real company evidence.';
}
