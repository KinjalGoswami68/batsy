// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const CFG = require('../config.js');
const { isClaim, extractIssueFacts, issueStatus } = require('../lib/claims.js');

const load = (name) => require(`./fixtures/${name}.json`);
const at = (iso) => Date.parse(iso);
// Real issue + timeline, optionally cut off at a date ("as it looked then").
function statusOf(issueName, repo, { cutAt = null, now, issue = load(issueName), viewer = null } = {}) {
  let timeline = load(`${issueName}-timeline`);
  if (cutAt) timeline = timeline.filter((e) => at(e.created_at) < at(cutAt));
  const facts = extractIssueFacts(issue, timeline, CFG, { repo });
  return issueStatus(facts, CFG, at(now), viewer);
}
const text = (s) => s.parts.map((p) => (typeof p === 'string' ? p : p.label)).join('');

test('claim phrases: real comments and look-alikes', () => {
  const P = CFG.claimPhrases;
  assert.ok(isClaim("Hi @user2, I'd like to work on this issue if it's still available.", P));
  assert.ok(isClaim('Are you still working on this? If not, can I take it?', P));
  assert.ok(isClaim("Happy to take this if it's still open.", P));
  assert.ok(isClaim('Could you please ASSIGN me?', P)); // case-insensitive
  assert.ok(isClaim('Please assign this to me', P));
  assert.ok(isClaim('I’m working on this', P)); // curly apostrophe
  assert.ok(!isClaim("I'll take this into account.", P));
  assert.ok(!isClaim('Are you still working on this?', P));
  assert.ok(!isClaim('> can I work on this?\nThanks, merged.', P)); // quoted reply
});

test('level 1: closed issue (synthetic: pandas fixture marked closed)', () => {
  const issue = { ...load('pandas-issue-72552'), state: 'closed' };
  const s = statusOf('pandas-issue-72552', 'pandas-dev/pandas', { issue, now: '2026-12-03T12:00:00Z' });
  assert.equal(s.level, 1);
  assert.equal(text(s), 'This issue is closed. Pick an open issue.');
});

test('level 2: real pandas #72552 is assigned (assignee anonymised as user119) (wins over its 2 open PRs)', () => {
  const s = statusOf('pandas-issue-72552', 'pandas-dev/pandas', { now: '2026-12-03T12:00:00Z' });
  assert.equal(s.level, 2);
  assert.equal(text(s), "Already assigned to @user119. Pick another issue, or ask if they're still on it.");
});

test('level 3: real pandas #72552 without its assignee shows both open PRs', () => {
  const issue = { ...load('pandas-issue-72552'), assignees: [] };
  const s = statusOf('pandas-issue-72552', 'pandas-dev/pandas', { issue, now: '2026-12-03T12:00:00Z' });
  assert.equal(s.level, 3);
  assert.equal(text(s), '2 PRs are already open for this (#72559, #72557). Review those PRs, or pick another issue.');
  assert.equal(s.parts[1].href, 'https://github.com/pandas-dev/pandas/pull/72559');
});

test('level 3: real apap #248, PR #262 is open', () => {
  const s = statusOf('apap-issue-248', 'accordproject/apap', { now: '2026-12-03T12:00:00Z' });
  assert.equal(s.level, 3);
  assert.equal(text(s), 'A PR is already open for this (#262). Review that PR, or pick another issue.');
  assert.equal(s.parts[1].href, 'https://github.com/accordproject/apap/pull/262');
});

test('level 4: apap #248 as it looked on 8 Oct (claim 3 days earlier, no PR yet)', () => {
  const s = statusOf('apap-issue-248', 'accordproject/apap', { cutAt: '2026-10-05T12:30:00Z', now: '2026-10-08T13:00:00Z' });
  assert.equal(s.level, 4);
  assert.equal(text(s), '@KinjalGoswami68 asked to take this 3 days ago.');
});

test('level 4 also covers 14-30 days (gap in the brief)', () => {
  const s = statusOf('apap-issue-248', 'accordproject/apap', { cutAt: '2026-10-05T12:30:00Z', now: '2026-10-25T13:00:00Z' });
  assert.equal(s.level, 4);
  assert.equal(text(s), '@KinjalGoswami68 asked to take this 20 days ago.');
});

test('level 5: apap #248 claim 56 days old with no PR after it', () => {
  const s = statusOf('apap-issue-248', 'accordproject/apap', { cutAt: '2026-10-05T12:30:00Z', now: '2026-11-30T13:00:00Z' });
  assert.equal(s.level, 5);
  assert.equal(text(s), "@KinjalGoswami68 asked for this 56 days ago and no PR followed. Ask if it's still taken.");
});

test('level 7: a PR opened after an old claim (merged) means the claim is over', () => {
  // Cut on 20 Sep: only the 13 Aug claim, then PR #252 on 10 Sep (merged later).
  const s = statusOf('apap-issue-248', 'accordproject/apap', { cutAt: '2026-09-20T00:00:00Z', now: '2026-09-20T00:00:00Z' });
  assert.equal(s.level, 7);
  assert.equal(text(s), 'Looks free. Comment before you start.');
});

test('level 6: real flask #6146, PR closed without merging (timeline shows 1 of the 7)', () => {
  const s = statusOf('flask-issue-6146', 'pallets/flask', { now: '2026-12-03T12:00:00Z' });
  assert.equal(s.level, 6);
  assert.equal(text(s), 'At least 1 PR for this (#6150) was closed without merging. Read why before you start.');
  assert.equal(s.parts[1].href, 'https://github.com/pallets/flask/pull/6150');
});

test('level 6 plural, newest first, capped at two links', () => {
  const pr = (n, day) => ({ event: 'cross-referenced', created_at: `2026-11-0${day}T00:00:00Z`,
    source: { issue: { number: n, state: 'closed', html_url: `https://github.com/a/b/pull/${n}`, user: { login: 'x' }, pull_request: { merged_at: null }, repository: { full_name: 'a/b' } } } });
  const facts = extractIssueFacts({ state: 'open', assignees: [] }, [pr(1, 1), pr(2, 2), pr(3, 3)], CFG, { repo: 'a/b' });
  assert.equal(text(issueStatus(facts, CFG)), 'At least 3 PRs for this (#3, #2 and 1 more) were closed without merging. Read why before you start.');
});

test('search: exact count for real flask #6146 (7 PRs, timeline showed 1)', () => {
  const { addSearchResults } = require('../lib/claims.js');
  const facts = extractIssueFacts(load('flask-issue-6146'), load('flask-issue-6146-timeline'), CFG, { repo: 'pallets/flask' });
  const withSearch = addSearchResults(facts, load('flask-search-6146'), { repo: 'pallets/flask', number: 6146 });
  assert.equal(withSearch.prsExact, true);
  assert.equal(text(issueStatus(withSearch, CFG)), '7 PRs for this (#6158, #6157 and 5 more) were closed without merging. Read why before you start.');
  // Search failed: the timeline's count is only a minimum.
  assert.match(text(issueStatus(addSearchResults(facts, null, { repo: 'pallets/flask', number: 6146 }), CFG)), /^At least 1 PR/);
});

test('search: an open PR counts only if it says it fixes/closes this issue', () => {
  const { addSearchResults } = require('../lib/claims.js');
  const facts = extractIssueFacts({ state: 'open', assignees: [] }, [], CFG, { repo: 'a/b' });
  const item = (number, body) => ({ number, state: 'open', title: 'x', body, html_url: 'https://github.com/a/b/pull/' + number,
    created_at: '2026-12-01T00:00:00Z', user: { login: 'u' }, pull_request: { merged_at: null } });
  const run = (body) => text(issueStatus(addSearchResults(facts, { total_count: 1, items: [item(50, body)] }, { repo: 'a/b', number: 12 }), CFG));
  assert.equal(run('Fixes #12'), 'A PR is already open for this (#50). Review that PR, or pick another issue.');
  assert.equal(run('This closes https://github.com/a/b/issues/12.'), 'A PR is already open for this (#50). Review that PR, or pick another issue.');
  assert.equal(run('Related to #12'), 'Looks free. Comment before you start.');
  assert.equal(run('Fixes #123'), 'Looks free. Comment before you start.'); // different issue
  // A closed PR that only mentions the number in passing (not "#12") isn't counted.
  const closed = { ...item(51, 'see line 12'), state: 'closed' };
  assert.equal(text(issueStatus(addSearchResults(facts, { total_count: 1, items: [closed] }, { repo: 'a/b', number: 12 }), CFG)), 'Looks free. Comment before you start.');
});

test('level 3, viewer is the PR author: "Your PR"', () => {
  const s = statusOf('apap-issue-248', 'accordproject/apap', { now: '2026-12-03T12:00:00Z', viewer: 'kinjalgoswami68' });
  assert.equal(s.level, 3);
  assert.equal(text(s), 'Your PR #262 is open for this. Check its review comments.');
  assert.equal(s.own, true); // shown with a neutral mark, not a warning
  assert.equal(s.parts[1].href, 'https://github.com/accordproject/apap/pull/262');
  // Someone else viewing (or signed out) still sees the neutral line.
  assert.equal(text(statusOf('apap-issue-248', 'accordproject/apap', { now: '2026-12-03T12:00:00Z', viewer: 'someoneelse' })), 'A PR is already open for this (#262). Review that PR, or pick another issue.');
});

test('maintainer and bot comments are never claims', () => {
  const tl = [
    { event: 'commented', created_at: '2026-12-01T00:00:00Z', user: { login: 'boss', type: 'User' }, author_association: 'MEMBER', body: "I'm working on this" },
    { event: 'commented', created_at: '2026-12-01T00:00:00Z', user: { login: 'x[bot]', type: 'Bot' }, author_association: 'NONE', body: 'please assign me' },
  ];
  const facts = extractIssueFacts({ state: 'open', assignees: [] }, tl, CFG, { repo: 'a/b' });
  assert.equal(facts.claims.length, 0);
  assert.equal(issueStatus(facts, CFG).level, 7);
});

test('PRs from other repos are labelled with their repo; truncation goes to notes, not the line', () => {
  const tl = [{ event: 'cross-referenced', created_at: '2026-12-01T00:00:00Z', source: { issue: { number: 9, state: 'open', html_url: 'https://github.com/x/y/pull/9', pull_request: {}, repository: { full_name: 'x/y' } } } }];
  const facts = extractIssueFacts({ state: 'open', assignees: [] }, tl, CFG, { repo: 'a/b', truncated: true });
  const s = issueStatus(facts, CFG);
  assert.equal(text(s), 'A PR is already open for this (x/y#9). Review that PR, or pick another issue.');
  assert.equal(s.notes.length, 1);
  assert.match(s.notes[0], /first 100 timeline events/);
  const middle = extractIssueFacts({ state: 'open', assignees: [] }, tl, CFG, { repo: 'a/b', truncated: 'middle' });
  assert.match(issueStatus(middle, CFG).notes[0], /oldest 100 and the newest/);
  assert.deepEqual(issueStatus(extractIssueFacts({ state: 'open', assignees: [] }, tl, CFG, { repo: 'a/b' }), CFG).notes, []);
});
