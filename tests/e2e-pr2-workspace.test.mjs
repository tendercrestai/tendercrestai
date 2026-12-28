import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");

// PR2 (Dec 9, 2026): proposal-workspace E2E audit fixes. Static UI
// assertions live here alongside the server units whose behavior the
// UI depends on; each test names the finding it covers.

// --- UX #6: seeded sample proposal ---
test("sample proposal is fictional, labelled, and has real sections (UX #6)", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const { sampleProjectState, SAMPLE_TITLE } = require("../netlify/functions/lib/sample-proposal");
  const s = sampleProjectState();
  assert.equal(s.title, SAMPLE_TITLE);
  assert.match(s.title, /\(sample\)/);
  assert.equal(s.sample, true);
  assert.equal(s.requirements.length, 2);
  assert.ok(s.requirements.every((r) => r.stableId && r.stableId.startsWith("REQ-")));
  assert.ok(s.requirements.every((r) => r.status === "Needs Review"));
  assert.deepEqual(s.sections.map((x) => x.title), ["Cover letter", "Executive summary", "Proposed solution", "Relevant experience", "Pricing", "Terms and conditions"]);
  assert.ok(s.sections.some((x) => x.text.includes("Fictional Harbor Borough")));
  // The missing ISO certificate is an honest gap, never invented text.
  assert.ok(s.sections.some((x) => x.text.includes("[NEEDS INPUT: current ISO 27001 certificate")));
  assert.equal(s.evidence.length, 0);
});

test("sampleCreate handler creates the sample through the create RPC (UX #6)", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const P = require("../netlify/functions/proposals");
  const S = require("../netlify/functions/lib/proposal-service");
  const orgId = "22222222-2222-4222-8222-222222222222";
  const userId = "11111111-1111-4111-8111-111111111111";
  const createdId = "33333333-3333-4333-8333-333333333333";
  const origConfig = S.kb.configuration, origAuth = S.kb.authenticate, origRpc = S.rpc;
  const origEnv = process.env.PROPOSAL_WORKSPACE_ENABLED;
  process.env.PROPOSAL_WORKSPACE_ENABLED = "true";
  S.kb.configuration = () => ({});
  S.kb.authenticate = async () => ({ user: { id: userId }, token: "test" });
  let rpcArgs = null;
  S.rpc = async (c, name, args) => { if (name === "create") { rpcArgs = args; return createdId; } return null; };
  try {
    const ev = (body) => ({ httpMethod: "POST", headers: { authorization: "Bearer <redacted>" }, body: JSON.stringify(body) });
    const r = await P.createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(ev({ action: "sampleCreate", orgId }));
    assert.equal(r.statusCode, 200);
    assert.equal(JSON.parse(r.body).id, createdId);
    assert.equal(rpcArgs.p_org, orgId);
    assert.match(rpcArgs.p_title, /\(sample\)/);
    assert.equal(rpcArgs.p_state.sample, true);
    assert.equal(rpcArgs.p_state.requirements.length, 2);
  } finally {
    S.kb.configuration = origConfig; S.kb.authenticate = origAuth; S.rpc = origRpc;
    if (origEnv === undefined) delete process.env.PROPOSAL_WORKSPACE_ENABLED;
    else process.env.PROPOSAL_WORKSPACE_ENABLED = origEnv;
  }
});

// --- Finding #19 (slice E handoff): failed jobs visible on Client usage ---
test("clientUsage lists failed jobs with project, kind, code and time (#19)", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const { aggregateClientUsage } = require("../netlify/functions/lib/client-usage");
  const orgId = "22222222-2222-4222-8222-222222222222";
  const projectId = "44444444-4444-4444-8444-444444444444";
  const orgs = [{ org_id: orgId, role: "owner", kb_organizations: { id: orgId, name: "Client Alpha" } }];
  const projects = [{ id: projectId, org_id: orgId, title: "Alpha RFP" }];
  const jobs = [
    { project_id: projectId, kind: "export", status: "Failed", error_code: "export_failed", created_at: "2026-11-11T10:00:00Z" },
    { project_id: projectId, kind: "draft", status: "Failed", created_at: "2026-11-12T10:00:00Z" },
    { project_id: projectId, kind: "draft", status: "Completed", created_at: "2026-11-10T10:00:00Z" },
  ];
  const { clients } = aggregateClientUsage({ organizations: orgs, projects, jobs });
  assert.equal(clients.length, 1);
  assert.equal(clients[0].jobs.failed, 2);
  assert.equal(clients[0].failedJobs.length, 2);
  assert.deepEqual(clients[0].failedJobs[0], { projectId, projectTitle: "Alpha RFP", kind: "export", errorCode: "export_failed", createdAt: "2026-11-11T10:00:00Z" });
  // A failed job with no code still lists, with a null code for the UI fallback.
  assert.equal(clients[0].failedJobs[1].errorCode, null);
  assert.equal(clients[0].failedTruncated, false);
});

test("clientUsage caps failed jobs per org and flags truncation (#19)", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const { aggregateClientUsage, FAILED_JOBS_PER_ORG } = require("../netlify/functions/lib/client-usage");
  const orgId = "22222222-2222-4222-8222-222222222222";
  const projectId = "44444444-4444-4444-8444-444444444444";
  const orgs = [{ org_id: orgId, role: "owner", kb_organizations: { id: orgId, name: "Client Alpha" } }];
  const projects = [{ id: projectId, org_id: orgId, title: "Alpha RFP" }];
  const jobs = Array.from({ length: 30 }, (_, i) => ({ project_id: projectId, kind: "draft", status: "Failed", error_code: "draft_failed", created_at: "2026-11-" + String(10 + (i % 18)).padStart(2, "0") + "T10:00:00Z" }));
  const { clients } = aggregateClientUsage({ organizations: orgs, projects, jobs });
  assert.equal(clients[0].jobs.failed, 30);
  assert.equal(clients[0].failedJobs.length, FAILED_JOBS_PER_ORG);
  assert.equal(clients[0].failedTruncated, true);
});

test("Client usage card renders the failed-jobs detail (#19)", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("Failed jobs ('+c.jobs.failed+')"), "client usage card must expand to the failed jobs");
  assert.ok(js.includes("jobErrorText({error_code:f.errorCode})"), "failed rows must show the failure reason");
  assert.ok(js.includes("failedTruncated"), "truncation must be surfaced");
});

// --- Slice C B1 fix, preserved verbatim (PR1, e2e/pr1-auth) ---
test("workspace preserves slice C's B1 auth fix verbatim", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("import {resolveAuthChange} from './auth-journey.mjs'"), "resolveAuthChange import missing");
  assert.ok(js.includes("sessionEndReason=null"), "sessionEndReason state missing");
  assert.ok(js.includes("resolveAuthChange(event,s,current,()=>client.auth.getSession())"), "verify-then-gate handler missing");
  assert.ok(js.includes("sessionEndReason==='account-changed'?'Account changed. Reload the workspace.':'Your session ended. Reload the workspace and sign in again.'"), "call() epoch error must read the reason");
  assert.ok(!js.includes("message('Account changed. Sign in and reload.')"), "the old any-event kick message must not come back");
});

// --- PR2 client restructure markers (UX #5, B2, M1, M4, M9, M14, M15, M19) ---
test("workspace has exactly the seven fixed tabs and no flag-renamed names (UX #5)", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("const tabs=['Overview','RFP','Requirements','Evidence','Draft','Review','Send & Track'];"), "seven fixed tabs");
  assert.ok(!js.includes("TAB_LABEL_RENAMES"), "flag-dependent tab renames must be gone");
  assert.ok(js.includes("function draftTab(parent,s)"), "Draft tab missing");
  assert.ok(js.includes("function reviewTab(parent,s)"), "Review tab missing");
  assert.ok(js.includes("function sendTrackTab(parent,s)"), "Send & Track tab missing");
  assert.ok(js.includes("settingsOpen=true;render();"), "settings must open from the project menu, not a tab");
});

test("dashboard loaders run on first load, wizard drops empty rows, single review form (B2, M1, M4)", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("void loadTemplates();void loadContentLibrary();void loadApprovalInbox();"), "B2: templates/library/approvals must load on init");
  assert.ok(js.includes("wiz.recipients=wiz.recipients.filter(r=>r.name.trim()||r.email.trim());"), "M1: empty recipient rows must be dropped before validation");
  assert.ok(js.includes("wiz.recipients.splice(i,1);wiz.error='';draw();"), "M1: removing a row must clear the stale error");
  assert.ok(js.includes("if(lastRow&&!lastRow.name.trim()&&!lastRow.email.trim()){drawRows();"), "M1 root cause (closer fix): Add recipient must not append a blank row while the last row is still blank");
  assert.ok(js.includes("rowEl.querySelector('input[type=\"text\"]')"), "M1 root cause (closer fix): a blocked Add click must focus the blank row's Name field");
  assert.ok(js.includes("form(c,'Review requirement'"), "M4: one Review requirement form per requirement");
  assert.ok(!js.includes("form(c,'Human compliance decision'"), "M4: the old per-requirement compliance form must be gone");
  assert.ok(!js.includes("form(c,'Assess evidence coverage'"), "M4: the old coverage form must be gone");
  assert.ok(js.includes("requirementStatusLine(r)"), "M5: one combined status line per requirement");
});

test("tracking shows share URLs, names dwell sections, stops follow-ups for viewed shares (M9, M19, M5)", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("node('a','Open link')"), "M9: an Open link is required next to Copy link");
  assert.ok(js.includes("created '+new Date(sh.createdAt).toLocaleString())"), "M19: share rows must carry status and creation date");
  assert.ok(js.includes("Follow-ups stopped — the recipient opened the proposal"), "M5: viewed recipients must not show a next run");
  assert.ok(js.includes("a section that is no longer in this proposal"), "M19: missing sections must be named honestly, never as a bare id");
});

test("a wizard send that creates links refreshes the shared-links list live (Dec 9 fix)", async () => {
  const js = await read("assets/workspace.mjs");
  // The "Share as link" form already re-rendered the hub after creating
  // a link; the send wizard did not — its links only appeared after a
  // page reload. tracking() now publishes its re-render and the wizard
  // calls it after a send that created links.
  assert.ok(js.includes("let refreshTrackingHub=null;"), "tracking-hub refresh hook missing");
  assert.ok(js.includes("refreshTrackingHub=drawHub;"), "tracking() must publish its re-render");
  assert.ok(js.includes("if(r.sent.some(x=>x.link)&&refreshTrackingHub)await refreshTrackingHub();"), "wizard send must refresh the hub after creating links");
});

test("bid and intelligence dedupe evidence options and show a score before a report (M14)", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("refsByQuestion"), "M14: bid refs must be grouped by question");
  assert.ok(!js.includes("select(c,'Accepted evidence IDs'"), "M14: the old per-mapping refs select must be gone");
  const cw = await read("assets/customer-workspace.mjs");
  assert.ok(cw.includes("Overall fit from the last bid assessment"), "M14: overall score before a strategy report");
  assert.ok(cw.includes("No overall score yet"), "M14: honest no-score state");
  assert.ok(!cw.includes("'Insufficient information; verify company evidence.'),weight"), "M14: placeholder default reason must be gone from intelligence inputs");
});

test("amendments explain the disabled propose button and reference guidance is honest when off (M15, M6)", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("Tick the sharing consent to enable proposing."), "M15: disabled reason must be visible");
  assert.ok(js.includes("Go to the RFP upload form"), "M15: link to the RFP upload form");
  assert.ok(js.includes("Reference guidance is not enabled on this deployment"), "M6: honest card when the feature is off");
  assert.ok(js.includes("Reference guidance could not be loaded: "), "M6: lookup failures must show inline");
});

test("RFP sentence list is sorted with jump links and the shred table is sorted (M3)", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("button('Open requirement'"), "M3: jump-to-requirement link");
  assert.ok(js.includes("rows.sort((a,b)=>((a.src.page??1e9)-(b.src.page??1e9))||a.ri-b.ri)"), "M3: RFP rows sorted by page then position");
  assert.ok(js.includes(".sort((a,b)=>((a.page??1e9)-(b.page??1e9))||a._i-b._i)"), "M3: shred rows sorted by page then position");
});

test("approvers are checkboxes with an inline error and exports name their contents (B4, M8)", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(js.includes("Choose at least one approver before submitting."), "B4: inline approver error");
  assert.ok(js.includes("box.type='checkbox';box.value=m.user_id;"), "B4: approver checkboxes");
  assert.ok(js.includes("Rendering draft package… This usually takes up to 30 seconds"), "M8: immediate render feedback");
  assert.ok(js.includes("Contents: proposal DOCX, proposal PDF, compliance matrix"), "M8: package contents itemised");
});
