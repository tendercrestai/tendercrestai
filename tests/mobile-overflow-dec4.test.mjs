import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
async function homepage() {
  return readFile(new URL('index.html', root), 'utf8');
}
async function pricingCss() {
  return readFile(new URL('assets/public-pages.css', root), 'utf8');
}

// Regression tests for the Dec 4, 2026 mobile-overflow fix (branch
// fix/mobile-overflow-dec4). Archit reported the live homepage on his phone
// showing the feature-block screenshots cut off at both edges.
//
// The Dec 4 homepage-design tests (R12) only asserted that a rule EXISTED
// somewhere in the stylesheet, so they passed while the live page was broken:
// at equal specificity the LATER rule wins, and the homepage-design base
// rules sit after the mobile media query. These tests therefore resolve the
// EFFECTIVE (cascaded) value of each property at a given viewport width, in
// source order, so a rule that loses the cascade fails the test.

// --- Minimal cascade resolver for the single <style> block -----------------
function parseCssRules(cssText) {
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  let i = 0;
  const len = text.length;
  function parseBlock(maxWidth, end) {
    while (i < end) {
      const open = text.indexOf('{', i);
      if (open === -1 || open >= end) break;
      const prelude = text.slice(i, open).trim();
      // Find the matching close brace (rules here never nest except @media).
      let depth = 1;
      let j = open + 1;
      while (j < end && depth > 0) {
        if (text[j] === '{') depth += 1;
        else if (text[j] === '}') depth -= 1;
        j += 1;
      }
      const body = text.slice(open + 1, j - 1);
      if (prelude.startsWith('@media')) {
        const m = prelude.match(/max-width\s*:\s*(\d+)px/);
        const nested = m ? Number(m[1]) : null;
        const saved = i;
        i = open + 1;
        parseBlock(nested, j - 1);
        i = j;
        void saved;
      } else if (prelude) {
        const decls = new Map();
        for (const part of body.split(';')) {
          const colon = part.indexOf(':');
          if (colon === -1) continue;
          decls.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
        }
        rules.push({ selector: prelude.replace(/\s+/g, ' '), maxWidth, decls });
        i = j;
      } else {
        i = j;
      }
    }
  }
  parseBlock(null, len);
  return rules;
}
function styleBlock(html) {
  const m = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(m, 'homepage has a <style> block');
  return m[1];
}
function effectiveValue(rules, selector, property, widthPx) {
  let value;
  for (const rule of rules) {
    if (rule.selector !== selector) continue;
    if (rule.maxWidth !== null && widthPx > rule.maxWidth) continue;
    if (rule.decls.has(property)) value = rule.decls.get(property);
  }
  return value;
}

// --- D1: feature images must render at 682/412, not at their natural height ---
test('D1: feature screenshots keep a 682/412 box at every width (height:auto beats the height attribute)', async () => {
  const html = await homepage();
  const rules = parseCssRules(styleBlock(html));
  // The <img> tags carry width="682" height="426" attributes. An img height
  // attribute is a presentational hint that counts as a definite height, so
  // with width:100% (definite) the aspect-ratio was ignored and the image
  // rendered 426px tall at every width, with object-fit:cover centre-cropping
  // the 682px-wide capture left and right. height:auto in CSS overrides the
  // hint, so aspect-ratio sizes the box instead. The box is 682/412, not
  // 16/10: the evidence capture has a line of text clipped mid-glyph at its
  // own bottom edge, baked into the file, and the 412 box with
  // object-position:top crops that bottom ~14px off instead of showing it.
  assert.equal(effectiveValue(rules, '.feature-shot img', 'height', 360), 'auto');
  assert.equal(effectiveValue(rules, '.feature-shot img', 'height', 1280), 'auto');
  assert.equal(effectiveValue(rules, '.feature-shot img', 'aspect-ratio', 360), '682/412');
  assert.equal(effectiveValue(rules, '.feature-shot img', 'object-position', 360), 'top');
  assert.equal(effectiveValue(rules, '.feature-shot img', 'width', 360), '100%');
  for (const src of ['feature-evidence.webp', 'feature-review.webp', 'feature-editor.webp', 'feature-export.webp']) {
    const img = html.match(new RegExp(`<img[^>]+src="/assets/product-film/${src}"[^>]*>`));
    assert.ok(img, `feature image ${src} is present`);
    assert.match(img[0], /width="682"/, `${src} keeps its width attribute (layout-shift guard)`);
    assert.match(img[0], /height="426"/, `${src} keeps its height attribute (layout-shift guard)`);
  }
});

// --- D2: stats strip must stack to one column on phones -----------------------
test('D2: stats strip is one column at phone widths and three columns on desktop', async () => {
  const html = await homepage();
  const rules = parseCssRules(styleBlock(html));
  // The mobile 1fr rule used to sit before the base repeat(3,1fr) rule, so
  // the base rule won the cascade at every width and the strip stayed 3
  // columns: its min-content width (362px) overflowed a 328px container at
  // 360px and made the whole page scroll sideways.
  assert.equal(effectiveValue(rules, '.stats-strip', 'grid-template-columns', 360), '1fr');
  assert.equal(effectiveValue(rules, '.stats-strip', 'grid-template-columns', 390), '1fr');
  assert.equal(effectiveValue(rules, '.stats-strip', 'grid-template-columns', 1280), 'repeat(3,1fr)');
});

// --- D3: sticky mobile CTA bar must actually appear on phones -----------------
test('D3: sticky demo CTA bar shows on phones and stays hidden on desktop', async () => {
  const html = await homepage();
  const rules = parseCssRules(styleBlock(html));
  // The mobile display:flex rule used to sit before the base display:none
  // rule, so the base rule won and the R12 sticky bar never appeared.
  assert.equal(effectiveValue(rules, '.mobile-sticky-cta', 'display', 360), 'flex');
  assert.equal(effectiveValue(rules, '.mobile-sticky-cta', 'display', 390), 'flex');
  assert.equal(effectiveValue(rules, '.mobile-sticky-cta', 'display', 1280), 'none');
  // The bar is fixed to the bottom, so the page must reserve room for it.
  // Mobile audit Dec 9, 2026, public #3/#7 slimmed the bar (.6rem padding
  // instead of .75rem), so the reserve is 4rem, not 4.5rem.
  assert.equal(effectiveValue(rules, 'body', 'padding-bottom', 360), '4rem');
});

// --- Grid sanity: the feature grid collapses to one column below 824px -------
test('D2b: feature grid uses auto-fit with a 400px minimum track, so it stacks on phones', async () => {
  const html = await homepage();
  const rules = parseCssRules(styleBlock(html));
  const cols = effectiveValue(rules, '.feature-grid', 'grid-template-columns', 390);
  assert.match(cols, /auto-fit/, 'feature grid auto-fits its columns');
  assert.match(cols, /minmax\(min\(100%,400px\),1fr\)/, 'feature grid tracks are at least 400px, so one column fits below 824px');
});

// --- D4: pricing billing toggle buttons are at least 44px tall ----------------
test('D4: pricing Monthly/Annual toggle buttons are at least 44px tall', async () => {
  const css = await pricingCss();
  const m = css.match(/#grant-monthly,#grant-annual\{[^}]*\}/);
  assert.ok(m, 'pricing toggle buttons have a sizing rule');
  assert.match(m[0], /min-height:\s*44px/, 'pricing toggle buttons are at least 44px tall');
});
