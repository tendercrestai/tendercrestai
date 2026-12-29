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
  for (const k of ['name','description','thumbnailUrl','uploadDate','duration','contentUrl','embedUrl'])
    assert.ok(schema[k], k);
  assert.equal(schema.duration, 'PT30S');
  assert.equal(schema.contentUrl, 'https://www.tendercrestai.com/assets/product-film/overview.mp4');
  assert.equal(schema.embedUrl, 'https://www.tendercrestai.com/product-overview.html');
  assert.match(watch, /rel="canonical" href="https:\/\/www\.tendercrestai\.com\/product-overview\.html"/);
});
test('homepage and demo link to watch page, no video embed', async () => {
  for (const f of ['index.html','demo.html']) {
    const html = await read(f);
    assert.doesNotMatch(html, /<video\b/, f);
    assert.match(html, /href="\/product-overview\.html"/, f);
    assert.match(html, /\/assets\/product-film\/poster\.webp/, f);
  }
});
test('watch page is built and in sitemap', async () => {
  assert.match(await read('scripts/build-site.mjs'), /"product-overview\.html"/);
  assert.match(await read('sitemap.xml'), /<loc>https:\/\/www\.tendercrestai\.com\/product-overview\.html<\/loc>/);
});
