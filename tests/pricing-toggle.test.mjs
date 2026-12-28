// Pricing annual toggle idempotency (Dec 27, 2026 E2E audit, HIGH):
// Annual, Annual, Monthly used to leave the annual checkout CTA under the
// monthly prices, because setMode saved the current href as the "monthly"
// href on every Annual click. This drives the real inline toggle script
// from pricing.html against a fake DOM built from the real page markup,
// including the authenticated-checkout link rewrite, and asserts the CTA
// plan always matches the displayed prices.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const html = await readFile(new URL("../pricing.html", import.meta.url), "utf8");

// Stripe payment link -> plan id, parsed from the page's own route table.
const routes = {};
for (const m of html.matchAll(/'(https:\/\/buy\.stripe\.com\/[^']+)':'([a-z-]+)'/g)) routes[m[1]] = m[2];
assert.equal(Object.keys(routes).length, 9, "nine pricing checkout routes");

function element(attrs = {}, text = "") {
  const el = {
    attrs: { ...attrs },
    dataset: {},
    textContent: text,
    listeners: {},
    getAttribute(k) { return k in el.attrs ? el.attrs[k] : null; },
    setAttribute(k, v) { el.attrs[k] = String(v); },
    removeAttribute(k) { delete el.attrs[k]; },
    addEventListener(type, fn) { el.listeners[type] = fn; },
    click() { el.listeners.click(); },
  };
  return el;
}

function buildPage() {
  const monthly = element({ "aria-pressed": "true" });
  const annual = element({ "aria-pressed": "false" });
  const priceNums = [...html.matchAll(/class="grant-price-num" data-monthly="([^"]+)" data-annual="([^"]+)">([^<]+)</g)]
    .map((m) => element({ "data-monthly": m[1], "data-annual": m[2] }, m[3]));
  const pricePeriods = [...html.matchAll(/class="grant-price-period" data-monthly="([^"]+)" data-annual="([^"]+)">([^<]+)</g)]
    .map((m) => element({ "data-monthly": m[1], "data-annual": m[2] }, m[3]));
  const ctas = [...html.matchAll(/<a class="button grant-cta" href="([^"]+)" data-monthly-href="([^"]+)" data-annual-href="([^"]+)"/g)]
    .map((m) => element({ href: m[1], "data-monthly-href": m[2], "data-annual-href": m[3] }, "Start 14-day trial"));
  assert.equal(priceNums.length, 3);
  assert.equal(ctas.length, 3);
  const byId = { "grant-monthly": monthly, "grant-annual": annual };
  const document = {
    getElementById: (id) => byId[id] || null,
    querySelectorAll: (sel) => sel === ".grant-price-num" ? priceNums
      : sel === ".grant-price-period" ? pricePeriods
      : sel === ".grant-cta" ? ctas : [],
  };
  const window = {};
  // Mimic the page's authenticated-checkout rewrite: Stripe links become
  // /auth.html?mode=signup&next=checkout&plan=<plan>.
  window.__tcRewriteCheckoutLinks = () => {
    for (const a of ctas) {
      const href = a.getAttribute("href");
      if (href && routes[href]) a.setAttribute("href", "/auth.html?mode=signup&next=checkout&plan=" + routes[href]);
    }
  };
  const script = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)]
    .map((m) => m[1]).find((s) => s.includes("setMode"));
  assert.ok(script, "toggle script present in pricing.html");
  vm.runInNewContext(script, { document, window, console });
  return { monthly, annual, priceNums, pricePeriods, ctas };
}

function ctaPlan(a) {
  const href = a.getAttribute("href") || "";
  if (routes[href]) return routes[href];
  return new URLSearchParams(href.split("?")[1] || "").get("plan");
}
function assertMode(page, mode) {
  const annual = mode === "annual";
  assert.deepEqual(page.priceNums.map((e) => e.textContent),
    annual ? ["$16", "$41", "$82"] : ["$19", "$49", "$99"], mode + " prices displayed");
  assert.deepEqual(page.ctas.map(ctaPlan),
    annual ? ["grant-starter-annual", "grant-plus-annual", "grant-pro-annual"]
           : ["grant-starter", "grant-plus", "grant-pro"],
    mode + " CTA plans match displayed prices");
  assert.equal(page.monthly.getAttribute("aria-pressed"), String(!annual));
  assert.equal(page.annual.getAttribute("aria-pressed"), String(annual));
}

test("Annual, Annual, Monthly leaves monthly CTAs under monthly prices", () => {
  const page = buildPage();
  page.annual.click();
  assertMode(page, "annual");
  page.annual.click(); // the double-click that corrupted the monthly href
  assertMode(page, "annual");
  page.monthly.click();
  assertMode(page, "monthly");
});

test("toggle is idempotent in both directions and across repeats", () => {
  const page = buildPage();
  for (const [button, mode] of [
    [page.monthly, "monthly"], [page.monthly, "monthly"],
    [page.annual, "annual"], [page.annual, "annual"], [page.annual, "annual"],
    [page.monthly, "monthly"], [page.annual, "annual"], [page.monthly, "monthly"],
  ]) {
    button.click();
    assertMode(page, mode);
  }
});

test("a current-plan CTA is never retargeted by the toggle", () => {
  const page = buildPage();
  page.ctas[0].dataset.currentPlan = "true";
  page.ctas[0].setAttribute("href", "/auth.html");
  page.annual.click();
  assert.equal(page.ctas[0].getAttribute("href"), "/auth.html");
  assert.deepEqual(page.ctas.slice(1).map(ctaPlan), ["grant-plus-annual", "grant-pro-annual"]);
  page.monthly.click();
  assert.equal(page.ctas[0].getAttribute("href"), "/auth.html");
});
