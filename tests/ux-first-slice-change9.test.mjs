import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Change 9 (Dec 9, 2026, UX first slice): plain-language subtitles under
// each project tab and dashboard section, NOFO expanded where it first
// appears, and UI-only renames: "Shred" -> "Break into requirements" on
// buttons, "Source metadata" -> "Document details", "Bid Intelligence" ->
// "Should we bid?". No behaviour or data-model change; the free-tool
// brand "shredder" stays.
const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");

const TAB_SUBTITLES = {
  Overview: "status, next step, and settings",
  RFP: "Upload your solicitation and see what it asks for.",
  Requirements: "Each requirement, checked against your evidence.",
  Evidence: "Your company facts, checked against each requirement.",
  "Proposal editor": "Write and preview each section of your proposal.",
  "Reference guidance": "Example structures from public guidance",
  Reviews: "Team comments, approvals, and revision history.",
  Readiness: "What still blocks sign-off.",
  Exports: "Download your proposal as DOCX, PDF, or a compliance file.",
  Tracking: "Who opened your shared proposal, and what they did.",
  Amendments: "What changed when the solicitation changed.",
  "Bid assessment": "A scored check of whether this bid is worth pursuing.",
  "Bid Intelligence": "Should we bid?",
  "Compliance and Quality": "An audit of your draft against the requirements.",
  "Source metadata": "Document details:",
  "Settings and Billing": "Plan, billing, and project outcome.",
};

test("dashboard sections each carry a plain-language subtitle", async () => {
  const html = await read("workspace.html");
  for (const [section, text] of [
    ["My Grants", "Grant applications you are tracking, by stage."],
    ["Saved searches", "Grants.gov searches you saved, with a daily alert email."],
    ["My answers", "Approved answers you can reuse in any grant proposal."],
    ["Proposal gaps", "Requirements with no accepted evidence yet."],
    ["Proposal usage", "How your proposals are progressing, per organization."],
    ["Your projects", "Your RFP and grant proposals."],
    ["Client usage", "Proposal activity in organizations you joined."],
    ["Start a proposal", "Create a private project from your RFP or funding opportunity."],
  ]) {
    assert.ok(html.includes(text), `${section} subtitle missing: ${text}`);
    assert.ok(html.includes(`<p class="subtitle">${text}</p>`), `${section} subtitle is not a subtitle paragraph`);
  }
});

test("every project tab has a plain-language subtitle and the tab row shows it", async () => {
  const js = await read("assets/workspace.mjs");
  const html = await read("workspace.html");
  assert.ok(html.includes('<p id="tab-subtitle" class="subtitle"'), "tab subtitle element missing under the tab nav");
  assert.ok(js.includes("TAB_SUBTITLES"), "TAB_SUBTITLES map missing");
  for (const [tab, text] of Object.entries(TAB_SUBTITLES)) {
    assert.ok(js.includes(text), `subtitle for tab ${tab} missing: ${text}`);
  }
  assert.ok(js.includes("$('tab-subtitle').textContent=TAB_SUBTITLES[tab]"), "render does not show the active tab subtitle");
});

test("NOFO is expanded where it first appears", async () => {
  const html = await read("workspace.html");
  const js = await read("assets/workspace.mjs");
  assert.ok(html.includes("Grant project (funding opportunity (NOFO))"), "create-form checkbox still shows bare NOFO");
  assert.ok(!html.includes("Grant project (funding opportunity, NOFO)"), "old create-form checkbox text remains");
  assert.ok(js.includes("Break the funding opportunity (NOFO) into a requirements checklist"), "grant card still says Shred the NOFO");
  assert.ok(js.includes("Start with a funding opportunity (NOFO) upload"), "requirements empty state still shows bare NOFO");
  assert.ok(js.includes("Grant project (funding opportunity (NOFO))"), "branding-form checkbox still shows bare NOFO");
});

test("Bid Intelligence and Source metadata are renamed in the UI only", async () => {
  const js = await read("assets/workspace.mjs");
  const ext = await read("assets/customer-workspace.mjs");
  assert.ok(js.includes("TAB_LABEL_RENAMES={'Bid Intelligence':'Should we bid?','Source metadata':'Document details'}"), "tab rename map missing");
  assert.ok(ext.includes("node('h2','Should we bid?')"), "Bid Intelligence panel heading not renamed");
  assert.ok(!ext.includes("node('h2','Bid Intelligence')"), "old Bid Intelligence heading remains");
  assert.ok(ext.includes("node('h2','Document details')"), "Source metadata panel heading not renamed");
  assert.ok(!ext.includes("node('h2','Source metadata')"), "old Source metadata heading remains");
  assert.ok(ext.includes("form(c,'Document details'"), "source metadata form title not renamed");
  assert.ok(ext.includes("submit(f,'Save document details')"), "source metadata save button not renamed");
  // Internal tab names are unchanged, so navigation and the render dispatch keep working.
  assert.ok(js.includes("'Bid Intelligence','Compliance and Quality','Source metadata','Settings and Billing'"), "internal tab names changed");
  assert.ok(js.includes("'Bid Intelligence':enhancement.intelligence"), "render dispatch no longer uses the internal Bid Intelligence name");
  assert.ok(ext.includes("'Bid Intelligence':'Should we bid?'"), "onboarding Continue button still shows the old tab name");
});

test("'Shred' is renamed to 'Break into requirements' on buttons; the shredder brand stays", async () => {
  const js = await read("assets/workspace.mjs");
  assert.ok(!js.includes("Shred the NOFO"), "workspace still says Shred the NOFO");
  for (const file of [
    "assets/dc-opportunities.mjs",
    "assets/delaware-opportunities.mjs",
    "assets/free-tools.mjs",
    "assets/grants-opportunities.mjs",
    "assets/la-opportunities.mjs",
    "assets/montgomery-opportunities.mjs",
    "assets/nyc-opportunities.mjs",
    "assets/webs-opportunities.mjs",
  ]) {
    const src = await read(file);
    assert.ok(src.includes("Break into requirements"), `${file} missing the renamed button`);
    assert.ok(!src.includes("Shred this"), `${file} still has a Shred this button`);
  }
  const shredder = await read("shredder.html");
  assert.ok(shredder.includes("Break this solicitation into requirements"), "shredder submit button not renamed");
  assert.ok(!shredder.includes("Shred this solicitation"), "old shredder submit button remains");
  assert.ok(shredder.includes("Free RFP Shredder"), "shredder brand name changed");
});
