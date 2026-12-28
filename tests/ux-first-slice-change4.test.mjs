import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// Change 4 (Dec 9, 2026, UX first slice): the "Your next step" checklist
// renders on the dashboard for every signed-in user until their first
// proposal is sent, regardless of the intelligence flag. Completion still
// reads saved project/org state, never clicks.
// PR2 (Dec 9, 2026, M12 + UX #5): drafting precedes bid review and the
// server returns the seven tab names directly (Draft, Review), so the
// "next" values below are tab names, not the old area names.
const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");
const I = require("../netlify/functions/lib/customer-intelligence");
const C = require("../netlify/functions/lib/proposal-core");
const S = require("../netlify/functions/lib/proposal-service");
const { createHandler } = require("../netlify/functions/proposals");

function fixture() {
  const s = C.initial("Fictional", "Cedar");
  s.requirements = [{ id: "r1", text: "Supplier must provide staff.", category: "Technical", mandatory: "Yes", status: "Compliant", support: "supported", sources: [{ quote: "Supplier must provide staff.", document: "RFP", section: "2" }] }];
  s.sections = [{ id: "s1", title: "Technical response", requirementIds: ["r1"], text: "", revision: 0, status: "approved", unverified: false, claims: [], reviewedRevision: 0 }];
  s.evidence = [{ id: "e1", answerId: "a1", revision: 0, requirementId: "r1", text: "Employee count: 10", question: "Case study staffing", decision: "accepted", stale: false, citations: [{ id: "c1", documentId: "d1", quote: "Employee count: 10", section: "3" }] }];
  return s;
}
const project = (id, state, updated_at) => ({ id, org_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "Fictional", created_at: "2026-12-01T00:00:00.000Z", updated_at, state });

test("dashboard onboarding aggregates saved state across projects and orgs", () => {
  const empty = I.dashboardOnboarding({ orgCount: 0, documents: 0, projects: [], sent: false });
  assert.equal(empty.completed, 0);
  assert.equal(empty.next, "Knowledge Library");
  assert.equal(empty.projectId, null);
  assert.equal(empty.sent, false);
  assert.deepEqual(empty.steps.map((x) => x.done), [false, false, false, false, false]);

  const orgOnly = I.dashboardOnboarding({ orgCount: 1, documents: 0, projects: [], sent: false });
  assert.equal(orgOnly.completed, 1);
  assert.equal(orgOnly.next, "Knowledge Library");

  const withDocs = I.dashboardOnboarding({ orgCount: 1, documents: 2, projects: [], sent: false });
  assert.equal(withDocs.completed, 2);
  assert.equal(withDocs.next, "RFP");

  const s = fixture();
  s.analysis = { id: "analysis" };
  const withRfp = I.dashboardOnboarding({ orgCount: 1, documents: 1, projects: [project("p1", s, "2026-12-08T00:00:00.000Z")], sent: false });
  assert.equal(withRfp.completed, 3);
  assert.equal(withRfp.next, "Draft");
  assert.equal(withRfp.projectId, "p1");

  s.sections[0].text = "Employee count: 10";
  const withDraft = I.dashboardOnboarding({ orgCount: 1, documents: 1, projects: [project("p1", s, "2026-12-08T00:00:00.000Z")], sent: false });
  assert.equal(withDraft.completed, 4);
  assert.equal(withDraft.next, "Review");

  s.strategy = I.strategy(s, 0);
  const done = I.dashboardOnboarding({ orgCount: 1, documents: 1, projects: [project("p1", s, "2026-12-08T00:00:00.000Z")], sent: false });
  assert.equal(done.completed, 5);
  assert.equal(done.next, "Review");

  // A stale strategy (content changed after the report) does not count.
  s.sections[0].text = "Employee count: 20";
  const stale = I.dashboardOnboarding({ orgCount: 1, documents: 1, projects: [project("p1", s, "2026-12-08T00:00:00.000Z")], sent: false });
  assert.equal(stale.steps.find((x) => x.id === "bid").done, false);
  assert.equal(stale.completed, 4);

  // The Continue target is the most recently updated project.
  const s2 = fixture();
  const multi = I.dashboardOnboarding({ orgCount: 1, documents: 1, projects: [project("p1", s, "2026-12-08T00:00:00.000Z"), project("p2", s2, "2026-12-09T00:00:00.000Z")], sent: false });
  assert.equal(multi.projectId, "p2");

  // Sent hides the checklist: via final sign-off, or via a share link.
  const signed = fixture();
  signed.finalApproval = { actor: "u1", contentHash: C.contentHash(signed), createdAt: "2026-12-09T00:00:00.000Z" };
  assert.equal(I.dashboardOnboarding({ orgCount: 1, documents: 1, projects: [project("p1", signed, "2026-12-09T00:00:00.000Z")], sent: true }).sent, true);
  assert.equal(I.dashboardOnboarding({ orgCount: 1, documents: 1, projects: [project("p1", fixture(), "2026-12-09T00:00:00.000Z")], sent: true }).sent, true);
});

// --- Handler-level: the dashboardOnboarding action works with the
// intelligence flag off, and never depends on it. ---
const uid = "11111111-1111-4111-8111-111111111111";
const orgId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let env, original, memberships, projects, docs, shares;
const event = (body) => ({ httpMethod: "POST", headers: { authorization: "Bearer <redacted>" }, body: JSON.stringify(body) });
beforeEach(() => {
  env = { ...process.env };
  for (const n of ["WORKSPACE", "EVIDENCE", "BUILDER", "COLLABORATION", "BID"]) process.env["PROPOSAL_" + n + "_ENABLED"] = "true";
  delete process.env.PROPOSAL_INTELLIGENCE_ENABLED;
  delete process.env.PROPOSAL_REFERENCE_ENABLED;
  original = { config: S.kb.configuration, auth: S.kb.authenticate, rpc: S.rpc, db: S.db, database: S.kb.database };
  S.kb.configuration = () => ({});
  S.kb.authenticate = async (e) => { if (!e.headers.authorization) S.kb.fail(401, "Sign in"); return { user: { id: uid }, token: "test" }; };
  S.rpc = async () => uid;
  S.db = async () => shares;
  S.kb.database = async (config, query) => {
    if (query.includes("kb_memberships")) return memberships;
    if (query.includes("pw_projects")) return projects;
    if (query.includes("kb_documents")) return docs;
    throw new Error("unexpected query: " + query);
  };
  memberships = [{ org_id: orgId, role: "owner" }];
  const s = fixture();
  s.analysis = { id: "analysis" };
  s.sections[0].text = "Employee count: 10";
  s.strategy = I.strategy(s, 0);
  projects = [project(uid, s, "2026-12-09T00:00:00.000Z")];
  docs = [{ id: "d1" }];
  shares = [];
});
afterEach(() => {
  S.kb.configuration = original.config;
  S.kb.authenticate = original.auth;
  S.rpc = original.rpc;
  S.db = original.db;
  S.kb.database = original.database;
  process.env = env;
});

test("dashboardOnboarding action renders with the intelligence flag off", async () => {
  const r = await createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(event({ action: "dashboardOnboarding" }));
  assert.equal(r.statusCode, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.completed, 5);
  assert.equal(body.next, "Review");
  assert.equal(body.sent, false);
  assert.equal(body.projectId, uid);
  assert.deepEqual(body.steps.map((x) => x.id), ["profile", "knowledge", "rfp", "proposal", "bid"]);
});

test("dashboardOnboarding action reports sent when a share link exists, and empty state with no orgs", async () => {
  shares = [{ project_id: uid, first_viewed_at: null }];
  let r = await createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(event({ action: "dashboardOnboarding" }));
  assert.equal(JSON.parse(r.body).sent, true);
  memberships = [];
  projects = [];
  docs = [];
  shares = [];
  r = await createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(event({ action: "dashboardOnboarding" }));
  const body = JSON.parse(r.body);
  assert.equal(body.completed, 0);
  assert.equal(body.next, "Knowledge Library");
  assert.equal(body.projectId, null);
  assert.equal(body.sent, false);
});

test("dashboard checklist is wired in the client without the intelligence flag", async () => {
  const html = await read("workspace.html");
  const js = await read("assets/workspace.mjs");
  assert.ok(html.includes('<section id="next-step" hidden></section>'), "dashboard checklist section missing");
  assert.ok(js.includes("async function loadDashboardChecklist(){"), "loadDashboardChecklist missing");
  assert.ok(js.includes("api({action:'dashboardOnboarding'})"), "dashboard checklist does not call the dashboardOnboarding action");
  assert.ok(js.includes("void loadDashboardChecklist();"), "dashboard checklist is not loaded on dashboard open");
  assert.ok(js.includes("loadDashboardChecklist();loadGrantsBoard()"), "dashboard checklist is not refreshed when returning to the project list");
  assert.ok(js.includes("if(r.sent){host.hidden=true;"), "dashboard checklist does not hide once the first proposal is sent");
  // The loader itself is never gated on the flag; the Continue
  // navigation uses the seven tab names the server returns.
  const loader = js.slice(js.indexOf("async function loadDashboardChecklist(){"), js.indexOf("async function loadClientUsage(){"));
  assert.ok(!loader.includes("featureFlags.intelligence"), "dashboard checklist load is gated on the intelligence flag");
  // The project Overview checklist stays flag-gated; this slice does not turn on the rest.
  assert.ok(js.includes("if(featureFlags.intelligence)enhancement.profile(parent,s);"), "project Overview checklist gating changed");
  // PR2 UX #5: the project tabs are seven fixed names, never flag-gated.
  assert.ok(js.includes("const tabs=['Overview','RFP','Requirements','Evidence','Draft','Review','Send & Track'];"), "project tabs are not the seven fixed names");
});
