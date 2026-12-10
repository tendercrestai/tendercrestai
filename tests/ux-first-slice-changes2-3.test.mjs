import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Changes 2 + 3 (Dec 9, 2026, UX first slice): "Start a proposal" sits at
// the top of the dashboard, above "Your projects", and is never hidden —
// with no organization the Organization field is replaced by an inline
// "Create your organization" field on the same page. Dashboard order is
// proposals first, grants second under a "Grant Mode" heading. Grant
// sections stay visible in this slice: showing them only for orgs with
// grant projects would need new per-org state reads.
const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");

test("dashboard order is proposals first, grants second", async () => {
  const html = await read("workspace.html");
  const dash = html.slice(html.indexOf('<section id="dashboard">'), html.indexOf('<section id="project" hidden>'));
  const order = ["Start a proposal", 'id="next-step"', "Your projects", "Proposal gaps", "Proposal usage", "Grant Mode", "My Grants", "Saved searches", "My answers"];
  const positions = order.map((m) => { const i = dash.indexOf(m); assert.ok(i >= 0, `${m} missing from the dashboard`); return i; });
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), "dashboard sections out of order");
  assert.ok(dash.includes("<h2>Grant Mode</h2>"), "Grant Mode heading missing");
  assert.ok(dash.indexOf("Refer TenderCrest AI to your clients") > dash.indexOf("My answers"), "affiliate paragraph moved above the grant sections");
  assert.ok(dash.includes('tick "Grant project" when you create a project above.'), "grants empty state still says below");
  assert.ok(dash.includes('Tick "Grant project" above when you create one.'), "grant paragraph still says below");
  assert.ok(!dash.includes("then create a private project below"), "project empty state still sends the customer below");
  assert.ok(dash.includes("Start a proposal above; create your organization in the form if you do not have one yet."), "project empty state does not point at the inline form");
});

test("the create form is never hidden and carries the inline org field", async () => {
  const html = await read("workspace.html");
  const js = await read("assets/workspace.mjs");
  assert.ok(!html.includes('<form id="create" hidden'), "create form is hidden in the HTML");
  assert.ok(!js.includes("$('create').hidden="), "create form is still hidden when there is no organization");
  assert.ok(html.includes('<label id="new-organization-label" hidden>Create your organization<input id="new-organization" maxlength="200"'), "inline org field missing from the form");
  assert.ok(html.includes('id="new-organization-website"'), "inline org website field missing from the form");
  assert.ok(html.includes('id="new-organization-capability"'), "inline org capability field missing from the form");
  assert.ok(js.includes("knowledge({action:'bootstrap',name,website:"), "submit does not bootstrap the organization inline with website and capability statement");
  assert.ok(js.includes("renderOrgControls(orgId)"), "submit does not refresh the org controls after inline creation");
  assert.ok(js.includes("if(!name)throw Error('Enter an organization name first.');"), "inline org name is not validated");
  assert.ok(js.includes("Create your organization in the \"Start a proposal\" form above"), "status message still sends the customer to Knowledge base");
  assert.ok(!js.includes("Create an organization in Knowledge base first."), "old Knowledge base detour message remains");
});

test("workspace.css restores the [hidden] rule so hidden org fields actually disappear", async () => {
  const css = await read("assets/workspace.css");
  // Dec 9, 2026 fix: renderOrgControls() hides the inline org labels
  // with .hidden, but label{display:block} overrode the browser's
  // built-in [hidden]{display:none}, so the fields rendered visibly with
  // dead, disabled inputs inside — the same defeat as the consent
  // banner (AGENTS.md). knowledge.css already carries this rule. A
  // fake-DOM test can never catch this: only the stylesheet can, so the
  // assertion lives here, on the CSS text itself. No computed-style
  // check is possible in this suite: it runs in plain node:test with no
  // DOM or browser.
  assert.ok(css.includes("[hidden]{display:none!important}"), "workspace.css lacks the [hidden] rule");
});

function makeSelect() {
  const el = { children: [], options: [], value: "", disabled: false, required: false, hidden: false,
    replaceChildren() { this.children = []; this.options = []; },
    append(o) { this.children.push(o); this.options.push(o); } };
  return el;
}
function extractRenderOrgControls(js) {
  const start = js.indexOf("function renderOrgControls(selectedId){");
  assert.ok(start >= 0, "renderOrgControls missing");
  // The function ends at the first "\n}\n" after its start.
  const end = js.indexOf("\n}\n", start);
  assert.ok(end > start, "renderOrgControls end not found");
  return js.slice(start, end + 3);
}

test("renderOrgControls swaps the select for the inline field with no creatable org", async () => {
  const js = await read("assets/workspace.mjs");
  const src = extractRenderOrgControls(js);
  const runWith = (orgs, selectedId) => {
    const orgSelect = makeSelect();
    const orgLabel = { hidden: false };
    orgSelect.closest = () => orgLabel;
    const newLabel = { hidden: true };
    const newInput = { disabled: true, required: false, value: "Typed Org" };
    // PR2 UX #8 (Dec 9, 2026): website and capability fields toggle with the name field.
    const webLabel = { hidden: true };
    const webInput = { disabled: true, value: "" };
    const capLabel = { hidden: true };
    const capInput = { disabled: true, value: "" };
    const filter = { options: [{ value: "" }], append(o) { this.options.push(o); } };
    const els = { organization: orgSelect, "new-organization-label": newLabel, "new-organization": newInput, "new-organization-website-label": webLabel, "new-organization-website": webInput, "new-organization-capability-label": capLabel, "new-organization-capability": capInput, "org-filter": filter };
    const $ = (id) => els[id];
    let myOrgs = orgs;
    class Option { constructor(text, value) { this.text = text; this.value = value; } }
    const fn = eval(src + "\n;renderOrgControls;");
    fn(selectedId);
    return { orgSelect, orgLabel, newLabel, newInput, webLabel, webInput, capLabel, capInput, filter };
  };
  const org = (id, role, name) => ({ org_id: id, role, kb_organizations: { name } });
  // No orgs at all: select hidden and disabled, inline field live.
  let r = runWith([], undefined);
  assert.equal(r.orgLabel.hidden, true);
  assert.equal(r.orgSelect.disabled, true);
  assert.equal(r.orgSelect.required, false);
  assert.equal(r.newLabel.hidden, false);
  assert.equal(r.newInput.disabled, false);
  assert.equal(r.newInput.required, true);
  assert.equal(r.webLabel.hidden, false);
  assert.equal(r.webInput.disabled, false);
  assert.equal(r.capLabel.hidden, false);
  assert.equal(r.capInput.disabled, false);
  // Viewer-only membership is not creatable either.
  r = runWith([org("o1", "viewer", "Client Org")], undefined);
  assert.equal(r.orgLabel.hidden, true);
  assert.equal(r.newInput.required, true);
  assert.equal(r.webLabel.hidden, false);
  assert.equal(r.capLabel.hidden, false);
  // An owner org: select shown with the org, inline field hidden and disabled.
  r = runWith([org("o1", "owner", "Cedar Consulting")], undefined);
  assert.equal(r.orgLabel.hidden, false);
  assert.equal(r.orgSelect.disabled, false);
  assert.equal(r.orgSelect.required, true);
  assert.equal(r.newLabel.hidden, true);
  assert.equal(r.webLabel.hidden, true);
  assert.equal(r.webInput.disabled, true);
  assert.equal(r.capLabel.hidden, true);
  assert.equal(r.capInput.disabled, true);
  assert.equal(r.newInput.disabled, true);
  assert.deepEqual(r.orgSelect.options.map((o) => o.value), ["o1"]);
  assert.ok(r.filter.options.some((o) => o.value === "o1"), "org filter did not gain the org");
  // After an inline bootstrap the new org is selected and the select is back.
  r = runWith([org("o1", "owner", "Cedar Consulting")], "o1");
  assert.equal(r.orgSelect.value, "o1");
  assert.equal(r.newInput.value, "", "stale inline org name kept after switching back to the select");
});
