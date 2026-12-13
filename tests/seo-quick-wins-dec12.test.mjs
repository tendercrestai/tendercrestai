import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// SEO quick wins (Dec 12, 2026 audit): money-page titles carry the
// category keywords searchers type, compare pages use "alternative"
// framing, non-production Netlify contexts are noindexed, the sitemap
// covers every public page with build-fresh lastmod, and internal
// links reach the compare hub from pricing/product/homepage.
const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("seo: money-page titles carry category keywords", async () => {
  assert.match(await read("index.html"), /<title>AI RFP Response Software for Small Teams \| TenderCrest AI<\/title>/);
  assert.match(await read("pricing.html"), /<title>RFP &amp; Grant Proposal Software Pricing, from \$19\/mo \| TenderCrest AI<\/title>/);
  assert.match(await read("shredder.html"), /<title>Free RFP Shredding Software &amp; Compliance Matrix Tool \| TenderCrest AI<\/title>/);
  assert.match(await read("compare.html"), /<title>RFP Software Comparisons &amp; Alternatives \| TenderCrest AI<\/title>/);
  // Search Console (Dec 12, 2026): compare pages earn impressions for
  // "X pricing" / "X alternatives" queries with zero clicks, so titles
  // lead with that intent. Each page discusses that vendor's pricing
  // model, so the framing is honest.
  for (const [page, name] of [
    ["compare-loopio.html", "Loopio Pricing &amp; Alternatives"],
    ["compare-responsive.html", "Responsive Pricing &amp; Alternatives"],
    ["compare-qvidian.html", "Qvidian Pricing &amp; Alternatives"],
    ["compare-xait.html", "XaitPorter Pricing &amp; Alternatives"],
    ["compare-grantable.html", "Grantable Alternative: Grant Writing Software Pricing &amp; Comparison"],
    ["compare-granted-ai.html", "Granted AI Alternative: Grant Writing Software Pricing &amp; Comparison"],
    ["compare-grantparty.html", "GrantParty Alternative: Grant Writing Software Pricing &amp; Comparison"],
  ]) {
    assert.match(await read(page), new RegExp(`<title>${name}[^<]*\\| TenderCrest AI</title>`), page);
  }
});

test("seo: deploy-preview and branch-deploy contexts are noindexed, production is not", async () => {
  const config = await read("netlify.toml");
  for (const context of ["deploy-preview", "branch-deploy"]) {
    assert.match(config, new RegExp(`\\[\\[context\\.${context}\\.headers\\]\\]\\s+for = "/\\*"\\s+\\[context\\.${context}\\.headers\\.values\\]\\s+X-Robots-Tag = "noindex, nofollow"`), context);
  }
  assert.ok(!config.includes("[context.production.headers]"), "production must stay indexable");
  assert.ok(!/^\[\[headers\]\][^[]*X-Robots-Tag/ms.test(config), "no global X-Robots-Tag header");
  // Clean-URL duplicates 301 to the .html canonical versions.
  for (const name of ["security", "product", "samples", "demo", "privacy", "contact"]) {
    assert.match(config, new RegExp(`from = "/${name}"\\n\\s*to = "/${name}\\.html"\\n\\s*status = 301`), name);
  }
});

test("seo: sitemap covers consultant and knowledge-base; build stamps fresh lastmod", async () => {
  const sitemap = await read("sitemap.xml");
  assert.match(sitemap, /tendercrestai\.com\/consultant<\/loc>/);
  assert.match(sitemap, /tendercrestai\.com\/knowledge-base<\/loc>/);
  const build = await read("scripts/build-site.mjs");
  assert.ok(build.includes(".replace(/<lastmod>[^<]*<\\/lastmod>/g, `<lastmod>${buildDate}</lastmod>`)"));
});

test("seo: grant plans appear in SoftwareApplication offers", async () => {
  const home = await read("index.html");
  for (const [name, price] of [["Grant Starter", "19"], ["Grant Plus", "49"], ["Grant Pro", "99"]]) {
    assert.ok(home.includes(`"name":"${name}","price":"${price}"`), name);
  }
});

test("seo: internal links reach compare pages from pricing, product, homepage, footer", async () => {
  for (const page of ["pricing.html", "product.html"]) {
    const html = await read(page);
    assert.match(html, /href="\/compare\/loopio"/, page);
    assert.match(html, /href="\/compare\/grantable"/, page);
    assert.match(html, /href="\/compare"/, page);
  }
  const home = await read("index.html");
  assert.match(home, /<a href="\/compare" class="nav-portal-link">Compare RFP software<\/a>/);
  assert.match(home, /<a href="\/teardowns" class="nav-portal-link">RFP teardowns<\/a>/);
  const chrome = await read("scripts/lib/site-chrome.mjs");
  assert.match(chrome, /\['Consultant workspace', '\/consultant'\]/);
  assert.match(chrome, /\['Loopio', '\/compare\/loopio'\]/);
});
