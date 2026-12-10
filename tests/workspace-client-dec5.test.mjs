import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  truncate, matchEvidenceOutcome, matchEvidenceMessage,
  requirementSourceNeedsReview, searchListItems, paginateList, pageRangeText,
  dedupeDraftJobs, partitionJobs, isNeedsInputOnly, draftNoTextMessage, shortId,
  blockerBreakdownLine, memberLabel, formatFileSize,
} from "../assets/ui-helpers.mjs";

// Regression tests for the Dec 5, 2026 logged-in E2E review, client side
// (M2, m1, m3, m6, m7, m8). The workspace module cannot be imported in Node
// (it imports the Supabase client from a CDN), so the shipped functions are
// extracted from assets/workspace.mjs / assets/customer-workspace.mjs and run
// against stubbed DOM helpers, the same pattern as the Evidence-tab TDZ and
// checklist-labels tests.

const root = new URL("../", import.meta.url);

function makeEl(tag, text) {
  const el = {
    tag, textContent: text ?? '', children: [], dataset: {}, className: '',
    value: '', checked: false, type: '', href: '', rel: '', target: '',
    disabled: false, hidden: false, events: [],
    append(...kids) { this.children.push(...kids); return this; },
    appendChild(k) { this.children.push(k); return k; },
    replaceChildren(...kids) { this.children = kids; return this; },
    setAttribute() {}, addEventListener() {}, querySelector() { return null; },
    click() { this.events.push('click'); }, select() {},
    remove() { this.events.push('remove'); },
    onsubmit: null, onclick: null, oninput: null, onchange: null,
  };
  return el;
}

function collectText(el, out = []) {
  if (typeof el.textContent === "string" && el.textContent) out.push(el.textContent);
  for (const c of el.children || []) collectText(c, out);
  return out;
}

function collectButtons(el, out = []) {
  if (el.tag === "button") out.push(el.textContent);
  for (const c of el.children || []) collectButtons(c, out);
  return out;
}

async function workspaceSource() {
  return readFile(new URL("assets/workspace.mjs", root), "utf8");
}

// PR2 (Dec 9, 2026): requirements() is multi-line since the M4 form
// collapse, so a single-line grab truncates it mid-expression. Extract
// by brace depth instead, stripping string literals (including template
// literals with their ${} interpolations, whose braces are balanced
// inside the literal) and line comments first.
function extractBalancedFunction(source, startPrefix) {
  const lines = source.split("\n");
  const start = lines.findIndex((l) => l.startsWith(startPrefix));
  assert.ok(start >= 0, startPrefix + " must exist in assets/workspace.mjs");
  const strip = (s) => s
    .replace(/\/\/.*$/, "")
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, "``");
  let depth = 0;
  for (let i = start; i < lines.length; i++) {
    for (const ch of strip(lines[i])) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depth === 0 && i > start) return lines.slice(start, i + 1).join("\n");
  }
  throw new Error(startPrefix + " never closes");
}

// recoverableJobs() and exportsPanel() span several lines, unlike the
// single-line renderers: take the lines from the start line through the
// first following line that is exactly "}".
function extractFunction(source, startPrefix) {
  const lines = source.split("\n");
  const start = lines.findIndex((l) => l.startsWith(startPrefix));
  assert.ok(start >= 0, startPrefix + " must exist in assets/workspace.mjs");
  const end = lines.findIndex((l, i) => i > start && l === "}");
  assert.ok(end > start, startPrefix + " must end at a column-0 closing brace");
  return lines.slice(start, end + 1).join("\n");
}

// A stub document.body: append() records the order on the element itself,
// so a download test can prove append -> click -> remove.
function installDocumentStub() {
  const prev = globalThis.document;
  globalThis.document = {
    body: { append(el) { el.events.push('append'); } },
  };
  return () => {
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  };
}

const nodeStub = (tag, text) => makeEl(tag, text);
const buttonStub = (t) => makeEl("button", t);
const cardStub = (parent, title) => { const c = makeEl("article", title); parent.append(c); return c; };
const formStub = (parent, title) => { const f = makeEl("form"); if (title) f.append(makeEl("h3", title)); parent.append(f); return f; };
const selectStub = (parent, label, values, value) => { const i = makeEl("select"); i.value = value ?? ""; i.options = []; return i; };
const fieldStub = (parent, label, type, value) => { const i = makeEl(type === "textarea" ? "textarea" : "input"); i.value = value ?? ""; return i; };
const submitStub = (f, t) => { const b = makeEl("button", t); f.append(b); return b; };
const pagerStub = (container, page) => { container.append(makeEl("p", pageRangeText(page))); };

// --- M2: Requirements tab must not present human coverage and accepted
// evidence support as if they were one value. -------------------------------
// PR2 (Dec 9, 2026, M4 + M5): the three per-requirement forms collapsed
// into one "Review requirement" step and the status derives from one model:
// a single status line names each layer (evidence, compliance, response)
// and coverage is derived from accepted evidence, not asked again. The
// old two-line labels and the assess-coverage form are gone by design.
async function loadRequirements() {
  const source = await workspaceSource();
  const line = extractBalancedFunction(source, "function requirements(parent,s){");
  // PR2 M5 (Dec 9, 2026): requirements() calls the module-level
  // requirementStatusLine() helper; extract it the same way the other
  // loaders extract isOwnJob.
  const statusLine = source.split("\n").find((l) => l.startsWith("function requirementStatusLine(r){"));
  assert.ok(statusLine, "requirementStatusLine() must exist in assets/workspace.mjs");
  const view = { project: { state: null } };
  const requirements = new Function("node", "button", "card", "form", "select", "field", "sources",
    "duplicatePairs", "assignment", "canWrite", "canReview", "mutate", "message", "render", "submit",
    "truncate", "matchEvidenceOutcome", "matchEvidenceMessage", "requirementSourceNeedsReview",
    "searchListItems", "paginateList", "appendPager", "sentenceShredPanel",
    "reqListQuery", "reqListStatus", "reqListPage", "lastMatchOutcome", "tab", "evListQuery", "evListPage", "view",
    statusLine + "\n" + line + "; return requirements;")(
    nodeStub, buttonStub, cardStub, formStub, selectStub, fieldStub, () => {},
    () => {}, () => {}, () => true, () => true, async () => ({}), () => {}, () => {}, submitStub,
    truncate, matchEvidenceOutcome, matchEvidenceMessage, requirementSourceNeedsReview,
    searchListItems, paginateList, pagerStub, () => {},
    "", "", 0, null, "Requirements", "", 0, view);
  return requirements;
}

test("requirements tab labels accepted mappings and human judgement separately (M2)", async () => {
  const requirements = await loadRequirements();
  const parent = makeEl("div");
  const state = {
    grant: false,
    requirements: [{
      id: "req-1", stableId: "REQ-1",
      text: "The bidder must provide three references from similar work.",
      category: "Eligibility", mandatory: "Yes", status: "Compliant", support: "supported",
      trace: { coverage: "supported", coverageSource: "human-confirmed", responseApproval: { status: "approved" } },
      sources: [],
    }],
    evidence: [],
  };
  requirements(parent, state);
  const texts = collectText(parent);
  assert.ok(texts.some((t) => t === "Ready — evidence supported, compliance confirmed, response approved."),
    "status line must name each layer separately when all three hold");
  assert.ok(texts.some((t) => t === "Coverage (derived from evidence): supported"),
    "coverage must be shown as derived from evidence, not as a human judgement");
  assert.ok(!texts.some((t) => t.startsWith("Evidence support: ")),
    "the bare 'Evidence support:' label must not remain");
  assert.ok(!texts.some((t) => t.startsWith("Coverage: ")),
    "the bare 'Coverage:' label must not remain");
  assert.ok(texts.some((t) => t === "Coverage is derived from accepted evidence: supported. Response approval is a button on the drafted section in the Draft tab."),
    "the single Review requirement form must explain where coverage and response approval come from");
  assert.ok(texts.includes("Review requirement"),
    "the single Review requirement form must be present");
});

// --- m3: detached-anchor downloads do not fire in Safari/Firefox. ---------
test("workspace download() attaches the anchor before clicking (m3)", async () => {
  const restore = installDocumentStub();
  try {
    let anchor = null;
    const realNode = (tag, text) => { const el = makeEl(tag, text); if (tag === "a") anchor = el; return el; };
    const source = await workspaceSource();
    const line = source.split("\n").find((l) => l.startsWith("async function download(id){"));
    assert.ok(line, "download() must exist in assets/workspace.mjs");
    const view = { project: { id: "p1" } };
    const api = async () => ({ url: "https://example.invalid/file.pdf", name: "file.pdf" });
    const download = new Function("api", "view", "node", line + "; return download;")(api, view, realNode);
    await download("file-1");
    assert.ok(anchor, "download() must create an anchor");
    assert.deepEqual(anchor.events, ["append", "click", "remove"],
      "anchor must be appended to the document, clicked, then removed");
  } finally {
    restore();
  }
});

test("readiness and amendment report downloads attach the anchor before clicking (m3)", async () => {
  const source = await workspaceSource();
  assert.ok(source.includes("a.download=r.filename;document.body.append(a);a.click();a.remove();"),
    "readiness report download must attach the anchor before clicking");
  assert.ok(source.includes("link.download=r.filename;document.body.append(link);link.click();link.remove();"),
    "amendment report download must attach the anchor before clicking");
});

test("customer-workspace exportReport attaches the anchor before clicking (m3)", async () => {
  const source = await readFile(new URL("assets/customer-workspace.mjs", root), "utf8");
  const line = source.split("\n").find((l) => l.includes("function exportReport(parent,label,value){"));
  assert.ok(line, "exportReport() must exist in assets/customer-workspace.mjs");
  const button = (t, fn) => { const b = makeEl("button", t); b.onclick = () => fn(); return b; };
  const exportReport = new Function("node", "button", line + "; return exportReport;")(nodeStub, button);
  const restore = installDocumentStub();
  try {
    let anchor = null;
    const capturingNode = (tag, text) => { const el = makeEl(tag, text); if (tag === "a") anchor = el; return el; };
    const exportReportWithCapture = new Function("node", "button", line + "; return exportReport;")(capturingNode, button);
    const parent = makeEl("div");
    exportReportWithCapture(parent, "Download bid strategy report", { fit: 80 });
    const btn = parent.children.find((c) => c.tag === "button");
    assert.ok(btn, "exportReport must render a download button");
    btn.onclick();
    assert.ok(anchor, "exportReport must create an anchor");
    assert.deepEqual(anchor.events, ["append", "click", "remove"],
      "anchor must be appended to the document, clicked, then removed");
    // The plain extraction still builds without the capture hook.
    const parent2 = makeEl("div");
    exportReport(parent2, "Download quality audit report", {});
    assert.equal(parent2.children.length, 1);
  } finally {
    restore();
  }
});

// --- m6 / m1: waitJob polling cap and failure message. ----------------------
async function loadWaitJob(api, messages) {
  const source = await workspaceSource();
  const lines = source.split("\n");
  const jobLines = lines.filter((l) =>
    l.startsWith("const JOB_ERROR_LABELS=") ||
    l.startsWith("const jobErrorLabel=") ||
    l.startsWith("const jobFailureMessage="));
  assert.equal(jobLines.length, 3);
  const waitLine = lines.find((l) => l.startsWith("async function waitJob(id){"));
  assert.ok(waitLine, "waitJob() must exist in assets/workspace.mjs");
  const view = { project: { id: "p1" } };
  return new Function("api", "view", "showDraftPreview", "open", "message",
    jobLines.join("\n") + "\n" + waitLine + "; return waitJob;")(
    api, view, () => {}, async () => {}, (t) => messages.push(t));
}

test("waitJob polls for five minutes before giving up (m6)", async (t) => {
  // Node 24 has no tickAsync: drive the mocked 2s sleeps with a microtask
  // yield plus the synchronous tick. The setImmediate race keeps a future
  // regression from hanging the suite on the final await.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let calls = 0;
    const messages = [];
    const waitJob = await loadWaitJob(async () => {
      calls++;
      return { job: { status: "Processing", kind: "draft", attempts: 1 } };
    }, messages);
    const done = waitJob("job-1");
    const step = async () => { await Promise.resolve(); t.mock.timers.tick(2000); };
    // 45 polls = 90 seconds: the old cap. The job must still be polling.
    for (let i = 0; i < 45; i++) await step();
    assert.equal(calls, 46, "after 90s the job is still being polled");
    assert.ok(!messages.some((m) => m.includes("continues in the background")),
      "no background message at 90s");
    for (let i = 0; i < 105; i++) await step();
    await Promise.resolve();
    const finished = await Promise.race([done.then(() => true), new Promise((r) => setImmediate(() => r(false)))]);
    assert.ok(finished, "waitJob must return after 150 polls");
    assert.equal(calls, 150, "150 polls at 2s = 5 minutes");
    assert.ok(messages.some((m) => m === "Job continues in the background after 5 minutes. Use Reload saved version to check its status."),
      "the background message must name the elapsed wait");
  } finally {
    t.mock.timers.reset();
  }
});

test("waitJob failure promises no retry for Cancelled or 3/3 jobs (m1)", async () => {
  const failed = await loadWaitJob(async () => (
    { job: { status: "Failed", kind: "draft", attempts: 3, error_code: "draft_timeout" } }
  ), []);
  await assert.rejects(() => failed("job-1"),
    /No attempts remaining \(3 of 3\)\. Generate a new job instead\./);
  const cancelled = await loadWaitJob(async () => (
    { job: { status: "Cancelled", kind: "draft", attempts: 1, error_code: null } }
  ), []);
  await assert.rejects(() => cancelled("job-1"), /Job Cancelled\. Saved content is unchanged\.$/);
  await assert.rejects(() => cancelled("job-1"), (e) => !e.message.includes("Retry is available below."));
});

// --- m7: Retry/Resume only for the member who requested the job. -----------
const JOB_USER = "user-1";
const OTHER_USER = "user-2";

function jobFixtures() {
  return [
    { id: "job-own", kind: "draft", status: "Failed", attempts: 1, revision: 1, created_at: "2026-12-05T00:00:00Z", requested_by: JOB_USER, result: { sectionId: "sec-1" } },
    { id: "job-other", kind: "draft", status: "Processing", attempts: 1, revision: 1, created_at: "2026-12-05T00:00:00Z", requested_by: OTHER_USER, result: { sectionId: "sec-2" } },
    { id: "job-legacy", kind: "draft", status: "Pending", attempts: 0, revision: 1, created_at: "2026-12-05T00:00:00Z", result: { sectionId: "sec-3" } },
  ];
}

async function loadRecoverableJobs(view) {
  const source = await workspaceSource();
  const lines = source.split("\n");
  const ownLine = lines.find((l) => l.startsWith("const isOwnJob="));
  const fnSrc = extractFunction(source, "function recoverableJobs(parent,s){");
  assert.ok(ownLine, "isOwnJob() must exist in assets/workspace.mjs");
  return new Function("node", "button", "card", "dedupeDraftJobs", "view",
    "jobErrorText", "isNeedsInputOnly", "draftNoTextMessage",
    "canWrite", "mutate", "waitJob", "api", "showDraftPreview", "user",
    ownLine + "\n" + fnSrc + "; return recoverableJobs;")(
    nodeStub, buttonStub, cardStub, dedupeDraftJobs, view,
    () => null, isNeedsInputOnly, draftNoTextMessage,
    () => true, async () => ({}), async () => {}, async () => ({}), () => {}, { id: JOB_USER });
}

test("recoverable jobs show Resume only to the requester (m7)", async () => {
  const view = { jobs: jobFixtures() };
  const recoverableJobs = await loadRecoverableJobs(view);
  const parent = makeEl("div");
  const s = {
    sections: [
      { id: "sec-1", title: "Section one" },
      { id: "sec-2", title: "Section two" },
      { id: "sec-3", title: "Section three" },
    ],
  };
  recoverableJobs(parent, s);
  const buttons = collectButtons(parent).filter((b) => b === "Resume section job");
  assert.equal(buttons.length, 2,
    "Resume appears for the requester's job and for a job with no requested_by, never for another member's job");
});

async function loadExportsPanel(view) {
  const source = await workspaceSource();
  const lines = source.split("\n");
  const ownLine = lines.find((l) => l.startsWith("const isOwnJob="));
  const fnSrc = extractFunction(source, "function exportsPanel(parent,s){");
  assert.ok(ownLine, "isOwnJob() must exist in assets/workspace.mjs");
  return new Function("node", "button", "card", "form", "field", "select", "submit",
    "mutate", "waitJob", "canWrite", "canReview", "view", "checklist", "download",
    "partitionJobs", "dedupeDraftJobs", "jobErrorText", "isNeedsInputOnly", "draftNoTextMessage",
    "truncate", "shortId", "user", "blockerBreakdownLine", "memberLabel", "formatFileSize",
    "sampleBlockers", "sampleBlockerMessage",
    ownLine + "\n" + fnSrc + "; return exportsPanel;")(
    nodeStub, buttonStub, cardStub, formStub, fieldStub, selectStub, submitStub,
    async () => ({}), async () => {}, () => true, () => true, view, () => {}, async () => {},
    partitionJobs, dedupeDraftJobs, () => null, isNeedsInputOnly, draftNoTextMessage,
    truncate, shortId, { id: JOB_USER }, blockerBreakdownLine, memberLabel, formatFileSize,
    () => [], () => "");
}

test("exports job cards show Retry / resume only to the requester (m7)", async () => {
  const view = {
    readiness: { ready: false, blockers: [] },
    files: [],
    jobs: [
      { id: "job-export-other", kind: "export", status: "Failed", attempts: 1, revision: 1, created_at: "2026-12-05T00:00:00Z", requested_by: OTHER_USER, result: {} },
      { id: "job-draft-own", kind: "draft", status: "Failed", attempts: 1, revision: 1, created_at: "2026-12-05T00:00:00Z", requested_by: JOB_USER, result: { sectionId: "sec-1" } },
    ],
  };
  const exportsPanel = await loadExportsPanel(view);
  const parent = makeEl("div");
  const s = { grant: false, requirements: [], sections: [{ id: "sec-1", title: "Section one" }], attachments: [] };
  exportsPanel(parent, s);
  const buttons = collectButtons(parent).filter((b) => b === "Retry / resume job");
  assert.equal(buttons.length, 1, "Retry / resume appears only on the requester's job card");
});

// --- m8: org-filter switch must not leave the old org's project open. ------
test("org-filter change returns to the project list and refreshes client usage (m8)", async () => {
  const source = await workspaceSource();
  const line = source.split("\n").find((l) => l.includes("$('org-filter').onchange"));
  assert.ok(line, "org-filter onchange must exist in assets/workspace.mjs");
  assert.ok(line.includes("showProjects()"), "switching orgs must close the open project and return to the list");
  assert.ok(line.includes("loadClientUsage()"), "switching orgs must refresh client usage");
  assert.ok(!line.includes("run(()=>projects())"), "the list-only refresh must not remain");
});
