import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {daysLeft, formatAgencyName} from '../assets/ui-helpers.mjs';
const execFileAsync = promisify(execFile);

// E2E audit Dec 9, 2026, finding #15 (grants): the dashboard "days left"
// read one less than the feed for the same close date. Root cause:
// daysLeft() built "today" from UTC date parts, so after 4 PM Pacific the
// UTC date had already rolled over and the count was one short of the
// viewer's local calendar-day count. The fix builds "today" from local
// date parts; workspace.mjs uses the same shared helper (pipelineCountdown
// calls daysLeft), so the feed and the dashboard now agree. The child
// process pins the clock to an evening-Pacific instant where the local and
// UTC dates differ, so this test fails on the old UTC code (22) and
// passes on the new code (23) at any time of day.
test('daysLeft counts whole days from the viewer local date, not UTC', async () => {
  const {stdout} = await execFileAsync(process.execPath, ['tests/e2e-feeds-days-left.child.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {...process.env, TZ: 'America/Los_Angeles'},
  });
  assert.equal(stdout.trim(), '23');
});

test('daysLeft still returns null for missing or unreadable dates', () => {
  assert.equal(daysLeft(null), null);
  assert.equal(daysLeft('not-a-date'), null);
});

// E2E audit finding #6 data nit: a SAM.gov record carried "_" as the
// agency parent path and the card showed "_". A segment with no letters
// or digits is a source placeholder, not a name.
test('formatAgencyName falls back for placeholder segments', () => {
  assert.equal(formatAgencyName('_'), 'Agency not supplied');
  assert.equal(formatAgencyName('--'), 'Agency not supplied');
  assert.equal(formatAgencyName(''), 'Agency not supplied');
  assert.equal(formatAgencyName('DEPT OF DEFENSE.DEPT OF THE ARMY'), 'Dept of the Army');
});
