// Header session state (assets/site-session.mjs): the shared header is
// rendered statically at build time, so it said "Log in" on the pricing
// and shredder pages even while signed in. A stored Supabase session must
// flip it to "My account"; anything else leaves it exactly as built.
import { test } from "node:test";
import assert from "node:assert/strict";

function fakeStorage(entries) {
  const map = new Map(entries);
  const keys = [...map.keys()];
  return {
    length: keys.length,
    key: (i) => keys[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
  };
}
function fakeDoc(link, trial) {
  return {
    querySelector: (sel) =>
      sel === ".site-login-link" ? link : sel === ".site-trial-link" ? trial ?? null : null,
  };
}

const { syncSiteHeaderSessionLink, hasStoredSession } = await import("../assets/site-session.mjs");

test("stored Supabase session flips the header link to My account", () => {
  const link = { textContent: "Log in" };
  const storage = fakeStorage([
    ["sb-vfdwaqgfepvoujprtuww-auth-token", JSON.stringify({ access_token: "eyJ.test", expires_at: 9999999999 })],
  ]);
  assert.equal(syncSiteHeaderSessionLink(fakeDoc(link), storage), true);
  assert.equal(link.textContent, "My account");
});

test("no session token leaves the header as Log in", () => {
  const link = { textContent: "Log in" };
  // E2E audit Dec 9, grants #12: the sync now sets both states, so it
  // returns true whenever a header link was found and set — including
  // the logged-out state. The label itself is unchanged.
  assert.equal(syncSiteHeaderSessionLink(fakeDoc(link), fakeStorage([])), true);
  assert.equal(link.textContent, "Log in");
});

test("unparseable or token-less storage leaves the header as Log in", () => {
  const link = { textContent: "Log in" };
  const bad = fakeStorage([["sb-abc-auth-token", "not json{"]]);
  assert.equal(syncSiteHeaderSessionLink(fakeDoc(link), bad), true);
  const empty = fakeStorage([["sb-abc-auth-token", JSON.stringify({ refresh_token: "x" })]]);
  assert.equal(syncSiteHeaderSessionLink(fakeDoc(link), empty), true);
  assert.equal(link.textContent, "Log in");
});

test("a page without the header link is a no-op", () => {
  const storage = fakeStorage([
    ["sb-abc-auth-token", JSON.stringify({ access_token: "eyJ.test" })],
  ]);
  assert.equal(syncSiteHeaderSessionLink({ querySelector: () => null }, storage), false);
});

test("a signed-in header retargets the trial link to Open workspace", () => {
  const link = { textContent: "Log in" };
  const trial = { textContent: "Start trial", href: "/pricing" };
  const storage = fakeStorage([
    ["sb-vfdwaqgfepvoujprtuww-auth-token", JSON.stringify({ access_token: "eyJ.test", expires_at: 9999999999 })],
  ]);
  assert.equal(syncSiteHeaderSessionLink(fakeDoc(link, trial), storage), true);
  assert.equal(trial.textContent, "Open workspace");
  assert.equal(trial.href, "/workspace.html");
});

test("a signed-out header resets the trial link to Start trial", () => {
  const link = { textContent: "My account" };
  const trial = { textContent: "Open workspace", href: "/workspace.html" };
  // E2E audit Dec 9, grants #12: a page loaded while signed in kept
  // saying "My account" after a sign-out elsewhere. The sync now runs
  // in both directions, so a sign-out resets both links.
  assert.equal(syncSiteHeaderSessionLink(fakeDoc(link, trial), fakeStorage([])), true);
  assert.equal(link.textContent, "Log in");
  assert.equal(trial.textContent, "Start trial");
  assert.equal(trial.href, "/pricing");
});

test("hasStoredSession reads the same stored token the header reads", () => {
  assert.equal(hasStoredSession(fakeStorage([["sb-abc-auth-token", JSON.stringify({ access_token: "eyJ.test" })]])), true);
  assert.equal(hasStoredSession(fakeStorage([])), false);
  assert.equal(hasStoredSession(fakeStorage([["sb-abc-auth-token", "not json{"]])), false);
  assert.equal(hasStoredSession(fakeStorage([["sb-abc-auth-token", JSON.stringify({ refresh_token: "x" })]])), false);
  assert.equal(hasStoredSession(null), false);
});
