import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { LANES, laneSnapshot, hubSnapshot, esc } from "../scripts/lib/seo-prerender.mjs";

// SEO bundle Dec 24, 2026: opportunities hub + build-time prerender,
// schema/OG/breadcrumb enrichment site-wide, duplicate FAQ removal,
// per-lane how-to-bid content, sitemap/robots honesty.
const root = new URL("../", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");

test("seo-bundle: hub page, route, sitemap, build allowlist, internal links", async () => {
  const hub = await read("opportunities-all.html");
  assert.ok(hub.includes('<link rel="canonical" href="https://www.tendercrestai.com/opportunities/all">'));
  assert.ok(hub.includes("<!-- @seo-hub-snapshot -->"));
  for (const lane of LANES) assert.ok(hub.includes(`href="${lane.route}"`), lane.route);
  assert.ok((await read("sitemap.xml")).includes("https://www.tendercrestai.com/opportunities/all</loc>"));
  assert.ok((await read("netlify.toml")).includes('from = "/opportunities/all"'));
  assert.ok((await read("scripts/build-site.mjs")).includes('"opportunities-all.html"'));
  for (const f of ["index.html", "guides.html", "shredder.html", "bid-check.html", "grants.html"])
    assert.ok((await read(f)).includes("/opportunities/all"), f);
});

test("seo-bundle: lanes have snapshot placeholder, one FAQ, how-to, OG, breadcrumb", async () => {
  for (const lane of LANES) {
    const html = await read(lane.file);
    assert.ok(html.includes("<!-- @seo-snapshot -->"), lane.file);
    assert.ok(!html.includes("lane-faq-title"), `${lane.file} duplicate FAQ`);
    assert.match(html, /<h2>How to (bid|apply)/, lane.file);
    assert.ok(html.includes('property="og:title"'), lane.file);
    assert.ok(html.includes('"BreadcrumbList"'), lane.file);
    assert.ok(html.includes(`<link rel="canonical" href="https://www.tendercrestai.com${lane.route}">`), lane.file);
    assert.ok(!html.includes('"JobPosting"'), lane.file);
  }
});

test("seo-bundle: prerender snapshot renders count, top notices, schema; escapes HTML", () => {
  const data = { total: 6178, checkedAt: "2026-12-24T12:00:00Z",
    items: [{ title: "<script>alert(1)</script> Roof repair", agency: "GSA", posted: "2026-12-23", deadline: "2027-01-10", url: "https://sam.gov/opp/x" }] };
  const out = laneSnapshot(LANES[0], data, "2026-12-24");
  assert.ok(out.includes("6,178 open notices"));
  assert.ok(out.includes("Updated <time datetime=\"2026-12-24\">"));
  assert.ok(!out.includes("<script>alert(1)</script> Roof"));
  assert.ok(out.includes(esc("<script>alert(1)</script> Roof repair")));
  const ld = JSON.parse(out.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  assert.equal(ld["@type"], "CollectionPage");
  assert.equal(ld.dateModified, "2026-12-24");
  assert.equal(ld.mainEntity["@type"], "ItemList");
  // Feed outage fallback still renders freshness, no crash.
  assert.ok(laneSnapshot(LANES[0], null, "2026-12-24").includes("Latest open notices"));
  assert.ok(hubSnapshot(LANES.map(() => null), "2026-12-24").includes("Feed freshness"));
});

test("seo-bundle: site-wide schema, robots, sitemap lastmod scope", async () => {
  for (const f of ["product.html", "consultant.html", "knowledge-base.html", "bid-check.html", "shredder.html"])
    assert.ok((await read(f)).includes('"SoftwareApplication"'), f);
  for (const f of ["guide-compliance-matrix.html", "guide-how-to-shred-an-rfp.html", "guide-nofo-requirements-checklist.html"])
    assert.ok((await read(f)).includes('"Article"'), f);
  const robots = await read("robots.txt");
  assert.ok(robots.includes("Disallow: /share")); assert.ok(!/Disallow: \/(workspace|auth)/.test(robots), "crawlers must see meta noindex");
  const build = await read("scripts/build-site.mjs");
  assert.ok(build.includes("prerenderSeo("));
  assert.ok(!build.includes("replace(/<lastmod>[^<]*<\\/lastmod>/g"), "no uniform lastmod stamp");
  // Every JSON-LD block on key pages parses.
  for (const f of ["index.html", "opportunities-all.html", "opportunities.html", "pricing.html", "grants.html"]) {
    for (const [, json] of (await read(f)).matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)) JSON.parse(json);
  }
});
