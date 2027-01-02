import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = (f) => readFile(new URL('../' + f, import.meta.url), 'utf8');

// GSC Dec 29, 2026: "Video isn't on a watch page", 2 affected videos.
// Same overview.mp4 was embedded on homepage + demo, neither a watch page,
// and no VideoObject existed. Fix: one watch page hosts the video with
// schema; homepage/demo link to it with the poster, no <video> embed.
test('watch page hosts the only video embed with complete VideoObject', async () => {
  const watch = await read('product-overview.html');
  assert.match(watch, /<video[^>]+poster="\/assets\/product-film\/poster\.webp"/);
  assert.match(watch, /<source src="\/assets\/product-film\/overview\.mp4"/);
  const ld = watch.match(/<script type="application\/ld\+json">(.+?)<\/script>/s);
  const schema = JSON.parse(ld[1]);
  assert.equal(schema['@type'], 'VideoObject');
  for (const k of ['name','description','thumbnailUrl','uploadDate','duration','contentUrl'])
    assert.ok(schema[k], k);
  assert.equal(schema.duration, 'PT30S');
  assert.equal(schema.contentUrl, 'https://www.tendercrestai.com/assets/product-film/overview.mp4');
  // No self-referencing embedUrl: embedUrl is for a player embed URL, and
  // pointing it at the watch page itself confused validation (Jan 2, 2027).
  assert.equal(schema.embedUrl, undefined);
  assert.match(watch, /rel="canonical" href="https:\/\/www\.tendercrestai\.com\/product-overview\.html"/);
  // Player is primary in the first mobile viewport: compact heading block.
  assert.match(watch, /@media\(max-width:640px\)\{\.watch-main\{padding:\.75rem 1rem 2rem\}/);
});
test('extensionless watch URL redirects to canonical .html', async () => {
  assert.match(await read('netlify.toml'), /from = "\/product-overview"\s+to = "\/product-overview\.html"\s+status = 301/);
});
test('homepage and demo link to watch page, no video embed', async () => {
  for (const f of ['index.html','demo.html']) {
    const html = await read(f);
    assert.doesNotMatch(html, /<video\b/, f);
    assert.doesNotMatch(html, /overview\.mp4/, f);
    assert.doesNotMatch(html, /VideoObject/, f);
    assert.match(html, /href="\/product-overview\.html"/, f);
    assert.match(html, /\/assets\/product-film\/poster\.webp/, f);
  }
});
test('watch page is built and in sitemap', async () => {
  assert.match(await read('scripts/build-site.mjs'), /"product-overview\.html"/);
  assert.match(await read('sitemap.xml'), /<loc>https:\/\/www\.tendercrestai\.com\/product-overview\.html<\/loc>/);
});
// Dec 29 audit of other GSC/SEO issues folded into PR #162.
test('product and samples have og/twitter images', async () => {
  for (const f of ['product.html','samples.html']) {
    const html = await read(f);
    assert.match(html, /property="og:image"/, f);
    assert.match(html, /name="twitter:card"/, f);
  }
});
test('opportunity lanes have exactly one BreadcrumbList', async () => {
  for (const f of ['opportunities.html','dc-opportunities.html','delaware-opportunities.html','grants-opportunities.html','la-opportunities.html','montgomery-opportunities.html','nyc-opportunities.html','webs-opportunities.html']) {
    const html = await read(f);
    assert.equal((html.match(/"@type":"BreadcrumbList"/g) || []).length, 1, f);
  }
});
test('teardown pages are in sitemap for indexing', async () => {
  const sm = await read('sitemap.xml');
  for (const slug of ['federal-it-services-47-requirements','state-facilities-maintenance-28-requirements','local-professional-services-19-requirements','federal-emergency-generator-replacement-23-requirements'])
    assert.match(sm, new RegExp('/teardowns/' + slug + '</loc>'), slug);
});
