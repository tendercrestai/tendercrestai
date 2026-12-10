import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
async function homepage() {
  return readFile(new URL('index.html', root), 'utf8');
}
function section(html, start, end) {
  const a = html.indexOf(start);
  assert.notEqual(a, -1, `missing marker: ${start}`);
  const b = end ? html.indexOf(end, a) : html.length;
  assert.notEqual(b, -1, `missing marker: ${end}`);
  return html.slice(a, b);
}

// Regression tests for the Dec 4, 2026 homepage design PR (branch
// fix/homepage-design-dec4). The homepage is static HTML, so these are
// structural assertions on index.html plus the film module; the visual
// result itself is checked live on the deploy preview.

// --- R1: workspace screenshots in the 4 feature blocks --------------------
test('R1: each of the 4 workflow feature cards shows a real workspace capture', async () => {
  const html = await homepage();
  const grid = section(html, '<div class="feature-grid">', '<div class="workflow" aria-labelledby="proof-title">');
  const cards = [...grid.matchAll(/<div class="feature-card">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
  assert.equal(cards.length, 5, 'feature grid should have 5 cards (4 workflow + Grants)');
  const workflowCards = cards.slice(0, 4);
  const expected = ['feature-evidence.webp', 'feature-review.webp', 'feature-editor.webp', 'feature-export.webp'];
  workflowCards.forEach((card, i) => {
    const img = card.match(/<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/);
    assert.ok(img, `workflow card ${i + 1} has no image`);
    assert.equal(img[1], `/assets/product-film/${expected[i]}`, `workflow card ${i + 1} image`);
    assert.match(img[2], /Fictional/i, `workflow card ${i + 1} alt says the capture is fictional`);
    assert.match(img[2], /workspace/i, `workflow card ${i + 1} alt names the workspace`);
  });
  for (const file of expected) {
    await stat(new URL(`assets/product-film/${file}`, root));
  }
});

// --- R2: film poster + static screenshot fallback --------------------------
test('R2: the film keeps its poster and shows a static screenshot if the video cannot play', async () => {
  const html = await homepage();
  assert.match(html, /<video[^>]+poster="\/assets\/product-film\/poster\.webp"/, 'film video has its poster frame');
  const fallback = html.match(/<img[^>]+class="film-fallback"[^>]*>/);
  assert.ok(fallback, 'film figure has a static fallback image');
  assert.match(fallback[0], /src="\/assets\/product-film\/poster\.webp"/, 'fallback reuses the poster frame');
  assert.match(fallback[0], /\bhidden\b/, 'fallback is hidden until the video fails');
  const filmJs = await readFile(new URL('assets/product-film.mjs', root), 'utf8');
  assert.match(filmJs, /film-fallback/, 'film module knows the fallback image');
  assert.match(filmJs, /fallback\.hidden\s*=\s*false/, 'film module reveals the fallback when the video is unavailable');
});

// --- R3: honest stats strip ------------------------------------------------
test('R3: an honest stats strip sits under the hero with real numbers only', async () => {
  const html = await homepage();
  const strip = section(html, '<section class="stats-strip"', '</section>');
  assert.match(strip, /8/, 'stats strip states the live feed count');
  assert.match(strip, /live feeds/i, 'stats strip names the feeds');
  assert.match(strip, /Free shredder/i, 'stats strip names the free shredder');
  assert.match(strip, /14-day trial/i, 'stats strip states the trial length');
  assert.doesNotMatch(strip, /\d+%|customers|won|saved/i, 'stats strip makes no customer-outcome claim');
});

// --- R4: sources strip ------------------------------------------------------
test('R4: a sources strip names all 8 opportunity feeds', async () => {
  const html = await homepage();
  const strip = section(html, '<section class="sources-strip"', '</section>');
  for (const feed of ['SAM.gov', 'Grants.gov', 'New York City', 'Washington WEBS', 'Los Angeles', 'Delaware', 'Montgomery County MD', 'DC']) {
    assert.ok(strip.includes(feed), `sources strip names ${feed}`);
  }
  assert.match(strip, /not endorsed/i, 'sources strip disclaims endorsement');
});

// --- R5: interactive demo as the primary hero CTA, repeated -----------------
test('R5: the interactive demo is the primary hero CTA and repeats down the page', async () => {
  const html = await homepage();
  const hero = section(html, '<div class="hero-actions">', '</div>');
  const firstLink = hero.match(/<a[^>]+>/);
  assert.ok(firstLink, 'hero has CTA links');
  assert.match(firstLink[0], /href="\/demo\.html#interactive-demo"/, 'first hero CTA is the interactive demo');
  assert.match(firstLink[0], /btn-primary/, 'first hero CTA is the primary button');
  const demoLinks = [...html.matchAll(/href="\/demo\.html#interactive-demo"/g)].length;
  assert.ok(demoLinks >= 5, `demo CTA repeats down the page (found ${demoLinks}, want 5: hero, film, mid-page, after pricing, mobile sticky)`);
  assert.match(html, /<a[^>]+class="[^"]*btn[^"]*"[^>]*href="\/demo\.html#interactive-demo"[^>]*>Then try the interactive demo/, 'film CTA is a button, not a text link');
});

// --- R6: FAQ accordion, one open at a time ----------------------------------
test('R6: the pricing Q&A block is an accordion with one item open at a time', async () => {
  const html = await homepage();
  const faq = section(html, '<div class="faq" id="workspace-access">', '</div>');
  const items = [...faq.matchAll(/<details class="faq-item"[^>]*>\s*<summary>([^<]+)<\/summary>/g)];
  assert.equal(items.length, 4, 'FAQ accordion has the 4 pricing questions');
  for (const question of ['What uses a proposal credit?', 'How do I access the team workspace?', 'Which limits should I plan for?', 'What about seats, emails and retention?']) {
    assert.ok(items.some((m) => m[1] === question), `FAQ has question: ${question}`);
  }
  assert.match(html, /details\.faq-item/, 'page script wires the FAQ accordion');
  assert.match(html, /addEventListener\('toggle'/, 'page script closes other FAQ items on toggle');
});

// --- R8: Most popular highlight + annual note --------------------------------
test('R8: Growth is marked Most popular, Grant Plus is named, and the RFP annual note is present', async () => {
  const html = await homepage();
  const pricing = section(html, '<section id="tab-pricing"', '</section>');
  assert.match(pricing, /Growth Plan<\/div>\s*<p><span class="badge-pill">Most popular<\/span><\/p>/, 'Growth card carries the Most popular badge');
  assert.match(pricing, /Grant Plus is the most popular grant plan/, 'Grant Mode card names Grant Plus as most popular');
  assert.match(pricing, /RFP plans are billed monthly only/, 'pricing carries the RFP monthly-only / grant annual note');
  assert.match(pricing, /Annual billing, saving up to 17%, applies to grant plans/, 'pricing states the up-to-17% grant annual saving');
});

// --- R9: resources strip ------------------------------------------------------
test('R9: a resources strip links the five existing pages', async () => {
  const html = await homepage();
  const strip = section(html, '<section class="resources-strip"', '</section>');
  for (const href of ['/opportunities', '/tools/shredder', '/knowledge.html', '/compliance.html', '/security.html']) {
    assert.ok(strip.includes(`href="${href}"`), `resources strip links ${href}`);
  }
});

// --- R12: mobile QA — tap targets, sticky demo CTA -----------------------------
test('R12: mobile tap targets are at least 44px and a sticky demo CTA shows on mobile only', async () => {
  const html = await homepage();
  // Mobile audit Dec 9, 2026, public #3: the bar now starts with
  // .cta-hidden (it shows only once the hero CTAs have scrolled out of
  // view), so the markup match allows the extra class.
  assert.match(html, /<div class="mobile-sticky-cta( cta-hidden)?"/, 'mobile sticky demo CTA bar exists');
  assert.match(html, /href="\/demo\.html#interactive-demo"[^>]*>Try the interactive demo/, 'sticky bar links the interactive demo');
  const mobile = section(html, '@media(max-width:720px)', '</style>');
  assert.match(mobile, /\.mobile-sticky-cta\s*\{[^}]*display:\s*flex/, 'sticky bar shows on mobile');
  assert.match(mobile, /min-height:\s*44px/, 'mobile tap targets are at least 44px');
  assert.match(html, /\.mobile-sticky-cta\s*\{[^}]*display:\s*none/, 'sticky bar is hidden on desktop');
});
