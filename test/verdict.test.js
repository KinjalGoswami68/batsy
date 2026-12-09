// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const CFG = require('../config.js');
const { isOutsider, isRejectLabel, median, summarizePrs } = require('../lib/prs.js');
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
  // The line stays short; the rest is in the panel.
  assert.deepEqual(v.stats, ['15 of 45 merged', '17 still waiting']);
  assert.deepEqual(v.reasons, [
    '15 of 45 pull requests from non-maintainers (opened 30–38 days ago) were merged; 17 are still waiting.',
    'Merged ones typically took about 7 days.',
    'The repo has 349 open PRs in total.',
    '1 of these was closed within an hour of opening.',
    'Merged PRs came from 12 different people.',
  ]);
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
    '2 of 96 pull requests from non-maintainers (opened 3–7 months ago) were merged.',
    'Too few merged PRs to give a typical time.',
    'The repo has 3 open PRs in total.',
    '60 of these were closed within an hour of opening; 10 were labelled rejected AI.',
    'Merged PRs came from 2 different people.',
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

test('the line has only the sample and waiting; time, period and open count are in the panel', () => {
  const v = verdictFor([...prs(10, 10), ...openPrs(5, 40)], {}, 42);
  assert.equal(v.state, 'open'); // 10 of 15
  assert.deepEqual(v.stats, ['10 of 15 merged', '5 still waiting']);
  assert.deepEqual(v.reasons, [
    '10 of 15 pull requests from non-maintainers (opened 34–40 days ago) were merged; 5 are still waiting.',
    'Merged ones typically took about 4 days.',
    'The repo has 42 open PRs in total.',
    'Merged PRs came from 10 different people.',
    'Last outside PR merged 30 days ago.',
  ]);
  assert.deepEqual(verdictFor(prs(20, 10)).stats, ['10 of 20 merged']);
  assert.equal(verdictFor(prs(20, 10), {}, 1).reasons[2], 'The repo has 1 open PR in total.');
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
  assert.deepEqual(four.stats, ['4 of 10 merged']);
  assert.equal(four.reasons[1], 'Too few merged PRs to give a typical time.');
  const five = verdictFor(prs(10, 5));
  assert.deepEqual(five.stats, ['5 of 10 merged']);
  assert.equal(five.reasons[1], 'Merged ones typically took about 4 days.');
});

test('quick closes: stated as a fact; when most of the sample, the next step changes', () => {
  const some = verdictFor(prs(20, 10, { closeMinutes: 30 })); // 10 of 20 quick: not most
  assert.equal(some.reasons[2], '10 of these were closed within an hour of opening.');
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
  assert.equal(verdictFor(withLabel(6, 'spam')).reasons[2], '6 of these were labelled spam.');
});

test('at most 5 reasons, and every state has a next step', () => {
  const many = verdictFor(prs(43, 31, { closeMinutes: 10 }), {}, 7);
  assert.equal(many.reasons.length, 5); // 6 available: "last merged" is dropped first
  assert.ok(!many.reasons.some((r) => r.startsWith('Last outside PR')));
  for (const state of ['open', 'selective', 'hard', 'slow', 'quiet', 'archived', 'locked', 'notEnough']) {
    assert.ok(NEXT_STEPS[state], state);
  }
  assert.equal(verdictFor(prs(3, 1)).reasons[0], '1 of 3 pull requests from non-maintainers (opened 34 days ago) was merged.');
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

test('no outside PRs in the sample: plain words, never "0 of 0"', () => {
  const s = (over) => ({ ...summary([]), ...over });
  const none = computeVerdict({ archived: false, summary: s({ sampleSize: 100 }) }, CFG, NOW, 12);
  assert.equal(none.state, 'notEnough');
  assert.deepEqual(none.stats, []);
  assert.equal(none.reasons[0], 'None of the 100 most recent pull requests opened more than 30 days ago came from non-maintainers.');
  assert.equal(none.reasons[1], 'The repo has 12 open PRs in total.');
  const few = computeVerdict({ archived: false, summary: s({ sampleSize: 7 }) }, CFG, NOW);
  assert.equal(few.reasons[0], 'None of the 7 pull requests opened more than 30 days ago came from non-maintainers.');
  for (const v of [none, few]) assert.ok(!JSON.stringify(v).includes('0 of 0'));
  // With at least one outside PR, the count is shown as before.
  const one = computeVerdict({ archived: false, summary: s({ sampleSize: 100, judgedOutside: 1, mergedOutside: 0, lastOutsideCloseAt: NOW }) }, CFG, NOW);
  assert.deepEqual(one.stats, ['0 of 1 merged']);
});

test('about this repo: facts and description from the repo details batsy already fetches', () => {
  const { projectFields } = require('../lib/verdict.js');
  const pandasRepo = require('./fixtures/pandas-repo.json');
  const entry = { archived: false, pushedAt: Date.parse(pandasRepo.pushed_at), project: projectFields(pandasRepo), summary: summary([]) };
  const v = computeVerdict(entry, CFG, NOW);
  assert.equal(v.project.facts, 'Python · 50,815 stars · BSD-3-Clause · last push today');
  // Long descriptions are cut to 140 characters, ending in an ellipsis.
  assert.equal(v.project.description.length, 140);
  assert.ok(v.project.description.startsWith('Flexible and powerful data analysis'));
  assert.ok(v.project.description.endsWith('…'));
});

test('about this repo: missing language, licence cases, one star, short description', () => {
  const { projectFields } = require('../lib/verdict.js');
  const facts = (details, pushedAt = null) =>
    computeVerdict({ archived: false, pushedAt, project: projectFields(details), summary: summary([]) }, CFG, NOW).project;
  const apap = require('./fixtures/apap-repo.json'); // GitHub finds no licence here
  assert.equal(facts(apap).facts, 'HTML · 22 stars · no licence found');
  assert.equal(facts(apap).description, 'Accord Project Agreement Protocol. Agreement Runtime and MCP Server');
  assert.equal(facts({ stargazers_count: 1, license: { spdx_id: 'NOASSERTION' } }).facts, '1 star · custom licence');
  assert.equal(facts({ stargazers_count: 0, license: null, description: '  ' }).description, null);
  assert.equal(facts({ license: { spdx_id: 'MIT' } }, NOW - 40 * DAY).facts, 'MIT · last push 40 days ago');
  // An older cache entry without these fields simply has no "About this repo".
  assert.equal(computeVerdict({ archived: false, summary: summary([]) }, CFG, NOW).project, null);
});

test('about this repo is there in every state, including archived and closed to outside PRs', () => {
  const { projectFields } = require('../lib/verdict.js');
  const atom = require('./fixtures/atom-repo.json');
  const flask = require('./fixtures/flask-repo.json');
  const archived = computeVerdict({ archived: true, pushedAt: Date.parse(atom.pushed_at), project: projectFields(atom), summary: summary([]) }, CFG, NOW);
  assert.equal(archived.project.facts, 'JavaScript · 60,659 stars · MIT · last push 4 years ago');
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
  assert.ok(v.reasons.includes('58 of these came from 6 regular contributors (3 or more PRs each). Among everyone else, 7 of 13 were merged.'));
  // It replaces the "different people" line, so the panel doesn't grow.
  assert.ok(!v.reasons.some((r) => r.startsWith('Merged PRs came from')));
  assert.ok(v.reasons.length <= 5);
});

test('regular contributors: not mentioned when they wrote under a third of the sample (pandas)', () => {
  const j = require('./fixtures/pandas-search-30d.json');
  const s = summarizePrs(j.items, CFG, Date.parse(j.fetched_at));
  assert.equal(s.regularAuthors, 1);
  assert.equal(s.regularPrs, 3); // 3 of 45: well under a third
  const v = computeVerdict({ archived: false, summary: s }, CFG, Date.parse(j.fetched_at));
  assert.ok(!v.reasons.some((r) => r.includes('regular contributor')));
  assert.ok(v.reasons.includes('Merged PRs came from 12 different people.'));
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
  assert.ok(verdictFor(list).reasons.includes('3 of these came from 1 regular contributor (3 or more PRs in this sample). Among everyone else, 1 of 4 was merged.'));
});

test('regular contributors: when they wrote everything, it says so', () => {
  const list = prs(12, 6).map((p, i) => ({ ...p, user: { login: i < 6 ? 'ann' : 'ben', type: 'User' } }));
  assert.ok(verdictFor(list).reasons.includes('All of these came from 2 regular contributors (3 or more PRs each).'));
});
