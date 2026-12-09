// Approval as a workflow step (Proposal top 10, Feature 9, Dec 9, 2026).
//
// Approval is a status and a record, NOT a lock. "Submit for approval"
// creates one row per chosen approver (individual approvers only: no
// approval groups exist in the product); each approver decides
// independently with Approve / Request changes (with a comment).
// Requested changes return the project to "Draft" with the comment
// attached. The author can still edit while in review, and an edit
// after submission marks a pending approval "Outdated — edited after
// submission" until re-submitted (the commit hook in proposal-service.js
// marks pending rows outdated when the saved revision passes
// submitted_revision). Approved projects show "Approved by [name] on
// [date]" on the draft view and in the tracking hub.
//
// Which existing review surfaces this touches and which it leaves
// alone:
// - TOUCHES: the draft view (Overview approval card), the Tracking tab
//   (approval line in the hub), the dashboard (approval inbox), and the
//   proposals function (submit/decide/inbox actions plus the
//   outdated-on-edit hook in S.commit).
// - LEAVES ALONE: the Reviews tab team-review flow (reviewSection /
//   reviewEvidence / reviewRequirement, section-level pw_approvals),
//   finalApprove / finalApproval (the separate final sign-off that
//   gates non-draft export), and the consultant workspace. A workflow
//   approval never approves a section, never sets finalApproval, and
//   never changes a readiness blocker.
const kb = require('./knowledge-base');

const APPROVAL_STATUSES = ['pending', 'approved', 'changes-requested', 'outdated'];
const APPROVAL_MAX_APPROVERS = 10;
// The latest submission is the group of rows sharing the highest
// submitted_revision. Older submissions stay readable as history; only
// the latest group decides the project-level status.
function latestSubmission(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return [];
  const latest = Math.max(...list.map(r => Number.isSafeInteger(r.submitted_revision) ? r.submitted_revision : -1));
  return list.filter(r => r.submitted_revision === latest);
}
// Project-level status from the latest submission's rows:
// any pending -> In review; any changes-requested -> Draft (changes
// requested); any outdated (and none pending or changes-requested) ->
// Outdated; all approved -> Approved. Statuses: 'none' | 'in-review' |
// 'approved' | 'changes-requested' | 'outdated'.
function approvalSummary(rows, labelOf) {
  const label = typeof labelOf === 'function' ? labelOf : (id => id);
  const latest = latestSubmission(rows);
  const approvers = latest.map(r => ({
    id: r.id, approverId: r.approver_id, approverLabel: label(r.approver_id),
    status: r.status, note: r.note || '', comment: r.comment || '',
    submittedAt: r.created_at || null, decidedAt: r.decided_at || null,
  }));
  if (!latest.length) return {status: 'none', approvers: [], approvedBy: [], requestedChanges: null, submittedAt: null, submittedBy: null};
  const submittedAt = latest[0].created_at || null;
  const submittedBy = latest[0].submitted_by || null;
  const approvedBy = approvers.filter(a => a.status === 'approved').map(a => ({label: a.approverLabel, at: a.decidedAt}));
  const requested = approvers.find(a => a.status === 'changes-requested');
  let status;
  if (approvers.some(a => a.status === 'pending')) status = 'in-review';
  else if (requested) status = 'changes-requested';
  else if (approvers.some(a => a.status === 'outdated')) status = 'outdated';
  else status = 'approved';
  return {
    status, approvers, approvedBy,
    requestedChanges: requested ? {label: requested.approverLabel, comment: requested.comment, at: requested.decidedAt} : null,
    submittedAt, submittedBy: submittedBy ? label(submittedBy) : null,
  };
}
function normalizeApprovalSubmit(input, members) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Invalid approval submission.');
  const ids = input.approverIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > APPROVAL_MAX_APPROVERS) kb.fail(400, 'Choose 1 to 10 approvers.');
  const seen = new Set();
  for (const approverId of ids) {
    if (typeof approverId !== 'string' || !/^[0-9a-f-]{36}$/i.test(approverId)) kb.fail(400, 'Choose approvers from the project team.');
    if (seen.has(approverId.toLowerCase())) kb.fail(400, 'Choose each approver once.');
    seen.add(approverId.toLowerCase());
    // Approvers are picked from the organisation's team as visible on
    // the project: current project members with a manager or reviewer
    // role. A viewer cannot approve, and a non-member cannot be picked.
    const member = (members || []).find(m => m.user_id === approverId);
    if (!member || !['manager', 'reviewer'].includes(member.role)) kb.fail(400, 'Choose approvers from the project team.');
  }
  const note = input.note === undefined || input.note === null || input.note === '' ? '' : kb.text(input.note, 2000, true);
  return {approverIds: [...ids], note};
}
function normalizeApprovalDecision(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) kb.fail(400, 'Invalid approval decision.');
  if (!['approved', 'changes-requested'].includes(input.decision)) kb.fail(400, 'Approve or request changes.');
  // Requested changes return the project to Draft with the comment
  // attached, so a comment is required; an approval may carry one.
  const comment = input.comment === undefined || input.comment === null || input.comment === '' ? '' : kb.text(input.comment, 3000, true);
  if (input.decision === 'changes-requested' && !comment) kb.fail(400, 'Add a comment when requesting changes.');
  return {decision: input.decision, comment};
}
function toApproval(row, labelOf) {
  if (!row || typeof row !== 'object') return row;
  const label = typeof labelOf === 'function' ? labelOf : (id => id);
  return {
    id: row.id, projectId: row.project_id, orgId: row.org_id,
    approverId: row.approver_id, approverLabel: label(row.approver_id),
    submittedBy: row.submitted_by, submittedByLabel: label(row.submitted_by),
    note: row.note || '', status: row.status, comment: row.comment || '',
    submittedRevision: row.submitted_revision,
    createdAt: row.created_at || null, decidedAt: row.decided_at || null, updatedAt: row.updated_at || null,
  };
}
module.exports = {APPROVAL_STATUSES, APPROVAL_MAX_APPROVERS, latestSubmission, approvalSummary, normalizeApprovalSubmit, normalizeApprovalDecision, toApproval};
