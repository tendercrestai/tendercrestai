import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// SEO full build (Dec 12, 2026 audit follow-through): /grants landing,
// six new compare pages, guides hub + six guides, three use-case pages,
// deeper shredder, lane FAQs, app-page noindex. Every new route must be
// in the build allowlist, sitemap, netlify rewrites, and internal links,
// with canonical + FAQ schema, and no invented TenderCrest claims.
const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

const NEW = [
  ["grants.html", "/grants"],
  ["compare-deeprfp.html", "/compare/deeprfp"],
  ["compare-1up.html", "/compare/1up"],
  ["compare-instrumentl.html", "/compare/instrumentl"],
  ["compare-autorfp.html", "/compare/autorfp"],
  ["compare-pandadoc.html", "/compare/pandadoc"],
  ["compare-proposify.html", "/compare/proposify"],
  ["guides.html", "/guides"],
  ["guide-compliance-matrix.html", "/guides/compliance-matrix"],
  ["guide-bid-no-bid-checklist.html", "/guides/bid-no-bid-checklist"],
  ["guide-how-to-shred-an-rfp.html", "/guides/how-to-shred-an-rfp"],
  ["guide-nofo-requirements-checklist.html", "/guides/nofo-requirements-checklist"],
  ["guide-section-l-and-m-explained.html", "/guides/section-l-and-m-explained"],
  ["guide-ai-grant-writing-funder-rules.html", "/guides/ai-grant-writing-funder-rules"],
  ["usecase-govcon-small-business.html", "/for/govcon-small-business"],
  ["usecase-nonprofits.html", "/for/nonprofits"],
  ["usecase-spanish-grant-writing.html", "/for/spanish-grant-writing"],
];

test("seo-full: every new page has canonical, FAQ schema, chrome, no invented claims", async () => {
  for (const [file, route] of NEW) {
    const html = await read(file);
    assert.ok(html.includes(`<link rel="canonical" href="https://www.tendercrestai.com${route}">`), file);
    assert.match(html, /"@type":"FAQPage"|"@type": "FAQPage"/, file);
    assert.ok(html.includes("<!-- @site-header -->") && html.includes("<!-- @site-footer -->"), file);
    assert.ok(!/SOC 2|ISO 27001|99\.9% uptime|trusted by \d/i.test(html), file);
    const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)];
    assert.ok(ld.length >= 1, file);
    for (const [, json] of ld) JSON.parse(json);
  }
});

test("seo-full: build allowlist, sitemap, and rewrites cover every new route", async () => {
  const build = await read("scripts/build-site.mjs");
  const sitemap = await read("sitemap.xml");
  const toml = await read("netlify.toml");
  for (const [file, route] of NEW) {
    assert.ok(build.includes(`"${file}"`), `build ${file}`);
    assert.ok(sitemap.includes(`https://www.tendercrestai.com${route}</loc>`), `sitemap ${route}`);
    assert.ok(toml.includes(`from = "${route}"`) && toml.includes(`to = "/${file}"`), `rewrite ${route}`);
  }
  // /grants is the landing page now; the feed keeps its own route.
  assert.ok(!toml.includes('from = "/grants"\n  to = "/opportunities/grants"'));
  assert.ok(toml.includes('from = "/grant"\n  to = "/grants"'));
});

test("seo-full: grants page carries pricing, schema offers, and key links", async () => {
  const html = await read("grants.html");
  assert.match(html, /<title>AI Grant Writing Software[^<]*\$19\/mo \| TenderCrest AI<\/title>/);
  assert.match(html, /"@type":\s*"SoftwareApplication"/);
  for (const price of ["19", "49", "99"]) assert.match(html, new RegExp(`"price":\\s*"${price}"`), price);
  for (const href of ["/opportunities/grants", "/pricing#grants", "/compare/grantable", "/compare/instrumentl", "/tools/shredder"]) {
    assert.ok(html.includes(`href="${href}"`), href);
  }
});

test("seo-full: internal links reach new pages from chrome, hub, shredder, lanes", async () => {
  const chrome = await read("scripts/lib/site-chrome.mjs");
  for (const href of ["/grants", "/guides", "/compare/deeprfp", "/compare/instrumentl", "/for/nonprofits"]) {
    assert.ok(chrome.includes(`'${href}'`), href);
  }
  const hub = await read("compare.html");
  for (const slug of ["deeprfp", "1up", "instrumentl", "autorfp", "pandadoc", "proposify"]) {
    assert.ok(hub.includes(`href="/compare/${slug}"`), slug);
  }
  const shredder = await read("shredder.html");
  assert.match(shredder, /What is a compliance matrix\?/);
  assert.match(shredder, /Sample output \(fictional solicitation\)/);
  assert.ok(shredder.includes('href="/guides/section-l-and-m-explained"'));
  const opp = await read("opportunities.html");
  assert.ok(opp.includes('href="/opportunities/washington"'));
  assert.match(opp, /Washington WEBS bids/);
});

test("seo-full: lane pages have query titles and visible FAQs matching schema", async () => {
  for (const [file, phrase] of [
    ["opportunities.html", "SAM.gov"],
    ["nyc-opportunities.html", "NYC Contract Opportunities"],
    ["grants-opportunities.html", "Grants.gov"],
    ["webs-opportunities.html", "Washington WEBS Bids"],
    ["la-opportunities.html", "Los Angeles RAMP"],
    ["delaware-opportunities.html", "Delaware Open Bids"],
    ["montgomery-opportunities.html", "Montgomery County MD"],
    ["dc-opportunities.html", "DC PASS"],
  ]) {
    const html = await read(file);
    assert.match(html, new RegExp(`<title>[^<]*${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^<]*</title>`), file);
    assert.ok(!html.includes('id="lane-faq-title"'), file + ' duplicate FAQ removed Dec 24');
    assert.ok(html.includes("<details>"), file);
  }
});

test("seo-full: app pages noindexed; robots disallows only the share view", async () => {
  for (const file of ["auth.html", "workspace.html", "knowledge.html", "share.html", "compliance.html", "rfp-upload.html", "ocr.html"]) {
    assert.match(await read(file), /name="robots" content="noindex/, file);
  }
  const robots = await read("robots.txt");
  assert.match(robots, /Disallow: \/share/);
  assert.ok(!/Disallow: \/(workspace|auth|knowledge)/.test(robots), "crawlers must see meta noindex");
  assert.match(robots, /Sitemap: https:\/\/www\.tendercrestai\.com\/sitemap\.xml/);
});

test("seo-full: homepage preloads poster; video stays metadata-only", async () => {
  const home = await read("index.html");
  assert.ok(home.includes('<link rel="preload" as="image" href="/assets/product-film/poster.webp"'));
  assert.match(home, /<video[^>]*preload="metadata"[^>]*poster="\/assets\/product-film\/poster\.webp"/);
});

test("seo-full: shredder matrix export is ungated, copy and schema agree", async () => {
  const shredder = await read("shredder.html");
  assert.match(shredder, /download the full compliance matrix as CSV or XLSX free\. No signup, no email/);
  assert.match(shredder, /Does the full compliance matrix download require an email\?/);
  assert.match(shredder, /downloads as CSV or XLSX with no signup and no email/);
  assert.doesNotMatch(shredder, /requested by email|available by email|emailed full compliance matrix/);
  const client = await read("assets/free-tools.mjs");
  assert.match(client, /requestMatrix\(false\)/);
  assert.match(client, /matrix-download-xlsx/);
  const server = await read("netlify/functions/free-tools.js");
  assert.match(server, /leadStored:false/);
  assert.match(server, /matrixXlsx/);
});
