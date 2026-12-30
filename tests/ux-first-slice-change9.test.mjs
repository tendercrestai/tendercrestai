import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Change 9 (Dec 9, 2026, UX first slice): plain-language subtitles under
// each project tab and dashboard section, NOFO expanded where it first
// appears, and UI-only renames: "Shred" -> "Break into requirements" on
// buttons, "Source metadata" -> "Document details", "Bid Intelligence" ->
// "Should we bid?". No behaviour or data-model change; the free-tool
// brand "shredder" stays.
// PR2 (Dec 9, 2026, UX #5): the 15 tabs became 7 fixed names in workflow
// order (Overview, RFP, Requirements, Evidence, Draft, Review,
// Send & Track). The subtitle map below is the seven-tab version; the
// old tab names and the TAB_LABEL_RENAMES map are gone by design.
const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");

const TAB_SUBTITLES = {
  Overview: "status, next step, and settings at a glance",
  RFP: "Upload your solicitation and see what it asks for. Amendments live here too.",
  Requirements: "Each requirement, checked against your evidence.",
  Evidence: "Your company facts, checked against each requirement. Reference guidance and document details live here.",
  Draft: "Write and preview each section of your proposal.",
  Review: "Team review, approvals, readiness, and should-we-bid: everything that blocks sign-off.",
  "Send & Track": "Send the proposal, share links, follow opens, and download export packages.",
};

test("dashboard sections each carry a plain-language subtitle", async () => {
  const html = await read("workspace.html");
  for (const [section, text] of [
    ["My Grants", "Grant applications you are tracking, by stage."],
    ["Saved searches", "Grants.gov searches you saved, with a daily alert email."],
    ["My answers", "Approved answers you can reuse in any grant proposal."],
    ["Proposal gaps", "Requirements with no accepted evidence yet."],
    ["Proposal usage", "How your proposals are progressing, per organization."],
    ["Your projects", "Your RFP proposals. Grant projects are under the Grants tab above."],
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
  assert.ok(js.includes("$('tab-subtitle').textContent="), "render does not show the active tab subtitle");
  assert.ok(js.includes("TAB_SUBTITLES[tab]"), "render does not read the subtitle from TAB_SUBTITLES");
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

test("the seven fixed tabs replaced the old fifteen; renames survive inside Review and Evidence", async () => {
  const js = await read("assets/workspace.mjs");
  const ext = await read("assets/customer-workspace.mjs");
  // No flag-driven tab names and no rename map: the tab list is fixed.
  assert.ok(js.includes("const tabs=['Overview','RFP','Requirements','Evidence','Draft','Review','Send & Track'];"), "seven fixed tab names missing");
  assert.ok(!js.includes("TAB_LABEL_RENAMES"), "old tab rename map remains");
  assert.ok(!js.includes("'Bid Intelligence'"), "old Bid Intelligence tab name remains in workspace.mjs");
  assert.ok(!js.includes("'Source metadata'"), "old Source metadata tab name remains in workspace.mjs");
  // The plain-language headings live inside the new tabs.
  assert.ok(ext.includes("node('h2','Should we bid?')"), "Review bid panel heading not renamed");
  assert.ok(!ext.includes("node('h2','Bid Intelligence')"), "old Bid Intelligence heading remains");
  assert.ok(ext.includes("node('h2','Document details')"), "Evidence document-details heading not renamed");
  assert.ok(!ext.includes("node('h2','Source metadata')"), "old Source metadata heading remains");
  assert.ok(ext.includes("form(c,'Document details'"), "source metadata form title not renamed");
  assert.ok(ext.includes("submit(f,'Save document details')"), "source metadata save button not renamed");
  // The onboarding Continue button names the new tab.
  assert.ok(ext.includes("'Review':'Review (should we bid?)'"), "onboarding Continue button still shows the old tab name");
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
