// Child for tests/e2e-feeds-days-left.test.mjs: runs under
// TZ=America/Los_Angeles with the clock pinned to 2026-12-09 19:33 PST
// (2026-12-10 03:33 UTC), when the local calendar date (Dec 9) and the UTC
// date (Dec 10) differ, and prints daysLeft('2027-01-01'). The correct
// local-calendar answer is 23; the old UTC-based code answered 22.
const RealDate = Date;
const FIXED = new RealDate('2026-12-10T03:33:00Z').getTime();
class FakeDate extends RealDate {
  constructor(...args) { super(...args.length ? args : [FIXED]); }
  static now() { return FIXED; }
}
globalThis.Date = FakeDate;
const {daysLeft} = await import('../assets/ui-helpers.mjs');
console.log(daysLeft('2027-01-01'));
