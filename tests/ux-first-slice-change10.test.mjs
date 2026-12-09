import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Change 10 (Dec 9, 2026, UX first slice): "Become a Partner" leaves the
// workspace header nav; My Account (auth.html) is the single settings
// destination linked from the header. The affiliate pitch stays on the
// public site and in Settings; the project "Settings and Billing" tab and
// the Overview reminder forms stay in this slice (their removal/folding
// belongs to the later 7-tab restructure).
const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");

test('"Become a Partner" is absent from the workspace header nav', async () => {
  const html = await read("workspace.html");
  const nav = html.match(/<nav aria-label="Account">.*?<\/nav>/s);
  assert.ok(nav, "workspace header nav missing");
  assert.ok(!nav[0].includes("Become a Partner"), "affiliate pitch still in the workspace header nav");
  assert.ok(!nav[0].includes("/affiliates"), "affiliates link still in the workspace header nav");
  assert.ok(nav[0].includes('<a href="/auth.html">My Account</a>'), "My Account link missing from the workspace header nav");
});

test("the workspace still links account and billing to My Account, not to a project tab", async () => {
  const html = await read("workspace.html");
  const js = await read("assets/workspace.mjs");
  assert.ok(html.includes('<a href="/auth.html">Check emailed-proposal allowance and billing</a>'), "billing link under the project view no longer points at My Account");
  // No workspace link points at the project "Settings and Billing" tab.
  assert.ok(!js.includes("Settings and Billing") || !/href="[^"]*Settings/.test(js), "a settings link still points at the project tab");
});

test('"Become a Partner" stays on the public site', async () => {
  const chrome = await read("scripts/lib/site-chrome.mjs");
  assert.ok(chrome.includes("Become a Partner"), "public site header lost the partner link");
  assert.ok(chrome.includes("/affiliates"), "public site header lost the affiliates link");
  const affiliates = await read("affiliates.html");
  assert.ok(affiliates.includes("Become a Partner"), "affiliates page lost its title");
});
