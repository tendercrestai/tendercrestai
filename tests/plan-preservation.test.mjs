// Selected plan preserved across signup (Dec 27, 2026 E2E audit): pricing
// CTA, then auth signup, then email confirmation, then the account hub
// checkout must keep the same plan, validated against the nine plan ids.
// Also pins the resend-confirmation and existing-email UI on auth.html.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  PLAN_IDS, SELECTED_PLAN_KEY, validPlanId, rememberSelectedPlan,
  selectedPlanId, signupPlan, authDestination, authReturnQuery,
} from "../assets/auth-journey.mjs";

const read = (p) => readFile(new URL("../" + p, import.meta.url), "utf8");
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), map };
}

test("plan ids validate against exactly the nine checkout plans", () => {
  assert.equal(PLAN_IDS.length, 9);
  for (const id of PLAN_IDS) assert.equal(validPlanId(id), id);
  for (const bad of ["", "pro ", "PRO", "//attacker.invalid", "grant-starter-yearly", null, undefined, 42]) {
    assert.equal(validPlanId(bad), null, JSON.stringify(bad));
  }
});

test("pricing click plan is remembered and recalled across signup", () => {
  const storage = fakeStorage();
  assert.equal(rememberSelectedPlan("?mode=signup&next=checkout&plan=grant-plus-annual", storage), "grant-plus-annual");
  assert.equal(storage.map.get(SELECTED_PLAN_KEY), "grant-plus-annual");
  // Later pages in the tab may carry no query at all.
  assert.equal(selectedPlanId("", storage), "grant-plus-annual");
  assert.equal(signupPlan("", storage).id, "grant-plus-annual");
  assert.equal(authDestination("?next=checkout", storage), "/auth.html?plan=grant-plus-annual#checkout");
  // A crafted query or stored value never overrides validation.
  assert.equal(selectedPlanId("?plan=//attacker.invalid", fakeStorage({ [SELECTED_PLAN_KEY]: "evil" })), null);
  assert.equal(rememberSelectedPlan("?plan=evil", storage), "grant-plus-annual", "invalid plan does not clobber the stored one");
});

test("email confirmation return carries the plan even without next", () => {
  assert.equal(authReturnQuery("?mode=signup&plan=growth"), "?next=checkout&plan=growth");
  assert.equal(authReturnQuery("?next=checkout&plan=grant-pro-annual"), "?next=checkout&plan=grant-pro-annual");
  assert.equal(authReturnQuery("", fakeStorage({ [SELECTED_PLAN_KEY]: "enterprise" })), "?next=checkout&plan=enterprise");
  assert.equal(authReturnQuery("?mode=signup"), "");
  assert.equal(authReturnQuery("?next=external&token=secret"), "");
});

test("pricing stores the clicked plan and auth/hub preselect it", async () => {
  const pricing = await read("pricing.html");
  assert.match(pricing, /sessionStorage\.setItem\('tc-selected-plan',plan\)/);
  const auth = await read("auth.html");
  assert.match(auth, /rememberSelectedPlan\(location\.search\)/);
  const hub = await read("assets/customer-hub.mjs");
  assert.match(hub, /selectedPlanId\(globalThis\.location\?\.search\|\|''\)/);
  assert.match(hub, /your selected plan/);
  assert.match(hub, /data-selected-plan/);
});

test("auth offers resend-confirmation and an existing-email path", async () => {
  const auth = await read("auth.html");
  assert.match(auth, /Resend confirmation email/);
  assert.match(auth, /supabase\.auth\.resend\(\{\s*type: "signup"/);
  assert.match(auth, /signupExisting/);
  assert.match(auth, /identities\.length === 0/);
  assert.match(auth, /An account with this email already exists\. Log in instead/);
  // Trial-start copy: the trial starts at checkout, not at account creation.
  assert.doesNotMatch(auth, /trial starts when you create your account/);
  assert.match(auth, /trial starts at Stripe checkout/);
});
