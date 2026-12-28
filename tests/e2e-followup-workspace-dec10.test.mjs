import {test, beforeEach, afterEach} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {
  autoSizeTextarea,
  suggestedEvidenceSummary,
  sendReadinessGate,
  projectLinkedAnalyses,
  savedAnalysisLabel,
} from "../assets/ui-helpers.mjs";

// E2E follow-up fixes, Dec 10, 2026 (proposal + grant E2E tests):
// share-link auto-height (2), silent shred-to-project gap (3), paste
// RFP text (5), match suggestions not rendering (9), send wizard on a
// not-ready draft (13), saved analysis surviving project deletion (14),
// company-profile save race (18), "Find evidence" with no visible
// panel (21). Pure helpers are unit-tested; the client wiring is
// covered by static assertions on the shipped source, following the
// existing workspace test pattern; server behavior is tested through
// the proposals and compliance handlers with stubbed services.

const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");
const require = createRequire(import.meta.url);

// --- Item 2: share-link URL auto-height ---------------------------------
test("item 2: autoSizeTextarea sizes from scrollHeight and tolerates a missing element", () => {
  const el = {style: {}, scrollHeight: 132};
  autoSizeTextarea(el);
  assert.equal(el.style.height, "132px");
  const flat = {style: {}, scrollHeight: 0};
  autoSizeTextarea(flat);
  assert.equal(flat.style.height, "auto");
  assert.doesNotThrow(() => autoSizeTextarea(null));
  assert.doesNotThrow(() => autoSizeTextarea({}));
});

test("item 2: both share-link textareas auto-size and the CSS hides the scrollbar", async () => {
  const js = await read("assets/workspace.mjs");
  assert.equal((js.match(/autoSizeTextarea\(input\)/g) || []).length, 1, "create-link textarea auto-sizes");
  assert.equal((js.match(/autoSizeTextarea\(linkInput\)/g) || []).length, 1, "hub textarea auto-sizes");
  assert.match(js, /import \{[^}]*autoSizeTextarea[^}]*\} from '\.\/ui-helpers\.mjs'/, "helper is imported");
  const css = await read("assets/workspace.css");
  const rule = css.match(/textarea\.share-url\{[^}]*\}/);
  assert.ok(rule, ".share-url rule exists");
  assert.match(rule[0], /overflow\s*:\s*hidden/, "no scrollbar on a sized-to-content URL field");
  assert.match(rule[0], /resize\s*:\s*none/);
});

// --- Items 9/21: suggested mappings render inline ------------------------
const REQ = "11111111-1111-4111-8111-111111111111";
const stateWith = (evidence) => ({evidence});

test("items 9/21: suggestedEvidenceSummary lists only decision=suggested mappings for the requirement", () => {
  const state = stateWith([
    {id: "e1", requirementId: REQ, decision: "suggested", kind: "answer", question: "What is our service area?", text: "We serve Los Angeles County."},
    {id: "e2", requirementId: REQ, decision: "suggested", kind: "source", question: "Unapproved source passage: guide.pdf", text: "x".repeat(400)},
    {id: "e3", requirementId: REQ, decision: "accepted", kind: "answer", question: "Accepted answer", text: "Accepted text."},
    {id: "e4", requirementId: "other-req", decision: "suggested", kind: "answer", question: "Other requirement", text: "Other text."},
    {id: "e5", requirementId: REQ, decision: "rejected", kind: "answer", question: "Rejected answer", text: "Rejected text."},
  ]);
  const out = suggestedEvidenceSummary(state, REQ);
  assert.deepEqual(out.map((x) => x.id), ["e1", "e2"]);
  assert.equal(out[0].kind, "approved answer");
  assert.equal(out[1].kind, "source passage");
  assert.equal(out[1].excerpt.length, 300, "long excerpts are capped for the inline summary");
  assert.deepEqual(suggestedEvidenceSummary(state, "missing-req"), []);
  assert.deepEqual(suggestedEvidenceSummary({}, REQ), []);
  assert.deepEqual(suggestedEvidenceSummary(null, REQ), []);
});

test("item 21: Find evidence stays on the Requirements tab and renders the result inline", async () => {
  const js = await read("assets/workspace.mjs");
  const reqFn = js.slice(js.indexOf("function requirements(parent,s){"), js.indexOf("function sentenceShredPanel"));
  assert.ok(reqFn.length > 0, "requirements() found");
  assert.doesNotMatch(reqFn, /if\(outcome\.found\)\{tab='Evidence'/, "no forced jump to the Evidence tab after matching (the Review in Evidence button still offers the jump)");
  assert.match(reqFn, /button\('Find evidence'/, "Find evidence button exists");
  assert.match(reqFn, /suggestedEvidenceSummary\(s,r\.id\)/, "inline suggested summary is rendered");
  assert.match(reqFn, /button\('Review in Evidence'/, "a jump to Evidence is offered, not forced");
  assert.match(reqFn, /No suggested mappings are stored for this requirement right now\./, "empty match state is stated");
});

test("item 9: Match / replace suggestions lists stored suggestions under the outcome", async () => {
  const js = await read("assets/workspace.mjs");
  const evFn = js.slice(js.indexOf("function evidence(parent,s){"), js.indexOf("function bid(parent,s){"));
  assert.ok(evFn.length > 0, "evidence() found");
  assert.match(evFn, /button\('Match \/ replace suggestions'/, "match button exists");
  assert.match(evFn, /Suggested matches \('/, "inline suggested-matches block exists");
  assert.match(evFn, /suggestedEvidenceSummary\(s,r\.id\)/, "summary reads the stored suggested mappings");
  assert.match(evFn, /A re-match replaces unreviewed suggestions/, "the re-match replacement behavior is stated, not silent");
});

// --- Item 13: send-wizard readiness gate ----------------------------------
test("item 13: sendReadinessGate is open only when the checklist and the latest review both pass", () => {
  assert.deepEqual(sendReadinessGate({ready: true, blockers: []}, []), {notReady: false, checklistNotReady: false, reviewNotReady: false, sampleBlocked: false, sampleBlockers: [], blockers: [], verdict: null});
  assert.deepEqual(sendReadinessGate({ready: true, blockers: []}, [{verdict: "Ready to send"}]), {notReady: false, checklistNotReady: false, reviewNotReady: false, sampleBlocked: false, sampleBlockers: [], blockers: [], verdict: "Ready to send"});
  const blocked = sendReadinessGate({ready: false, blockers: ["Mandatory/unclear requirement needs verified evidence: req-1"]}, []);
  assert.equal(blocked.notReady, true);
  assert.equal(blocked.checklistNotReady, true);
  assert.equal(blocked.reviewNotReady, false);
  assert.equal(blocked.blockers.length, 1);
  const reviewed = sendReadinessGate({ready: true, blockers: []}, [{verdict: "Ready to send"}, {verdict: "Not ready for submission"}]);
  assert.equal(reviewed.notReady, true, "the latest review verdict gates even with a resolved checklist");
  assert.equal(reviewed.reviewNotReady, true);
  assert.equal(reviewed.verdict, "Not ready for submission");
  const stale = sendReadinessGate({ready: true, blockers: []}, [{verdict: "Not ready for submission"}, {verdict: "Ready to send"}]);
  assert.equal(stale.notReady, false, "only the latest review run gates");
  assert.equal(sendReadinessGate(null, null).notReady, true, "a missing readiness view never reads as ready");
  // Sample library (Slice 3, Dec 10, 2026): sample content is a hard
  // block on top of the checklist/review gate, with no acknowledgement
  // override - the gate stays closed even when everything else passes.
  const sampled = sendReadinessGate({ready: true, blockers: []}, [], [{type: 'section', label: 'Sample-drafted section - Solution'}]);
  assert.equal(sampled.notReady, true, "sample content closes the gate even with a resolved checklist");
  assert.equal(sampled.sampleBlocked, true);
  assert.equal(sampled.sampleBlockers.length, 1);
  assert.equal(sampled.checklistNotReady, false);
  assert.equal(sampled.reviewNotReady, false);
});

test("item 13: Step 4 lists blockers and disables Send until the acknowledgement is ticked", async () => {
  const js = await read("assets/workspace.mjs");
  const wiz = js.slice(js.indexOf("function sendWizard(parent,s){"), js.indexOf("function pricingCard(parent,s){"));
  assert.ok(wiz.length > 0, "sendWizard() found");
  assert.match(wiz, /sendReadinessGate\(view\.readiness,s\.reviewRuns,view\.project&&view\.project\.state\?sampleBlockers\(view\.project\.state\):\[\]\)/, "gate reads checklist + latest review + sample blockers");
  assert.match(wiz, /Not ready for submission/, "gate card names the verdict");
  assert.match(wiz, /I understand this draft is not ready for submission and want to send it anyway\./, "explicit acknowledgement checkbox");
  assert.match(wiz, /if\(gate\.notReady&&!wiz\.notReadyAck\)sendBtn\.disabled=true;/, "Send is disabled until acknowledged");
  // Sample library (Slice 3, Dec 10, 2026): the sample block is hard -
  // Send stays disabled and no acknowledgement checkbox is offered.
  assert.match(wiz, /if\(gate\.sampleBlocked\)\{sendBtn\.disabled=true;/, "sample content disables Send with no acknowledgement override");
  assert.match(wiz, /cannot be sent as a real proposal\. No acknowledgement can override this block\./, "sample block names itself as un-overridable");
  assert.match(wiz, /wiz\.notReadyAck=false/, "acknowledgement starts unticked");
  assert.match(wiz, /notReadyAck:false/, "wizard state carries the acknowledgement");
  // The emailed-draft workflow itself is untouched: the wizard still
  // sends through proposal-send with recipients, subject and delivery.
  assert.match(wiz, /call\('proposal-send',\{action:'send'/, "send still goes through proposal-send");
});

// --- Item 3: share prompt, honest message ---------------------------------
test("item 3: a completed analysis prompts to share and never claims it is saved in the project", async () => {
  const js = await read("assets/workspace.mjs");
  const rfpFn = js.slice(js.indexOf("function rfp(parent,s){"), js.indexOf("function duplicatePairs(parent,s){"));
  assert.ok(rfpFn.length > 0, "rfp() found");
  assert.match(rfpFn, /Share this analysis with this project/, "unmissable share prompt card");
  assert.match(rfpFn, /They are not in this project yet — share the snapshot below to add them\./, "completion message is honest about the gap");
  assert.doesNotMatch(rfpFn, /message\('Analysis saved\. Review extraction limitations/, "the old 'Analysis saved' message is gone");
  assert.match(rfpFn, /Not now — keep it in Saved analyses/, "dismiss keeps the analysis resumable");
  assert.match(rfpFn, /dismissedSharePrompts\.has\(analysis\.analysis\.id\)/, "dismissal is per analysis");
  assert.match(rfpFn, /analysisSharedWithProject\(\)/, "prompt hides once the analysis is shared");
  assert.match(rfpFn, /requestShare/, "prompt reuses the same share-confirm flow");
});

// --- Item 5: paste RFP text ------------------------------------------------
test("item 5: pasted RFP text becomes a .txt File through the same upload + prepare pipeline", async () => {
  const js = await read("assets/workspace.mjs");
  const rfpFn = js.slice(js.indexOf("function rfp(parent,s){"), js.indexOf("function duplicatePairs(parent,s){"));
  assert.match(rfpFn, /Paste RFP text instead of a file/, "paste form exists on the RFP tab");
  assert.match(rfpFn, /new File\(\[text\],'pasted-rfp\.txt',\{type:'text\/plain'\}\)/, "pasted text is built as a .txt File");
  assert.match(rfpFn, /uploadRfp\(file,\{supabase:client,user,session,currentUser:\(\)=>user\}\)/, "paste reuses uploadRfp");
  assert.match(rfpFn, /compliance\(\{action:'prepare',documentIds:\[docId\]\}\)/, "paste reuses prepare");
  assert.match(rfpFn, /Paste the RFP text first \(at least 20 characters\)\./, "empty paste is rejected");
});

// --- Item 14: saved analyses and project deletion ---------------------------
test("item 14: projectLinkedAnalyses lists the shared, amendment and archived analysis ids, deduped", () => {
  const state = {
    analysis: {id: "a1", documents: [{name: "rfp.pdf"}]},
    amendments: [
      {analysisId: "a2", documentsCompared: [{name: "amendment.pdf"}]},
      {analysisId: "a1", documentsCompared: [{name: "rfp.pdf"}]},
      {analysisId: null, documentsCompared: []},
    ],
    archivedResponses: [{analysisId: "a3"}, {analysisId: "a2"}],
  };
  assert.deepEqual(projectLinkedAnalyses(state), [
    {id: "a1", name: "rfp.pdf"},
    {id: "a2", name: "amendment.pdf"},
    {id: "a3", name: "Earlier shared snapshot"},
  ]);
  assert.deepEqual(projectLinkedAnalyses({}), []);
  assert.deepEqual(projectLinkedAnalyses(null), []);
});

test("item 14: saved-analysis list labels only the analysis this project shared", () => {
  const mine = {id: "a1", status: "Completed", created_at: "2026-12-10T00:00:00.000Z", documents: [{name: "rfp.pdf"}]};
  const other = {id: "a2", status: "Completed", created_at: "2026-12-09T00:00:00.000Z", documents: [{name: "other.pdf"}]};
  assert.match(savedAnalysisLabel(mine, "a1"), /Shared with this project/, "own shared analysis is labelled");
  assert.doesNotMatch(savedAnalysisLabel(other, "a1"), /Shared with this project/, "another analysis claims no linkage");
  assert.match(savedAnalysisLabel({...other, documents: []}, "a1"), /Untitled RFP/, "missing document name falls back");
});

test("item 14: deletion warns about linked analyses and only deletes them when asked", async () => {
  const js = await read("assets/workspace.mjs");
  assert.match(js, /for\(const linked of projectLinkedAnalyses\(view\.project\.state\)\)await compliance\(\{action:'delete',analysisId:linked\.id\}\);/, "deleteProject deletes linked analyses first when asked");
  assert.match(js, /async function deleteProject\(deleteAnalyses=false\)\{/, "deletion defaults to keeping analyses");
  assert.match(js, /Its saved analyses were deleted too\./, "message states when analyses were deleted");
  const cw = await read("assets/customer-workspace.mjs");
  assert.match(cw, /Deleting the project does NOT delete them: they stay in the organization/, "danger zone warns analyses survive");
  assert.match(cw, /Also delete the .* saved analysis/, "opt-in checkbox offers deletion");
  assert.match(cw, /They may also be shared with another project; only tick this if no other project needs them\./, "cross-project sharing is warned");
  assert.match(cw, /ctx\.deleteProject\(linked\.length>0&&deleteAnalysesBox\.checked\)/, "checkbox value reaches deleteProject");
  const compliance = await read("netlify/functions/compliance.js");
  assert.match(compliance, /payload\.action === "delete"/, "compliance delete action exists");
  assert.match(compliance, /rfp_compliance_requirements\?analysis_id=eq\." \+ doomed\.id/, "requirements go with the analysis");
  assert.match(compliance, /rfp_compliance_analyses\?id=eq\." \+ doomed\.id/, "analysis row is deleted");
});

// --- Item 18: profile save + stage save in either order ---------------------
const requireServer = createRequire(import.meta.url);
const S = requireServer("../netlify/functions/lib/proposal-service");
const {createHandler} = requireServer("../netlify/functions/proposals");
const PID = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const PROFILE = {name: "Harborview Community Development", services: "affordable rental housing development", market: "low-income families and seniors", differentiators: "Fictional test applicant"};

let original18, env18, p18, role18, orgRole18;
const event18 = (body) => ({httpMethod: "POST", headers: {authorization: "Bearer test"}, body: JSON.stringify(body)});
const run18 = (body) => createHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})(event18({projectId: PID, ...body}));

beforeEach(() => {
  env18 = {...process.env};
  for (const n of ["WORKSPACE", "EVIDENCE", "BUILDER", "COLLABORATION", "BID"]) process.env["PROPOSAL_" + n + "_ENABLED"] = "true";
  process.env.PROPOSAL_INTELLIGENCE_ENABLED = "true";
  original18 = {};
  for (const key of ["rpc", "project", "members", "db", "workspace", "commit", "notify", "dispatch"]) original18[key] = S[key];
  original18.config = S.kb.configuration;
  original18.auth = S.kb.authenticate;
  S.kb.configuration = () => ({});
  S.kb.authenticate = async () => ({user: {id: PID}, token: "test"});
  role18 = "manager";
  orgRole18 = "owner";
  p18 = {id: PID, org_id: ORG, created_by: PID, revision: 4, evidence_epoch: 0, state: S.core.initial("Fictional", "Fictional", true)};
  S.rpc = async () => PID;
  S.project = async (c, u, x, roles) => {
    if (x !== PID) S.kb.fail(403, "Denied");
    if (roles && !roles.includes(role18)) S.kb.fail(403, "Denied");
    return structuredClone(p18);
  };
  S.members = async () => [{user_id: PID, role: role18, orgRole: orgRole18}];
  S.db = async () => [];
  S.workspace = async (c, u, v) => ({project: v});
  S.commit = async (c, u, old, state) => {
    const saved = {...old, state, revision: old.revision + 1};
    p18 = saved;
    return saved;
  };
  S.notify = async () => {};
  S.dispatch = async () => false;
});
afterEach(() => {
  for (const [k, v] of Object.entries(original18)) {
    if (k === "config") S.kb.configuration = v;
    else if (k === "auth") S.kb.authenticate = v;
    else S[k] = v;
  }
  process.env = env18;
});

test("item 18: profile save then stage save keeps both (grant project)", async () => {
  let r = await run18({action: "companyProfile", revision: 4, evidenceEpoch: 0, profile: PROFILE});
  assert.equal(r.statusCode, 200);
  let state = JSON.parse(r.body).project.state;
  assert.equal(state.profile.name, PROFILE.name);
  assert.equal(state.pipeline.status, "Considering");
  r = await run18({action: "pipeline", revision: 5, evidenceEpoch: 0, status: "Application In Progress", deadline: null, tasks: []});
  assert.equal(r.statusCode, 200);
  state = JSON.parse(r.body).project.state;
  assert.equal(state.pipeline.status, "Application In Progress");
  assert.equal(state.profile.name, PROFILE.name, "stage save keeps the profile");
  assert.equal(state.profile.services, PROFILE.services);
});

test("item 18: stage save then profile save keeps both (grant project)", async () => {
  let r = await run18({action: "pipeline", revision: 4, evidenceEpoch: 0, status: "Application In Progress", deadline: null, tasks: []});
  assert.equal(r.statusCode, 200);
  let state = JSON.parse(r.body).project.state;
  assert.equal(state.pipeline.status, "Application In Progress");
  r = await run18({action: "companyProfile", revision: 5, evidenceEpoch: 0, profile: PROFILE});
  assert.equal(r.statusCode, 200);
  state = JSON.parse(r.body).project.state;
  assert.equal(state.profile.name, PROFILE.name);
  assert.equal(state.pipeline.status, "Application In Progress", "profile save keeps the stage");
});

test("item 18: profile and stage saves verify before confirming, and autosave is serialized", async () => {
  const js = await read("assets/workspace.mjs");
  const stageFn = js.slice(js.indexOf("stageSel.onchange="), js.indexOf("const deadlineInput="));
  assert.ok(stageFn.length > 0, "stage change handler found");
  assert.match(stageFn, /Stage did not stick — the saved project was reloaded\. Pick the stage again\./, "stage save verifies before confirming");
  const cw = await read("assets/customer-workspace.mjs");
  assert.match(cw, /Company profile did not stick — the saved project was reloaded\. Check the fields and save again\./, "profile save verifies before confirming");
  assert.match(cw, /await ctx\.reload\(\);message\('Company profile did not stick/, "mismatch reloads the saved project first");
  const draftFn = js.slice(js.indexOf("async function autosave(){"), js.indexOf("input.oninput="));
  assert.ok(draftFn.length > 0, "autosave found");
  assert.match(draftFn, /await actionQueue\.run\(async\(\)=>\{/, "autosave runs through the action queue");
  assert.doesNotMatch(draftFn, /busy=true/, "autosave no longer holds the busy flag directly");
});

// --- Item 14 (server): compliance analysis delete ---------------------------
const complianceHandler = requireServer("../netlify/functions/compliance").createHandler;
const OWNER = "11111111-1111-4111-8111-111111111111";
const ANALYSIS = "44444444-4444-4444-8444-444444444444";
const originalFetch = global.fetch;
const originalEnv14 = {...process.env};
let deleteCalls, foreignAnalysis;

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-fixture";
  process.env.COMPLIANCE_PREVIEW_ENABLED = "true";
  deleteCalls = [];
  foreignAnalysis = false;
  global.fetch = async (url, options = {}) => {
    const u = new URL(url);
    if (u.pathname === "/auth/v1/user") return Response.json({id: OWNER, email: "owner@example.invalid", email_confirmed_at: "2026-01-01"});
    if (u.pathname === "/rest/v1/rfp_compliance_analyses") {
      if (options.method === "DELETE") {
        deleteCalls.push("analyses");
        return new Response(null, {status: 204});
      }
      return Response.json(foreignAnalysis ? [] : [{id: ANALYSIS, user_id: OWNER, status: "Completed", documents: [], chunks: [], warnings: [], facts: []}]);
    }
    if (u.pathname === "/rest/v1/rfp_compliance_requirements") {
      if (options.method === "DELETE") {
        deleteCalls.push("requirements");
        return new Response(null, {status: 204});
      }
      return Response.json([]);
    }
    throw Error("Unexpected route " + u.pathname);
  };
});
afterEach(() => {
  global.fetch = originalFetch;
  process.env = {...originalEnv14};
});

test("item 14 (server): deleting an owned analysis removes its requirements then the analysis", async () => {
  const r = await complianceHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod: "POST", headers: {authorization: "Bearer test"}, body: JSON.stringify({action: "delete", analysisId: ANALYSIS})});
  assert.equal(r.statusCode, 200);
  assert.deepEqual(JSON.parse(r.body), {deleted: true});
  assert.deepEqual(deleteCalls, ["requirements", "analyses"]);
});

test("item 14 (server): deleting someone else's analysis 404s and deletes nothing", async () => {
  foreignAnalysis = true;
  const r = await complianceHandler({requireEntitlement:async()=>({state:'active'}) /* entitlement gate stub, see entitlement-gating.test.js */})({httpMethod: "POST", headers: {authorization: "Bearer test"}, body: JSON.stringify({action: "delete", analysisId: ANALYSIS})});
  assert.equal(r.statusCode, 404);
  assert.deepEqual(deleteCalls, []);
});
