// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const CFG = require('../config.js');
const { isOutsider, isRejectLabel, median, summarizePrs, summarizeWaiting, searchDates, summarizeSearches } = require('../lib/prs.js');
const { computeVerdict, describeError, period, NEXT_STEPS } = require('../lib/verdict.js');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-03T12:00:00Z');
// When the pulls-list fixtures were fetched (Date header of the response).
const FIXTURE_NOW = Date.parse('2026-12-03T13:30:32Z');

// Builds closed PRs opened `daysAgo + mergeDays` days ago: `merged` merged
// ones, the rest closed unmerged. Default age (34 days) is past the 30-day cutoff.
function prs(total, merged, { assoc = 'NONE', daysAgo = 30, mergeDays = 4, closeMinutes = null } = {}) {
  return Array.from({ length: total }, (_, i) => {
    const created = NOW - (daysAgo + mergeDays) * DAY;
    const isMerged = i < merged;
    const closedAt = !isMerged && closeMinutes !== null ? created + closeMinutes * 60 * 1000 : created + mergeDays * DAY;
    const closed = new Date(closedAt).toISOString();
    return {
      state: 'closed',
      user: { login: `u${i}`, type: 'User' },
      author_association: assoc,
      created_at: new Date(created).toISOString(),
      closed_at: closed,
      merged_at: isMerged ? closed : null,
    };
  });
}
// Builds open PRs opened `ageDays` ago.
function openPrs(n, ageDays, { draft = false } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    state: 'open',
    draft,
    user: { login: `o${i}`, type: 'User' },
    author_association: 'NONE',
    created_at: new Date(NOW - ageDays * DAY).toISOString(),
    closed_at: null,
    merged_at: null,
  }));
}
const summary = (list) => summarizePrs(list, CFG, NOW);
const verdictFor = (list, extra = {}, openPrs) => computeVerdict({ archived: false, summary: summary(list), ...extra }, CFG, NOW, openPrs);

test('outsider = not owner/member/collaborator and not a bot', () => {
  assert.equal(isOutsider({ author_association: 'NONE', user: { login: 'a', type: 'User' } }), true);
  assert.equal(isOutsider({ author_association: 'CONTRIBUTOR', user: { login: 'a', type: 'User' } }), true);
  for (const a of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    assert.equal(isOutsider({ author_association: a, user: { login: 'a', type: 'User' } }), false, a);
  }
  assert.equal(isOutsider({ author_association: 'NONE', user: { login: 'dependabot[bot]', type: 'Bot' } }), false);
  assert.equal(isOutsider({ author_association: 'NONE', user: { login: 'old-ci[bot]', type: 'User' } }), false);
});

test('median', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('age cutoff applies to every state: young PRs are never judged (no survivorship bias)', () => {
  // 10 old merged, plus 30 young ones that closed fast: those must not count.
  const list = [...prs(10, 0), ...prs(30, 30, { daysAgo: 1, mergeDays: 1 })];
  const s = summary(list);
  assert.equal(s.judgedOutside, 10);
  assert.equal(s.mergedOutside, 0);
  // Open drafts never count; open non-drafts this old are waiting.
  const w = summary([...prs(10, 10), ...openPrs(3, 29), ...openPrs(5, 40), ...openPrs(4, 40, { draft: true })]);
  assert.equal(w.waitingOutside, 5);
  assert.equal(w.judgedOutside, 15);
});

test('real fixture: pandas search sample (PRs opened 30+ days ago)', () => {
  const j = require('./fixtures/pandas-search-30d.json');
  const now = Date.parse(j.fetched_at);
  const s = summarizePrs(j.items, CFG, now);
  assert.equal(s.judgedOutside, 45);
  assert.equal(s.mergedOutside, 15);
  assert.equal(s.waitingOutside, 17);
  assert.equal(s.mergedAuthors, 12);
  const v = computeVerdict({ archived: false, summary: s }, CFG, now, 349);
  assert.equal(v.state, 'selective');
  assert.deepEqual(v.stats, ['15 of 45 merged', '17 still waiting']);
});

// ---- Step 4: two search windows plus the still-waiting search ----
// Builds the cached entry exactly as the worker does, from saved real replies
// (fetched 14 Dec 2026, usernames anonymised), with the repo's assignable
// list as the team unless fail.team says that call failed.
function windowsVerdict(key, openPrs = null, { fail = {} } = {}) {
  const fx = (part) => require(`./fixtures/${key}-search-${part}.json`);
  const now = Date.parse(fx('w1').fetched_at);
  const d = searchDates(CFG, now);
  const part = (name, dates) => (fail[name] ? { ...dates, ...fail[name] } : { ...dates, data: fx(name) });
  const windows = [part('w1', d.windows[0]), part('w2', d.windows[1])];
  const waiting = fail.waiting || fx('waiting');
  const team = fail.team || { logins: require(`./fixtures/${key}-assignees.json`).people.map((p) => p.login.toLowerCase()) };
  return computeVerdict({ archived: false, ...summarizeSearches(windows, waiting, CFG, now, team) }, CFG, now, openPrs);
}

test('search dates: 30-75 and 75-120 days ago, no gap or overlap, and open PRs older than 30 days', () => {
  const d = searchDates(CFG, Date.parse('2026-12-10T15:00:00Z'));
  assert.deepEqual(d.windows, [
    { from: '2026-09-26', to: '2026-11-09' },
    { from: '2026-08-12', to: '2026-09-25' },
  ]);
  assert.equal(d.waitingBefore, '2026-11-10');
});

test('real fixtures, windows: pandas (both windows over GitHub\'s 100 cap, waiting capped too)', () => {
  const v = windowsVerdict('pandas', 349);
  assert.equal(v.state, 'selective'); // 18 of 48, both windows together
  // Line counts come only from the windows: 12 + 2 still waiting in them.
  assert.deepEqual(v.stats, ['18 of 48 merged', '14 still waiting']);
  assert.deepEqual(v.reasons, [
    'In short: 1,786 PRs were opened here in the 90 days checked. Outside PRs get merged about 4 times in 10, typically in about 2 days, and 134 PRs in total have been open over 30 days.',
    'Opened 9–13 Nov (newest 100 of 944): 8 of 33 merged, 12 waiting.',
    'Opened 27–29 Sep (newest 100 of 842): 10 of 15 merged, 2 waiting.',
    'Last outside PR merged 9 days ago.',
    // GitHub's total first, then what the 100 checked show.
    '134 PRs have been open for more than 30 days; of the oldest 100 checked, 74 are from non-maintainers, the longest waiting 19 months. The repo has 349 open PRs in total.',
    '4 of these were closed within an hour of opening.',
    '5 merged PRs in these windows came from bots (not counted as outside).',
    // 31 assignable people, none of them among these authors.
    'Regulars (3+ PRs each): 1 of 7 merged. Everyone else: 17 of 41 merged.',
  ]);
  // GitHub's 100 limit is said once, at the bottom. No team was left out, so no team note.
  assert.equal(v.footnote, 'GitHub returns at most 100 PRs per search.');
});

test('real fixtures, windows: apap (everything fits, one team member left out)', () => {
  const v = windowsVerdict('apap');
  assert.equal(v.state, 'open');
  assert.deepEqual(v.stats, ['18 of 19 merged', 'small sample']); // 21 of 22 with the team member counted
  assert.deepEqual(v.reasons, [
    'In short: 30 PRs were opened here in the 90 days checked. In a small sample, outside PRs get merged about 9 times in 10, typically in about 9 days, and 1 PR in total has been open over 30 days.',
    'Opened 30 Sep–13 Nov: 17 of 18 merged.',
    'Opened 16 Aug–29 Sep: 1 of 1 merged.',
    'Last outside PR merged 2 days ago.',
    // That one PR is the team member's.
    '1 PR has been open for more than 30 days; none is from a non-maintainer.',
    'Left out as team: 1 person, 3 PRs. Regulars (3+ PRs each): 12 of 12 merged. Everyone else: 6 of 7 merged.',
  ]);
  assert.equal(v.footnote, "Team: people who can be assigned issues; some can't be seen without signing in."); // nothing was cut short
});

test('real fixtures, windows: fastapi (long waits are said in the line itself)', () => {
  const v = windowsVerdict('fastapi', 44);
  assert.equal(v.state, 'hard');
  // The windows' own 2 waiting, then the long waits as their own phrase:
  // 38 open, typically 9 months, past slowWaitDays (90).
  assert.deepEqual(v.stats, ['0 of 107 merged', '2 still waiting', '38 open for months']);
  assert.equal(v.reasons[0], 'In short: 370 PRs were opened here in the 90 days checked. None of the 107 outside PRs checked was merged, and 42 PRs in total have been open over 30 days.');
  assert.deepEqual(v.reasons.slice(1, 3), ['Opened 22 Oct–13 Nov (newest 100 of 252): 0 of 28 merged.', 'Opened 25 Aug–29 Sep (newest 100 of 118): 0 of 79 merged, 2 waiting.']);
  assert.equal(v.reasons[3], '42 PRs have been open for more than 30 days; 38 are from non-maintainers, typically waiting 9 months, the longest 3 years. The repo has 44 open PRs in total.');
  assert.ok(!v.reasons.some((r) => r.startsWith('Merged ones'))); // nothing merged, no time line
  // Nothing merged and no team left out: splitting the zeros says nothing.
  assert.ok(!v.reasons.some((r) => /Regulars|Left out/.test(r)));
  assert.equal(v.reasons.at(-1), '39 merged PRs in these windows came from bots (not counted as outside).');
});

test('real fixtures, team: godot and vscode, where team members look like outsiders', () => {
  const godot = windowsVerdict('godot', 100);
  assert.deepEqual(godot.stats, ['36 of 103 merged', '39 still waiting']);
  assert.ok(godot.reasons.includes('Left out as team: 6 people, 25 PRs. Regulars (3+ PRs each): 6 of 22 merged. Everyone else: 30 of 81 merged.'));
  // The team wrote 25 of godot's 128: under half, so "In short" doesn't mention it.
  assert.ok(!godot.reasons[0].includes('team'));
  // vscode: 103 of its 121 "outside" PRs came from 21 assignable people.
  const vscode = windowsVerdict('vscode', 100);
  assert.equal(vscode.state, 'selective');
  assert.deepEqual(vscode.stats, ['6 of 18 merged', 'small sample', '8 still waiting']);
  assert.equal(
    vscode.reasons[0],
    'In short: 8,710 PRs were opened here in the 90 days checked; the team wrote 103 of the 121 PRs checked. In a small sample, outside PRs get merged about 3 times in 10, typically in less than a day, and 2,030 PRs in total have been open over 30 days.',
  );
  assert.ok(vscode.reasons.includes('Left out as team: 21 people, 103 PRs. Regulars (3+ PRs each): 5 of 7 merged. Everyone else: 1 of 11 merged.'));
  // Without the team list, both read as before this check existed.
  const noTeam = { team: { error: 'http', status: 500 } };
  assert.deepEqual(windowsVerdict('godot', 100, { fail: noTeam }).stats[0], '54 of 128 merged');
  assert.equal(windowsVerdict('vscode', 100, { fail: noTeam }).state, 'open');
});

test('team call failed: the panel says so, the rest is unchanged, no team note', () => {
  const v = windowsVerdict('apap', null, { fail: { team: { error: 'rateLimited' } } });
  assert.deepEqual(v.stats, ['21 of 22 merged', 'small sample']);
  assert.equal(v.reasons.at(-1), "Team members couldn't be checked: GitHub's free hourly limit was used up. Regulars (3+ PRs each): 15 of 15 merged. Everyone else: 6 of 7 merged.");
  assert.equal(v.footnote, null);
});

test('no team member and no regular: no groups line, the merged-authors count instead', () => {
  const s = summarizeSearches([], { items: [], total_count: 0 }, CFG, NOW, { logins: [] });
  assert.deepEqual(s.team, { checked: true });
  const v = verdictFor(prs(20, 10));
  assert.ok(!v.reasons.some((r) => /Left out|Regulars/.test(r)));
});

test('window labels always give a day with the month, never a bare month name', () => {
  for (const key of ['pandas', 'apap', 'fastapi', 'godot', 'vscode']) {
    const text = [...windowsVerdict(key).reasons, ...windowsVerdict(key).stats].join(' ');
    for (const m of text.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g)) {
      assert.match(text.slice(Math.max(0, m.index - 3), m.index), /\d+ $/, `bare month in: ${text}`);
    }
  }
});

test('slow thresholds: merges over 30 days and waits over 90 days go on the line, not before', () => {
  const slowMerges = verdictFor(prs(30, 10, { daysAgo: 40, mergeDays: 30 }));
  assert.deepEqual(slowMerges.stats, ['10 of 30 merged', 'typically 30 days to merge']);
  assert.deepEqual(verdictFor(prs(30, 10, { daysAgo: 40, mergeDays: 29 })).stats, ['10 of 30 merged']);
  const waiting = (days, n = 5, capped = false) =>
    computeVerdict({ archived: false, summary: summary(prs(30, 10)), waiting: summarizeWaiting(openPrs(n, days), capped ? 200 : n, CFG, NOW) }, CFG, NOW).stats;
  // Long waits get their own phrase; they never change the window counts.
  assert.deepEqual(waiting(90), ['10 of 30 merged', '5 open for months']);
  assert.deepEqual(waiting(730), ['10 of 30 merged', '5 open for years']);
  assert.deepEqual(waiting(89), ['10 of 30 merged']);
  assert.deepEqual(waiting(300, 4), ['10 of 30 merged']); // too few for a typical wait
  assert.deepEqual(waiting(300, 5, true), ['10 of 30 merged']); // capped: no typical wait to judge
});

test('small sample: said on the line below 30 judged PRs, not at 30', () => {
  assert.deepEqual(verdictFor(prs(29, 10)).stats, ['10 of 29 merged', 'small sample']);
  assert.deepEqual(verdictFor(prs(30, 10)).stats, ['10 of 30 merged']);
  assert.deepEqual(verdictFor(prs(5, 1)).stats, ['1 of 5 merged', 'small sample']); // "not enough" keeps it too
});

test('in short: odds in words, and parts without data are left out', () => {
  const short = (n, m) => verdictFor(prs(n, m)).reasons[0];
  assert.match(short(40, 16), /^In short: Outside PRs get merged about 4 times in 10, typically in /);
  assert.match(short(40, 40), /^In short: Outside PRs get merged every time,/);
  assert.match(short(40, 39), /merged almost every time/);
  assert.equal(short(40, 4), 'In short: Outside PRs get merged about 1 time in 10.'); // under 5 merged: no typical time
  assert.match(short(100, 2), /merged less than 1 time in 10/);
  assert.match(short(40, 4), /merged about 1 time in 10/);
  // Too few to judge: no odds at all, and with no windows or backlog, no line.
  assert.ok(!verdictFor(prs(5, 1)).reasons.some((r) => r.startsWith('In short')));
});

test('still-waiting summary: outside, open, not draft, older than 30 days', () => {
  const list = [
    ...openPrs(4, 50),
    ...openPrs(2, 50, { draft: true }),
    ...openPrs(3, 20), // too young
    ...openPrs(1, 400).map((p) => ({ ...p, author_association: 'MEMBER' })),
  ];
  const w = summarizeWaiting(list, list.length, CFG, NOW);
  assert.deepEqual([w.count, w.capped, w.medianDays, Math.round(w.longestDays), w.checked], [4, false, null, 50, 10]);
  assert.equal(summarizeWaiting(list, 150, CFG, NOW).capped, true);
});

test('one search failing: the others are shown, the gap is named, and the line says data is missing', () => {
  const resetAt = Date.parse('2026-12-14T17:44:30Z');
  const v = windowsVerdict('apap', null, { fail: { w2: { error: 'searchLimited', resetAt } } });
  assert.deepEqual(v.stats, ['17 of 18 merged', 'small sample', 'some data missing']);
  // One window missing: "In short" leaves out how busy the repo is.
  assert.equal(v.reasons[0], 'In short: In a small sample, outside PRs get merged about 9 times in 10, typically in about 6 days, and 1 PR in total has been open over 30 days.');
  assert.match(v.reasons[1], /^Missing: PRs opened 16 Aug–29 Sep\. GitHub's free search limit was used up\. batsy will try again on its own /);
  assert.equal(v.reasons[2], 'Opened 30 Sep–13 Nov: 17 of 18 merged.');
  assert.equal(v.retryAt, resetAt);
  const timedOut = windowsVerdict('apap', 7, { fail: { waiting: { error: 'timeout' } } });
  assert.deepEqual(timedOut.stats, ['18 of 19 merged', 'small sample', 'some data missing']);
  assert.equal(timedOut.reasons[1], "Missing: how long open PRs have waited. GitHub didn't answer in time. Reload the page to try again.");
  assert.ok(timedOut.reasons.includes('The repo has 7 open PRs in total.')); // still shown without the waiting line
  assert.equal(timedOut.retryAt, null);
  const http = windowsVerdict('apap', null, { fail: { w1: { error: 'http', status: 502 } } });
  assert.match(http.reasons[1], /^Missing: PRs opened 30 Sep–13 Nov\. GitHub returned an error \(HTTP 502\)\. Reload the page to try again\.$/);
});

test('real fixture: pallets/flask pulls list (Dec 2026)', () => {
  const pulls = require('./fixtures/flask-pulls-all.json');
  const s = summarizePrs(pulls, CFG, FIXTURE_NOW);
  assert.equal(s.judgedOutside, 96); // newest outsider PR is ~3 months old, so nothing is too young
  assert.equal(s.mergedOutside, 2);
  assert.equal(s.quickClosedOutside, 60);
  const v = computeVerdict({ archived: false, summary: s }, CFG, FIXTURE_NOW, 3);
  assert.equal(v.state, 'hard');
  assert.deepEqual(v.stats, ['2 of 96 merged']);
  assert.deepEqual(v.reasons, [
    'In short: Outside PRs get merged less than 1 time in 10.', // 2 of 96
    'Last outside PR merged 4 months ago.',
    'The repo has 3 open PRs in total.',
    '60 of these were closed within an hour of opening; 10 were labelled rejected AI.',
    'Regulars (3+ PRs each): 0 of 6 merged. Everyone else: 2 of 90 merged.',
  ]);
  assert.equal(v.nextStep, "Open an issue and get a maintainer's yes before you write code.");
});

test('real fixture: flask repo settings say only collaborators can open PRs', () => {
  const repo = require('./fixtures/flask-repo.json');
  assert.equal(repo.pull_request_creation_policy, 'collaborators_only');
  const v = computeVerdict({ archived: false, prsLocked: true, summary: summary([]) }, CFG, NOW, 3);
  assert.equal(v.state, 'locked');
  assert.equal(v.headline, 'Closed to outside PRs. Only collaborators can open them.');
  assert.deepEqual(v.stats, []);
  assert.equal(v.nextStep, NEXT_STEPS.locked);
  // Archived still wins: it's the stronger fact.
  assert.equal(computeVerdict({ archived: true, prsLocked: true, summary: summary([]) }, CFG, NOW).state, 'archived');
});

test('real fixture: fastapi newest-100 list covers only 24 days, so none is old enough to judge', () => {
  const s = summarizePrs(require('./fixtures/fastapi-pulls-all.json'), CFG, FIXTURE_NOW);
  assert.equal(s.judgedOutside, 0); // why the search sample (PRs opened 30+ days ago) is needed
  assert.equal(computeVerdict({ archived: false, summary: s }, CFG, FIXTURE_NOW).state, 'notEnough');
  assert.equal(s.rejectLabel, null); // its labels are topics, so no label line
});

test('real fixture: atom/atom is archived', () => {
  const repo = require('./fixtures/atom-repo.json');
  const v = computeVerdict({ archived: repo.archived, pushedAt: Date.parse(repo.pushed_at), summary: summary([]) }, CFG, NOW);
  assert.equal(v.state, 'archived');
  assert.equal(v.headline, "Archived. PRs can't be merged.");
  assert.deepEqual(v.stats, []);
});

test('every state', () => {
  assert.equal(verdictFor(prs(20, 10)).state, 'open'); // exactly 50%
  assert.equal(verdictFor(prs(20, 9)).state, 'selective');
  assert.equal(verdictFor(prs(20, 4)).state, 'selective'); // exactly 20%
  assert.equal(verdictFor(prs(20, 3)).state, 'hard');
  assert.equal(verdictFor(prs(9, 9)).state, 'notEnough');
  assert.equal(verdictFor(prs(20, 15, { daysAgo: 200 })).state, 'quiet');
  assert.equal(verdictFor(prs(20, 15), { archived: true }).state, 'archived');
  assert.equal(verdictFor(prs(20, 15), { prsLocked: true }).state, 'locked');
  // Most judged PRs still open: slow, not hard.
  assert.equal(verdictFor([...prs(4, 2), ...openPrs(6, 40)]).state, 'slow');
  // Exactly half waiting is not "most": judged on merge rate (1 of 10) instead.
  assert.equal(verdictFor([...prs(5, 1), ...openPrs(5, 40)]).state, 'hard');
});

test('maintainer and bot PRs do not count towards the sample', () => {
  const list = [...prs(5, 5), ...prs(30, 30, { assoc: 'MEMBER' })];
  assert.equal(verdictFor(list).state, 'notEnough');
});

test('rejecting everything recently is "hard", not "quiet"', () => {
  assert.equal(verdictFor(prs(30, 0)).state, 'hard');
  assert.equal(verdictFor(prs(30, 0, { daysAgo: 400 })).state, 'quiet');
});

test('too few PRs and no push for over 180 days: quiet, not "not enough"', () => {
  const quiet = verdictFor(prs(3, 1), { pushedAt: NOW - 181 * DAY });
  assert.equal(quiet.state, 'quiet');
  assert.equal(quiet.headline, 'Quiet lately');
  assert.equal(quiet.reasons[0], 'The last code change was pushed 6 months ago.');
  assert.equal(quiet.nextStep, NEXT_STEPS.quiet);
  assert.equal(verdictFor(prs(3, 1), { pushedAt: NOW - 180 * DAY }).state, 'notEnough');
  assert.equal(verdictFor(prs(3, 1), { pushedAt: null }).state, 'notEnough'); // unknown push date: no guess
  assert.equal(verdictFor(prs(3, 1), { pushedAt: NOW - 400 * DAY, archived: true }).state, 'archived'); // archived still wins
});

test('the line has only the counts; time and open count are in the panel', () => {
  const v = verdictFor([...prs(10, 10), ...openPrs(5, 40)], {}, 42);
  assert.equal(v.state, 'open'); // 10 of 15
  assert.deepEqual(v.stats, ['10 of 15 merged', 'small sample', '5 still waiting']);
  assert.deepEqual(v.reasons, [
    'In short: In a small sample, outside PRs get merged about 7 times in 10, typically in about 4 days.',
    'Last outside PR merged 30 days ago.',
    'The repo has 42 open PRs in total.',
    'Merged PRs came from 10 different people.',
  ]);
  assert.deepEqual(verdictFor(prs(20, 10)).stats, ['10 of 20 merged', 'small sample']);
  assert.ok(verdictFor(prs(20, 10), {}, 1).reasons.includes('The repo has 1 open PR in total.'));
});

test('merged authors: different people, case-insensitive', () => {
  // Two PRs only, so Alice stays below the "regular contributor" threshold.
  const list = prs(12, 2).map((p, i) => (i < 2 ? { ...p, user: { login: i % 2 ? 'Alice' : 'alice', type: 'User' } } : p));
  assert.equal(summary(list).mergedAuthors, 1);
  assert.ok(verdictFor(list).reasons.includes('Merged PRs came from 1 person.'));
  assert.ok(!verdictFor(prs(12, 0)).reasons.some((r) => r.startsWith('Merged PRs came from')));
});

test('period wording', () => {
  assert.equal(period(NOW - 17 * DAY, NOW - 14 * DAY, NOW), 'opened 14–17 days ago');
  assert.equal(period(NOW - 20 * DAY, NOW - 20 * DAY, NOW), 'opened 20 days ago');
  assert.equal(period(NOW - 210 * DAY, NOW - 34 * DAY, NOW), 'opened 34 days–7 months ago');
  assert.equal(period(NOW - 900 * DAY, NOW - 400 * DAY, NOW), 'opened 13 months–2 years ago');
});

test('typical time to merge needs at least 5 merged PRs', () => {
  const four = verdictFor(prs(10, 4));
  assert.deepEqual(four.stats, ['4 of 10 merged', 'small sample']);
  assert.equal(four.reasons[0], 'In short: In a small sample, outside PRs get merged about 4 times in 10.'); // no time from 4
  assert.equal(four.reasons[1], 'Last outside PR merged 30 days ago.');
  const five = verdictFor(prs(10, 5));
  assert.deepEqual(five.stats, ['5 of 10 merged', 'small sample']);
  assert.match(five.reasons[0], /, typically in about 4 days\.$/);
  assert.ok(!five.reasons.some((r) => r.startsWith('Merged ones'))); // said once, in "In short"
});

test('quick closes: stated as a fact; when most of the sample, the next step changes', () => {
  const some = verdictFor(prs(20, 10, { closeMinutes: 30 })); // 10 of 20 quick: not most
  assert.ok(some.reasons.includes('10 of these were closed within an hour of opening.'));
  assert.equal(some.nextStep, NEXT_STEPS.open);
  const most = verdictFor(prs(20, 2, { closeMinutes: 30 })); // 18 of 20 quick
  assert.equal(most.nextStep, "Open an issue and get a maintainer's yes before you write code.");
  const slow = verdictFor(prs(20, 2, { closeMinutes: 61 }));
  assert.ok(!slow.reasons.some((r) => r.includes('within an hour')));
  assert.equal(slow.nextStep, NEXT_STEPS.hard);
});

test('rejection labels: whole words only, keyword list, minimum count', () => {
  const K = CFG.rejectLabelKeywords;
  for (const yes of ['rejected AI', 'AI-generated', 'spam', 'invalid', 'wontfix', "won't fix", 'Rejected']) assert.ok(isRejectLabel(yes, K), yes);
  for (const no of ['docs', 'maintainer', 'said', 'available', 'lang-all', 'rejection']) assert.ok(!isRejectLabel(no, K), no);
  const withLabel = (n, label) => prs(20, 2).map((p, i) => (i >= 2 && i < 2 + n ? { ...p, labels: [{ name: label }] } : p));
  assert.equal(summary(withLabel(4, 'spam')).rejectLabel, null); // below the minimum of 5
  assert.deepEqual(summary(withLabel(5, 'spam')).rejectLabel, { name: 'spam', count: 5 });
  assert.equal(summary(withLabel(9, 'docs')).rejectLabel, null); // topic label, not a reason
  // Without quick closes the label gets its own sentence.
  assert.ok(verdictFor(withLabel(6, 'spam')).reasons.includes('6 of these were labelled spam.'));
});

test('bots: their merges are named in one line, never counted as outside', () => {
  const fastapi = windowsVerdict('fastapi', 44);
  assert.deepEqual(fastapi.stats.slice(0, 1), ['0 of 107 merged']); // still 0: bots aren't outside
  assert.ok(fastapi.reasons.includes('39 merged PRs in these windows came from bots (not counted as outside).'));
  assert.ok(!windowsVerdict('apap').reasons.some((r) => r.includes('bots'))); // no bot merges, no line
  const bot = { ...prs(1, 1)[0], user: { login: 'renovate[bot]', type: 'Bot' } };
  assert.equal(summary([bot]).botMerged, 1);
  assert.ok(verdictFor([...prs(12, 6), bot]).reasons.includes('1 merged PR in these windows came from bots (not counted as outside).'));
  // A young bot PR follows the same age rule as everyone else.
  assert.equal(summary([{ ...bot, created_at: new Date(NOW - 5 * DAY).toISOString() }]).botMerged, 0);
});

test('at most 8 reasons, and every state has a next step', () => {
  // A missing search plus everything else: 9 lines available, the last one drops.
  const many = windowsVerdict('pandas', 349, { fail: { waiting: { error: 'network' } } });
  assert.equal(many.reasons.length, 8);
  assert.match(many.reasons[1], /^Missing: /); // the gap is never the one dropped
  assert.ok(!many.reasons.some((r) => r.startsWith('Merged PRs came from')));
  for (const state of ['open', 'selective', 'hard', 'slow', 'quiet', 'archived', 'locked', 'notEnough']) {
    assert.ok(NEXT_STEPS[state], state);
  }
});

test('error messages are specific and calm', () => {
  const msg = describeError('rateLimited', { resetAt: Date.parse('2026-12-03T12:10:00Z') });
  assert.match(msg, /^GitHub's free hourly limit is used up\. Back at .+\.$/);
  assert.match(describeError('slow'), /appear here on its own/);
  assert.match(describeError('timeout'), /Reload the page/);
  assert.match(describeError('http', { status: 502 }), /HTTP 502/);
  assert.ok(describeError('somethingElse').length > 0);
});

test('search limit: says batsy retries on its own, and when', () => {
  const { retryDelay } = require('../lib/verdict.js');
  const now = Date.parse('2026-12-09T12:00:00Z');
  assert.equal(
    describeError('searchLimited', { resetAt: now + 38000, now }),
    "GitHub's free search limit is used up for the moment. batsy will try again on its own in about 40 seconds.",
  );
  assert.equal(retryDelay(now + 38000, now), 39000); // just after the reset
  assert.equal(retryDelay(now - 5000, now), 5000); // never sooner than 5 s
  assert.equal(retryDelay(now + 10 * 60000, now), 120000); // never later than 2 min
  assert.equal(retryDelay(undefined, now), 61000); // unknown reset: about a minute
  assert.match(describeError('searchIncomplete'), /search stopped before it found any pull requests/);
});

test('no outside PRs in the windows: plain words, never "0 of 0"', () => {
  const now = Date.parse('2026-12-10T15:00:00Z');
  const d = searchDates(CFG, now);
  const reply = (items) => ({ total_count: items.length, incomplete_results: false, items });
  const member = { state: 'closed', author_association: 'MEMBER', user: { login: 'lead', type: 'User' }, created_at: '2026-10-01T00:00:00Z', closed_at: '2026-10-02T00:00:00Z', merged_at: '2026-10-02T00:00:00Z' };
  const entry = summarizeSearches([{ ...d.windows[0], data: reply([member]) }, { ...d.windows[1], data: reply([]) }], reply([]), CFG, now);
  const none = computeVerdict({ archived: false, ...entry }, CFG, now, 12);
  assert.equal(none.state, 'notEnough');
  assert.deepEqual(none.stats, []);
  assert.deepEqual(none.reasons, [
    'In short: 1 PR was opened here in the 90 days checked.',
    'Opened 26 Sep–9 Nov: no PRs from non-maintainers.',
    'Opened 12 Aug–25 Sep: no pull requests.',
    'No PR has been left open for more than 30 days. The repo has 12 open PRs in total.',
  ]);
  assert.ok(!JSON.stringify(none).includes('0 of 0'));
  // With at least one outside PR, the count is shown.
  const one = computeVerdict({ archived: false, summary: { ...summary([]), judgedOutside: 1, mergedOutside: 0, lastOutsideCloseAt: NOW } }, CFG, NOW);
  assert.deepEqual(one.stats, ['0 of 1 merged', 'small sample']);
});

test('about this repo: only the description, cut to 140 characters', () => {
  const { projectFields } = require('../lib/verdict.js');
  const pandasRepo = require('./fixtures/pandas-repo.json');
  // No language, stars or licence are kept.
  assert.deepEqual(Object.keys(projectFields(pandasRepo)), ['description']);
  const v = computeVerdict({ archived: false, pushedAt: NOW - 2 * DAY, project: projectFields(pandasRepo), summary: summary([]) }, CFG, NOW);
  assert.equal(v.project.lastPush, null); // a recent push isn't worth a mention
  assert.equal(v.project.description.length, 140);
  assert.ok(v.project.description.startsWith('Flexible and powerful data analysis'));
  assert.ok(v.project.description.endsWith('…'));
});

test('about this repo: the last push only when older than 30 days, and nothing when there is nothing', () => {
  const { projectFields } = require('../lib/verdict.js');
  const about = (details, pushedAt = null) =>
    computeVerdict({ archived: false, pushedAt, project: projectFields(details), summary: summary([]) }, CFG, NOW).project;
  const apap = require('./fixtures/apap-repo.json');
  assert.deepEqual(about(apap), { description: 'Accord Project Agreement Protocol. Agreement Runtime and MCP Server', lastPush: null });
  assert.deepEqual(about({ description: 'x' }, NOW - 30 * DAY), { description: 'x', lastPush: null });
  assert.deepEqual(about({ description: 'x' }, NOW - 40 * DAY), { description: 'x', lastPush: '40 days ago' });
  assert.deepEqual(about({ description: '  ' }, NOW - 40 * DAY), { description: null, lastPush: '40 days ago' });
  assert.equal(about({ description: '  ' }, NOW - 2 * DAY), null);
  // An older cache entry without these fields simply has no "About this repo".
  assert.equal(computeVerdict({ archived: false, summary: summary([]) }, CFG, NOW).project, null);
});

test('about this repo is there in every state, including archived and closed to outside PRs', () => {
  const { projectFields } = require('../lib/verdict.js');
  const atom = require('./fixtures/atom-repo.json');
  const flask = require('./fixtures/flask-repo.json');
  const archived = computeVerdict({ archived: true, pushedAt: Date.parse(atom.pushed_at), project: projectFields(atom), summary: summary([]) }, CFG, NOW);
  assert.equal(archived.project.lastPush, '4 years ago');
  const locked = computeVerdict({ prsLocked: true, project: projectFields(flask), summary: summary([]) }, CFG, NOW);
  assert.equal(locked.state, 'locked');
  assert.equal(locked.project.description, 'The Python micro framework for building web applications.');
});

test('regular contributors: real fixture apap, where 6 people wrote most of the sample', () => {
  const j = require('./fixtures/apap-search-30d.json');
  const now = Date.parse(j.fetched_at);
  const s = summarizePrs(j.items, CFG, now);
  assert.deepEqual(
    { regularAuthors: s.regularAuthors, regularPrs: s.regularPrs, othersJudged: s.othersJudged, othersMerged: s.othersMerged },
    { regularAuthors: 6, regularPrs: 58, othersJudged: 13, othersMerged: 7 },
  );
  const v = computeVerdict({ archived: false, summary: s }, CFG, now);
  assert.ok(v.reasons.includes(`Regulars (3+ PRs each): ${s.regularMerged} of 58 merged. Everyone else: 7 of 13 merged.`));
  // It replaces the "different people" line, so the panel doesn't grow.
  assert.ok(!v.reasons.some((r) => r.startsWith('Merged PRs came from')));
  assert.ok(v.reasons.length <= 5);
});

test('regular contributors: shown whenever there is one, however small their share (pandas)', () => {
  const j = require('./fixtures/pandas-search-30d.json');
  const s = summarizePrs(j.items, CFG, Date.parse(j.fetched_at));
  assert.equal(s.regularAuthors, 1);
  assert.equal(s.regularPrs, 3); // 3 of 45
  const v = computeVerdict({ archived: false, summary: s }, CFG, Date.parse(j.fetched_at));
  assert.ok(v.reasons.some((r) => r.startsWith('Regulars (3+ PRs each): ')));
  assert.ok(!v.reasons.some((r) => r.startsWith('Merged PRs came from')));
});

test('regular contributors: names are case-insensitive; maintainers and bots never count', () => {
  const by = (login, assoc = 'NONE', type = 'User') => (p) => ({ ...p, author_association: assoc, user: { login, type } });
  const list = [
    ...prs(3, 2).map((p, i) => by(['Bob', 'bob', 'BOB'][i])(p)), // one regular, 3 PRs
    ...prs(3, 3).map(by('lead', 'MEMBER')), // a maintainer: not judged at all
    ...prs(3, 3).map(by('renovate[bot]', 'NONE', 'Bot')), // a bot: not judged at all
    ...prs(4, 1).map((p, i) => by(`newcomer${i}`)(p)),
  ];
  const s = summary(list);
  assert.equal(s.judgedOutside, 7);
  assert.deepEqual([s.regularAuthors, s.regularPrs, s.othersJudged, s.othersMerged], [1, 3, 4, 1]);
  assert.ok(verdictFor(list).reasons.includes(`Regulars (3+ PRs each): ${s.regularMerged} of 3 merged. Everyone else: 1 of 4 merged.`));
});

test('regular contributors: when they wrote everything, it says so', () => {
  const list = prs(12, 6).map((p, i) => ({ ...p, user: { login: i < 6 ? 'ann' : 'ben', type: 'User' } }));
  assert.ok(verdictFor(list).reasons.includes('Regulars (3+ PRs each): 6 of 12 merged. Everyone else: none.'));
});

test('team: case-insensitive, and its PRs leave every count, the waiting ones too', () => {
  const by = (login) => (p) => ({ ...p, user: { login, type: 'User' } });
  const list = [...prs(4, 4).map(by('Core-Dev')), ...prs(10, 3).map((p, i) => by(`new${i}`)(p))];
  const s = summarizePrs(list, CFG, NOW, new Set(['core-dev']));
  assert.deepEqual([s.judgedOutside, s.mergedOutside, s.teamAuthors, s.teamPrs, s.regularAuthors], [10, 3, 1, 4, 0]);
  const waiting = summarizeWaiting([...openPrs(3, 50).map(by('CORE-DEV')), ...openPrs(2, 50)], 5, CFG, NOW, new Set(['core-dev']));
  assert.equal(waiting.count, 2);
  // Only regulars not already known as team are asked about.
  const { regularsToCheck } = require('../lib/prs.js');
  const regs = [...prs(3, 1).map(by('Ann')), ...prs(4, 1).map(by('Core-Dev')), ...prs(5, 1).map(by('bo'))];
  assert.deepEqual(regularsToCheck(regs, CFG, NOW, new Set(['core-dev'])), ['bo', 'ann']);
});
