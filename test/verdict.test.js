// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const CFG = require('../config.js');
const { isOutsider, isRejectLabel, median, summarizePrs, summarizeWaiting, searchDates, summarizeSearches, spreadWindow } = require('../lib/prs.js');
const { computeVerdict, describeError, period, NEXT_STEPS } = require('../lib/verdict.js');
const TEAM_HINT_TEXT = "People GitHub lets be assigned issues here. That's usually the people who run the project, but on some repos it includes people who can triage issues and can't merge, so a few real outside PRs may be left out. Without signing in, GitHub also hides some team members, so a few team PRs can still count as outside.";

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
function windowsVerdict(key, openPrs = null, { fail = {}, mergedLabel } = {}) {
  const fx = (part) => require(`./fixtures/${key}-search-${part}.json`);
  const now = Date.parse(fx('w1').fetched_at);
  const d = searchDates(CFG, now);
  const part = (name, dates) => (fail[name] ? { ...dates, ...fail[name] } : { ...dates, data: fx(name) });
  const windows = [part('w1', d.windows[0]), part('w2', d.windows[1])];
  const waiting = fail.waiting || fx('waiting');
  const team = fail.team || { logins: require(`./fixtures/${key}-assignees.json`).people.map((p) => p.login.toLowerCase()) };
  const entry = summarizeSearches(windows, waiting, CFG, now, team);
  if (mergedLabel) entry.summary = { ...entry.summary, mergedLabel };
  return computeVerdict({ archived: false, ...entry }, CFG, now, openPrs);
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
    'Opened 9–13 Nov (newest 100 of 944 PRs, 33 from outside): 8 of 33 merged, 12 waiting.',
    'Opened 27–29 Sep (newest 100 of 842 PRs, 15 from outside): 10 of 15 merged, 2 waiting.',
    "Newest merge among the outside PRs checked: 9 days ago. PRs opened in the last 30 days aren't checked yet.",
    // GitHub's total first, then what the 100 checked show.
    '134 PRs have been open for more than 30 days; of the oldest 100 checked, 74 are from outside, the longest waiting 19 months. The repo has 349 open PRs in total.',
    '4 of these were closed within an hour of opening.',
    '5 merged PRs in these windows came from bots (not counted as outside).',
    // 31 assignable people, none of them among these authors.
    'Regulars (3+ PRs each): 1 of 7 merged. Everyone else: 17 of 41 merged.',
  ]);
  assert.deepEqual(v.answers, [
    { label: 'Worth your time?', text: 'Maybe. Some outside PRs get merged, but more do not.' },
    // How far back the counts go is hover text, so the panel stays short.
    { label: 'Track record', text: 'Out of 10 outside PRs, about 4 got merged, 3 are still waiting after a month, 3 were closed.', hint: 'Outside PRs opened 30 to 120 days ago.' },
    { label: 'Wait time', text: 'Merged ones take about 2 days.' },
    // 200 of the 1,786 PRs in the two windows: under a quarter read.
    // Outside PRs under half of those checked: who wrote the rest, then the busy-repo note.
    { label: 'Note', text: "Of the 200 PRs opened 30 to 120 days ago, only 48 came from outside, plus 1 unfinished draft from outside, which isn't judged. The rest came from the team (146) and bots (5). Busy repo: batsy read 200 of its 1,786 recent PRs, so the share can be several points off.", parts: [{ text: "Of the 200 PRs opened 30 to 120 days ago, only 48 came from outside, plus 1 unfinished draft from outside, which isn't judged. The rest came from the team (146) and bots (5).", hint: TEAM_HINT_TEXT }, { text: 'Busy repo: batsy read 200 of its 1,786 recent PRs, so the share can be several points off.' }] },
  ]);
  // No footnote: "(newest 100 of 944)" says it. No team left out, so no hover text.
  assert.equal(v.footnote, undefined);
  assert.deepEqual(v.hints, {});
});

test('real fixtures, windows: apap (everything fits, one team member left out)', () => {
  const v = windowsVerdict('apap');
  assert.equal(v.state, 'open');
  assert.deepEqual(v.stats, ['18 of 19 merged', 'small sample']); // 21 of 22 with the team member counted
  assert.deepEqual(v.reasons, [
    'Opened 30 Sep–13 Nov: 17 of 18 merged.',
    'Opened 16 Aug–29 Sep: 1 of 1 merged.',
    "Newest merge among the outside PRs checked: 2 days ago. PRs opened in the last 30 days aren't checked yet.",
    // That one PR is the team member's.
    '1 PR has been open for more than 30 days; none is from outside.',
    "Left out: 10 team PRs, 3 of them found only through GitHub's access list. Regulars (3+ PRs each): 12 of 12 merged. Everyone else: 6 of 7 merged.",
  ]);
  // The team caveat is hover text on the team line.
  assert.deepEqual(v.hints, {
    "Left out: 10 team PRs, 3 of them found only through GitHub's access list. Regulars (3+ PRs each): 12 of 12 merged. Everyone else: 6 of 7 merged.":
      "People GitHub lets be assigned issues here. That's usually the people who run the project, but on some repos it includes people who can triage issues and can't merge, so a few real outside PRs may be left out. Without signing in, GitHub also hides some team members, so a few team PRs can still count as outside.",
  });
});

test('real fixtures, windows: fastapi (long waits are said in the line itself)', () => {
  const v = windowsVerdict('fastapi', 44);
  assert.equal(v.state, 'hard');
  // The windows' own 2 waiting, then the long waits as their own phrase:
  // 38 open, typically 9 months, past slowWaitDays (90).
  assert.deepEqual(v.stats, ['0 of 107 merged', '2 still waiting', '38 open for months']);
  assert.deepEqual(v.answers.map((a) => a.text), [
    'No. None of the 107 outside PRs checked was merged.',
    '105 were closed, 2 are still waiting.', // nothing merged: real counts, not out of 10
    'Open ones have typically waited 9 months.', // no merge time from 0 merged
    '30 of 107 were closed within an hour of opening. 6 closed PRs were labelled maybe-ai.',
  ]);
  assert.deepEqual(v.reasons.slice(0, 2), ['Opened 22 Oct–13 Nov (newest 100 of 252 PRs, 28 from outside): 0 of 28 merged.', 'Opened 25 Aug–29 Sep (newest 100 of 118 PRs, 79 from outside): 0 of 79 merged, 2 waiting.']);
  assert.equal(v.reasons[2], '42 PRs have been open for more than 30 days; 38 are from outside, typically waiting 9 months, the longest 3 years. The repo has 44 open PRs in total.');
  assert.ok(!v.reasons.some((r) => r.startsWith('Merged ones'))); // nothing merged, no time line
  // Nothing merged and no team left out: splitting the zeros says nothing.
  assert.ok(!v.reasons.some((r) => /Regulars|Left out/.test(r)));
  assert.equal(v.reasons.at(-1), '39 merged PRs in these windows came from bots (not counted as outside).');
});

test('real fixtures, team: godot and vscode, where team members look like outsiders', () => {
  const godot = windowsVerdict('godot', 100);
  assert.deepEqual(godot.stats, ['36 of 103 merged', '39 still waiting']);
  assert.ok(godot.reasons.includes("Left out: 94 team PRs, 25 of them found only through GitHub's access list. Regulars (3+ PRs each): 6 of 22 merged. Everyone else: 30 of 81 merged."));
  // The team wrote 25 of godot's 128: under half, so "Note" doesn't mention it.
  const busy = 'Busy repo: batsy read 200 of its 1,877 recent PRs, so the share can be several points off.';
  assert.deepEqual(godot.answers.at(-1), { label: 'Note', text: `8 closed PRs were labelled spam. ${busy}`, parts: [{ text: '8 closed PRs were labelled spam.' }, { text: busy }] });
  // vscode: 103 of its 121 "outside" PRs came from 21 assignable people.
  const vscode = windowsVerdict('vscode', 100);
  assert.equal(vscode.state, 'selective');
  assert.deepEqual(vscode.stats, ['6 of 18 merged', 'small sample', '8 still waiting']);
  const watch = vscode.answers.find((a) => a.label === 'Note');
  assert.equal(watch.text, 'Of the 200 PRs opened 30 to 120 days ago, only 18 came from outside. The rest came from the team (167) and bots (15). Based on only 18 outside PRs.');
  assert.match(watch.parts[0].hint, /^People GitHub lets be assigned issues here\./); // hover on the team sentence only
  assert.equal(watch.parts[1].hint, undefined);
  assert.ok(vscode.reasons.includes("Left out: 167 team PRs, 103 of them found only through GitHub's access list. Regulars (3+ PRs each): 5 of 7 merged. Everyone else: 1 of 11 merged."));
});

// Team check pending: the team call failed (in Chrome, 15 Dec: the hourly limit).
const pendingTeam = (retryAt) => ({ team: { error: 'rateLimited', retryAt } });

test('team check pending, regulars wrote most PRs (vscode): the verdict rests on everyone else', () => {
  const at = Date.parse('2026-12-14T18:23:20Z');
  const v = windowsVerdict('vscode', 100, { fail: pendingTeam(at) });
  // Unfiltered it read "Open · 100 of 121"; with the team known it's 6 of 18.
  assert.equal(v.state, 'selective');
  assert.deepEqual(v.stats, ['8 of 20 merged', 'small sample', '8 still waiting', 'team check pending']);
  assert.equal(v.answers[1].text, 'Not counting regulars: Out of 10 outside PRs, about 4 got merged, 4 are still waiting after a month, 2 were closed.');
  const watch = v.answers.find((a) => a.label === 'Note');
  assert.equal(watch.parts[0].text, 'Team not checked yet, so regulars are left out of these numbers.'); // pending comes first
  assert.match(watch.parts[0].hint, /It will try again when you open this repo after .+.$/);
  // The window lines count the same people, so they add up to the line.
  assert.deepEqual(v.reasons.slice(0, 2), ['Opened 13 Nov (newest 100 of 5,050 PRs, 10 from outside): 3 of 10 merged, 5 waiting.', 'Opened 29 Sep (newest 100 of 3,660 PRs, 10 from outside): 5 of 10 merged, 3 waiting.']);
  assert.equal(v.reasons.at(-1), 'Regulars (3+ PRs each): 92 of 101 merged. Everyone else: 8 of 20 merged.');
  assert.match(v.hints['team check pending'], /^batsy couldn't check yet who is on this repo's team\. Regulars wrote most of these PRs and may be on the team, so the verdict counts everyone else\. It will try again when you open this repo after .+\.$/);
  // No sentence about the failure in the panel itself.
  assert.ok(!v.reasons.some((r) => /couldn't be checked|hourly limit/.test(r)));
});

test('team check pending, regulars wrote under half (godot, pandas): counts as they are, tagged', () => {
  const godot = windowsVerdict('godot', 100, { fail: pendingTeam(null) });
  assert.deepEqual(godot.stats, ['54 of 128 merged', '43 still waiting', 'team check pending']);
  assert.match(godot.hints['team check pending'], /Until then, team members may be counted as outside\. It will try again next time you open this repo\.$/);
  const pandas = windowsVerdict('pandas', 349, { fail: pendingTeam(null) });
  assert.deepEqual(pandas.stats, ['18 of 48 merged', '14 still waiting', 'team check pending']);
});

test('team check pending on a small repo (apap): facts only and "can\'t say yet", no leaning', () => {
  const v = windowsVerdict('apap', null, { fail: pendingTeam(null) });
  // Regulars wrote 15 of 22, leaving 7. A leaning from those 7 could badly
  // misread the repo (18 of 19 with the team known), so: facts only.
  assert.equal(v.state, 'pendingFacts');
  assert.equal([v.headline, ...v.stats].join(' · '), 'Not judged yet · 6 merged · 1 closed · team check pending');
  assert.equal(v.answers[0].text, "Can't say yet. batsy couldn't check who is on this repo's team yet, so it can't tell their PRs from outside ones.");
  assert.ok(!/early|so far|Probably/.test(JSON.stringify(v.answers) + v.headline));
  assert.equal(v.wantsSigns, false); // the retry will bring the real answer; no extra calls meanwhile
  assert.equal(windowsVerdict('apap').state, 'open'); // the team known: the real record
  assert.equal(v.reasons.at(-1), 'Regulars (3+ PRs each): 15 of 15 merged. Everyone else: 6 of 7 merged.');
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
  assert.deepEqual(verdictFor(prs(5, 1)).stats, ['1 of 5 merged', 'limited data']); // under 10: "limited data" says it instead
});

test('past record: past tense, out of 10, adding up to 10, "fewer than 1" for small parts', () => {
  const chances = (list) => verdictFor(list).answers.find((a) => a.label === 'Track record')?.text;
  assert.equal(chances(prs(40, 16)), 'Out of 10 outside PRs, about 4 got merged, 6 were closed.'); // no waiting: left out
  assert.equal(chances(prs(40, 40)), 'Out of 10 outside PRs, all got merged.');
  assert.equal(chances(prs(100, 2)), 'Out of 10 outside PRs, fewer than 1 got merged, about 10 were closed.');
  // Nothing merged: the real counts instead of out of 10.
  assert.equal(chances(prs(30, 0)), '30 were closed.');
  assert.equal(chances([...prs(11, 0), ...openPrs(1, 40)]), '11 were closed, 1 is still waiting.');
  // 4 / 3 / 3 from 14 / 10 / 9 of 33: the biggest remainders get the spare tenths.
  assert.equal(chances([...prs(23, 14), ...openPrs(10, 40)]), 'Out of 10 outside PRs, about 4 got merged, 3 are still waiting after a month, 3 were closed.');
  // Under 10: the real counts and how far back, never "out of 10".
  assert.equal(chances(prs(9, 5)), 'Of 9 outside PRs opened 30 to 120 days ago, 5 were merged and 4 were closed.');
});

test('worth your time: one answer per state, plus the slow-merge case', () => {
  const worth = (list, extra) => verdictFor(list, extra).answers[0].text;
  assert.equal(worth(prs(20, 15)), 'Yes. Most outside PRs here get merged.');
  assert.equal(worth(prs(30, 20, { mergeDays: 40, daysAgo: 60 })), 'Only if you can wait. Outside PRs do get merged, but typically after 40 days.');
  assert.equal(worth(prs(20, 6)), 'Maybe. Some outside PRs get merged, but more do not.');
  assert.equal(worth(prs(20, 2)), 'Probably not. Few outside PRs get merged here.');
  assert.equal(worth(prs(20, 0)), 'No. None of the 20 outside PRs checked was merged.');
  assert.equal(worth([...prs(4, 2), ...openPrs(6, 40)]), 'Only if you can wait. Most outside PRs are still waiting for a review after a month.');
  assert.equal(worth(prs(20, 15, { daysAgo: 200 })), 'Probably not. No outside PR has been merged in over 6 months.');
  assert.equal(worth(prs(3, 1), { pushedAt: NOW - 181 * DAY }), 'Probably not. The last code change was pushed 6 months ago.');
  assert.equal(worth(prs(5, 1)), "Can't say yet. 1 of the 5 outside PRs here was merged."); // "Maybe" means Selective only
  // Archived and locked: the answer is all there is.
  assert.deepEqual(verdictFor(prs(20, 15), { archived: true }).answers, [{ label: 'Worth your time?', text: 'No. The repo is archived, so nothing can be merged.' }]);
  assert.deepEqual(verdictFor(prs(20, 15), { prsLocked: true }).answers, [{ label: 'Worth your time?', text: 'No. Only collaborators can open pull requests here.' }]);
});

test('watch out: at most two, in order of what matters most', () => {
  const watch = (list) => verdictFor(list).answers.find((a) => a.label === 'Note')?.text;
  assert.equal(watch(prs(40, 20)), undefined); // nothing stands out: no line
  assert.equal(watch(prs(20, 10)), 'Based on only 20 outside PRs.');
  // Quick closes (10 of 20) come before the small sample.
  assert.equal(watch(prs(20, 10, { closeMinutes: 30 })), '10 of 20 were closed within an hour of opening. Based on only 20 outside PRs.');
  assert.equal(watch(prs(40, 31, { closeMinutes: 30 })), undefined); // 9 of 40: under a quarter
  // Three apply (quick closes, label, small sample): the third is dropped.
  const labelled = prs(20, 2, { closeMinutes: 30 }).map((p, i) => (i >= 2 && i < 8 ? { ...p, labels: [{ name: 'spam' }] } : p));
  assert.equal(watch(labelled), '18 of 20 were closed within an hour of opening. 6 closed PRs were labelled spam.');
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
  assert.match(v.reasons[0], /^Missing: PRs opened 16 Aug–29 Sep\. GitHub's free search limit was used up\. batsy will try again on its own /);
  assert.equal(v.reasons[1], 'Opened 30 Sep–13 Nov: 17 of 18 merged.');
  assert.equal(v.answers.at(-1).parts[0].text, "Some of GitHub's data didn't load, so these numbers are partial.");
  assert.equal(v.retryAt, resetAt);
  const timedOut = windowsVerdict('apap', 7, { fail: { waiting: { error: 'timeout' } } });
  assert.deepEqual(timedOut.stats, ['18 of 19 merged', 'small sample', 'some data missing']);
  assert.equal(timedOut.reasons[0], "Missing: how long open PRs have waited. GitHub didn't answer in time. Reload the page to try again.");
  assert.ok(timedOut.reasons.includes('The repo has 7 open PRs in total.')); // still shown without the waiting line
  assert.equal(timedOut.retryAt, null);
  const http = windowsVerdict('apap', null, { fail: { w1: { error: 'http', status: 502 } } });
  assert.match(http.reasons[0], /^Missing: PRs opened 30 Sep–13 Nov\. GitHub returned an error \(HTTP 502\)\. Reload the page to try again\.$/);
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
    "Newest merge among the outside PRs checked: 4 months ago. PRs opened in the last 30 days aren't checked yet.",
    'The repo has 3 open PRs in total.',
    '60 of these were closed within an hour of opening; 10 were labelled rejected AI.',
    'Regulars (3+ PRs each): 0 of 6 merged. Everyone else: 2 of 90 merged.',
  ]);
  assert.equal(v.answers[1].text, 'Out of 10 outside PRs, fewer than 1 got merged, about 10 were closed.'); // 2 of 96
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
  assert.equal(computeVerdict({ archived: false, summary: s }, CFG, FIXTURE_NOW).state, 'noneYet');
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
  assert.equal(verdictFor(prs(100, 57)).state, 'open'); // just past the band around 50%
  assert.equal(verdictFor(prs(100, 43)).state, 'selective');
  assert.equal(verdictFor(prs(100, 27)).state, 'selective'); // just past the band around 20%
  assert.equal(verdictFor(prs(100, 13)).state, 'hard');
  // Within 6 points of a line: the same headline on both sides.
  for (const [n, m] of [[25, 11], [20, 9], [20, 10], [25, 14]]) assert.equal(verdictFor(prs(n, m)).state, 'aboutHalf', `${m} of ${n}`);
  for (const [n, m] of [[50, 7], [20, 3], [20, 4], [50, 13]]) assert.equal(verdictFor(prs(n, m)).state, 'aboutFifth', `${m} of ${n}`);
  assert.equal(verdictFor(prs(9, 9)).state, 'earlyOpen'); // under 10: an early read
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
  assert.equal(verdictFor(list).state, 'earlyOpen'); // 5 outside PRs, not 35
});

test('rejecting everything recently is "hard", not "quiet"', () => {
  assert.equal(verdictFor(prs(30, 0)).state, 'hard');
  assert.equal(verdictFor(prs(30, 0, { daysAgo: 400 })).state, 'quiet');
});

test('too few PRs and no push for over 180 days: quiet, not an early read', () => {
  const quiet = verdictFor(prs(3, 1), { pushedAt: NOW - 181 * DAY });
  assert.equal(quiet.state, 'quiet');
  assert.equal(quiet.headline, 'Quiet lately');
  assert.equal(quiet.reasons[0], 'The last code change was pushed 6 months ago.');
  assert.equal(quiet.nextStep, NEXT_STEPS.quiet);
  assert.equal(verdictFor(prs(3, 1), { pushedAt: NOW - 180 * DAY }).state, 'earlyMixed');
  assert.equal(verdictFor(prs(3, 1), { pushedAt: null }).state, 'earlyMixed'); // unknown push date: no guess
  assert.equal(verdictFor(prs(3, 1), { pushedAt: NOW - 400 * DAY, archived: true }).state, 'archived'); // archived still wins
});

test('the line has only the counts; time and open count are in the panel', () => {
  const v = verdictFor([...prs(10, 10), ...openPrs(5, 40)], {}, 42);
  assert.equal(v.state, 'open'); // 10 of 15
  assert.deepEqual(v.stats, ['10 of 15 merged', 'small sample', '5 still waiting']);
  assert.deepEqual(v.reasons, [
    "Newest merge among the outside PRs checked: 30 days ago. PRs opened in the last 30 days aren't checked yet.",
    'The repo has 42 open PRs in total.',
    'Merged PRs came from 10 different people.',
  ]);
  assert.deepEqual(verdictFor(prs(20, 10)).stats, ['10 of 20 merged', 'small sample', 'close to the line']);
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
  assert.ok(!four.answers.some((a) => a.label === 'Wait time')); // no time from 4
  assert.equal(four.reasons[0], "Newest merge among the outside PRs checked: 30 days ago. PRs opened in the last 30 days aren't checked yet.");
  const five = verdictFor(prs(10, 5));
  assert.deepEqual(five.stats, ['5 of 10 merged', 'small sample', 'close to the line']);
  assert.deepEqual(five.answers.find((a) => a.label === 'Wait time'), { label: 'Wait time', text: 'Merged ones take about 4 days.' });
  assert.ok(!five.reasons.some((r) => r.startsWith('Merged ones'))); // said once, in "Wait time"
});

test('quick closes: stated as a fact; when most of the sample, the next step changes', () => {
  const some = verdictFor(prs(20, 10, { closeMinutes: 30 })); // 10 of 20 quick: not most
  assert.ok(some.reasons.includes('10 of these were closed within an hour of opening.'));
  assert.equal(some.nextStep, NEXT_STEPS.aboutHalf); // 10 of 20: close to the line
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
  assert.match(many.reasons[0], /^Missing: /); // the gap is never the one dropped
  assert.ok(!many.reasons.some((r) => r.startsWith('Merged PRs came from')));
  for (const state of ['open', 'selective', 'hard', 'slow', 'quiet', 'archived', 'locked', 'earlyOpen', 'earlyHard', 'earlyMixed', 'few', 'noneYet', 'stale', 'partial', 'pendingFacts']) {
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
  assert.equal(none.state, 'noneYet');
  assert.deepEqual(none.stats, []);
  // No fallback search here, so it can't say "no outside PR has been opened here yet".
  assert.equal(none.headline, 'No recent outside PRs');
  assert.equal(none.answers[0].text, "Can't say yet. No outside PR was opened here 30 to 120 days ago.");
  assert.deepEqual(none.reasons, [
    'Opened 26 Sep–9 Nov: no outside PRs.',
    'Opened 12 Aug–25 Sep: no pull requests.',
    'No PR has been left open for more than 30 days. The repo has 12 open PRs in total.',
  ]);
  assert.ok(!JSON.stringify(none).includes('0 of 0'));
  // With at least one outside PR, the count is shown.
  const one = computeVerdict({ archived: false, summary: { ...summary([]), judgedOutside: 1, mergedOutside: 0, lastOutsideCloseAt: NOW } }, CFG, NOW);
  assert.deepEqual(one.stats, ['1 closed']); // 1 or 2: facts only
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

// ---- Small repos: the fallback search and the grades below 10 ----
// Made-up search replies (test/fixtures/small-*.json, written by hand with
// anonymised names): the two windows, the still-open search and the fallback.
function smallVerdict(key, { fallback, pushedAt, now: at } = {}) {
  const fx = require(`./fixtures/${key}.json`);
  const now = at || Date.parse(fx.fetched_at);
  const d = searchDates(CFG, Date.parse(fx.fetched_at));
  const windows = [{ ...d.windows[0], data: fx.w1 }, { ...d.windows[1], data: fx.w2 }];
  const entry = summarizeSearches(windows, fx.waiting, CFG, Date.parse(fx.fetched_at), { logins: fx.team || ['maintainer1'] }, fallback || { data: fx.fallback, excluded: fx.fallbackExcluded || 0 });
  return computeVerdict({ archived: false, pushedAt: pushedAt === undefined ? now - 3 * DAY : pushedAt, ...entry }, CFG, now);
}

test('small repo, 5 outside PRs (made up): an early read, the date, and the young one only reported', () => {
  const v = smallVerdict('small-5');
  assert.equal(v.state, 'earlyOpen');
  assert.equal(v.headline, 'Mostly merged so far');
  assert.deepEqual(v.stats, ['4 of 5 merged', 'limited data']);
  assert.equal(v.hints['limited data'], 'Based on only 5 outside PRs, opened since March 2025. One more PR either way could change this.');
  assert.deepEqual(v.answers.map((a) => a.text), [
    "Probably. Limited data: 4 of the 5 outside PRs here were merged.",
    'Of 5 outside PRs opened since March 2025, 4 were merged and 1 was closed. 1 more, opened in the last 30 days, is still open.',
    'last push 3 days ago.', // signs of life: only the free part until the panel is opened
  ]);
  assert.equal(v.wantsSigns, true);
  assert.ok(v.reasons.includes('Also checked: every PR here, the first in March 2025.'));
  assert.ok(v.reasons.includes('1 merged PR in the PRs checked came from bots (not counted as outside).'));
  // Never a percentage or an out-of-10 line under 10 PRs.
  assert.ok(!/%|Out of 10/.test(JSON.stringify(v)));
});

test('arkor (real replies, anonymised): bots and the team left out of the fallback, so #212 is counted', () => {
  const v = smallVerdict('arkor-small');
  // Window 1 held 98 dependabot PRs and 2 team PRs: before the fix the fallback
  // returned the same bot PRs and the panel said "Only 5 outside PRs so far".
  assert.deepEqual(v.stats.slice(0, 1), ['8 of 16 merged']);
  const watch = v.answers.find((a) => a.label === 'Note');
  assert.equal(watch.parts[0].text, 'Of the 111 PRs opened 30 to 120 days ago, only 5 came from outside. The rest came from the team (8) and bots (98).');
  assert.ok(v.reasons.includes('Also checked: the newest 100 of 137 PRs not from bots or the team, back to April 2026.'));
  // #212 (opened 4 Aug, merged, before both windows) is one of the 8 merged.
  const fx = require('./fixtures/arkor-small.json');
  const without = { ...fx.fallback, items: fx.fallback.items.filter((p) => p.number !== 212) };
  assert.deepEqual(smallVerdict('arkor-small', { fallback: { data: without, excluded: 2 } }).stats[0], '7 of 15 merged');
  assert.ok(!/maintainer/i.test(JSON.stringify(v))); // one group, "the team"; "outside", never "non-maintainers"
  assert.equal(watch.parts[1].text, 'Based on only 16 outside PRs, back to April 2026.');
  // Recent trend: all 8 merges are older than the windows, which hold 5 outside PRs, none merged.
  assert.equal(v.answers[0].text, 'Maybe. Older outside PRs got merged, but none of the 5 opened in the last 4 months.');
  // ...and the headline steps down with it, so the two never disagree.
  assert.equal(v.state, 'notLately');
  assert.deepEqual([v.headline, ...v.stats].join(' · '), 'Open in the past, not lately · 8 of 16 merged · none of the last 5');
  assert.equal(v.nextStep, 'Ask in an issue whether outside PRs are still welcome before you start.');
});

test('"Most" only above mostMergedShare; inside the band it says "Maybe", past it "Yes"', () => {
  const fx = require('./fixtures/arkor-small.json');
  const now = Date.parse(fx.fetched_at);
  const d = searchDates(CFG, now);
  const entry = summarizeSearches([{ ...d.windows[0], data: fx.w1 }, { ...d.windows[1], data: fx.w2 }], fx.waiting, CFG, now, { logins: fx.team }, { data: fx.fallback, excluded: 2 });
  const answer = (cfg) => computeVerdict({ archived: false, pushedAt: now, ...entry }, cfg, now).answers[0].text;
  const noTrend = { ...CFG, recentNoneMin: 99 }; // 8 of 16 merged, trend rule off
  assert.equal(answer(noTrend), 'Maybe. About half of the outside PRs here get merged.'); // 50%: in the band
  const noBand = { ...noTrend, borderlineBand: 0 };
  assert.equal(answer(noBand), 'Yes. About half of the outside PRs here get merged.');
  assert.equal(answer({ ...noBand, mostMergedShare: 0.49 }), 'Yes. Most outside PRs here get merged.');
});

test('small repo, 2 outside PRs (made up): facts only, no leaning', () => {
  const v = smallVerdict('small-2');
  assert.equal(v.state, 'few');
  assert.deepEqual([v.headline, ...v.stats].join(' · '), 'Only 2 outside PRs so far · 1 merged · 1 closed');
  assert.equal(v.answers[0].text, "Can't say yet. Only 2 outside PRs were opened here since February 2026.");
  assert.equal(v.answers[1].text, 'Of 2 outside PRs opened since February 2026, 1 was merged and 1 was closed.');
  assert.equal(v.nextStep, NEXT_STEPS.few);
  assert.ok(!/early|so far ·.*merged ·.*early|Probably/.test(v.answers[0].text));
});

test('small repo, no outside PRs at all (made up): "no outside PR has been opened here yet", only when every PR was checked', () => {
  const v = smallVerdict('small-0');
  assert.equal(v.state, 'noneYet');
  assert.equal(v.headline, 'No outside PRs here yet');
  assert.deepEqual(v.stats, []);
  assert.deepEqual(v.answers.map((a) => [a.label, a.text]), [
    ['Worth your time?', 'No outside PR has been opened here yet.'],
    ['Activity', 'last push 3 days ago.'],
  ]);
  assert.equal(v.nextStep, NEXT_STEPS.noneYet);
  // The fallback hit its cap: it can only say what the newest PRs show.
  const fx = require('./fixtures/small-0.json');
  const capped = smallVerdict('small-0', { fallback: { data: { ...fx.fallback, total_count: 250 } } });
  assert.equal(capped.headline, 'No recent outside PRs');
  assert.equal(capped.answers[0].text, "Can't say yet. None of the newest 4 PRs here, back to January 2026, came from outside.");
});

test('an outside PR opened last week is seen: no "no outside PR has been opened here yet" (fallback has no 30-day cut)', () => {
  const fx = require('./fixtures/small-0.json');
  const young = { ...fx.fallback.items[0], number: 9, author_association: 'NONE', user: { login: 'user1', type: 'User' }, state: 'open', closed_at: null, created_at: '2026-12-07T09:00:00Z', pull_request: { merged_at: null } };
  const v = smallVerdict('small-0', { fallback: { data: { ...fx.fallback, total_count: 5, items: [young, ...fx.fallback.items] } } });
  assert.equal(v.state, 'few');
  assert.equal([v.headline, ...v.stats].join(' · '), 'Only 1 outside PR so far · 1 opened in the last 30 days');
  assert.equal(v.answers[1].text, '1 outside PR was opened in the last 30 days and is still open.');
});

test('stale: the newest outside PR is over 12 months old, so facts and its date, no verdict', () => {
  // small-5 seen 2 years later: its newest outside PR (4 Dec 2026) is then old.
  const later = Date.parse('2028-12-20T12:00:00Z');
  const v = smallVerdict('small-5', { now: later, pushedAt: later - 3 * DAY });
  assert.equal(v.state, 'stale');
  assert.equal([v.headline, ...v.stats].join(' · '), 'No recent outside PRs · last one opened December 2026');
  assert.equal(v.answers[0].text, "Can't say yet. The last outside PR was opened in December 2026.");
  assert.ok(!v.stats.some((x) => /merged/.test(x))); // no leaning on the line
  assert.equal(CFG.staleOutsideDays, 365);
});

test('fallback search failing: no leaning and no "no outside PR has been opened here yet", the gap is named', () => {
  const resetAt = Date.parse('2026-12-14T12:00:40Z');
  const v = smallVerdict('small-0', { fallback: { error: 'searchLimited', resetAt } });
  assert.equal(v.state, 'partial');
  assert.equal(v.headline, 'Only part of the data loaded');
  assert.ok(v.stats.includes('some data missing'));
  assert.match(v.reasons[0], /^Missing: older PRs\. GitHub's free search limit was used up\. batsy will try again on its own /);
  assert.equal(v.retryAt, resetAt);
  assert.ok(!JSON.stringify(v).includes('first'));
});

test('early-read leanings: more than half merged, none merged and mostly closed, or mixed', () => {
  assert.equal(verdictFor(prs(5, 3)).state, 'earlyOpen');
  assert.equal(verdictFor(prs(4, 2)).state, 'earlyMixed'); // exactly half is not "most"
  assert.equal(verdictFor(prs(4, 0)).state, 'earlyHard');
  const waiting = verdictFor([...prs(1, 0), ...openPrs(3, 40)]);
  assert.equal(waiting.state, 'earlyMixed'); // all still waiting isn't a rejection
  assert.equal(waiting.answers[0].text, "Can't say yet. None of the 4 outside PRs here has been merged yet.");
  assert.ok(waiting.answers.some((a) => a.text.includes('Most are still waiting for a review.')));
  assert.equal(verdictFor(prs(4, 0)).answers[0].text, "Probably not. Limited data: None of the 4 outside PRs here was merged.");
  assert.equal(verdictFor(prs(2, 1)).state, 'few');
  assert.equal(verdictFor(prs(3, 1)).state, 'earlyMixed'); // earlyReadMin is 3
  assert.deepEqual([CFG.earlyReadMin, CFG.minOutsidePrs, CFG.earlyOpenShare], [3, 10, 0.5]);
});

test('activity: shown on every repo, filled in after the panel opens, next step uses them', () => {
  const fx = require('./fixtures/small-5.json');
  const now = Date.parse(fx.fetched_at);
  const d = searchDates(CFG, now);
  const base = (key) => {
    const f = require(`./fixtures/${key}.json`);
    return { archived: false, pushedAt: now - 3 * DAY, ...summarizeSearches([{ ...d.windows[0], data: f.w1 }, { ...d.windows[1], data: f.w2 }], f.waiting, CFG, now, { logins: ['maintainer1'] }, { data: f.fallback }) };
  };
  const signsLine = (v) => v.answers.find((a) => a.label === 'Activity');
  const open = computeVerdict({ ...base('small-5'), signs: { contributing: true, goodFirstIssues: 4 } }, CFG, now);
  assert.equal(signsLine(open).text, 'last push 3 days ago · CONTRIBUTING guide available.');
  assert.equal(open.answers.find((a) => a.label === 'Where to start').text, '4 good first issues nobody has taken.');
  const oneFree = computeVerdict({ ...base('small-5'), signs: { goodFirstIssues: 1 } }, CFG, now);
  assert.equal(oneFree.answers.find((a) => a.label === 'Where to start').text, '1 good first issue nobody has taken.');
  assert.equal(open.nextStep, "Read the CONTRIBUTING guide, then pick an issue and check it's free.");
  assert.equal(open.wantsSigns, false); // already loaded: don't ask again
  // Only what was found is said. Built on an assumption: GitHub's community
  // profile can miss an org-wide CONTRIBUTING guide (apap reported none on
  // 15 Dec 2026), and a repo can name its label in a way batsy doesn't know (the OR
  // itself was checked live, see gfi-or-check.json), so neither "no guide" nor
  // "no good first issues" is ever claimed.
  const nothing = computeVerdict({ ...base('small-5'), signs: { contributing: false, goodFirstIssues: 0 } }, CFG, now);
  assert.equal(signsLine(nothing).text, 'last push 3 days ago.');
  assert.ok(!nothing.answers.some((a) => a.label === 'Where to start')); // 0: no line
  assert.equal(nothing.nextStep, NEXT_STEPS.earlyOpen);
  // None yet: the good first issues become the next step.
  const none = computeVerdict({ ...base('small-0'), signs: { contributing: false, goodFirstIssues: 3 } }, CFG, now);
  assert.equal(none.nextStep, 'Start with one of the 3 good first issues nobody has taken, and comment first so a maintainer knows.');
  const one = computeVerdict({ ...base('small-0'), signs: { goodFirstIssues: 1 } }, CFG, now);
  assert.equal(one.nextStep, 'Start with the good first issue nobody has taken, and comment first so a maintainer knows.');
  // Every repo asks for them when the panel opens, not only small ones.
  assert.equal(windowsVerdict('pandas', 349).wantsSigns, true);
  // The guide is a link when GitHub gave its address; the dots stay outside the link.
  const url = 'https://github.com/o/r/blob/main/CONTRIBUTING.md';
  const linked = signsLine(computeVerdict({ ...base('small-5'), signs: { contributing: true, contributingUrl: url } }, CFG, now));
  assert.deepEqual(linked.parts.map((p) => [p.text, p.href || null]), [['last push 3 days ago', null], ['·', null], ['CONTRIBUTING guide available', url], ['.', null]]);
  // Archived and collaborators-only repos: no Activity line, no extra calls.
  assert.equal(computeVerdict({ ...base('small-5'), archived: true }, CFG, now).wantsSigns, false);
});

// ---- What gets merged: the label on at least half of all merged outside PRs ----
test('what gets merged: a kind label on at least half of the merges, never a process label, a tie or under 5 merges', () => {
  const now = Date.parse('2026-12-15T00:00:00Z');
  const pr = (labels, merged = true) => ({
    user: { login: `u${Math.random()}`, type: 'User' }, author_association: 'NONE', state: 'closed', draft: false,
    created_at: '2026-10-01T00:00:00Z', closed_at: '2026-10-03T00:00:00Z', merged_at: merged ? '2026-10-03T00:00:00Z' : null,
    labels: labels.map((name) => ({ name })),
  });
  const label = (prs) => summarizePrs(prs, CFG, now).mergedLabel;
  // Unlabelled merges count in the total: 6 Docs of 9 merged (not of 6 labelled); unmerged Docs PRs don't count.
  const mixed = [...Array(6).fill(['Docs']), [], [], ['Bug']].map((l) => pr(l)).concat(Array(5).fill(['Docs']).map((l) => pr(l, false)));
  assert.deepEqual(label(mixed), { name: 'Docs', count: 6, of: 9 });
  assert.equal(label(Array(4).fill(['Docs']).map((l) => pr(l))), null); // under minMergedForTime
  assert.equal(label([['Docs'], ['Docs'], ['Docs'], ['Bug'], ['Bug'], ['Bug']].map((l) => pr(l))), null); // tie
  assert.equal(label([['Docs'], ['Docs'], [], [], [], []].map((l) => pr(l))), null); // under half
  assert.equal(label(Array(6).fill(['size/S', 'Needs Review', 'maintainer-engaged']).map((l) => pr(l))), null); // process labels only
});

test('what gets merged in the panel: godot "mostly bug"; nothing on pandas, apap, arkor or while the team check is pending', () => {
  const line = (v) => v.answers.find((a) => a.label === 'What gets merged');
  const godot = line(windowsVerdict('godot', 100));
  assert.equal(godot.text, 'mostly bug (27 of 36).');
  assert.equal(godot.hint, 'Labels on the 36 outside PRs merged here, from the PRs batsy checked. Labels can change after merging.');
  assert.equal(line(windowsVerdict('pandas', 349)), undefined); // top kind label "Bug" is on only 3 of 18
  assert.equal(line(windowsVerdict('apap')), undefined); // "maintainer-engaged" is a process label
  assert.equal(line(smallVerdict('arkor-small')), undefined); // "Open in the past, not lately": the merges are old
  assert.equal(line(windowsVerdict('godot', 100, { fail: { team: { error: 'limit' } } })), undefined); // team pending
  // 50% to 60%: "about half".
  const g = windowsVerdict('godot', 100, { mergedLabel: { name: 'Docs', count: 5, of: 10 } });
  const half = line(g);
  assert.equal(half.text, 'about half Docs (5 of 10).');
});

test('borderline band: same words both sides of a line, with the hover; other states still win', () => {
  const half = verdictFor(prs(20, 10));
  assert.equal(half.headline, 'About half of outside PRs get merged');
  assert.equal(half.answers[0].text, 'Maybe. About half of the outside PRs here get merged.');
  assert.match(half.hints['close to the line'], /^Close to the line batsy uses to tell Open from Selective\. batsy reads a sample of PRs, and a sample can land several points away from the full count: in our checks usually within 6, once 11\.$/);
  const fifth = verdictFor(prs(20, 4));
  assert.equal(fifth.headline, 'About 1 in 5 outside PRs get merged');
  assert.equal(fifth.answers[0].text, 'Probably not. About 1 in 5 outside PRs here get merged.');
  assert.match(fifth.hints['close to the line'], /tell Selective from Hard\./);
  assert.equal(verdictFor(prs(20, 9)).headline, half.headline); // 45% and 50% read the same
  // Quiet and slow are checked first.
  assert.equal(verdictFor(prs(20, 10, { daysAgo: 200 })).state, 'quiet');
  assert.equal(verdictFor([...prs(10, 5), ...openPrs(12, 40)]).state, 'slow');
  // The band width lives in config.
  assert.equal(computeVerdict({ archived: false, summary: summary(prs(20, 10)) }, { ...CFG, borderlineBand: 0 }, NOW).state, 'open');
});

test('busy repo note: only when under thinSampleShare of the windows was read, and never on small samples', () => {
  const fx = (part) => require(`./fixtures/pandas-search-${part}.json`);
  const now = Date.parse(fx('w1').fetched_at);
  const d = searchDates(CFG, now);
  const entry = summarizeSearches([{ ...d.windows[0], data: fx('w1') }, { ...d.windows[1], data: fx('w2') }], fx('waiting'), CFG, now, { logins: [] });
  const note = (cfg) => (computeVerdict({ archived: false, ...entry }, cfg, now).answers.find((a) => a.label === 'Note') || {}).text || '';
  assert.match(note(CFG), /Busy repo: batsy read 200 of its 1,786 recent PRs/);
  assert.ok(!note({ ...CFG, thinSampleShare: 0.1 }).includes('Busy repo')); // 200 of 1,786 is 11%: over a 10% cut-off
  // A window that holds everything (apap) gets no note.
  assert.ok(!JSON.stringify(windowsVerdict('apap')).includes('Busy repo'));
});

test('0.5.1 polish: nearly all, commas, slow wait time, process labels', () => {
  assert.equal(verdictFor(prs(40, 39)).answers.find((a) => a.label === 'Track record').text, 'Out of 10 outside PRs, nearly all got merged.');
  // Commas on big counts.
  assert.ok(verdictFor(prs(20, 15), {}, 3507).reasons.includes('The repo has 3,507 open PRs in total.'));
  // Slow: how long open ones waited, even under slowWaitDays.
  const now = NOW;
  const entry = { archived: false, pushedAt: now, summary: summary([...prs(10, 2), ...openPrs(12, 40)]), waiting: { total: 12, count: 12, checked: 12, capped: false, medianDays: 40, longestDays: 60 } };
  const slow = computeVerdict(entry, CFG, now);
  assert.equal(slow.state, 'slow');
  assert.match(slow.answers.find((a) => a.label === 'Wait time').text, /Open ones have typically waited/);
  // "triaged" is about the PR's state, not what it changes.
  const labelled = (name) => summary(prs(10, 8).map((x) => ({ ...x, labels: [{ name }] }))).mergedLabel;
  assert.equal(labelled('bug').name, 'bug'); // a real topic still shows
  for (const name of ['triaged', 'needs-triage', 'stale', 'wip', 'ready']) assert.equal(labelled(name), null, name);
});

test('Slow with the open list capped: GitHub\'s total instead of a typical wait; drafts said apart', () => {
  const entry = { archived: false, pushedAt: NOW, summary: summary([...prs(10, 2), ...openPrs(12, 40)]), waiting: { total: 2045, count: 74, checked: 100, capped: true, medianDays: null, longestDays: 600 } };
  const v = computeVerdict(entry, CFG, NOW);
  assert.equal(v.state, 'slow');
  assert.match(v.answers.find((a) => a.label === 'Wait time').text, /2,045 PRs have been open for more than 30 days\.$/);
  // Outside drafts aren't judged, so the Note counts them apart and its outside count matches the line.
  const au = { checked: 200, bots: 12, team: 147, drafts: 2, outside: 39 };
  const note = computeVerdict({ ...entry, authors: au }, CFG, NOW).answers.find((a) => a.label === 'Note').text;
  assert.match(note, /^Of the 200 PRs opened 30 to 120 days ago, only 39 came from outside, plus 2 unfinished drafts from outside, which aren't judged\. The rest came from the team \(147\) and bots \(12\)\./);
});

test('labels: a namespaced "ai/" area is not an AI label; bot: labels are ignored', () => {
  const { summarizePrs } = require('../lib/prs.js');
  const closed = (name) => prs(10, 0).map((x) => ({ ...x, labels: [{ name }] }));
  assert.equal(summarizePrs(closed('ai/kind:bugfix'), CFG, NOW).rejectLabel, null);
  assert.equal(summarizePrs(closed('kind/spam'), CFG, NOW).rejectLabel.name, 'kind/spam');
  assert.equal(summarizePrs(closed('rejected AI'), CFG, NOW).rejectLabel.name, 'rejected AI');
  assert.equal(summarizePrs(closed('bot: spam'), CFG, NOW).rejectLabel, null);
  const merged = summarizePrs(prs(10, 8).map((x) => ({ ...x, labels: [{ name: 'bot:merge' }] })), CFG, NOW);
  assert.equal(merged.mergedLabel, null);
});

test('spreadWindow: both ends named only when the oldest end added PRs and some are still unread', () => {
  const pr = (number, day) => ({ number, created_at: `2026-10-${String(day).padStart(2, '0')}T00:00:00Z` });
  const newest = { total_count: 500, items: [pr(9, 20), pr(8, 19)] };
  const both = spreadWindow(newest, { total_count: 500, items: [pr(1, 2), pr(2, 3)] });
  assert.equal(both.items.length, 4);
  assert.deepEqual(both.spread, { oldestTo: Date.parse('2026-10-03T00:00:00Z'), newestFrom: Date.parse('2026-10-19T00:00:00Z'), newest: 2, oldest: 2 });
  // Same PRs back, or none: nothing new was read, so no second stretch.
  assert.equal(spreadWindow(newest, { total_count: 500, items: [pr(9, 20)] }).spread, null);
  assert.equal(spreadWindow(newest, { total_count: 500, items: [] }).spread, null);
  // The two ends met: every PR was read, so it's a plain full window.
  assert.equal(spreadWindow({ total_count: 3, items: [pr(9, 20), pr(8, 19)] }, { total_count: 3, items: [pr(8, 19), pr(7, 18)] }).spread, null);
});
