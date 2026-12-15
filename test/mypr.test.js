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
  assert.equal(veryFew(evidence.slice(5), 70, CFG), false); // too few to tell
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
  assert.deepEqual(f.reviews, [{ login: 'user1', assoc: 'MEMBER', at: Date.parse('2022-01-12T04:39:44Z'), state: 'approved', bot: false }]);
  assert.equal(f.comments.length, 1);
  assert.equal(f.timeline, true);
  assert.equal(prFacts(pr).timeline, false);
});

// ---- Step B: rules 3-6b ----
// Review states "approved" (seen live) and "changes_requested" (assumed,
// compared case-insensitively): the changes_requested tests rest on that assumption.
const iso = (days) => new Date(at(days)).toISOString();
const review = (login, assoc, days, state) => ({ event: 'reviewed', user: { login, type: 'User' }, author_association: assoc, submitted_at: iso(days), state });
const comment = (login, assoc, days) => ({ event: 'commented', user: { login, type: 'User' }, author_association: assoc, created_at: iso(days) });

test('rule 3: latest maintainer review asks for changes, and the user has not commented since', () => {
  const ev = [review('user2', 'MEMBER', 1, 'CHANGES_REQUESTED')];
  const l = line(pr, { now: at(5) }, ev);
  assert.equal(l.rule, '3');
  assert.equal(text(l), "A maintainer asked for changes 4 days ago. Once you've pushed fixes, reply to their comments so they know.");
  // The user replied since: falls through (here to rule 6).
  assert.equal(line(pr, { now: at(5) }, [...ev, comment('user1', 'CONTRIBUTOR', 2)]).rule, '6');
  // A non-maintainer's review doesn't count.
  assert.equal(line(pr, { now: at(5) }, [review('user3', 'NONE', 1, 'changes_requested')]).rule, '7a');
  // A team-list member with a plain association does.
  assert.equal(line(pr, { now: at(5), teamLogins: ['user3'] }, [review('user3', 'CONTRIBUTOR', 1, 'changes_requested')]).rule, '3');
});

test('rule 4: latest maintainer review approves; from 14 days a polite nudge', () => {
  assert.equal(text(line(pr, { now: at(4) }, [review('user2', 'OWNER', 1, 'approved')])), 'A maintainer approved this 3 days ago. Merging is up to them now.');
  assert.equal(
    text(line(pr, { now: at(17) }, [review('user2', 'OWNER', 1, 'approved')])),
    "A maintainer approved this 16 days ago. Merging is up to them now. It's fair to ask politely if anything else is needed.",
  );
  // A later "changes requested" wins over an earlier approval; "commented" reviews decide nothing.
  const ev = [review('user2', 'MEMBER', 1, 'approved'), review('user2', 'MEMBER', 2, 'changes_requested'), review('user2', 'MEMBER', 3, 'commented')];
  assert.equal(line(pr, { now: at(4) }, ev).rule, '3');
});

test('rule 5: checks failing, only when the page said so', () => {
  assert.equal(text(line(pr, { now: at(4), checksFailing: true })), 'Some checks are failing. Fixing them first usually gets a faster review.');
  assert.equal(line(pr, { now: at(4), checksFailing: null }).rule, '7a'); // not found: no claim
});

test('rule 6: last comment under 7 days old with no maintainer reply since', () => {
  assert.equal(text(line(pr, { now: at(6) }, [comment('user1', 'CONTRIBUTOR', 1)])), 'You last commented 5 days ago. Give it at least a week before asking again.');
  // A maintainer replied after it: no rule 6.
  assert.equal(line(pr, { now: at(6) }, [comment('user1', 'CONTRIBUTOR', 1), comment('user2', 'MEMBER', 2)]).rule, '7a');
});

test('rule 6b: 2+ comments since the last maintainer reply, newest over 7 days old', () => {
  const ev = [comment('user2', 'MEMBER', 0), comment('user1', 'CONTRIBUTOR', 1), comment('user1', 'CONTRIBUTOR', 3), comment('user1', 'CONTRIBUTOR', 5), comment('user1', 'CONTRIBUTOR', 6)];
  const l = line(pr, { now: at(20) }, ev);
  assert.equal(l.rule, '6b');
  assert.equal(text(l), "You've commented 4 times and no maintainer has replied yet. Try another channel the project lists, or move on.");
  // One comment only: timing instead.
  assert.equal(line(pr, { now: at(20) }, [comment('user1', 'CONTRIBUTOR', 6)]).rule, '7b');
});

test('rules 6 and 6b are skipped while the team check is pending', () => {
  assert.equal(line(pr, { now: at(6), teamPending: true }, [comment('user1', 'CONTRIBUTOR', 1)]).rule, '7a');
  const ev = [comment('user1', 'CONTRIBUTOR', 1), comment('user1', 'CONTRIBUTOR', 3)];
  assert.equal(line(pr, { now: at(20), teamPending: true }, ev).rule, '7b');
});

test('draft and archived still come before the conversation rules', () => {
  const ev = [review('user2', 'MEMBER', 1, 'approved')];
  assert.equal(line({ ...pr, draft: true }, { now: at(4) }, ev).rule, '2');
  assert.equal(line(pr, { now: at(4), repo: { archived: true } }, ev).rule, '1');
});

// ---- Contributor context: counts only ----
const { contextCounts, contextLine } = require('../lib/mypr.js');

test('contributor context: earlier PRs here, merged ones, and PRs across GitHub this week', () => {
  const fx = require('./fixtures/who-search.json');
  // #520 is newer than #501 and #501 is this PR: only #480 and #470 are earlier.
  const c = contextCounts(fx.here.items, fx.here.total_count, 501, opened, fx.week.total_count);
  assert.deepEqual(c, { earlier: 2, merged: 1, atLeast: false, week: 41 });
  const l = contextLine(c);
  assert.equal(l.parts[0].text, '2 earlier PRs to this repo. 1 merged here before. Opened 41 PRs across GitHub in the last 7 days.');
  assert.equal(l.parts[0].hint, "Public pull requests only, from GitHub's search.");
  assert.equal(l.level, 'who');
  const first = contextLine({ earlier: 0, merged: 0, atLeast: false, week: 1 });
  assert.equal(first.parts[0].text, 'First PR to this repo. 0 merged here before. Opened 1 PR across GitHub in the last 7 days.');
  assert.equal(contextLine({ earlier: 1, merged: 1, atLeast: false, week: 2 }).parts[0].text, '1 earlier PR to this repo. 1 merged here before. Opened 2 PRs across GitHub in the last 7 days.');
  // More PRs than one search returns: "At least", and no line when none of them is older.
  assert.match(contextLine({ earlier: 60, merged: 40, atLeast: true, week: 3 }).parts[0].text, /^At least 60 earlier PRs to this repo\. At least 40 merged here before\./);
  assert.equal(contextLine({ earlier: 0, merged: 0, atLeast: true, week: 3 }), null);
});

test('contributor context never labels or scores anyone', () => {
  const words = JSON.stringify([contextLine({ earlier: 0, merged: 0, atLeast: false, week: 300 }), contextLine({ earlier: 9, merged: 0, atLeast: false, week: 0 })]);
  assert.ok(!/spam|bot|\bai\b|suspicious|score|risk|new contributor|trust/i.test(words));
});

// ---- Review bots and very long waits ----
const botsFx = require('./fixtures/mypr-bots.json');
const botsNow = Date.parse(botsFx.fetched_at);
const botsLine = (events = botsFx.events, ctx = {}) =>
  trackerLine(prFacts(botsFx.pr, events), { viewer: 'user1', teamLogins: [], repo: botsFx.repo, now: botsNow, ...ctx }, CFG);
const human = (login, assoc, iso) => ({ event: 'commented', user: { login, type: 'User' }, author_association: assoc, created_at: iso });

test('review bots: the user has not replied to them, so the next move is theirs (counts bots that reviewed, not comments)', () => {
  const l = botsLine();
  assert.equal(l.rule, 'bots');
  // 5 bots in the fixture, but bot4 only left plain comments: 4 reviewed.
  assert.equal(text(l), "4 review bots commented on this PR and there's no reply from you. Check what they flagged before you ask a maintainer.");
  const one = botsLine(botsFx.events.filter((e) => e.user.login === 'bot1[bot]'));
  assert.equal(text(one), "1 review bot commented on this PR and there's no reply from you. Check what they flagged before you ask a maintainer.");
  // Comes after failing checks, before rule 6.
  assert.equal(botsLine(undefined, { checksFailing: true }).rule, '5');
});

test('a welcome bot\'s plain comment, or bot approvals only: the normal timing line', () => {
  const welcome = [{ event: 'commented', user: { login: 'welcome[bot]', type: 'Bot' }, author_association: 'NONE', created_at: '2026-08-12T10:05:00Z' }];
  const w = botsLine(welcome);
  assert.equal(w.rule, '7d');
  assert.equal(text(w), "You've waited 125 days. Merged ones here took less than a day. No maintainer has commented yet. Ask once whether it's still wanted.");
  const approvals = ['bot1[bot]', 'bot2[bot]'].map((login) => ({ event: 'reviewed', user: { login, type: 'Bot' }, author_association: 'NONE', state: 'APPROVED', submitted_at: '2026-08-12T11:00:00Z' }));
  assert.equal(botsLine(approvals).rule, '7d');
});

test('review bots: once the user has commented after them, the timing rules take over', () => {
  const replied = [...botsFx.events, human('user1', 'CONTRIBUTOR', '2026-08-13T10:00:00Z')];
  const l = botsLine(replied);
  assert.equal(l.rule, '7d');
  assert.equal(text(l), "You've waited 125 days. Merged ones here took less than a day. No maintainer has commented yet. Ask once whether it's still wanted.");
});

test("bots are never a maintainer's reply, even with a MEMBER association", () => {
  const memberBot = { login: 'bot9[bot]', type: 'Bot' };
  const mine = human('user1', 'CONTRIBUTOR', '2026-12-12T10:00:00Z');
  // A bot "approval" is not rule 4, and a bot comment after the user's isn't a reply (rule 6 holds).
  const approve = { event: 'reviewed', user: memberBot, author_association: 'MEMBER', state: 'approved', submitted_at: '2026-12-11T10:00:00Z' };
  assert.equal(botsLine([approve, mine]).rule, '6');
  // A bot comment never counts as "a maintainer commented" in 7d.
  const botNote = { event: 'commented', user: memberBot, author_association: 'MEMBER', created_at: '2026-08-12T11:00:00Z' };
  assert.match(text(botsLine([botNote, human('user1', 'CONTRIBUTOR', '2026-08-13T10:00:00Z')])), /No maintainer has commented yet\./);
});

test('7d: the "no maintainer" sentence only when no maintainer commented and the team was checked', () => {
  const mine = human('user1', 'CONTRIBUTOR', '2026-08-13T10:00:00Z');
  const withMaint = [human('user2', 'MEMBER', '2026-08-12T12:00:00Z'), mine];
  assert.equal(text(botsLine(withMaint)), "You've waited 125 days. Merged ones here took less than a day. Ask once whether it's still wanted.");
  assert.equal(text(botsLine([mine], { teamPending: true })), "You've waited 125 days. Merged ones here took less than a day. Ask once whether it's still wanted.");
});

test('7d needs a wait over trackerLongWaitDays and too little 7c evidence; else 7b', () => {
  const mine = [human('user1', 'CONTRIBUTOR', '2026-08-13T10:00:00Z')];
  const day = 24 * 60 * 60 * 1000;
  const at60 = Date.parse(botsFx.pr.created_at) + 60 * day + 3600e3;
  assert.equal(botsLine(mine, { now: at60 }).rule, '7b'); // 60 days is not over 60
  assert.equal(botsLine(mine, { now: at60 + day }).rule, '7d');
  // Enough evidence, and more than 10% merged: "fair to ask politely now" stands.
  const plenty = [...Array(10).fill([200, 'o', null]), [200, 'm', 80], [200, 'm', 85]];
  assert.equal(botsLine(mine, { repo: { ...botsFx.repo, evidence: plenty } }).rule, '7b');
});

test('contributor context only on open PRs from outside', () => {
  const { wantsContext } = require('../lib/mypr.js');
  const pr = { ...require('./fixtures/mypr-pr.json'), user: { login: 'user7', type: 'User' }, author_association: 'CONTRIBUTOR' };
  assert.equal(wantsContext(prFacts(pr), 'maint1', ['maint1']), true);
  assert.equal(wantsContext(prFacts({ ...pr, state: 'closed', pull_request: { merged_at: '2026-12-10T00:00:00Z' } }), 'maint1', ['maint1']), false);
  assert.equal(wantsContext(prFacts({ ...pr, state: 'closed' }), 'maint1', ['maint1']), false);
  for (const role of ['OWNER', 'MEMBER', 'COLLABORATOR']) assert.equal(wantsContext(prFacts({ ...pr, author_association: role }), 'maint1', ['maint1']), false);
  assert.equal(wantsContext(prFacts(pr), 'maint1', ['maint1', 'user7']), false); // on the saved team list
  assert.equal(wantsContext(prFacts(pr), 'user7', ['user7']), false); // the viewer's own PR
});
