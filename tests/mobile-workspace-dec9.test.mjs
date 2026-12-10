import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
async function read(path) {
  return readFile(new URL(path, root), 'utf8');
}
// CSS comments can hide a stale sticky rule from a naive scan and can
// also contain the words being searched for, so strip them first.
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}
// Rule bodies for one selector, in source order, anywhere in the sheet
// (including inside @media blocks).
function ruleBodies(css, selector) {
  const bodies = [];
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g');
  for (const m of css.matchAll(re)) bodies.push(m[1]);
  return bodies;
}
// Inner text of the @media block matching the given max-width, or ''.
function mediaBlock(css, maxWidth) {
  const start = css.search(new RegExp('@media\\s*\\(max-width\\s*:\\s*' + maxWidth + 'px\\)'));
  if (start === -1) return '';
  const open = css.indexOf('{', start);
  let depth = 1, i = open + 1;
  while (i < css.length && depth > 0) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') depth -= 1;
    i += 1;
  }
  return css.slice(open + 1, i - 1);
}

// Regression tests for the Dec 9, 2026 mobile workspace audit
// (branch fix/mobile-workspace-dec9, findings 2-10 of
// mobile-audit-workspace-20261209.md). Finding 1 (site header nav) is
// owned by another slice and is not covered here.

// Finding 2: the KB status line (#message) was position:sticky at the
// top of the viewport and covered the controls underneath it (it hid
// the top half of "Apply document filters"). It must never stick.
test('finding 2: KB #message is never sticky', async () => {
  const css = stripComments(await read('assets/knowledge.css'));
  const bodies = ruleBodies(css, '#message');
  assert.ok(bodies.length >= 1, '#message rule exists');
  for (const body of bodies) {
    assert.doesNotMatch(body, /position\s*:\s*sticky/, '#message must not be sticky: ' + body);
  }
  assert.match(bodies[0], /position\s*:\s*static/, '#message is static');
});

// Finding 3: the Verify-source dialog was horizontally scrollable at
// phone widths — a long unbroken token in a citation label made its
// scrollable overflow ~4x wider than the dialog (measured scrollWidth
// 2153px vs clientWidth 484px at 540px), so a touch-drag could shift
// every excerpt line left and clip its start at the modal's left edge
// with no visible scrollbar to explain it. The dialog must have an
// explicit width inside the viewport and its content must wrap.
test('finding 3: Verify-source dialog cannot scroll horizontally', async () => {
  const css = stripComments(await read('assets/knowledge.css'));
  const dialogs = ruleBodies(css, 'dialog');
  assert.ok(dialogs.length >= 1, 'dialog rule exists');
  assert.match(dialogs[0], /width\s*:\s*min\(900px,\s*calc\(100vw - 2rem\)\)/, 'dialog has an explicit width inside the viewport');
  assert.doesNotMatch(dialogs[0], /width\s*:\s*fit-content/, 'dialog does not rely on UA fit-content width');
  const source = ruleBodies(css, '#source-content');
  assert.ok(source.length >= 1, '#source-content rule exists');
  assert.match(source[0], /overflow-wrap\s*:\s*anywhere/, 'dialog content wraps long tokens');
  const quotes = ruleBodies(css, 'blockquote');
  assert.ok(quotes.some(b => /overflow-wrap\s*:\s*anywhere/.test(b)), 'excerpts wrap');
});

// Finding 4: the Verify-source button sat inline right after the
// "— Ready" status text with no gap and appeared to cover its final
// character. Label and buttons are separate rows now.
test('finding 4: KB source actions sit in their own wrapping row', async () => {
  const js = await read('assets/knowledge.mjs');
  assert.match(js, /actions\.className='doc-actions'/, 'renderDocuments groups buttons in .doc-actions');
  assert.match(js, /li\.append\(node\('span',d\.file_name/, 'the status text is its own element');
  const css = stripComments(await read('assets/knowledge.css'));
  const actions = ruleBodies(css, '.doc-actions');
  assert.ok(actions.length >= 1, '.doc-actions rule exists');
  assert.match(actions[0], /display\s*:\s*flex/, '.doc-actions is a flex row');
  assert.match(actions[0], /flex-wrap\s*:\s*wrap/, '.doc-actions wraps');
  assert.match(actions[0], /gap\s*:/, '.doc-actions spaces its buttons');
});

// Finding 5: the KB search placeholder was 57 chars and truncated at
// phone widths. It must fit a 540px field.
test('finding 5: KB search placeholder fits a phone field', async () => {
  const html = await read('knowledge.html');
  const m = html.match(/id="query"[^>]*placeholder="([^"]*)"/);
  assert.ok(m, 'search input has a placeholder');
  assert.ok(m[1].length <= 40, 'placeholder is at most 40 chars, got ' + m[1].length + ': ' + m[1]);
});

// Finding 6: the 7-tab bar wrapped to 3 rows and scrolled away, so
// switching tabs meant scrolling back to the top. Below 650px it is a
// single-row sticky strip; the active tab is scrolled into view.
test('finding 6: project tabs are a single-row sticky strip below 650px', async () => {
  const css = stripComments(await read('assets/workspace.css'));
  const mobile = mediaBlock(css, 650);
  assert.ok(mobile.length > 0, 'max-width:650px block exists');
  const tabs = ruleBodies(mobile, '#tabs');
  assert.ok(tabs.length >= 1, '#tabs rule exists in the mobile block');
  assert.match(tabs[0], /position\s*:\s*sticky/, 'tab bar stays sticky on mobile');
  assert.match(tabs[0], /flex-wrap\s*:\s*nowrap/, 'tab bar does not wrap to rows');
  assert.match(tabs[0], /overflow-x\s*:\s*auto/, 'tab bar scrolls horizontally as one row');
  const tabButtons = ruleBodies(mobile, '#tabs button');
  assert.ok(tabButtons.length >= 1, '#tabs button rule exists in the mobile block');
  assert.match(tabButtons[0], /flex\s*:\s*0\s+0\s+auto/, 'tab buttons never shrink');
  assert.match(mobile, /scroll-margin-top\s*:\s*76px/, 'panel scroll margins clear the sticky strip');
  const js = await read('assets/workspace.mjs');
  assert.match(js, /tabStrip\.scrollLeft/, 'render() keeps the active tab visible in the strip');
  assert.doesNotMatch(js, /activeTab\.scrollIntoView/, 'the strip scroll never scrolls the page itself');
});

// Finding 7: dashboard "Proposal gaps" links truncated the requirement
// to 120 chars with an ellipsis, so the full requirement was unreadable
// from the list. The link shows the full requirement now.
test('finding 7: proposal-gap links show the full requirement', async () => {
  const js = await read('assets/workspace.mjs');
  const gapsFn = js.slice(js.indexOf('async function loadProposalGaps'), js.indexOf('async function loadProposalUsage'));
  assert.ok(gapsFn.length > 0, 'loadProposalGaps found');
  assert.doesNotMatch(gapsFn, /truncate\(g\.text/, 'gap links do not truncate the requirement');
  assert.match(gapsFn, /\+g\.text\)/, 'gap links use the full requirement text');
});

// Finding 8: the share-link URL sat in a read-only one-line input and
// truncated. It renders in a wrapping read-only textarea now.
test('finding 8: share-link URLs render in a wrapping field', async () => {
  const js = await read('assets/workspace.mjs');
  const textareas = js.match(/document\.createElement\('textarea'\)/g) || [];
  assert.ok(textareas.length >= 2, 'both share-link fields are textareas, found ' + textareas.length);
  assert.match(js, /className='share-url'/, 'share-link fields carry the share-url class');
  const css = stripComments(await read('assets/workspace.css'));
  const share = ruleBodies(css, 'textarea.share-url');
  assert.ok(share.length >= 1, '.share-url rule exists');
  assert.match(share[0], /min-height\s*:\s*0/, 'share URL field is compact, not the 110px default');
  assert.match(share[0], /resize\s*:\s*none/, 'share URL field does not resize');
});

// Finding 9: the saved-search Delete button first refused as covered.
// It is NOT the finding-2 root cause: no stylesheet on the grants page
// positions anything sticky or fixed over page content. The only fixed
// element is the consent banner, which reserves body padding equal to
// its height so content scrolls clear of it.
// Integration note (Dec 9, 2026): the public-mobile slice added one
// sticky rule to public-pages.css — the comparison-table first column
// (.table-wrap th/td:first-child, position:sticky; left:0). That is a
// horizontal stick inside its own scrolling wrapper, not a viewport
// cover: it has no top offset and is scoped to table cells, so it
// cannot hide the Delete button. The check below allows exactly that
// rule and still fails on any other sticky or any fixed element.
test('finding 9: no sticky or fixed cover exists on the grants page', async () => {
  for (const sheet of ['assets/public-pages.css', 'assets/free-tools.css', 'assets/site-chrome.css']) {
    const css = stripComments(await read(sheet));
    assert.doesNotMatch(css, /position\s*:\s*fixed/, sheet + ' has no fixed element');
    for (const m of css.matchAll(/([^{}]*)\{([^{}]*position\s*:\s*sticky[^{}]*)\}/g)) {
      const selector = m[1];
      const body = m[2];
      assert.match(selector, /\.table-wrap/, sheet + ': only the table first column may stick, found ' + selector.trim());
      assert.match(body, /left\s*:\s*0/, sheet + ': the table stick is horizontal (left:0), not a viewport cover');
      assert.doesNotMatch(body, /top\s*:/, sheet + ': a sticky rule with a top offset could cover page content');
    }
  }
  const banner = await read('assets/consent-banner.mjs');
  assert.match(banner, /paddingBottom/, 'consent banner reserves bottom space while visible');
  assert.match(banner, /offsetHeight/, 'the reservation matches the rendered banner height');
});

// Finding 10: the two 32-option requirement lists are unwieldy on a
// phone. The Draft section picker already had a filter; the Send &
// Track listbox gets one. Filtering hides options instead of
// rebuilding them, so selected requirements stay selected.
test('finding 10: long requirement lists have a text filter', async () => {
  const js = await read('assets/workspace.mjs');
  assert.match(js, /'Filter sections by title'/, 'Draft section picker already has a filter');
  assert.match(js, /'Filter requirements'/, 'Send & Track requirements list has a filter');
  const attach = js.slice(js.indexOf('Include an authorized supporting attachment'));
  assert.match(attach, /o\.hidden=!!q&&!o\.text\.toLowerCase\(\)\.includes\(q\)/, 'filter hides non-matching options without rebuilding');
  assert.match(attach, /req\.multiple=true/, 'the filtered list is still a multi-select');
});
