// Pure UI helpers for the Nov 18, 2026 end-to-end sweep fixes.
// No DOM access here: browser modules import these, and node tests cover
// them directly. Every helper is deliberately small so a UI fix can be
// regression-tested without a browser.

// --- Action queue (sweep finding #3) -------------------------------------
// Long async actions used to drop a second click with "Please wait —
// finishing the last action…" and no other feedback. The queue runs one
// action at a time, keeps only the latest queued action, and shows a
// delayed "Working…" message when the action has not reported progress
// on its own. `isBusy`/`setBusy` are callbacks so pages that also set the
// same flag elsewhere (for example the workspace autosave) share one
// source of truth instead of a second flag that can disagree with it.
export function createActionQueue({isBusy, setBusy, notify, readMessage, delayMs = 800}) {
  let pending = null, timer = null, running = false, showedWorking = false;
  function drain() {
    if (isBusy() || !pending) return;
    const next = pending; pending = null;
    void run(next);
  }
  async function run(fn) {
    if (isBusy()) { pending = fn; return; }
    running = true;
    setBusy(true);
    const startText = readMessage ? readMessage() : null;
    if (timer) clearTimeout(timer);
    showedWorking = false;
    timer = setTimeout(() => {
      if (isBusy() && (!readMessage || readMessage() === startText)) { showedWorking = true; notify("Working…"); }
    }, delayMs);
    try { await fn(); }
    finally {
      clearTimeout(timer);
      running = false;
      setBusy(false);
      // A "Working…" banner that is never cleared leaves the last action
      // looking stuck and covers content. Restore the message that was
      // showing before the slow action, but only when nothing else has
      // reported progress since (an action that set its own message keeps
      // it, and a queued action's own message is not clobbered).
      if (showedWorking && readMessage && readMessage() === "Working…") notify(startText ?? "");
      showedWorking = false;
      drain();
    }
  }
  // Callers that hold the same busy flag outside the queue (the workspace
  // autosave) drain through here instead of clearing the flag themselves
  // while a queued action is running.
  return {run, drain, isRunning: () => running};
}

// --- Display truncation (sweep finding #6) -------------------------------
export function truncate(text, max) {
  const value = String(text ?? "");
  return value.length > max ? value.slice(0, max) + "…" : value;
}
// Word-boundary truncation: never cut a word in half, so agency names and
// titles end on a whole word. Falls back to a hard cut for one long word.
export function truncateWord(text, max) {
  const value = String(text ?? "");
  if (value.length <= max) return value;
  const cut = value.lastIndexOf(" ", max);
  if (cut <= 0) return value.slice(0, max) + "…";
  return value.slice(0, cut) + "…";
}
// SAM.gov agency paths are dot-joined ALL-CAPS hierarchies
// ("DEPT OF DEFENSE.DEPT OF THE ARMY..."). Show the most specific segment
// (the last one) in readable title case.
const SMALL_WORDS = new Set(["of", "the", "and", "for", "to", "in", "on", "at", "by"]);
export function formatAgencyName(value) {
  const raw = String(value || "").split(".").map((s) => s.trim()).filter(Boolean).pop() || "";
  // A segment with no letters or digits ("_", "--") is a placeholder in
  // the source record, not a name; fall back instead of showing it.
  if (!/[A-Za-z0-9]/.test(raw)) return "Agency not supplied";
  const words = raw.toLowerCase().split(/\s+/).map((w, i) =>
    (i > 0 && SMALL_WORDS.has(w)) ? w : w.charAt(0).toUpperCase() + w.slice(1));
  return truncateWord(words.join(" "), 120);
}
// Opportunities feed count line: say how many are on this page, how many
// exist in total, and the page size. The old "8 of 200 open opportunities"
// wording was read as "8 open opportunities exist" when the handler had
// filtered the 25-record page down to 8, so the total is now labelled as
// the matching-notice total, not the page count. Mobile audit Dec 9,
// 2026, public #9 (MINOR): the old "24 open opportunities on this page
// · page 1 (25 per page)" read as a contradiction (24 items on a
// 25-per-page page 1), so the count now leads with the page number:
// "Page 1: 24 open opportunities (25 per page)" states plainly that
// this page holds 24 of a 25-per-page feed.
export function opportunityCountLine(shown, total, page, pageSize = 25) {
  const totalText = Number.isSafeInteger(total) ? " · " + total.toLocaleString("en-US") + " matching notices in total" : "";
  return "Page " + (page + 1) + ": " + shown + " open opportunities" + totalText + " (" + pageSize + " per page)";
}
// Grants lane count (Dec 29, 2026 E2E): the feed total (e.g. 1,357) is
// the Grants.gov hit count before closed/past/duplicate rows are dropped
// from the page, so a page can show far fewer (e.g. 11) than 25. Label
// page items vs total plainly so the two numbers never read as a bug.
export function grantsCountLine(shown, total, page, pageSize = 25) {
  const totalText = Number.isSafeInteger(total) ? " of " + total.toLocaleString("en-US") + " matching grant" + (total === 1 ? "" : "s") + " in total" : "";
  const sparse = shown < pageSize && Number.isSafeInteger(total) && (page + 1) * pageSize < total
    ? " This page is short because the scan limit was reached while filtering closed, past-due and duplicate grants; use Next page for more."
    : "";
  return "Page " + (page + 1) + ": showing " + shown + " grant" + (shown === 1 ? "" : "s") + " on this page" + totalText + " (up to " + pageSize + " per page)." + sparse;
}

// --- Draft preview with no draftable evidence (sweep finding #4) ---------
// A preview whose text is only [NEEDS INPUT:...] / [NEEDS REVIEW:...]
// placeholders has no usable draft text, but that alone does not say why:
// procedural requirements (submission instructions) are never drafted from
// evidence, so the reason comes from the job result's gapReason, not from
// the placeholder text. draftNoTextMessage names the reason; without a
// gapReason (old jobs) it keeps the previous no-evidence wording.
const PLACEHOLDER = /\[NEEDS (?:INPUT|REVIEW)[^\]]*\]/g;
export function isNeedsInputOnly(text) {
  const value = String(text ?? "").replace(PLACEHOLDER, "").trim();
  return value.length === 0;
}
export function draftNoTextMessage(reason) {
  if (reason === "procedural") return "No draft text was generated because this section\u2019s requirements are submission instructions. Describe how they are satisfied directly in Proposal Studio; evidence does not draft these.";
  if (reason === "mixed") return "No draft text was generated because some of this section\u2019s requirements are submission instructions and the rest have no approved, current evidence yet. Describe the instructions directly in Proposal Studio and approve evidence for the others, then generate a new preview.";
  return "No draft text was generated because none of this section\u2019s requirements has approved, current evidence yet.";
}

// --- Job lists (sweep findings #4 and #19) -------------------------------
// Exports mixed export and draft jobs in server order. Partition them and
// show newest first so the latest package is on top.
export function partitionJobs(jobs) {
  const sorted = [...(jobs || [])].sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
  return {exports: sorted.filter((j) => j.kind !== "draft"), drafts: sorted.filter((j) => j.kind === "draft")};
}
// Proposal Studio kept one card per completed draft job, so re-generating
// a section produced duplicates. Keep only the latest job per
// section + revision + status.
export function dedupeDraftJobs(jobs) {
  const latest = new Map();
  for (const j of jobs || []) {
    const key = [j.result?.sectionId || "", j.revision, j.status].join("|");
    const kept = latest.get(key);
    if (!kept || Date.parse(j.created_at || 0) >= Date.parse(kept.created_at || 0)) latest.set(key, j);
  }
  return [...latest.values()].sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
}

// --- Evidence matching (sweep finding #9) --------------------------------
// "Find approved evidence" claimed success even when the organization had
// no approved answers to suggest. Report the honest count so the UI can
// say so and stay on the requirement instead of bouncing to an empty tab.
export function matchEvidenceOutcome(state, requirementId) {
  const suggested = (state?.evidence || []).filter(
    (e) => e.requirementId === requirementId && e.decision === "suggested"
  );
  const approvedSuggested = suggested.filter((e) => e.kind !== "source").length;
  const sourceSuggested = suggested.filter((e) => e.kind === "source").length;
  return {suggested: suggested.length, approvedSuggested, sourceSuggested, found: suggested.length > 0};
}
// The old "no approved evidence" message told the user to add documents
// that were already in the Knowledge Library. Say what is actually
// missing instead: no approved answer matched, and no library passage
// matched either. Source passages are quoted document text, not
// approved answers, and the message says so.
export function matchEvidenceMessage(outcome, stableId, onEvidenceTab, sourceLookupFailed=false, isProcedural=false) {
  const id = stableId || "this requirement";
  const review = onEvidenceTab ? "Review them below." : "Review them on the Evidence tab.";
  // A procedural requirement (submission mechanics, attachment, evaluation
  // process) is satisfied by describing how the instruction is met in the
  // response, not by Knowledge Library evidence, so matching returns no
  // suggestions by design. Say that plainly instead of implying an answer
  // is missing from the library.
  if (isProcedural) return "No evidence suggestions apply to " + id + ": it is a submission instruction, not a claim to support. Describe how the instruction is met in the response instead.";
  // A failed passage lookup must never read as "no passage matches": the
  // lookup did not run, so nothing about coverage can be concluded from it.
  const lookupNote = "The Knowledge Library passage lookup failed, so source passages could not be checked. Try matching again.";
  if (outcome.found) {
    const parts = [];
    if (outcome.approvedSuggested > 0) parts.push(countText(outcome.approvedSuggested, "approved answer", "approved answers"));
    if (outcome.sourceSuggested > 0) parts.push(countText(outcome.sourceSuggested, "unapproved source passage", "unapproved source passages") + " quoted from Knowledge Library documents");
    let text;
    if (outcome.approvedSuggested > 0 && outcome.sourceSuggested > 0)
      text = "Found " + countText(outcome.suggested, "evidence suggestion", "evidence suggestions") + " for " + id + ": " + parts.join(" and ") + ". " + review;
    else if (outcome.sourceSuggested > 0)
      text = "Found " + parts[0] + " for " + id + ". Accept only what the document actually supports. " + review;
    else
      text = "Found " + parts[0] + " for " + id + ". " + review;
    return sourceLookupFailed ? text + " " + lookupNote : text;
  }
  if (sourceLookupFailed) return "No approved answer matches " + id + ". " + lookupNote;
  return "No approved answer matches " + id + ", and no passage in the Knowledge Library documents matches it either. If the requirement is covered by a document already in the library, approve an answer from it first, then match again.";
}
// Evidence review Support (Dec 4 live check, minor (b)): the form for a
// mapping must start from that mapping's own recorded support, not the
// requirement aggregate. After any accept the aggregate becomes
// "supported", so a form initialized from it shows every rejected mapping
// as "supported" until the next full load — the value is borrowed, not
// recorded. Only a mapping with no recorded support (a fresh suggestion,
// or an acceptance from before per-mapping support existed) falls back to
// the aggregate. The server stores per-mapping support on reviewEvidence
// and returns it in both the save response and a fresh load, so a
// post-save render that still shows the aggregate is running stale client
// code, not stale data.
export function evidenceSupportValue(mapping, requirement) {
  return (mapping && mapping.support) || (requirement && requirement.support);
}
// Nov 25 full-site review, logged-in #1: render() used to clear the
// match outcome whenever the tab changed, including the switch TO the
// Evidence tab that the match itself triggered — so the tab never opened
// and the matched requirement was never highlighted. The outcome survives
// exactly one tab change, and only into the Evidence tab; any other tab
// change clears it as before.
export function matchOutcomeSurvivesTabChange(newTab) {
  return newTab === "Evidence";
}

// --- E2E follow-up, Dec 10, 2026 -----------------------------------------
// Item 9/21: suggested evidence mappings are stored as ordinary evidence
// mappings with decision 'suggested' — there is no separate list — so the
// inline match summary reads the same mappings the Evidence tab groups
// under "Suggested evidence". The summary is what the requirement details
// render directly under the match outcome, in both the Requirements and
// Evidence tabs, so a match result is visible where the button is.
export function suggestedEvidenceSummary(state, requirementId) {
  return (state?.evidence || [])
    .filter((e) => e.requirementId === requirementId && e.decision === "suggested")
    .map((e) => ({
      id: e.id,
      question: e.question || "",
      kind: e.kind === "source" ? "source passage" : "approved answer",
      excerpt: String(e.text || "").slice(0, 300),
    }));
}

// Item 13: the send wizard used to reach Send on a "Not ready for
// submission" draft with only advisory warnings. A draft is not ready
// when the submission checklist is unresolved or the latest evaluator
// review verdict says so; sending then needs an explicit acknowledgement,
// never a silent pass-through. The emailed-draft workflow itself is
// unchanged — this only gates the Send button. Sample content
// (seed-the-library, Slice 3) is a HARD block on top: a draft with
// accepted sample evidence or sample-drafted sections can never be
// sent, and no acknowledgement overrides it. sampleBlockers is the
// client mirror of proposal-core sampleBlockers; the server enforces
// the same block in proposal-send.js.
export function sendReadinessGate(readiness, reviewRuns, sampleBlockers = []) {
  const latest = Array.isArray(reviewRuns) && reviewRuns.length ? reviewRuns[reviewRuns.length - 1] : null;
  const reviewNotReady = !!latest && latest.verdict === "Not ready for submission";
  const checklistNotReady = !readiness || readiness.ready !== true;
  const blockers = Array.isArray(readiness?.blockers) ? readiness.blockers : [];
  const sampleList = Array.isArray(sampleBlockers) ? sampleBlockers : [];
  const sampleBlocked = sampleList.length > 0;
  return {notReady: checklistNotReady || reviewNotReady || sampleBlocked, checklistNotReady, reviewNotReady, sampleBlocked, sampleBlockers: sampleList, blockers, verdict: latest ? latest.verdict || null : null};
}

// Item 14: saved analyses are org-owned, not project-owned, so the only
// project linkage the workspace knows is the analysis id a project
// shared (state.analysis.id) plus the analysis ids its amendments and
// archived responses recorded. projectLinkedAnalyses lists exactly
// those, with the document name where one is recorded, never claiming a
// linkage to another project.
export function projectLinkedAnalyses(state) {
  const out = [];
  const add = (id, name) => {
    if (typeof id !== "string" || !id) return;
    if (out.some((x) => x.id === id)) return;
    out.push({id, name: name || "Earlier shared snapshot"});
  };
  const shared = state?.analysis;
  if (shared) add(shared.id, (shared.documents || [])[0]?.name || "Shared RFP analysis");
  for (const a of state?.amendments || []) add(a.analysisId, (a.documentsCompared || [])[0]?.name || "Amendment analysis");
  for (const a of state?.archivedResponses || []) add(a.analysisId, "Earlier shared snapshot");
  return out;
}

// Item 14 (list label): the saved-analysis dropdown labels the analysis
// this project shared, and only that one — any other entry may belong to
// another project, and the workspace must not claim otherwise.
export function savedAnalysisLabel(analysis, projectAnalysisId) {
  const base = new Date(analysis.created_at).toLocaleString() + " · " + analysis.status + " · " + (((analysis.documents || [])[0] || {}).name || "Untitled RFP");
  return analysis.id === projectAnalysisId ? base + " · Shared with this project" : base;
}

// Item 2: a wrapped share URL spans ~5 lines in a rows=3 textarea,
// clipping the top line at first view and the final segment below the
// bottom edge. Size from scrollHeight so the full URL is visible; the
// rows=3 attribute stays as the no-JS fallback.
export function autoSizeTextarea(el) {
  if (!el || !el.style) return;
  el.style.height = "auto";
  const h = el.scrollHeight;
  if (Number.isFinite(h) && h > 0) el.style.height = h + "px";
}

// --- Source review record (sweep finding #13) ----------------------------
export function formatWarningReview(warningReview) {
  if (!warningReview) return null;
  const when = warningReview.createdAt ? new Date(warningReview.createdAt).toLocaleString() : "date unavailable";
  return "Source review recorded " + when + ": " + (warningReview.reason || "");
}

// --- Submission checklist counts (sweep finding #20) ---------------------
export function checklistCountsLine(wordCount, pageCount) {
  if (!wordCount) return "No response text drafted yet. Response words and PDF pages will be counted once sections have text.";
  return wordCount + " response words · " + (pageCount ?? "unmeasured") + " PDF pages. DOCX pagination is not measured.";
}

// --- Activity log readability (sweep finding #20) ------------------------
// The activity feed showed raw UTC timestamps and full UUIDs.
export function formatActivityDate(iso) {
  const parsed = new Date(iso || "");
  return Number.isNaN(parsed.getTime()) ? String(iso || "") : parsed.toLocaleString();
}
export function shortId(id) {
  const value = String(id || "");
  return value.length > 8 ? value.slice(0, 8) + "…" : value;
}
// Prefer a member's display name over a truncated ID in activity, approval
// and reviewer lines. Unknown IDs still show as a short ID, never invented.
export function memberLabel(members, userId) {
  const found = (members || []).find((m) => m.user_id === userId);
  return (found && (found.label || found.email)) || shortId(userId);
}
// --- Submission checklist breakdown (final sweep finding #6) -------------
// The server classifies readiness blockers (proposal-core.js readiness())
// and ships the counts with the view; this renders the split ("313 items:
// 151 requirement items, 162 section items") so a long checklist explains
// itself instead of showing one unexplained total.
export function blockerBreakdownLine(counts) {
  const c = counts || {};
  const total = c.total || 0;
  if (!total) return "";
  const parts = [];
  if (c.requirements) parts.push(countText(c.requirements, "requirement item", "requirement items"));
  if (c.attachments) parts.push(countText(c.attachments, "attachment item", "attachment items"));
  if (c.sections) parts.push(countText(c.sections, "section item", "section items"));
  if (c.other) parts.push(countText(c.other, "other item", "other items"));
  return total + " items: " + parts.join(", ") + ".";
}

// --- Counts and factor labels (sweep finding #16) ------------------------
export function countText(n, singular, plural) {
  return n + " " + (n === 1 ? singular : plural);
}
export function pluralDays(n) {
  return countText(n, "day", "days");
}
// --- My Grants board countdown -------------------------------------------
// Whole days from today (the viewer's local calendar date) to a
// YYYY-MM-DD close date, shared by the Grants.gov feed and the workspace
// board so both read the same count. The old code built "today" from UTC
// date parts, so after 4 PM Pacific the UTC date had already rolled over
// and the count read one less than the viewer's calendar-day count.
export function daysLeft(deadline) {
  if (!deadline) return null;
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const end = Date.parse(deadline + "T00:00:00Z");
  if (!Number.isFinite(end)) return null;
  return Math.round((end - start) / 86400000);
}
// Plain-words countdown for one grant on the My Grants board. No close
// date, or a date that cannot be read, is stated as such, never guessed.
export function pipelineCountdown(deadline) {
  if (!deadline) return "No close date stated";
  const left = daysLeft(deadline);
  if (left === null) return "No close date stated";
  if (left < 0) return "Close date passed";
  if (left === 0) return "Closes today";
  // Closing soon covers the final week: a grant 12 days out reads
  // "12 days left", while one 3 days out reads "Closing soon: 3 days left".
  if (left <= 7) return "Closing soon: " + pluralDays(left) + " left";
  return pluralDays(left) + " left";
}
// --- My Grants board: next task and CSV export (Feature 3, Dec 8, 2026) --
// Task types (Feature 4, Dec 8, 2026): the same fixed twelve as the
// server in proposal-core.js. A task saved before this feature carries no
// type and reads back as General, as does a damaged value.
export const PIPELINE_TASK_TYPES = ["Full Proposal","LOI","Report","Cultivation","Application","Payment Request","Contract/Agreement","Site Visit","Communications","Event","General","Other"];
export function pipelineTaskType(stored) {
  return PIPELINE_TASK_TYPES.includes(stored) ? stored : "General";
}
// Reusable answers library categories (Feature 6, Dec 8, 2026): the same
// fixed seven as the server in lib/grant-answers.js and the kb_answers
// category check. An entry saved without a category reads back as Other,
// as does a damaged value.
export const ANSWER_CATEGORIES = ["Mission","Programs","Budget","Team","Outcomes","Compliance","Other"];
export function answerCategory(stored) {
  return ANSWER_CATEGORIES.includes(stored) ? stored : "Other";
}
// Next open task, same rule as the server summary in proposal-core.js:
// earliest due date first, no due date last, then creation order (the
// stored task order; Array sort is stable, so equal keys keep it). Done
// tasks are skipped. Returns {title, due, type} or null when nothing is open.
export function nextPipelineTask(tasks) {
  const open = (Array.isArray(tasks) ? tasks : []).filter((t) => t && typeof t === "object" && t.done !== true);
  if (!open.length) return null;
  const sorted = [...open].sort((a, b) => {
    const da = typeof a.due === "string" && a.due ? a.due : null;
    const db = typeof b.due === "string" && b.due ? b.due : null;
    if (da && db) return da.localeCompare(db);
    if (da) return -1;
    if (db) return 1;
    return 0;
  });
  const t = sorted[0];
  return {title: String(t.title || ""), due: typeof t.due === "string" && t.due ? t.due : null, type: pipelineTaskType(t.type)};
}
export function nextTaskCell(nextTask) {
  if (!nextTask) return "";
  return nextTask.due ? nextTask.title + " (due " + nextTask.due + ")" : nextTask.title;
}
// One CSV cell: quote when the value holds a comma, quote or newline, and
// double any quotes inside. Numbers pass through as plain text.
export function csvCell(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
export const GRANTS_CSV_COLUMNS = ["Title", "Agency", "Opportunity number", "Stage", "Close date", "Days left", "Amount", "Next task", "Tasks done/total"];
// Pure builder for the My Grants board export: exactly the filtered rows
// the caller passes, in the order given, with the nine columns above.
// Amount is the award ceiling where the feed states one, else blank,
// never guessed. Days left is whole days from today, blank with no close
// date. The download itself is a plain client-side Blob, never an emailed
// file. Lines end CRLF, the CSV convention.
export function buildGrantsCsv(rows) {
  const lines = [GRANTS_CSV_COLUMNS.map(csvCell).join(",")];
  for (const p of Array.isArray(rows) ? rows : []) {
    const pl = p.pipeline || {};
    const left = daysLeft(pl.deadline || null);
    const amount = typeof pl.amount === "number" && Number.isFinite(pl.amount) ? pl.amount : "";
    lines.push([
      p.title || "",
      p.agency || "",
      p.grantNotice || "",
      pl.status || "",
      pl.deadline || "",
      left === null ? "" : left,
      amount,
      nextTaskCell(pl.nextTask || null),
      (pl.done ?? 0) + "/" + (pl.total ?? 0),
    ].map(csvCell).join(","));
  }
  // UTF-8 BOM so Excel opens the file as UTF-8 instead of mojibake.
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
export const BID_FACTOR_LABELS = {
  eligibility: "Eligibility",
  technical: "Technical alignment",
  pastPerformance: "Past performance",
  readiness: "Delivery readiness",
  commercial: "Commercial fit",
};
export function bidFactorLabel(key) {
  return BID_FACTOR_LABELS[key] || String(key || "");
}

// --- Trial upsell (sweep finding #14) ------------------------------------
// The account page showed "Start a card-required 14-day trial" to an
// Enterprise customer. The checkout section is only for accounts with no
// active allowance; an unavailable usage lookup fails open so a no-plan
// account is never locked out of starting a trial by a usage outage.
// State-aware (Dec 29, 2026): past_due needs the billing portal, not a
// second subscription, and billing_review (duplicate Companies rows)
// needs support, not a trial that would mint a third row. Only no_plan
// and inactive (cancelled/expired, resubscribe) get the offer. A team
// member on the owner's plan arrives as available, so no offer either.
export function shouldShowTrialCheckout(usage) {
  if (!usage || typeof usage.available !== "boolean") return true;
  if (usage.available) return false;
  return usage.state !== "past_due" && usage.state !== "billing_review";
}
// Nov 25 full-site review, logged-in #11: the pricing page must mark the
// plan the signed-in account already holds, so the account is never
// offered a trial for its own plan. The plan string comes from the
// account-usage endpoint (the same source the hub reads), never from
// client-side guessing. Grant plans are checked first: "Grant Pro" starts
// with "Pro" too, so a plain prefix match would map it to the RFP Pro
// card. Returns the pricing section id, or null when the plan is unknown.
export function planCardId(plan) {
  const value = String(plan || "").trim();
  if (!value) return null;
  if (value.startsWith("Grant Starter")) return "grant-starter";
  if (value.startsWith("Grant Plus")) return "grant-plus";
  if (value.startsWith("Grant Pro")) return "grant-pro";
  if (value.startsWith("Enterprise") || value.startsWith("Team")) return "enterprise"; // legacy stored label for the $1,299 plan
  if (value.startsWith("Growth")) return "growth";
  if (value.startsWith("Pro")) return "pro";
  return null;
}

// --- Free-tool source lines (sweep finding #6) ---------------------------
// Pasted-text sources have no section and no page, so the result printed
// "Section unavailable · Page unavailable". Omit the line entirely then.
export function sourceLineText(source) {
  const section = source?.section || null;
  const page = source?.page ?? null;
  const parts = [];
  if (section) parts.push(section);
  if (page) parts.push("PDF page " + page);
  return parts.length ? parts.join(" · ") : null;
}
// Nov 25 full-site review, logged-in #7: a failed knowledge source showed
// only "Failed" with no reason. The backend selects error_code and the
// client already explains the two known codes; a failure with no code
// recorded gets an honest fallback instead of a bare label, and a failed
// source is never rendered as if it were ready.
const KB_STATUS_TEXT = {
  Ready: "Ready",
  Pending: "Processing",
  Failed: "Failed",
  Archived: "Archived",
};
export function knowledgeDocumentStatusText(document) {
  const status = document?.status || "Pending";
  const label = KB_STATUS_TEXT[status] || status;
  if (status === "Failed" && !document?.error_code) {
    return label + " — no error detail was recorded. Use Process / retry; if it fails again, contact support.";
  }
  if (status === "Failed" && document.error_code === "extraction_failed") {
    return label + " — could not extract text from the file. Try Process / retry, or re-upload the file.";
  }
  if (status === "Failed" && document.error_code === "embedding_failed") {
    return label + " — could not embed the extracted text. The provider may have denied access, or its quota is exhausted. Ask the organization administrator to verify the provider key and model, then use Process / retry.";
  }
  if (status === "Failed" && document.error_code === "save_failed") {
    return label + " — could not save the processed text. The document may be too large, or the database rejected a chunk. Try Process / retry; if it fails again, contact support.";
  }
  if (status === "Failed" && document.error_code === "source_invalid") {
    return label + " — the stored source could not be read. Try Process / retry, or re-upload the file.";
  }
  if (status === "Failed" && document.error_code) {
    return label + " — " + document.error_code + ".";
  }
  return label;
}
// File sizes for the knowledge-source list (the backend stores size_bytes
// but the list never showed it). One decimal, KB below 1 MB, MB above.
export function formatFileSize(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1048576).toFixed(1) + " MB";
}

// --- List search and pagination (sweep findings #7 and #8) --------------
// The workspace rendered every requirement, evidence mapping and section
// review at once (162 disclosure triangles per tab) and the audit rendered
// all 965 findings. Lists are searched and paged in place: the controls
// stay mounted while only the list container is redrawn, so typing never
// loses focus to a full re-render.
export function searchListItems(items, query, toText) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [...(items || [])];
  return (items || []).filter((item) => String(toText(item) ?? "").toLowerCase().includes(q));
}
export function paginateList(items, page, pageSize = 25) {
  const list = [...(items || [])];
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 25;
  const totalPages = Math.max(1, Math.ceil(list.length / size));
  const safePage = Math.min(Math.max(0, Number.isInteger(page) ? page : 0), totalPages - 1);
  const start = safePage * size;
  return {items: list.slice(start, start + size), page: safePage, pageSize: size, total: list.length, totalPages};
}
export function pageRangeText(page) {
  if (!page || !page.total) return "No items match.";
  const from = page.page * page.pageSize + 1;
  const to = Math.min(page.total, (page.page + 1) * page.pageSize);
  return "Showing " + from + " to " + to + " of " + page.total + ".";
}

// Evidence gaps (Dec 29, 2026 E2E): a dashboard can hold hundreds of gaps
// (429 seen live). Group the page being shown by organization + project,
// with per-category counts, instead of one flat wall of links. Order is
// first-seen so grouping never re-sorts the server's list.
export function groupEvidenceGaps(gaps) {
  const groups = [];
  const byKey = new Map();
  for (const g of gaps || []) {
    const key = (g.orgName || "") + "\u0000" + (g.projectId || g.projectTitle || "");
    let group = byKey.get(key);
    if (!group) {
      group = {orgName: g.orgName || "", projectId: g.projectId || "", projectTitle: g.projectTitle || "Proposal", gaps: [], categories: {}};
      byKey.set(key, group); groups.push(group);
    }
    group.gaps.push(g);
    const category = g.category || "Uncategorized";
    group.categories[category] = (group.categories[category] || 0) + 1;
  }
  return groups;
}

// Draft sections (Dec 29, 2026 E2E): a grant project can hold 177
// sections. Summarize them by status (plus unverified) so the section
// browser can group/filter instead of presenting one long picker only.
export function sectionGroupSummary(sections) {
  const groups = [];
  const byStatus = new Map();
  for (const x of sections || []) {
    const status = x.status || "draft";
    let group = byStatus.get(status);
    if (!group) { group = {status, count: 0, unverified: 0}; byStatus.set(status, group); groups.push(group); }
    group.count++;
    if (x.unverified) group.unverified++;
  }
  return groups;
}

// Whole-proposal preview display (Dec 29, 2026 E2E): cover/pricing (and
// any other) sections with no text rendered as a blank block, which read
// as a broken preview. Display only: the accept flow still sends the
// server preview unchanged, so this guidance is never saved as draft text.
// A pricing section shows the saved pricing-table lines when they exist,
// and a cover shows the known title/company, before falling back to
// guidance on where to fill the section in.
export function previewSectionDisplay(section, context = {}) {
  const text = String(section?.text || "");
  if (text.trim()) return text;
  const title = String(section?.title || "This section");
  if (/pricing|cost|price/i.test(title)) {
    const rows = (context.pricingRows || []).filter((r) => r && (r.description || r.amount !== undefined));
    if (rows.length) return rows.map((r) => (r.description || "Pricing line") + " · " +
      (r.amountType === "percent" ? r.amount + "%" : "$" + r.amount) +
      (r.billing ? " · " + r.billing : "") + (r.optional ? " · optional" : "")).join("\n") +
      "\n(From the saved pricing table above the section editor. This preview section itself has no draft text yet.)";
    return "No pricing yet. Add lines in the Pricing table above the section editor in the Draft tab, or write this section in the editor below.";
  }
  if (/cover/i.test(title)) {
    const lines = [context.projectTitle, context.companyName].filter(Boolean);
    if (lines.length) return lines.join("\n") + "\n(Cover text is not drafted yet. Write it in the section editor below.)";
    return "No cover text yet. Write it in the section editor below.";
  }
  return "No text yet for \u201c" + title + "\u201d. Write it in the section editor below, or generate a section preview once its evidence is approved.";
}
// Next-page button for a server-paged list (opportunities, grants): when
// the server total is unknown (null), the only signal that there are no
// more pages is a short page, so Next stays enabled on a full page
// instead of being disabled on page 0.
export function nextPageDisabled(page, total, itemsOnPage, pageSize = 25, maxPage = 9) {
  if (page >= maxPage) return true;
  if (total === null || total === undefined) return (itemsOnPage ?? 0) < pageSize;
  return (page + 1) * pageSize >= total;
}

// --- Readable requirement and section labels (sweep findings #7 and #8) --
// Readiness blockers and audit readiness messages embed raw UUIDs
// ("...: <uuid>"). Replace the UUID with the requirement's REQ label or
// the section title so the checklist reads instead of showing raw IDs.
// Unknown IDs are left untouched: a label is never invented.
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
export function requirementLabel(r) {
  if (!r) return "";
  return (r.stableId || r.id) + (r.text ? " · " + truncate(r.text, 100) : "");
}
export function sectionLabel(section) {
  if (!section) return "";
  return section.title || section.id || "";
}
export function readableBlocker(blocker, requirements, sections) {
  const text = String(blocker || "");
  const match = text.match(UUID_PATTERN);
  if (!match) return text;
  const id = match[0];
  const requirement = (requirements || []).find((r) => r.id === id);
  if (requirement) return text.replace(id, requirementLabel(requirement));
  const section = (sections || []).find((x) => x.id === id);
  if (section) return text.replace(id, sectionLabel(section));
  return text;
}
// Checklist search text (PR #99 follow-up): the search must match what the
// checklist shows, plus the status words a user would search for. A blocker
// for a requirement with no evidence is found by "Missing evidence" even
// though those words are not in the blocker sentence itself; the same
// applies to the other coverage states, the mandatory value, the compliance
// status and the category. Unknown IDs search on the raw text only.
const COVERAGE_LABELS = {"missing-evidence": "Missing evidence", "not-assessed": "Not assessed", supported: "Supported", "partially-supported": "Partially supported"};
export function blockerSearchText(blocker, requirements, sections) {
  const label = readableBlocker(blocker, requirements, sections);
  const match = String(blocker || "").match(UUID_PATTERN);
  if (!match) return label;
  const id = match[0];
  const requirement = (requirements || []).find((r) => r.id === id);
  if (requirement) {
    const coverage = (requirement.trace || {}).coverage;
    return [label, requirement.mandatory, requirement.status, requirement.category, COVERAGE_LABELS[coverage] || ""].filter(Boolean).join(" ");
  }
  const section = (sections || []).find((x) => x.id === id);
  if (section) return [label, section.status].filter(Boolean).join(" ");
  return label;
}

// --- Source citation review (sweep finding #18) --------------------------
// Mirror of the server check in netlify/functions/lib/compliance-ai.js (and
// looksLikeHeading in compliance-document.js, which is CommonJS, so the
// browser cannot import it). Keep the two in sync. A citation needs review
// when its section label is a fragment of running text rather than a
// heading, its quote has no distinctive wording, or the quote shares no
// distinctive word with the requirement text. The flag is computed from the
// stored sources, so it works for already-stored data, not only new
// imports; the server attaches the same verdict at extraction time.
const SOURCE_STOPWORDS = new Set("the and for with that this from shall must will should vendor bidder proposal contract required require provide submit include ensure offeror contractor government services service work requirements requirement section federal state date time form forms page number item items each per all any not are is be been has have had its their such than then when where which who these those into under over between through after before during without within upon about out up down may might can could would also more other same new one two using used use make made part applicable accordance pursuant including following above below listed list table note notes".split(" "));
export function distinctiveWords(text) {
  return [...new Set(String(text || "").toLowerCase().match(/[a-z][a-z-]{2,}/g) || [])].filter((w) => !SOURCE_STOPWORDS.has(w));
}
const HEADING_CONNECTORS = new Set(["and", "or", "of", "for", "the", "to", "in", "on", "with", "by", "per", "a", "an", "from", "at"]);
const HEADING_KEYWORDS = ["scope of work", "evaluation criteria", "submission instructions", "vendor qualifications", "commercial conditions", "technical specifications", "service level requirements"];
function headingTitleOk(rest) {
  const words = String(rest || "").split(/\s+/).filter(Boolean);
  const content = words.map((w) => w.replace(/[^A-Za-z]/g, "")).filter((w) => w.length >= 3);
  if (!content.length) return false;
  return content.every((w) => HEADING_CONNECTORS.has(w.toLowerCase()) || /^[A-Z]/.test(w));
}
export function looksLikeHeading(line) {
  const text = String(line || "").trim();
  if (!text || text.length > 80) return false;
  if (/^(?:[Ss]ection|SECTION)\s+(?:[A-Z]\.?|[0-9]+(?:\.[0-9]+)*)\b/.test(text)) return true;
  if (/^[A-Z]\.[0-9]+\b/.test(text)) return headingTitleOk(text.replace(/^[A-Z]\.[0-9]+\s*/, ""));
  const numbered = text.match(/^\d+(?:\.\d+)*[.)]?\s+(.+)$/);
  if (numbered) return headingTitleOk(numbered[1]);
  const lower = text.toLowerCase();
  for (const keyword of HEADING_KEYWORDS) {
    if (lower.startsWith(keyword)) {
      const rest = text.slice(keyword.length).replace(/^[:.\-–—\s]+/, "");
      return rest ? headingTitleOk(rest) : true;
    }
  }
  return false;
}
export function citationMatch(quote, requirementText) {
  const quoteWords = distinctiveWords(quote), textWords = distinctiveWords(requirementText);
  if (!quoteWords.length || !textWords.length) return true;
  const textSet = new Set(textWords);
  if (quoteWords.some((w) => textSet.has(w))) return true;
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  return norm(quote).includes(norm(requirementText)) || norm(requirementText).includes(norm(quote));
}
export function sectionLooksLikeFragment(section) {
  if (section === null || section === undefined || section === "") return false;
  const text = String(section).trim();
  if (!text) return false;
  if (looksLikeHeading(text)) return false;
  if (/^\d+(?:\.\d+)*[.)]?\s+\S/.test(text)) return true;
  if (/^section\s+of\b/i.test(text)) return true;
  return distinctiveWords(text).length === 0;
}
export function quoteLooksLikeFragment(quote) {
  return typeof quote === "string" && quote.trim().length > 0 && distinctiveWords(quote).length === 0;
}
export function sourceNeedsReview(source, requirementText) {
  if (!source || typeof source.quote !== "string" || !source.quote.trim()) return null;
  if (sectionLooksLikeFragment(source.section)) return "fragment-section";
  if (quoteLooksLikeFragment(source.quote)) return "fragment-quote";
  if (!citationMatch(source.quote, requirementText)) return "quote-mismatch";
  return null;
}
export function sourceReviewNote(reason) {
  return {
    "fragment-section": "Source needs review: the cited section label looks like a fragment of the source document, not a section heading. Check the original document.",
    "fragment-quote": "Source needs review: the cited quote is a fragment with no complete wording. Check the original document.",
    "quote-mismatch": "Source needs review: the cited quote shares no distinctive wording with the requirement. Check the original document.",
  }[reason] || "Source needs review: check the original document.";
}
export function requirementSourceNeedsReview(requirement, allRequirements) {
  const notes = [];
  if (typeof requirement.sourceNeedsReview === "string" && requirement.sourceNeedsReview) notes.push(sourceReviewNote(requirement.sourceNeedsReview));
  for (const source of requirement.sources || []) {
    const reason = sourceNeedsReview(source, requirement.text);
    if (reason) notes.push(sourceReviewNote(reason));
  }
  // A fragment section label cited by many requirements is the sweep's
  // shared-source pattern: the same "physical page 8 · 33 if-" rode on
  // dozens of unrelated requirements. Legitimate sections are shared too,
  // so this fires only for labels that already look like fragments.
  const labels = [...new Set((requirement.sources || []).map((s) => s.section).filter((s) => typeof s === "string" && s.trim() && sectionLooksLikeFragment(s)))];
  for (const label of labels) {
    const count = (allRequirements || []).filter((r) => (r.sources || []).some((s) => s.section === label)).length;
    if (count >= 3) notes.push("This section label is cited by " + count + " requirements. Check the original document and re-point the source.");
  }
  return [...new Set(notes)];
}
// Mirror of excluded() in netlify/functions/lib/proposal-core.js: a
// requirement a reviewer marked not applicable or an extraction error, with
// a recorded reason.
export function excludedRequirement(r) {
  return !!r && ["not applicable", "extraction error"].includes(r.disposition) && !!r.reviewReason && !!r.reviewedBy;
}
// Reviewer merge candidates (sweep finding #20): the workspace view already
// carries similarPairs from similarPairs() (Jaccard >= 0.8). Keep only pairs
// both sides of which are still live requirements in this project, neither
// already merged nor excluded, and de-duplicate reversed pairs. A requirement
// appears in at most one kept pair: the same requirement in several groups
// reads as several different duplicates. After a merge the pair reappears
// on the next render, so no information is lost permanently.
export function mergeablePairs(pairs, requirements) {
  const byId = new Map((requirements || []).map((r) => [r.id, r]));
  const seen = new Set(), used = new Set(), out = [];
  for (const pair of pairs || []) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const a = byId.get(pair[0]), b = byId.get(pair[1]);
    if (!a || !b || a.id === b.id) continue;
    if (a.duplicateOf || b.duplicateOf) continue;
    if (excludedRequirement(a) || excludedRequirement(b)) continue;
    const key = [a.id, b.id].sort().join("|");
    if (seen.has(key)) continue;
    if (used.has(a.id) || used.has(b.id)) continue;
    seen.add(key);
    used.add(a.id);
    used.add(b.id);
    out.push([a, b]);
  }
  return out;
}
export function findingEntityLabel(finding, requirements, sections) {
  if (finding?.requirementId) {
    const r = (requirements || []).find((x) => x.id === finding.requirementId);
    return "Requirement " + (r ? requirementLabel(r) : finding.requirementId);
  }
  if (finding?.sectionId) {
    const section = (sections || []).find((x) => x.id === finding.sectionId);
    return "Section " + (section ? sectionLabel(section) : finding.sectionId);
  }
  return null;
}

// --- Audit grouping (sweep finding #8) -----------------------------------
// The 965 findings are articles, not distinct issues: the same 162 section
// UUIDs repeat across the incomplete-section, unverified-claims, readiness
// and approval groups, and the same 151 mandatory requirement UUIDs repeat
// in the requirement and readiness groups. Group by the underlying entity
// (requirement or section) so one group holds every finding about it.
// A readiness finding carries its entity only inside its message text, so
// the UUID is resolved against the project state to join the right group.
const SEVERITY_RANK = {critical: 0, high: 1, medium: 2, low: 3};
export function groupAuditFindings(findings, requirements, sections) {
  const groups = new Map();
  for (const f of findings || []) {
    let key = null, requirementId = f?.requirementId || null, sectionId = f?.sectionId || null;
    if (requirementId) key = "req:" + requirementId;
    else if (sectionId) key = "sec:" + sectionId;
    else if (f?.type === "readiness") {
      const match = String(f.message || "").match(UUID_PATTERN);
      if (match) {
        const id = match[0];
        if ((requirements || []).some((r) => r.id === id)) { key = "req:" + id; requirementId = id; }
        else if ((sections || []).some((x) => x.id === id)) { key = "sec:" + id; sectionId = id; }
        else key = "blocker:" + id.toLowerCase();
      } else key = "readiness:general";
    } else if (f?.type === "potential-conflict") key = "conflict:" + String(f.message || "").split(":")[0];
    else key = "general:" + (f?.type || "finding");
    let group = groups.get(key);
    if (!group) { group = {key, requirementId, sectionId, findings: []}; groups.set(key, group); }
    if (!group.findings.some((x) => x.id === f.id)) group.findings.push(f);
  }
  const sorted = [...groups.values()];
  sorted.sort((a, b) => {
    const rank = (g) => Math.min(...g.findings.map((x) => SEVERITY_RANK[x.severity] ?? 3));
    return rank(a) - rank(b) || String(a.key).localeCompare(String(b.key));
  });
  return sorted;
}
export function auditGroupLabel(group, requirements, sections) {
  if (group.requirementId) {
    const r = (requirements || []).find((x) => x.id === group.requirementId);
    return r ? requirementLabel(r) : "Requirement " + group.requirementId;
  }
  if (group.sectionId) {
    const section = (sections || []).find((x) => x.id === group.sectionId);
    return section ? sectionLabel(section) : "Section " + group.sectionId;
  }
  if (group.key.startsWith("conflict:")) return "Potential conflict: " + group.key.slice("conflict:".length);
  if (group.key.startsWith("readiness")) return "Readiness items";
  if (group.key.startsWith("blocker:")) return "Readiness item " + group.key.slice("blocker:".length, "blocker:".length + 8) + "…";
  return "Audit findings";
}
export function auditSummary(findings, requirements, sections) {
  const list = findings || [];
  const groups = groupAuditFindings(list, requirements, sections);
  const bySeverity = {}, byType = {};
  for (const f of list) {
    bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    byType[f.type] = (byType[f.type] || 0) + 1;
  }
  return {total: list.length, distinct: groups.length, bySeverity, byType};
}
// Format a date-only value (YYYY-MM-DD) as a local calendar date. A
// date-only ISO string parses as UTC midnight, so toLocaleDateString()
// renders it one day earlier in US timezones (2027-01-01 becomes
// 12/31/2026 in America/Los_Angeles). Parsing the parts as a local date
// keeps the displayed day the stored day. Other values fall back to the
// previous Date-parse behaviour.
export function formatLocalDate(value) {
  if (typeof value !== "string") return String(value ?? "Not supplied");
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString();
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString();
}
// Sentence-shred re-run message: report what changed between the shred
// before the re-run and the shred after it, so "Break into requirements
// again" visibly reports its result instead of a bare "saved".
export function shredRerunMessage(before, after) {
  const describe = (c) => c ? (c.total + " sentences, " + c.requirements + " requirements, " + (c.linked ?? 0) + " linked") : "no previous shred";
  if (!after) return "Sentence shred saved: " + describe(before) + ".";
  if (!before) return "Sentence shred saved: " + describe(after) + ".";
  const changed = before.total !== after.total || before.requirements !== after.requirements || (before.linked ?? 0) !== (after.linked ?? 0);
  if (!changed) return "Sentence shred re-run: no changes (" + describe(after) + ").";
  return "Sentence shred re-run: " + describe(after) + " (was " + describe(before) + ").";
}
// My Grants board progress line: prefer the readiness summary (evidence
// accepted + sections drafted move it) over the pipeline-task count,
// which stays 0 until the user manually adds pipeline tasks.
export function boardProgressLine(progress, pipeline) {
  if (progress && Number.isSafeInteger(progress.done) && Number.isSafeInteger(progress.total)) {
    return progress.done + " of " + progress.total + " readiness items done";
  }
  const pl = pipeline || {done: 0, total: 0};
  return pl.done + " of " + pl.total + " done";
}
