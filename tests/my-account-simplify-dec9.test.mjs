// My Account simplification (Dec 9, 2026): auth.html "My account" is three
// cards — Plan & usage, Email notifications, Quick links — instead of ~7
// blocks on one scrolling page. Nothing is removed, only reorganized or
// collapsed: the headline number + progress bar, the usage history behind
// "N used this period — view", the credit explainer behind "How credits
// work", the hub entries as plain links, and a single primary button
// ("Open Proposal Workspace"). The notification toggles are untouched
// (a separate slice fixes the RPC names they call).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");

// --- auth.html: three cards, everything still present, in order ---------
test("My Account is three cards with every prior capability still present", async () => {
  const html = await read("auth.html");
  assert.equal((html.match(/class="acct-card"/g) || []).length, 3, "exactly three account cards");
  // Scope to the account section: the <style> comment above names the
  // cards too, so indexOf on the whole file would find those first.
  const account = html.slice(html.indexOf('<section id="account"'));
  const at = (s) => { const i = account.indexOf(s); assert.ok(i >= 0, "missing: " + s); return i; };
  // Order proves containment: Plan card holds usage + Stripe portal,
  // Email card holds the notification section, Quick links holds the hub,
  // the one primary button, and the text links; Log out stays last.
  const order = [
    "Plan &amp; usage", 'id="accountUsage"',
    "billing.stripe.com/p/login/dRm9AT6PcaJT44U622dby00",
    "Manage subscription, payment methods and invoices",
    "Email notifications", 'id="notificationPrefs"',
    "Quick links", 'id="customerHub"',
    'id="workspaceBtn">Open Proposal Workspace</button>',
    "Generate an emailed proposal draft", "Upload an RFP for an emailed draft",
    '<a id="knowledgeBtn" href="/knowledge.html">Open Knowledge Base</a>',
    "View plans and trial terms", "Get account or billing help",
    'id="logoutBtn" class="secondary">Log out</button>',
  ];
  let prev = -1;
  for (const s of order) { const i = at(s); assert.ok(i > prev, s + " is out of order"); prev = i; }
  assert.ok(html.includes("<h2>My account</h2>"), "My account heading missing");
  assert.ok(html.includes('"Signed in as: " + user.email'), "signed-in header missing");
  assert.ok(!html.includes('<button id="knowledgeBtn"'), "Open Knowledge Base must be a text link, not a button");
  assert.ok(!html.includes(">Open Knowledge Base</button>"), "Open Knowledge Base button must be gone");
  // The Quick links card keeps exactly one primary button.
  const quickLinks = account.slice(account.indexOf("Quick links"), account.indexOf('<button id="logoutBtn"'));
  assert.equal((quickLinks.match(/<button/g) || []).length, 1, "Quick links must keep exactly one button");
  assert.ok(quickLinks.includes('id="workspaceBtn"'), "that button must be Open Proposal Workspace");
});

test("the login form (signed-out state) is untouched", async () => {
  const html = await read("auth.html");
  for (const s of ['<section id="login" class="hidden">', 'id="loginForm"', 'id="loginEmail"', 'id="loginPassword"', 'id="signupForm"', 'id="forgotForm"', 'id="resetForm"']) {
    assert.ok(html.includes(s), "login form piece missing: " + s);
  }
});

test("the notification toggles keep their exact wiring and error display", async () => {
  const html = await read("auth.html");
  assert.ok(html.includes('call("proposals",{action:"grantReminders"'), "grant alert toggle call site changed");
  assert.ok(html.includes('call("proposals",{action:"proposalFollowups"'), "proposal follow-up toggle call site changed");
  assert.ok(html.includes("grantBox.checked=!grantBox.checked;status.textContent=error.message;"), "grant toggle error path changed");
  assert.ok(html.includes("followBox.checked=!followBox.checked;status.textContent=error.message;"), "follow-up toggle error path changed");
  assert.ok(html.includes("Notification settings could not be loaded: "), "notification load-error path changed");
});

// --- customer-hub.mjs: four hub entries are plain links ----------------
test("the hub entries are plain links; per-item actions stay buttons", async () => {
  const src = await read("assets/customer-hub.mjs");
  for (const label of ["Load proposal history", "Load personal uploads", "Load deletion request status", "Load managed knowledge sources"]) {
    assert.ok(src.includes("link('" + label + "'"), label + " must be a plain link");
    assert.ok(!src.includes("button('" + label + "'"), label + " must not still be a button");
  }
  assert.ok(src.includes("function link(label,fn)"), "link helper missing");
  assert.ok(src.includes("a.className='hub-load-link'"), "hub links must carry the plain-link class");
  for (const label of ["Download retained Word draft", "Check generation status", "Archive knowledge source", "Request deletion of", "Continue to "]) {
    assert.ok(src.includes("button('" + label), label + " action must stay a button");
  }
});

// --- account-usage.mjs: headline, bar, collapsed sections -------------
test("the allowance renders as a headline, a progress bar, and collapsed sections", async () => {
  const src = await read("assets/account-usage.mjs");
  for (const s of ["allowance-headline", "proposals left", "allowance-bar", "progressbar", "How credits work", "used this ", "— view", "Usage history", "Refresh allowance", "View the complete ledger", "This balance covers the emailed AI-draft service", "Pending proposals count toward usage"]) {
    assert.ok(src.includes(s), "account-usage missing: " + s);
  }
  assert.ok(src.includes("trial ends"), "trial headline must say the trial ends, not that it resets");
});

// --- Runtime: the Plan & usage card content with a fake DOM ------------
function makeElement(tag) {
  const el = {
    tagName: tag,
    children: [],
    style: {},
    attributes: {},
    textContent: "",
    hidden: false,
    disabled: false,
    type: "",
    className: "",
    href: "",
    onclick: null,
    parent: null,
    parentNode: null,
    append(...nodes) { for (const n of nodes) { n.parent = el; n.parentNode = el; el.children.push(n); } return el; },
    replaceChildren(...nodes) { el.children = []; for (const n of nodes) { n.parent = el; n.parentNode = el; el.children.push(n); } return el; },
    remove() { const p = el.parentNode; if (!p) return; const i = p.children.indexOf(el); if (i >= 0) p.children.splice(i, 1); el.parent = null; el.parentNode = null; },
    setAttribute(k, v) { el.attributes[k] = String(v); },
    getAttribute(k) { return el.attributes[k] ?? null; },
  };
  return el;
}
globalThis.document = { createElement: (tag) => makeElement(tag) };
const walk = (node, out = []) => { for (const c of node.children) { out.push(c); walk(c, out); } return out; };
const find = (root, pred) => walk(root).find(pred);
const text = (root) => walk(root).map((el) => el.textContent || "").join("\n");

const usage = { plan: "Enterprise ($1,299/mo)", available: true, state: "active", remaining: 58, allowance: 60, used: 2, periodEnd: "2026-12-18T12:00:00.000Z", periodStart: "2026-11-18T12:00:00.000Z", asOf: "2026-12-09T12:00:00.000Z" };
const ledger = { total: 2, hasMore: false, entries: [
  { date: "2026-12-01T10:00:00.000Z", label: "Draft A", status: "Used", inCurrentPeriod: true, reference: "abcdefghij" },
  { date: "2026-12-05T10:00:00.000Z", label: "Draft B", status: "Used", inCurrentPeriod: true, reference: "klmnopqrst" },
] };
globalThis.fetch = async (url) => {
  if (String(url).includes("/account-ledger")) return { ok: true, json: async () => ledger };
  if (String(url).includes("/account-usage")) return { ok: true, json: async () => usage };
  throw new Error("unexpected fetch " + url);
};
const getSession = async () => ({ data: { session: { user: { id: "user-1" }, access_token: "token-1" } } });
const { createAccountUsage } = await import("../assets/account-usage.mjs");

test("allowance headline, bar, and collapsed history render with real values", async () => {
  const container = makeElement("section");
  const accountUsage = createAccountUsage(container, getSession);
  await accountUsage.show({ id: "user-1" });
  for (let i = 0; i < 50 && !text(container).includes("Draft B"); i++) await new Promise((r) => setTimeout(r, 0));
  const all = text(container);
  assert.match(all, /58 of 60 proposals left · resets Dec 18/, "headline must read '58 of 60 proposals left · resets Dec 18'");
  assert.ok(all.includes("Plan: Enterprise ($1,299/mo)"), "plan line missing");
  const bar = find(container, (el) => el.attributes.role === "progressbar");
  assert.ok(bar, "thin progress bar missing");
  assert.equal(bar.attributes["aria-valuemax"], "60");
  assert.equal(bar.attributes["aria-valuenow"], "2");
  assert.equal(bar.children[0].style.width, "3%", "bar fill must track used / allowance");
  const summaries = walk(container).filter((el) => el.tagName === "summary").map((el) => el.textContent);
  assert.ok(summaries.includes("2 used this billing period — view"), "usage history must collapse behind '2 used this billing period — view'");
  assert.ok(summaries.includes("How credits work"), "credit explainer must collapse behind 'How credits work'");
  assert.ok(all.includes("Usage history"), "usage history heading missing");
  assert.ok(all.includes("Draft A") && all.includes("Draft B"), "both ledger entries must stay reachable");
  assert.ok(all.includes("This balance covers the emailed AI-draft service"), "credit explainer paragraphs missing");
  assert.ok(all.includes("Pending proposals count toward usage"), "pending/failed credit rule missing");
  assert.ok(all.includes("Next billing reset:"), "full reset date must stay in the collapsed explainer");
  assert.ok(find(container, (el) => el.tagName === "button" && el.textContent === "Refresh allowance"), "Refresh allowance button missing");
});

test("a trial headline says the trial ends instead of promising a reset", async () => {
  const trial = { ...usage, state: "trial", remaining: 19, allowance: 20, used: 1 };
  globalThis.fetch = async (url) => {
    if (String(url).includes("/account-ledger")) return { ok: true, json: async () => ({ total: 1, hasMore: false, entries: [ledger.entries[0]] }) };
    if (String(url).includes("/account-usage")) return { ok: true, json: async () => trial };
    throw new Error("unexpected fetch " + url);
  };
  const container = makeElement("section");
  const accountUsage = createAccountUsage(container, getSession);
  await accountUsage.show({ id: "user-1" });
  assert.match(text(container), /19 of 20 proposals left · trial ends Dec 18/);
  assert.ok(!text(container).includes("resets Dec 18"), "trial must never promise a reset");
});
