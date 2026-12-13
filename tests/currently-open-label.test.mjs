import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Regression test for the one item PR #101's live verification missed
// (Nov 18, 2026): the project list never showed "Currently open" on the
// open project. The list renders once at init, when lastOpenedId is null,
// and the "All projects" back button called showProjects(), which showed
// the dashboard without re-rendering the list, so the stale init-time
// list was what the user saw on every return. The fix makes
// showProjects() re-render the list. The shipped functions are extracted
// from assets/workspace.mjs and run against stubbed DOM helpers, the same
// pattern as the checklist-labels test: on the old code the list after
// open-then-back still has no "Currently open" label.

const root = new URL("../", import.meta.url);

function makeEl(tag, text) {
  const el = {
    tag, textContent: text ?? '', children: [], dataset: {}, className: '',
    value: '', checked: false, type: '', href: '', rel: '', target: '',
    disabled: false, hidden: false,
    append(...kids) { this.children.push(...kids); return this; },
    appendChild(k) { this.children.push(k); return k; },
    replaceChildren(...kids) { this.children = kids; return this; },
    setAttribute() {}, addEventListener() {}, querySelector() { return null; },
    scrollIntoView() {}, click() {}, select() {},
    onsubmit: null, onclick: null, oninput: null, onchange: null,
  };
  return el;
}

const ALPHA = {id: "aaaaaaaa-1111-1111-1111-111111111111", title: "Alpha project", updated_at: "2026-11-18T10:00:00.000Z"};
const BETA = {id: "bbbbbbbb-2222-2222-2222-222222222222", title: "Beta project", updated_at: "2026-11-17T10:00:00.000Z"};

// Balanced-brace extraction for a function that spans several lines
// (same shape as the amendment-panel test's extractFunction).
function extractFunction(source, startPrefix) {
  const lines = source.split("\n");
  const start = lines.findIndex((l) => l.startsWith(startPrefix));
  assert.ok(start >= 0, startPrefix + " must exist in assets/workspace.mjs");
  if (lines[start].includes("{") && lines[start].trimEnd().endsWith("}")) return lines[start];
  let depth = 0;
  let end = start;
  for (; end < lines.length; end++) {
    for (const ch of lines[end]) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (end > start && depth === 0) break;
  }
  assert.ok(depth === 0, startPrefix + " braces must balance");
  return lines.slice(start, end + 1).join("\n");
}

async function loadHarness() {
  const source = await readFile(new URL("assets/workspace.mjs", root), "utf8");
  const lines = source.split("\n");
  const find = (prefix) => {
    const line = lines.find((l) => l.startsWith(prefix));
    assert.ok(line, prefix + " must exist in assets/workspace.mjs");
    return line;
  };
  const projectsLine = find("async function projects(page=0){");
  const openLine = find("async function open(id){");
  const showProjectsLine = find("function showProjects(){");
  // Dec 10, 2026 (E2E follow-up item 14): deleteProject now takes an
  // optional deleteAnalyses flag and spans several lines, so it is
  // extracted by balanced braces instead of a single line. The
  // analysis-deletion branch only runs when the flag is true, so the
  // default call below never evaluates projectLinkedAnalyses or
  // compliance, which this harness does not provide.
  const deleteLine = extractFunction(source, "async function deleteProject(deleteAnalyses=false){");

  let serverProjects = [ALPHA, BETA];
  let failList = false;
  const calls = [];
  const messages = [];
  const byId = {};
  const $ = (id) => (byId[id] ||= makeEl("div"));
  const api = async (body) => {
    calls.push(body);
    if (body.action === "list") {
      if (failList) throw Error("List failed.");
      return {projects: serverProjects.map((p) => ({...p})), hasMore: false};
    }
    if (body.action === "get") return {project: {id: body.projectId, revision: 1, state: {title: "Alpha project"}}, role: "manager"};
    if (body.action === "delete") {
      serverProjects = serverProjects.filter((p) => p.id !== body.projectId);
      return {};
    }
    throw Error("unexpected action " + body.action);
  };
  const stubs = {
    node: (tag, text) => makeEl(tag, text),
    card: (parent, title) => { const c = makeEl("article", title); parent.append(c); return c; },
    button: (t) => makeEl("button", t),
    api,
    // showProjects() also refreshes the My Grants board; the board loader
    // itself is not under test here, only that returning to the dashboard
    // asks for a refresh.
    loadGrantsBoard: async () => { calls.push({action: 'board'}); },
    // Same for the saved-searches list (Feature 5): showProjects refreshes
    // it alongside the board, and the loader itself is not under test.
    loadSavedSearches: async () => { calls.push({action: 'savedSearches'}); },
    // Same for the My answers list (Feature 6): showProjects refreshes
    // it alongside the board, and the loader itself is not under test.
    loadAnswersLibrary: async () => { calls.push({action: 'answersLibrary'}); },
    // Same for the template gallery and content library (Feature 8) and
    // the approval inbox (Feature 9): showProjects refreshes them
    // alongside the board, and the loaders themselves are not under test.
    loadTemplates: async () => { calls.push({action: 'templates'}); },
    loadContentLibrary: async () => { calls.push({action: 'contentLibrary'}); },
    loadApprovalInbox: async () => { calls.push({action: 'approvalInbox'}); },
    // Same for the dashboard checklist (UX first slice, change 4):
    // showProjects refreshes it alongside the board, and the loader
    // itself is not under test.
    loadDashboardChecklist: async () => { calls.push({action: 'dashboardChecklist'}); },
    // Same for proposal gaps/usage (Dec 12, 2026 clubbed fix):
    // showProjects refreshes them so a deleted project's gap links
    // do not survive the return to the dashboard.
    loadProposalGaps: async () => { calls.push({action: 'proposalGaps'}); },
    loadProposalUsage: async () => { calls.push({action: 'proposalUsage'}); },
    message: (t) => { messages.push(t); },
    render: () => {},
    history: {replaceState() {}},
    location: {pathname: "/workspace.html"},
    window: {scrollTo() {}},
  };
  const fn = new Function("$", "node", "card", "button", "api", "loadGrantsBoard", "loadSavedSearches", "loadAnswersLibrary", "loadTemplates", "loadContentLibrary", "loadApprovalInbox", "loadDashboardChecklist", "loadProposalGaps", "loadProposalUsage", "message",
    "render", "history", "location", "window",
    "let view=null,lastOpenedId=null,projectQuery='',orgFilter='',myOrgs=[],analysis=null;\n"
    + projectsLine + "\n" + openLine + "\n" + showProjectsLine + "\n" + deleteLine + "\n"
    + "return {projects,open,showProjects,deleteProject,getView:()=>view,getLastOpenedId:()=>lastOpenedId};")(
    $, stubs.node, stubs.card, stubs.button, stubs.api, stubs.loadGrantsBoard, stubs.loadSavedSearches, stubs.loadAnswersLibrary, stubs.loadTemplates, stubs.loadContentLibrary, stubs.loadApprovalInbox, stubs.loadDashboardChecklist, stubs.loadProposalGaps, stubs.loadProposalUsage, stubs.message,
    stubs.render, stubs.history, stubs.location, stubs.window);
  return {
    ...fn, byId, calls, messages,
    setFailList: (v) => { failList = v; },
    serverProjects: () => serverProjects,
  };
}

function cards(h) {
  return (h.byId.projects?.children || []).filter((c) => c.tag === "article").map((c) => ({
    title: c.textContent,
    paras: c.children.filter((x) => x.tag === "p").map((x) => x.textContent),
    buttons: c.children.filter((x) => x.tag === "button").map((x) => x.textContent),
  }));
}

test("project list marks the open project after open then back", async () => {
  const h = await loadHarness();
  await h.projects();
  let list = cards(h);
  assert.equal(list.length, 2);
  assert.ok(list.every((c) => !c.paras.includes("Currently open")),
    "no card is marked open before any project is opened");
  assert.ok(list.every((c) => c.buttons.includes("Open project")),
    "both cards offer Open project at init");

  await h.open(ALPHA.id);
  assert.equal(h.getLastOpenedId(), ALPHA.id);
  await h.showProjects();
  assert.ok(h.calls.some((c) => c.action === "board"), "returning to the dashboard refreshes the board");
  assert.ok(h.calls.some((c) => c.action === "savedSearches"), "returning to the dashboard refreshes the saved searches");
  assert.ok(h.calls.some((c) => c.action === "dashboardChecklist"), "returning to the dashboard refreshes the checklist");
  assert.equal(h.byId.dashboard.hidden, false, "dashboard is shown again");
  assert.equal(h.byId.project.hidden, true, "project view is hidden again");
  list = cards(h);
  const alpha = list.find((c) => c.title === "Alpha project");
  const beta = list.find((c) => c.title === "Beta project");
  assert.ok(alpha, "Alpha card is listed");
  assert.ok(alpha.paras.includes("Currently open"),
    "the opened project is marked Currently open after going back");
  assert.ok(alpha.buttons.includes("Reopen project"),
    "the opened project offers Reopen project");
  assert.ok(!beta.paras.includes("Currently open"), "the other project is not marked open");
  assert.ok(beta.buttons.includes("Open project"), "the other project still offers Open project");
});

test("deleteProject re-renders the list without the deleted project", async () => {
  const h = await loadHarness();
  await h.projects();
  await h.open(ALPHA.id);
  await h.deleteProject();
  assert.ok(h.calls.some((c) => c.action === "delete" && c.confirm === "DELETE " + ALPHA.id),
    "the delete call carries its confirmation");
  const list = cards(h);
  assert.equal(list.length, 1, "only the surviving project is listed");
  assert.equal(list[0].title, "Beta project");
  assert.ok(list.every((c) => !c.paras.includes("Currently open")),
    "no card is marked open once the open project is deleted");
  assert.equal(h.messages.at(-1), "Project and its private copies deleted.");
});

test("showProjects surfaces a list failure instead of rejecting", async () => {
  const h = await loadHarness();
  await h.projects();
  h.setFailList(true);
  await h.showProjects();
  assert.equal(h.messages.at(-1), "List failed.");
  assert.equal(h.byId.dashboard.hidden, false, "the dashboard is still shown on a list failure");
});
