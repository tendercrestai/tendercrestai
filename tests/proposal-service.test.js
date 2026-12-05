const {test} = require("node:test");
const assert = require("node:assert/strict");
const service = require("../netlify/functions/lib/proposal-service");

// The stored segment keeps the PDF's line breaks; the quoted excerpt has
// them as spaces. Creation-time validation (sourceFor) compares normalized
// text, so such a requirement passes creation and then failed import,
// because verifyAnalysis used a raw includes(). Import must use the same
// normalized comparison.
const segments = [
  {id: "s1", document_id: "doc", page: 4, section: "Section L",
   text: "The vendor shall deliver\nthe vehicle upfit by 30 June 2026.  Two copies are required."},
  {id: "s2", document_id: "doc", page: 5, section: "Section M",
   text: "Technical evaluation weight: 40%."}
];
const documents = [{id: "doc", name: "Fictional RFP", segments}];
const source = (extra = {}) => ({document_id: "doc", segment_id: "s1", page: 4, section: "Section L",
  quote: "The vendor shall deliver the vehicle upfit by 30 June 2026.", ...extra});
const req = (sources, text = "The vendor shall deliver the vehicle upfit.") =>
  ({requirement: text, fingerprint: "fp1", sources});
const analysis = (requirements, docs = documents) => ({requirements, analysis: {documents: docs}});

test("a quote spanning a PDF line break verifies", () => {
  assert.doesNotThrow(() => service.verifyAnalysis(analysis([req([source()])])));
});

test("tabs and repeated whitespace inside the quote do not fail verification", () => {
  const multi = {...segments[0], text: "The vendor shall deliver\n\nthe\tvehicle upfit by 30 June 2026."};
  const docs = [{id: "doc", name: "Fictional RFP", segments: [multi, segments[1]]}];
  assert.doesNotThrow(() => service.verifyAnalysis(analysis([req([source()])], docs)));
});

test("a requirement with two sources verifies when both match", () => {
  const second = {document_id: "doc", segment_id: "s2", page: 5, section: "Section M", quote: "Technical evaluation weight: 40%."};
  assert.doesNotThrow(() => service.verifyAnalysis(analysis([req([source(), second])])));
});

test("a genuinely missing quote still fails, and the error names the requirement", () => {
  assert.throws(
    () => service.verifyAnalysis(analysis([req([source({quote: "Vendor must be ISO certified."})])])),
    (e) => e.status === 409
      && /Requirement 1 \(The vendor shall deliver the vehicle upfit\.\)/.test(e.message)
      && /its quoted text no longer matches the source segment/.test(e.message));
});

test("page and section mismatches still fail with the specific reason", () => {
  assert.throws(
    () => service.verifyAnalysis(analysis([req([source({page: 9})])])),
    (e) => e.status === 409 && /its source page changed/.test(e.message));
  assert.throws(
    () => service.verifyAnalysis(analysis([req([source({section: "Section X"})])])),
    (e) => e.status === 409 && /its source section changed/.test(e.message));
});

test("a missing segment, an empty quote and a requirement with no sources still fail", () => {
  assert.throws(
    () => service.verifyAnalysis(analysis([req([source({segment_id: "missing"})])])),
    (e) => e.status === 409 && /its source segment is missing/.test(e.message));
  assert.throws(
    () => service.verifyAnalysis(analysis([req([source({quote: ""})])])),
    (e) => e.status === 409 && /has no quoted text/.test(e.message));
  assert.throws(
    () => service.verifyAnalysis(analysis([req([])])),
    (e) => e.status === 409 && /has no source/.test(e.message));
});

// The workspace job list is what the client renders its Retry button from,
// so each job must carry requested_by (the worker gates Retry on it).
test("workspace job list selects requested_by for each job", async () => {
  const kb = service.kb;
  const originalDatabase = kb.database, originalRpc = kb.rpc;
  let jobPath;
  kb.database = async (config, path) => {
    if (path.startsWith("pw_jobs")) { jobPath = path; return [{id: "job-1", kind: "draft", revision: 4, status: "Failed", attempts: 3, requested_by: "user-1", result: null, error_code: "x", created_at: "2026-12-05T00:00:00.000Z"}]; }
    if (path.startsWith("pw_members")) return [{user_id: "user-1", role: "manager", email_opt_in: false}];
    if (path.startsWith("kb_memberships")) return [{user_id: "user-1", role: "owner"}];
    return [];
  };
  kb.rpc = async () => [];
  try {
    const p = {id: "11111111-1111-4111-8111-111111111111", org_id: "22222222-2222-4222-8222-222222222222", revision: 4, evidence_epoch: 0, state: service.core.initial("Fictional", "Fictional")};
    const view = await service.workspace({}, {id: "user-1"}, p);
    assert.ok(jobPath.includes("requested_by"), jobPath);
    assert.equal(view.jobs[0].requested_by, "user-1");
  } finally {
    kb.database = originalDatabase; kb.rpc = originalRpc;
  }
});

test("rendered export lookup sees a matching Completed export beyond the latest 30 jobs", async () => {
  const kb = service.kb;
  const originalDatabase = kb.database, originalRpc = kb.rpc;
  const state = service.core.initial("Fictional", "Fictional");
  const hash = service.core.contentHash(state);
  const matching = {id: "job-match", kind: "export", revision: 1, status: "Completed", attempts: 1, requested_by: "user-1",
    result: {contentHash: hash, evidenceEpoch: 0, pages: 7}, error_code: null, created_at: "2026-12-05T00:00:00.000Z"};
  // 30 newer jobs that do not match the current state: drafts, failures,
  // and exports rendered for other states. The old window-only lookup
  // never saw past them, so readiness reported "Render the saved proposal"
  // with a null page count even though a matching export existed.
  const recent = Array.from({length: 30}, (_, i) => ({id: "job-" + i, kind: i % 2 ? "draft" : "export",
    revision: 1, status: i % 3 === 0 ? "Failed" : "Completed", attempts: 1, requested_by: "user-1",
    result: {contentHash: "other-" + i, evidenceEpoch: 0, pages: 1}, error_code: null, created_at: "2026-12-05T00:00:00.000Z"}));
  let exportJobs = [matching];
  kb.database = async (config, path) => {
    if (path.startsWith("pw_jobs") && path.includes("kind=eq.export&status=eq.Completed")) return exportJobs;
    if (path.startsWith("pw_jobs")) return recent;
    if (path.startsWith("pw_members")) return [{user_id: "user-1", role: "manager", email_opt_in: false}];
    if (path.startsWith("kb_memberships")) return [{user_id: "user-1", role: "owner"}];
    return [];
  };
  kb.rpc = async () => [];
  try {
    const p = {id: "11111111-1111-4111-8111-111111111111", org_id: "22222222-2222-4222-8222-222222222222", revision: 1, evidence_epoch: 0, state};
    const view = await service.workspace({}, {id: "user-1"}, p);
    assert.equal(view.readiness.pageCount, 7);
    // With no matching Completed export the page count stays unmeasured.
    exportJobs = [];
    const unrendered = await service.workspace({}, {id: "user-1"}, p);
    assert.equal(unrendered.readiness.pageCount, null);
  } finally {
    kb.database = originalDatabase; kb.rpc = originalRpc;
  }
});
