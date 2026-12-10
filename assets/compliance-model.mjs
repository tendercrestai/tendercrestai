export const statuses = ["Compliant", "Partial", "Non-Compliant", "Needs Review"];
// A submission deadline is only usable when it parses as a real date.
// Server extraction takes the text after the first colon of a "Due date:"
// line, and on form-heavy documents that text is header noise, not a date.
// The compliance page uses this to hide an already-stored unusable deadline
// instead of showing form noise as a date; the server applies the same rule
// (netlify/functions/lib/compliance-ai.js) before storing new facts.
export function validDeadline(value) {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (!v || v.length > 120) return false;
  const hasDate = /\b\d{4}-\d{2}-\d{2}\b/.test(v)
    || /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/.test(v)
    || /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b/i.test(v)
    || /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\b/i.test(v)
    || /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{4}\b/i.test(v);
  return hasDate && Number.isFinite(Date.parse(v.replace(/\s+(?:UTC|GMT|Z|EST|EDT|CST|CDT|MST|MDT|PST|PDT|ET|CT|MT|PT)$/i, "")));
}
export const categories = ["Technical", "Legal", "Financial", "Administrative", "Eligibility", "Submission", "Attachment", "Evaluation", "Service Level", "Other"];
export function metrics(rows) {
  const covered = rows.filter(r => r.evidence.trim() && r.evidence_reference.trim()).length;
  return { total: rows.length, mandatory: rows.filter(r => r.mandatory === "Yes").length,
    review: rows.filter(r => r.status === "Needs Review").length,
    noncompliant: rows.filter(r => r.status === "Non-Compliant").length,
    evidence: rows.length ? Math.round(covered * 100 / rows.length) : 0 };
}
export function sourceLabel(s) {
  return s.document + " · " + (s.section || "Section unavailable") +
    " · " + (s.page === null ? "Page unavailable" : "PDF page " + s.page);
}
// Synchronous fallback hash for legacy rows without a server fingerprint.
// Canonical IDs come from the extraction fingerprint (sha256 of the normalized
// wording); see proposal-core stableRequirementId. Same wording, same ID.
function fallbackHash(text) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
export function stableRequirementId(r) {
  if (r.stableId) return r.stableId;
  const fp = r.fingerprint || (r.trace && r.trace.stableId);
  if (fp && /^[a-f0-9]{12,}$/i.test(fp)) return "REQ-" + fp.slice(0, 12).toUpperCase();
  return "REQ-" + fallbackHash((r.original_requirement || r.requirement || "").replace(/\s+/g, " ").trim().toLowerCase()).slice(0, 12).toUpperCase();
}
export function sourceReference(r) {
  return (r.sources || []).length ? r.sources.map(sourceLabel).join(" | ") : "Source unavailable";
}
// Trace columns for the compliance matrix export. Rows without a trace (legacy
// analyses, free-tool exports) degrade honestly: coverage is "Not assessed",
// never invented from the presence of evidence text.
// Evidence references list ACCEPTED evidence only (E2E follow-up Dec 10,
// 2026, item 12): unaccepted suggestions used to persist into the exported
// matrix, so an irrelevant KB passage the matcher had surfaced — a consent
// / OCR test-document excerpt — showed up under the cybersecurity
// requirement it had nothing to do with, labelled "null rev null
// (suggested)". A suggestion is not evidence until a person accepts it,
// so suggested and rejected mappings never reach the export. The label is
// built defensively too: a source passage has no answerId/revision, so
// the old `answerId + " rev " + revision` fallback printed "null rev
// null" for it; it now names the passage instead.
function evidenceReferenceLabel(e) {
  if (e.label) return e.label;
  if (e.answerId) return e.answerId + " rev " + e.revision;
  return "Source passage";
}
export function traceRow(r) {
  const t = r.trace || {};
  const accepted = (r.traceEvidence || []).filter(e => e.decision === "accepted");
  const evidenceRefs = accepted.length
    ? accepted.map(e => evidenceReferenceLabel(e) + " (" + e.decision + "): " + (e.excerpt || "")).join("\n")
    : (r.evidence_reference || "");
  return {
    stableId: stableRequirementId(r),
    sourceReference: sourceReference(r),
    evidenceReferences: evidenceRefs,
    coverage: t.coverage || "not-assessed",
    coverageSource: t.coverageSource === "human-confirmed" ? "Human-confirmed"
      : t.coverageSource === "ai-suggested" ? "AI-suggested" : "Unrecorded",
    reviewStatus: t.needsReconfirmation ? "Needs reconfirmation"
      : t.coverageSource ? "Reviewed" : "Not assessed",
    responseApproval: (t.responseApproval && t.responseApproval.status) || "not-approved"
  };
}
export function filterRows(rows, filters) {
  const q = (filters.search || "").toLowerCase();
  const selected = rows.filter(r => (!filters.status || r.status === filters.status) &&
    (!filters.category || r.category === filters.category) &&
    (!filters.mandatory || r.mandatory === filters.mandatory) &&
    [r.requirement,r.evidence,r.evidence_reference,r.response_owner,r.comments,...r.sources.map(sourceLabel)]
      .join(" ").toLowerCase().includes(q));
  return selected.sort((a,b) => filters.sort === "mandatory"
    ? ["Yes","Unclear","No"].indexOf(a.mandatory) - ["Yes","Unclear","No"].indexOf(b.mandatory) || a.id.localeCompare(b.id)
    : filters.sort === "status" ? statuses.indexOf(a.status) - statuses.indexOf(b.status) || a.id.localeCompare(b.id)
    : filters.sort === "requirement" ? a.requirement.localeCompare(b.requirement) || a.id.localeCompare(b.id)
    : a.id.localeCompare(b.id));
}
export function alerts(workspace) {
  const { analysis, requirements, similar_pairs = [] } = workspace;
  const result = [...analysis.warnings];
  if (analysis.status !== "Completed") result.push("Analysis is " + analysis.status + ". These results are incomplete; review the source documents.");
  if (!requirements.length && ["Completed","Partial"].includes(analysis.status)) result.push("No requirements were extracted. Verify the source manually before relying on this result.");
  const missing = requirements.filter(r => !r.evidence.trim() || !r.evidence_reference.trim()).length;
  if (missing) result.push(missing + " requirements have missing company evidence or evidence references.");
  const attachments = requirements.filter(r => r.category === "Attachment" && (!r.evidence.trim() || !r.evidence_reference.trim())).length;
  if (attachments) result.push(attachments + " required attachment rows are unverified. Confirm each document is present.");
  const uncertain = requirements.filter(r => r.uncertain || r.mandatory === "Unclear").length;
  if (uncertain) result.push(uncertain + " requirements have uncertain language or classification.");
  const duplicates = requirements.reduce((n,r) => n + r.duplicate_count, 0);
  if (duplicates) result.push(duplicates + " exact duplicates merged; every source reference is retained.");
  if (similar_pairs.length) result.push(similar_pairs.length + " possible duplicate/conflicting pairs retained for amendment review.");
  const factTypes = new Set(analysis.facts.map(f => f.type));
  for (const type of ["Submission Deadline","Deadline Timezone","Evaluation Criteria"]) {
    if (!factTypes.has(type)) result.push(type + " was not explicitly found. Request clarification if needed.");
  }
  return result;
}
