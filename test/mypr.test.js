// Your PR tracker, Step A: who gets a line, archived,
// draft, and the timing rules 7a-8d. Made-up anonymised PRs (user1...).
const test = require('node:test');
const assert = require('node:assert/strict');
const CFG = require('../config.js');
const { prFacts, wantsTracker, trackerLine, veryFew } = require('../lib/mypr.js');

const DAY = 24 * 60 * 60 * 1000;
const pr = require('./fixtures/mypr-pr.json');
const opened = Date.parse(pr.created_at);
const at = (days) => opened + days * DAY + 3600 * 1000; // a little past the day
const repo = { archived: false, merged: 20, judged: 40, median: 3, evidence: null };
const line = (issue, ctx = {}, events = []) =>
  trackerLine(prFacts(issue, events), { viewer: 'user1', teamLogins: [], repo, now: at(3), ...ctx }, CFG);
const text = (l) => (typeof l.parts[0] === 'string' ? l.parts[0] : l.parts[0].text);

test('rule 0: nothing when not signed in, not the author, merged, closed, or a maintainer', () => {
  assert.equal(line(pr, { viewer: null }), null);
  assert.equal(line(pr, { viewer: 'user2' }), null);
  assert.ok(line(pr, { viewer: 'USER1' })); // usernames compare case-insensitively
  assert.equal(line({ ...pr, state: 'closed' }), null);
  assert.equal(line({ ...pr, pull_request: { merged_at: '2026-12-02T00:00:00Z' } }), null);
  assert.equal(line({ ...pr, author_association: 'MEMBER' }), null);
  assert.equal(line(pr, { teamLogins: ['user1'] }), null); // on the saved team list
  assert.equal(wantsTracker(prFacts(pr), 'user2'), false);
});

test('rule 1: archived repo', () => {
  const l = line(pr, { repo: { archived: true } });
  assert.equal(l.rule, '1');
  assert.equal(text(l), "This repo is archived, so your PR can't be merged.");
});

test('rule 2: draft', () => {
  assert.equal(text(line({ ...pr, draft: true })), "Your PR is a draft. Most maintainers wait until it's marked ready for review.");
});

test('rule 7a/7b: against N = max(2 x median, 7) days', () => {
  assert.equal(text(line(pr, { now: at(3) })), "You've waited 3 days. Merged ones here took about 3 days. Still normal.");
  assert.equal(line(pr, { now: at(6) }).rule, '7a'); // N = 7, not 6
  const b = line(pr, { now: at(12) });
  assert.equal(b.rule, '7b');
  assert.equal(text(b), "You've waited 12 days. Merged ones here took about 3 days. It's fair to ask politely now.");
  assert.equal(text(line(pr, { now: opened + 3600 * 1000 })), "You've waited less than a day. Merged ones here took about 3 days. Still normal.");
  assert.match(text(line(pr, { now: at(2), repo: { ...repo, median: 0.4 } })), /took less than a day/);
});

test('clock: from ready_for_review when the timeline has it', () => {
  const ready = [{ event: 'ready_for_review', created_at: new Date(at(10)).toISOString() }];
  assert.match(text(line(pr, { now: at(12) }, ready)), /^You've waited 2 days\./);
});

test('rule 7c: very few merged after this long, only once the wait reaches N', () => {
  // 12 PRs old enough (90+ days) still open at day 60; 1 merged in the next 30 days.
  const evidence = [...Array(10).fill([120, 'o', null]), [100, 'm', 70], [95, 'c', 80], [100, 'm', 10], [50, 'o', null]];
  const l = line(pr, { now: at(70), repo: { ...repo, evidence } });
  assert.equal(l.rule, '7c');
  assert.equal(text(l), "You've waited 70 days. Very few outside PRs here were merged after waiting this long.");
  assert.equal(l.parts[0].hint, 'Of 12 outside PRs still open after 60 days, 1 was merged in the next 30 days. Only PRs opened at least 90 days ago are counted, so each had the full 30 days.');
  // Under N it stays "Still normal", whatever the evidence.
  assert.equal(line(pr, { now: at(5), repo: { ...repo, evidence } }).rule, '7a');
  // Too few PRs to count, or more than 10% merged: back to 7b.
  assert.equal(veryFew(evidence.slice(5), 70, CFG), null);
  assert.equal(veryFew([...evidence, [100, 'm', 75], [100, 'm', 75]], 70, CFG), null);
});

test('rules 8a-8d: too few merges, none merged, repo data missing', () => {
  const few = { ...repo, merged: 3 };
  assert.equal(text(line(pr, { now: at(5), repo: few })), "You've waited 5 days. Too few outside PRs here were merged to say what's normal.");
  const b = line(pr, { now: at(16), repo: few });
  assert.equal(b.rule, '8b');
  assert.equal(text(b), "You've waited 16 days. Too few outside PRs here were merged to say what's normal. It's fair to ask politely once.");
  const c = line(pr, { now: at(12), repo: { ...repo, merged: 0, judged: 107 } });
  assert.equal(text(c), "You've waited 12 days. None of the 107 outside PRs batsy checked here was merged. Next step: Ask once whether it's wanted before doing more work.");
  const d = line(pr, { now: at(12), repo: null });
  assert.equal(d.rule, '8d');
  assert.equal(text(d), "You've waited 12 days.");
  assert.match(d.notes[0], /fills in after GitHub's limit resets/);
  assert.equal(text(line(pr, { now: at(15), repo: null })), "You've waited 15 days. It's fair to ask politely once.");
});

test('timeline facts: the live review shape (anonymised pandas timeline)', () => {
  const { events } = require('./fixtures/pr-timeline-approved.json');
  const f = prFacts(pr, events);
  assert.deepEqual(f.reviews, [{ login: 'user1', assoc: 'MEMBER', at: Date.parse('2022-01-12T04:39:44Z'), state: 'approved' }]);
  assert.equal(f.comments.length, 1);
  assert.equal(f.timeline, true);
  assert.equal(prFacts(pr).timeline, false);
});
