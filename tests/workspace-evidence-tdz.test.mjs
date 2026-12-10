import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {truncate, matchEvidenceOutcome, countText, searchListItems, paginateList, pageRangeText, evidenceSupportValue, answerCategory, ANSWER_CATEGORIES} from "../assets/ui-helpers.mjs";

// Regression test for the Nov 18, 2026 Evidence-tab outage: the shipped
// evidence() renderer in assets/workspace.mjs read `t.coverage` in the
// per-requirement summary before `const t = r.trace || {}` was declared,
// throwing `ReferenceError: Cannot access 't' before initialization` on the
// first requirement and leaving the whole tab blank. The workspace module
// cannot be imported in Node (it imports the Supabase client from a CDN),
// so the test extracts the shipped function and runs it against stubbed DOM
// helpers, which is enough to reproduce the TDZ error on the old code and
// prove the fixed code renders.

const root = new URL("../", import.meta.url);

function makeEl(tag, text) {
  const el = {
    tag, textContent: text ?? '', children: [], dataset: {}, className: '',
    value: '', checked: false, type: '', href: '', rel: '', target: '', disabled: false,
    append(...kids) { this.children.push(...kids); return this; },
    appendChild(k) { this.children.push(k); return k; },
    replaceChildren(...kids) { this.children = kids; return this; },
    setAttribute() {}, addEventListener() {}, querySelector() { return null; },
    click() {}, select() {}, onsubmit: null, onclick: null, oninput: null, onchange: null,
  };
  return el;
}

async function loadEvidence() {
  const source = await readFile(new URL("assets/workspace.mjs", root), "utf8");
  // PR2 (Dec 9, 2026): evidence() is multi-line since the M5 grouping
  // and the UX #5 Reference guidance / Document details move, so a
  // single-line grab truncates it mid-expression. Extract by brace depth,
  // stripping string literals (including template literals with their ${}
  // interpolations, whose braces are balanced inside the literal) and
  // line comments first.
  const strip = (s) => s
    .replace(/\/\/.*$/, "")
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, "``");
  const lines = source.split("\n");
  const start = lines.findIndex((l) => l.startsWith("function evidence(parent,s){"));
  assert.ok(start >= 0, "evidence() must exist in assets/workspace.mjs");
  let depth = 0, end = -1;
  for (let i = start; i < lines.length; i++) {
    for (const ch of strip(lines[i])) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (depth === 0 && i > start) { end = i; break; }
  }
  assert.ok(end > start, "evidence() never closes");
  const line = lines.slice(start, end + 1).join("\n");
  // Created selects are kept so tests can assert the values the forms
  // start from (Dec 4 live check, minor (b): a rejected mapping's Support
  // select must start from its own recorded support, not the aggregate).
  const selects = [];
  const stubs = {
    node: (tag, text) => makeEl(tag, text),
    button: (t) => makeEl("button", t),
    card: (parent, title) => { const c = makeEl("article", title); parent.append(c); return c; },
    form: (parent, title) => { const f = makeEl("form"); if (title) f.append(makeEl("h3", title)); parent.append(f); return f; },
    select: (parent, label, values, value) => { const i = makeEl("select"); i.value = value ?? ""; i.options = []; i.label = label; selects.push(i); return i; },
    field: (parent, label, type, value) => { const i = makeEl(type === "textarea" ? "textarea" : "input"); i.value = value ?? ""; return i; },
    sources: () => {},
    canWrite: () => true,
    canReview: () => true,
    mutate: async () => ({}),
    message: () => {},
    render: () => {},
    submit: (f, t) => { f.append(makeEl("button", t)); },
    // The evidence list is searched and paged in place (Nov 18, 2026
    // follow-up fixes); the pager only appends its range line here because
    // the test never clicks Previous/Next.
    appendPager: (container, page) => { container.append(makeEl("p", pageRangeText(page))); },
    // Reusable answers library (Feature 6): the tab warms the org's
    // library cache, offers the picker on grant projects and a Save
    // button on approved-answer mappings. The states under test carry
    // no grant flag and no library entries, so the picker never runs
    // and no newer revision is reported; the stubs only keep the
    // renderer from touching module state the harness does not load.
    view: {project: {org_id: "org-1"}},
    tab: "Evidence",
    libraryCache: {},
    libraryForOrg: async () => [],
    knowledge: async () => ({entries: []}),
    newerLibraryRevision: () => null,
    libraryEntryById: () => null,
    clearLibraryCache: () => {},
  };
  const evidenceFn = new Function("node", "button", "card", "form", "select", "field", "sources",
    "canWrite", "canReview", "mutate", "message", "render", "submit",
    "truncate", "matchEvidenceOutcome", "countText",
    "searchListItems", "paginateList", "appendPager",
    "evListQuery", "evListCoverage", "evListPage", "lastMatchOutcome",
    "evidenceSupportValue",
    "view", "tab", "libraryCache", "libraryForOrg", "knowledge",
    "newerLibraryRevision", "libraryEntryById", "clearLibraryCache",
    "answerCategory", "ANSWER_CATEGORIES",
    "referenceGuidance", "featureFlags", "enhancement",
    line + "; return evidence;")(
    stubs.node, stubs.button, stubs.card, stubs.form, stubs.select, stubs.field,
    stubs.sources, stubs.canWrite, stubs.canReview, stubs.mutate, stubs.message,
    stubs.render, stubs.submit, truncate, matchEvidenceOutcome, countText,
    searchListItems, paginateList, stubs.appendPager, "", "", 0, null,
    evidenceSupportValue,
    stubs.view, stubs.tab, stubs.libraryCache, stubs.libraryForOrg, stubs.knowledge,
    stubs.newerLibraryRevision, stubs.libraryEntryById, stubs.clearLibraryCache,
    answerCategory, ANSWER_CATEGORIES,
    // PR2 UX #5 (Dec 9, 2026): Reference guidance and Document details
    // render inside the Evidence tab; the harness stubs the guidance
    // renderer and keeps the intelligence flag off.
    () => {}, { intelligence: false }, { knowledge: () => {} });
  evidenceFn.selects = selects;
  return evidenceFn;
}

function collectText(el, out = []) {
  if (typeof el.textContent === "string" && el.textContent) out.push(el.textContent);
  for (const c of el.children || []) collectText(c, out);
  return out;
}

test("evidence tab renders and shows trace coverage in each summary", async () => {
  const evidence = await loadEvidence();
  const parent = makeEl("div");
  const state = {
    requirements: [
      {
        id: "r1", stableId: "REQ-1",
        text: "The bidder must provide three references from similar work.",
        trace: { coverage: "supported", coverageSource: "human-confirmed", responseApproval: { status: "approved" } },
        support: "supported",
      },
      {
        id: "r2", stableId: "REQ-2",
        text: "The bidder must submit a price schedule.",
        support: "needs review",
      },
    ],
    evidence: [],
  };
  assert.doesNotThrow(() => evidence(parent, state));
  const texts = collectText(parent);
  assert.ok(texts.some((t) => t === "REQ-1 · supported · The bidder must provide three references from similar work."),
    "summary must show the traced coverage value");
  assert.ok(texts.some((t) => t === "REQ-2 · not-assessed · The bidder must submit a price schedule."),
    "a requirement without a trace must fall back to not-assessed");
  assert.ok(texts.some((t) => t.includes("coverage supported (human-confirmed)")),
    "detail line must show the trace coverage");
});

test("evidence tab renders a suggested mapping and its review note", async () => {
  const evidence = await loadEvidence();
  const parent = makeEl("div");
  const state = {
    requirements: [{
      id: "r1", stableId: "REQ-1",
      text: "The bidder must provide three references from similar work.",
      trace: { coverage: "supported" },
      support: "supported",
    }],
    evidence: [{
      id: "ev1", requirementId: "r1", question: "Past performance references",
      answerId: "ans1", revision: 2, text: "Three references from similar county work.",
      decision: "suggested", citations: [],
    }],
  };
  assert.doesNotThrow(() => evidence(parent, state));
  const texts = collectText(parent);
  // PR2 M5 (Dec 9, 2026): mappings render under Accepted / Suggested /
  // Rejected headings; the mapping UUID is no longer shown and the review
  // note lives in the group heading.
  assert.ok(texts.some((t) => t.includes("Suggested evidence (review before accepting) (1)")),
    "suggested mapping must render under the Suggested heading");
  assert.ok(texts.some((t) => t.includes("Approved answer ans1 · revision 2")),
    "suggested mapping must render its answer identity");
  assert.ok(texts.some((t) => t === "Past performance references"),
    "suggested mapping must render its question");
});

test("evidence review Support starts from each mapping's own support, not the requirement aggregate", async () => {
  const evidence = await loadEvidence();
  const parent = makeEl("div");
  const state = {
    requirements: [{
      id: "r1", stableId: "REQ-1",
      text: "The bidder must provide three references from similar work.",
      trace: { coverage: "supported" },
      // Aggregate is "supported" after another mapping was accepted.
      support: "supported",
    }],
    evidence: [
      {
        id: "ev-rejected", requirementId: "r1", question: "Unapproved source passage: guide.pdf",
        chunkId: "chunk1", kind: "source", text: "Guide passage.",
        decision: "rejected", support: "missing evidence", citations: [],
      },
      {
        id: "ev-accepted", requirementId: "r1", question: "Who are the key personnel?",
        answerId: "ans1", revision: 0, text: "Maria Chen, President and CEO.",
        decision: "accepted", support: "supported", citations: [],
      },
    ],
  };
  assert.doesNotThrow(() => evidence(parent, state));
  const supports = evidence.selects.filter((s) => s.label === "Support").map((s) => s.value);
  // PR2 M5 (Dec 9, 2026): mappings render grouped Accepted, then
  // Suggested, then Rejected, so the accepted mapping's select comes
  // first now; the invariant is unchanged, each select starts from its
  // own recorded support instead of borrowing the aggregate.
  assert.deepEqual(supports, ["supported", "missing evidence"],
    "the rejected mapping must keep its own recorded support instead of borrowing the aggregate");
});
