// Pure: turns a cached repo summary into what the user reads: a state,
// a headline, a few plain answers, the numbers behind them and one next step.
// for every failure, so all user-facing text is testable in Node.
(function (root) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  // The limit under "Details". In order: missing parts, the two windows, last merge,
  // the long waits, quick closes/labels, bots' merges, team/regulars/everyone
  // else; the last ones drop first.
  const MAX_REASONS = 8;

  const HEADLINES = {
    open: 'Open to outside PRs',
    selective: 'Selective about outside PRs',
    hard: 'Hard to get a PR merged here',
    // Close to a line: the same words on both sides (borderlineBand).
    aboutHalf: 'About half of outside PRs get merged',
    aboutFifth: 'About 1 in 5 outside PRs get merged',
    slow: 'Slow to review',
    quiet: 'Quiet lately',
    archived: "Archived. PRs can't be merged.",
    locked: 'Closed to outside PRs. Only collaborators can open them.',
    // Small repos (fewer than minOutsidePrs outside PRs): never a dead end.
    notLately: 'Open in the past, not lately',
    earlyOpen: 'Mostly merged so far',
    earlyHard: 'None merged so far',
    earlyMixed: 'Mixed results so far',
    few: 'Only a few outside PRs so far', // replaced by the real count in computeVerdict
    noneYet: 'No outside PRs here yet',
    stale: 'No recent outside PRs',
    partial: 'Only part of the data loaded',
    pendingFacts: 'Not judged yet',
  };
  const SMALL_STATES = new Set(['earlyOpen', 'earlyHard', 'earlyMixed', 'few', 'noneYet', 'stale', 'pendingFacts']);
  // Every repo gets "Activity" (loaded only when the panel opens), except these:
  // nothing can be merged, or the team retry will redraw the panel anyway.
  const NO_SIGNS = new Set(['archived', 'locked', 'pendingFacts']);

  // Rule 6: every state ends with one thing the user can do.
  const NEXT_STEPS = {
    open: "Pick an issue, check it's free, and start.",
    selective: 'Pick a small issue a maintainer asked for, and comment before you start.',
    hard: 'Ask a maintainer in an issue before you invest time, or pick another repo.',
    aboutHalf: 'Pick a small issue a maintainer asked for, and comment before you start.',
    aboutFifth: 'Ask a maintainer in an issue before you invest time, or pick another repo.',
    slow: 'Expect a long wait. Ask in an issue whether a maintainer has time to review before you start.',
    quiet: 'Check whether maintainers still reply to issues before you start.',
    archived: 'Look for an active fork or a similar project to contribute to.',
    locked: 'Help through issues instead, or pick a repo that accepts outside PRs.',
    notLately: 'Ask in an issue whether outside PRs are still welcome before you start.',
    earlyOpen: "Pick an issue, check it's free, and start.",
    earlyHard: 'Ask a maintainer in an issue before you write code.',
    earlyMixed: "Comment on an issue first, and wait for a maintainer's reply before you start.",
    few: 'Comment on an issue to check a maintainer is around before you start.',
    noneYet: "Open an issue describing your change, and wait for a maintainer's reply before coding.",
    stale: 'Check whether maintainers still reply to issues before you start.',
    partial: 'Ask in an issue before you start coding. batsy will finish checking on its own.',
    pendingFacts: 'Ask in an issue before you start coding. batsy will fill this in after the team check.',
  };

  // Numbers always with commas: 5,779, not 5779.

  function plural(n, word) {
    return `${num(n)} ${word}${n === 1 ? '' : 's'}`;
  }

  function duration(days) {
    if (days < 1) return 'less than a day';
    return `about ${plural(Math.round(days), 'day')}`;
  }

  function ago(ms, now) {
    const days = Math.floor((now - ms) / DAY_MS);
    if (days < 1) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 60) return `${days} days ago`;
    if (days < 730) return `${Math.round(days / 30)} months ago`;
    return `${Math.round(days / 365)} years ago`;
  }

  // "15–18 days ago", "20 days–7 months ago": when the judged PRs were opened.
  function period(oldest, newest, now) {
    const age = (ms) => {
      const d = Math.floor((now - ms) / DAY_MS);
      if (d < 60) return [d, 'days'];
      if (d < 730) return [Math.round(d / 30), 'months'];
      return [Math.round(d / 365), 'years'];
    };
    const [a, au] = age(newest);
    const [b, bu] = age(oldest);
    if (a === b && au === bu) return `opened ${a} ${au} ago`;
    return au === bu ? `opened ${a}–${b} ${au} ago` : `opened ${a} ${au}–${b} ${bu} ago`;
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  // "March 2025": how far back a small repo's data goes. UTC, like the search dates.
  function monthYear(ms) {
    const d = new Date(ms);
    return `${FULL_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  }

  // How far back the judged PRs go, said after "opened": "since March 2025"
  // when the fallback search ran, else the windows' "30 to 120 days ago".
  function since(entry, cfg) {
    const fb = entry.fallback;
    if (fb && !fb.error && fb.coveredFrom) return `since ${monthYear(fb.coveredFrom)}`;
    return `${cfg.minPrAgeDays} to ${cfg.maxPrAgeDays} days ago`;
  }

  // "4 were merged and 1 was closed", "3 were merged, 1 was closed and 1 is still open".
  function outcomes(m, c, w) {
    const parts = [
      m && `${m} ${m === 1 ? 'was' : 'were'} merged`,
      c && `${c} ${c === 1 ? 'was' : 'were'} closed`,
      w && `${w} ${w === 1 ? 'is' : 'are'} still open`,
    ].filter(Boolean);
    return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  }

  // Track record for small repos: the real counts, never "out of 10", with how
  // far back they go. Outside PRs too young to judge are only reported.
  function smallRecord(s, entry, cfg) {
    const n = s.judgedOutside;
    const m = s.mergedOutside;
    const w = s.waitingOutside;
    const fb = entry.fallback && !entry.fallback.error ? entry.fallback : null;
    const y = fb ? fb.young : { count: 0 };
    const recent = `in the last ${cfg.minPrAgeDays} days`;
    const youngState = y.count === y.open ? 'still open' : y.count === y.merged ? 'merged' : null;
    const out = [];
    if (n === 1) out.push(`The only outside PR opened ${since(entry, cfg)} ${m ? 'was merged' : w ? 'is still open' : 'was closed'}.`);
    else if (n > 1) out.push(`Of ${n} outside PRs opened ${since(entry, cfg)}, ${outcomes(m, n - m - w, w)}.`);
    if (y.count) {
      const verb = youngState === 'merged' ? (y.count === 1 ? 'was merged' : 'were merged') : youngState ? (y.count === 1 ? 'is still open' : 'are still open') : '';
      if (n === 0) out.push(`${plural(y.count, 'outside PR')} ${y.count === 1 ? 'was' : 'were'} opened ${recent}${verb ? ` and ${verb.replace(/^(was|were) /, '')}` : ''}.`);
      else out.push(`${y.count} more, opened ${recent}, ${verb || (y.count === 1 ? 'is too new to judge' : 'are too new to judge')}.`);
    }
    return out.join(' ');
  }
  // "12 Aug": always a day with the month, never a bare month name. UTC, the
  // same calendar the search dates use.
  function dayMonth(ms) {
    const d = new Date(ms);
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  }

  // "9 days", "4 months", "2 years": for long waits and slow merges.
  function span(days) {
    const d = Math.round(days);
    if (d < 60) return plural(Math.max(d, 1), 'day');
    if (d < 730) return plural(Math.round(d / 30), 'month');
    return plural(Math.round(d / 365), 'year');
  }

  // "3–9 Nov", "26 Sep–9 Nov": the month is said once when both days share it.
  function dayRange(a, b) {
    const [x, y] = [dayMonth(a), dayMonth(b)];
    if (x === y) return x;
    const [dx, mx] = x.split(' ');
    const [dy, my] = y.split(' ');
    return mx === my ? `${dx}–${dy} ${my}` : `${x}–${y}`;
  }

  // One search window: "Opened 26 Sep–9 Nov: 12 of 14 merged, 2 waiting."
  // When GitHub had more PRs than one search returns, the dates are the ones
  // actually checked: "Opened 3–9 Nov (newest 100 of 980): ...".
  // byOthers: count everyone but the regulars (team check pending, see computeVerdict).
  function windowLine(w, byOthers) {
    const capped = w.total > w.fetched;
    const c = byOthers && w.others ? w.others : w;
    // Capped: which days were read, and how many of the PRs read were judged,
    // so "100 of 1,343" beside "6 of 18 merged" isn't a puzzle.
    const sp = capped && w.spread;
    const dates = sp ? `${dayRange(w.from, sp.oldestTo)} and ${dayRange(sp.newestFrom, w.to)}` : dayRange(capped ? w.oldestFetchedAt : w.from, w.to);
    const which = sp ? `newest ${num(sp.newest)} and oldest ${num(sp.oldest)}` : `newest ${num(w.fetched)}`;
    const read = capped ? ` (${which} of ${num(w.total)} PRs, ${num(c.judged)} from outside)` : '';
    const head = `Opened ${dates}${read}`;
    let body;
    if (w.fetched === 0) body = 'no pull requests';
    else if (c.judged === 0) body = byOthers ? 'no outside PRs other than regulars' : 'no outside PRs';
    else body = `${num(c.merged)} of ${num(c.judged)} merged${c.waiting ? `, ${num(c.waiting)} waiting` : ''}`;
    return `${head}: ${body}.`;
  }

  // The assignable list is "people with access", not "people who can merge":
  // the audit (Dec 2026) found triage-style access on scikit-learn.
  const TEAM_HINT = "People GitHub lets be assigned issues here. That's usually the people who run the project, but on some repos it includes people who can triage issues and can't merge, so a few real outside PRs may be left out. Without signing in, GitHub also hides some team members, so a few team PRs can still count as outside.";

  const num = (n) => n.toLocaleString('en-US');

  // The third search: GitHub's total of PRs open over minPrAgeDays, then how
  // many of the ones checked (oldest first, at most 100) are from outside.
  function waitingLine(wt, cfg) {
    const old = `open for more than ${cfg.minPrAgeDays} days`;
    if (wt.total === 0) return `No PR has been left ${old}.`;
    const head = `${num(wt.total)} ${wt.total === 1 ? 'PR has' : 'PRs have'} been ${old}`;
    if (wt.count === 0) return `${head}; ${wt.capped ? `none of the oldest ${num(wt.checked)} checked is` : 'none is'} from outside.`;
    const who = `${wt.capped ? `of the oldest ${num(wt.checked)} checked, ` : ''}${num(wt.count)} ${wt.count === 1 ? 'is' : 'are'} from outside`;
    const how =
      wt.medianDays !== null ? `, typically waiting ${span(wt.medianDays)}, the longest ${span(wt.longestDays)}` : `, the longest waiting ${span(wt.longestDays)}`;
    return `${head}; ${who}${how}.`;
  }

  // "Out of 10 outside PRs, about 4 got merged, 3 are still waiting after a
  // month, 3 were closed." Past tense on purpose: it's what happened to other
  // people's PRs, not a prediction for yours. Largest-remainder rounding so the
  // parts add up to 10; a part that rounds to 0 but isn't 0 is "fewer than 1".
  function recordText(s) {
    const closed = s.judgedOutside - s.mergedOutside - s.waitingOutside;
    // Nothing merged: the real counts read better than "none, fewer than 1, about 10".
    if (s.mergedOutside === 0) {
      const said = [closed && `${closed} ${closed === 1 ? 'was' : 'were'} closed`, s.waitingOutside && `${s.waitingOutside} ${s.waitingOutside === 1 ? 'is' : 'are'} still waiting`];
      return `${said.filter(Boolean).join(', ')}.`;
    }
    // [count, singular verb phrase, plural verb phrase]
    const parts = [
      [s.mergedOutside, 'got merged', 'got merged'],
      [s.waitingOutside, 'is still waiting after a month', 'are still waiting after a month'],
      [closed, 'was closed', 'were closed'],
    ];
    const exact = parts.map(([c]) => (c / s.judgedOutside) * 10);
    const tens = exact.map(Math.floor);
    const order = exact.map((x, i) => [x - tens[i], i]).sort((a, b) => b[0] - a[0]);
    for (let left = 10 - tens.reduce((a, b) => a + b, 0), k = 0; left > 0; left--, k++) tens[order[k][1]] += 1;
    // Rounds to all 10 merged: "about 10 got merged, fewer than 1 was closed" reads oddly.
    if (tens[0] === 10) return s.mergedOutside === s.judgedOutside ? 'Out of 10 outside PRs, all got merged.' : 'Out of 10 outside PRs, nearly all got merged.';
    const said = parts
      .map(([count, one, many], i) => {
        if (count === 0) return null;
        if (tens[i] === 0) return `fewer than 1 ${one}`;
        return `${tens[i]} ${tens[i] === 1 ? one : many}`;
      })
      .filter(Boolean);
    const first = said.findIndex((p) => /^\d/.test(p));
    if (first >= 0) said[first] = `about ${said[first]}`;
    return `Out of 10 outside PRs, ${said.join(', ')}.`;
  }

  // The answer lines at the top of the panel. Each one is a question a
  // contributor has; a line is left out when there's nothing to say.
  function answerLines(state, s, all, ctx, cfg, now) {
    const { wt, byOthers, pending, failed, team, entry } = ctx;
    const lines = [];
    const tooFew = s.judgedOutside < cfg.minOutsidePrs;
    const small = SMALL_STATES.has(state);
    const n = s.judgedOutside;
    const m = s.mergedOutside;
    const fb = entry.fallback && !entry.fallback.error ? entry.fallback : null;
    const known = n + (fb ? fb.young.count : 0);
    const noneYet = !fb
      ? `Can't say yet. No outside PR was opened here ${since(entry, cfg)}.`
      : fb.complete
        ? "No outside PR has been opened here yet."
        : `Can't say yet. None of the newest ${fb.fetched} PRs here, back to ${monthYear(fb.coveredFrom)}, came from outside.`;
    const slowMerges = s.mergedOutside >= cfg.minMergedForTime && s.medianDaysToMerge >= cfg.slowMergeDays;

    // 1. Worth your time? One answer and one reason, from the verdict.
    const worth = {
      archived: ['No.', 'The repo is archived, so nothing can be merged.'],
      locked: ['No.', 'Only collaborators can open pull requests here.'],
      quiet: [
        'Probably not.',
        tooFew ? `The last code change was pushed ${ago(ctx.pushedAt, now)}.` : `No outside PR has been merged in over ${span(cfg.quietDays)}.`,
      ],
      slow: ['Only if you can wait.', 'Most outside PRs are still waiting for a review after a month.'],
      open: slowMerges ? ['Only if you can wait.', `Outside PRs do get merged, but typically after ${span(s.medianDaysToMerge)}.`] : m / n > cfg.mostMergedShare ? ['Yes.', 'Most outside PRs here get merged.'] : ['Yes.', 'About half of the outside PRs here get merged.'],
      selective: slowMerges
        ? ['Only if you can wait.', `Some outside PRs get merged, typically after ${span(s.medianDaysToMerge)}.`]
        : ['Maybe.', 'Some outside PRs get merged, but more do not.'],
      aboutHalf: ['Maybe.', 'About half of the outside PRs here get merged.'],
      aboutFifth: ['Probably not.', 'About 1 in 5 outside PRs here get merged.'],
      hard: s.mergedOutside === 0 ? ['No.', `None of the ${num(s.judgedOutside)} outside PRs checked was merged.`] : ['Probably not.', 'Few outside PRs get merged here.'],
      notLately: ['Maybe.', `Older outside PRs got merged, but none of the ${recentOf(entry, byOthers).n} opened in the last ${span(cfg.maxPrAgeDays)}.`],
      earlyOpen: ["Probably. Limited data:", `${m} of the ${n} outside PRs here were merged.`],
      earlyHard: ["Probably not. Limited data:", `None of the ${n} outside PRs here was merged.`],
      earlyMixed: [
        "Can't say yet.",
        m ? `${m} of the ${n} outside PRs here ${m === 1 ? 'was' : 'were'} merged.` : `None of the ${n} outside PRs here has been merged yet.`,
      ],
      few: ["Can't say yet.", `Only ${known} outside ${known === 1 ? 'PR was' : 'PRs were'} opened here ${since(entry, cfg)}.`],
      noneYet: [noneYet],
      stale: ["Can't say yet.", `The last outside PR was opened in ${fb && fb.lastOutsideOpenedAt ? monthYear(fb.lastOutsideOpenedAt) : 'over a year ago'}.`],
      partial: ["Can't say yet.", "Some of GitHub's data didn't load, so this is only part of the picture."],
      pendingFacts: ["Can't say yet.", "batsy couldn't check who is on this repo's team yet, so it can't tell their PRs from outside ones."],
    }[state];
    lines.push({ label: 'Worth your time?', text: worth.join(' ') });
    if (state === 'archived' || state === 'locked') return lines;

    // 2. Track record: out of 10 from the same PRs as the line, or for small
    // repos the real counts. How far back they go is in the text or the hover.
    const regularsNote = byOthers ? 'Not counting regulars: ' : '';
    if ((small || (tooFew && state === 'notLately')) && state !== 'noneYet') lines.push({ label: 'Track record', text: `${regularsNote}${smallRecord(s, entry, cfg)}` });
    else if (!tooFew) lines.push({ label: 'Track record', text: `${regularsNote}${recordText(s)}`, hint: `Outside PRs opened ${since(entry, cfg)}.` });

    // 3. Wait time: the typical merge time, plus long waits when they're flagged.
    const howLong = [];
    if (s.mergedOutside >= cfg.minMergedForTime) howLong.push(`Merged ones take ${duration(s.medianDaysToMerge)}.`);
    // Slow: the wait is the point, so it's always said.
    if (wt && !wt.error && wt.medianDays !== null && (state === 'slow' || wt.medianDays >= cfg.slowWaitDays)) {
      howLong.push(`Open ones have typically waited ${span(wt.medianDays)}.`);
    } else if (state === 'slow' && wt && !wt.error && wt.total > 0) {
      // Only the oldest 100 were read, so there's no fair typical wait: give GitHub's total.
      howLong.push(`${num(wt.total)} ${wt.total === 1 ? 'PR has' : 'PRs have'} been open for more than ${cfg.minPrAgeDays} days.`);
    }
    if (howLong.length) lines.push({ label: 'Wait time', text: howLong.join(' ') });

    // What gets merged: never while the team check is pending (team PRs may be
    // in the set, godot: 43 of 54 instead of 27 of 36), nor when
    // the merges are all old (they'd describe the past as if it were now).
    const ml = s.mergedLabel;
    if (ml && !pending && state !== 'notLately') {
      const share = ml.count / ml.of > cfg.mostMergedShare ? 'mostly' : 'about half';
      const hint = `Labels on the ${ml.of} outside PRs merged here, from the PRs batsy checked. Labels can change after merging.`;
      lines.push({ label: 'What gets merged', text: `${share} ${ml.name} (${ml.count} of ${ml.of}).`, hint });
    }

    // Activity. The push date is already known; the
    // rest arrives when the panel is opened. Only what was found is said: a
    // CONTRIBUTING guide outside the repo (an org-wide one) isn't reported by
    // GitHub, and the label search's 0 can't be told apart from a missed label.
    if (!NO_SIGNS.has(state)) {
      const signs = entry.signs || {};
      const found = [
        entry.pushedAt && { text: `last push ${ago(entry.pushedAt, now)}` },
        // The guide is a link when GitHub gave its address.
        signs.contributing && { text: 'CONTRIBUTING guide available', href: signs.contributingUrl },
      ].filter(Boolean);
      const parts = found.flatMap((p, i) => [i ? { text: '·' } : null, p]).filter(Boolean).concat({ text: '.', glue: '' });
      if (found.length) lines.push({ label: 'Activity', text: `${found.map((p) => p.text).join(' · ')}.`, parts });
      // Shown only above 0: a 0 can't be told apart from a label name batsy doesn't know.
      if (signs.goodFirstIssues > 0) {
        const text = `${plural(signs.goodFirstIssues, 'good first issue')} nobody has taken`;
        lines.push({ label: 'Where to start', text: `${text}.`, parts: [{ text, href: signs.startUrl }, { text: '.', glue: '' }] });
      }
    }

    // 4. Note: only the one or two things that matter most here.
    const watch = [];
    if (pending) {
      const when = team.retryAt ? `after ${clockTime(team.retryAt)}` : 'next time you open this repo';
      watch.push({
        text: byOthers ? 'Team not checked yet, so regulars are left out of these numbers.' : "Team not checked yet, so some of these PRs may be the team's.",
        hint: `batsy couldn't check yet who is on this repo's team. It will try again when you open this repo ${when}.`,
      });
    }
    if (failed) watch.push({ text: "Some of GitHub's data didn't load, so these numbers are partial." });
    if (state.startsWith('early') && s.waitingOutside > n / 2) watch.push({ text: 'Most are still waiting for a review.' });
    // The verdict rests on few outside PRs and they're a minority of what the
    // windows checked: say who wrote the rest, so "0 of 5" isn't read without
    // the 98 bot PRs beside it (arkor, Dec 2026). On any sample size: vscode
    // (Dec 2026) had 30 judged and lost it to a small-sample condition.
    const au = entry.authors;
    if (au && au.outside < au.checked / 2 && state !== 'noneYet') {
      const rest = [au.team && `the team (${au.team})`, au.bots && `bots (${au.bots})`].filter(Boolean).join(' and ');
      const scope = `${plural(au.checked, 'PR')} opened ${cfg.minPrAgeDays} to ${cfg.maxPrAgeDays} days ago`;
      const drafts = au.drafts ? `, plus ${plural(au.drafts, 'unfinished draft')} from outside, which ${au.drafts === 1 ? "isn't" : "aren't"} judged` : '';
      const head = au.outside ? `Of the ${scope}, only ${num(au.outside)} came from outside${drafts}.` : `None of the ${scope} came from outside${drafts}.`;
      watch.push({ text: `${head} The rest came from ${rest}.`, hint: TEAM_HINT });
    }
    if (s.judgedOutside && s.quickClosedOutside / s.judgedOutside >= cfg.quickCloseWarnShare) {
      watch.push({ text: `${s.quickClosedOutside} of ${s.judgedOutside} were closed within ${minutesText(cfg.quickCloseMinutes)} of opening.` });
    }
    if (s.rejectLabel) watch.push({ text: `${s.rejectLabel.count} closed PRs were labelled ${s.rejectLabel.name}.` });
    if (!tooFew && s.judgedOutside < cfg.smallSample) watch.push({ text: `Based on only ${s.judgedOutside} outside PRs${fb && fb.fetched && fb.coveredFrom ? `, back to ${monthYear(fb.coveredFrom)}` : ''}.` });
    // Busy repos: each search returns the newest 100, a small slice of what was
    // opened. Last, so "Based on only" comes first when both apply.
    const ws = (entry.windows || []).filter((w) => !w.error && w.total);
    const read = ws.reduce((a, w) => a + w.fetched, 0);
    const total = ws.reduce((a, w) => a + w.total, 0);
    if (!tooFew && total && read / total < cfg.thinSampleShare) {
      watch.push({ text: `Busy repo: batsy read ${num(read)} of its ${num(total)} recent PRs, so the share can be several points off.` });
    }
    const shown = watch.slice(0, cfg.maxWatchOuts);
    // parts keeps each warning's hover text on its own sentence.
    if (shown.length) lines.push({ label: 'Note', text: shown.map((w) => w.text).join(' '), parts: shown });
    return lines;
  }

  // Why one search failed, in a few words, and what happens next.
  function missingWhy(part, now) {
    const why =
      {
        searchLimited: `GitHub's free search limit was used up. batsy will try again on its own ${untilText(part.resetAt, now)}.`,
        searchIncomplete: "GitHub's search stopped early.",
        timeout: "GitHub didn't answer in time.",
        network: "GitHub couldn't be reached.",
        http: `GitHub returned an error (HTTP ${part.status}).`,
      }[part.error] || 'Something went wrong.';
    return part.error === 'searchLimited' ? why : `${why} Reload the page to try again.`;
  }

  // s: the summary the verdict rests on (all outside PRs, or everyone but the regulars).
  function pickState(entry, s, cfg, now) {
    if (entry.archived) return 'archived';
    if (entry.prsLocked) return 'locked';
    const fb = entry.fallback;
    // The fallback reaches back with no limit, so its newest outside PR can be
    // years old: then numbers say little about now. Facts and the date only.
    if (fb && !fb.error && fb.lastOutsideOpenedAt && now - fb.lastOutsideOpenedAt > cfg.staleOutsideDays * DAY_MS) return 'stale';
    if (s.judgedOutside < cfg.minOutsidePrs) {
      // Too few PRs to judge and no code pushed for quietDays: the repo itself
      // has gone quiet. (The windows only reach maxPrAgeDays back, so the
      // merge-based check below can't see 180 days of silence on its own.)
      if (entry.pushedAt && now - entry.pushedAt > cfg.quietDays * DAY_MS) return 'quiet';
      // A failed search could hide the PRs that would change the grade: no
      // leaning and no "no outside PR has been opened here yet" until it loads.
      if ((entry.windows || []).some((w) => w.error) || (fb && fb.error)) return 'partial';
      // Team unknown: with regulars left out a small count can badly misread a
      // repo (apap, Dec 2026: "4 of 9" vs 18 of 19 with its team known). Facts
      // only until the retry brings the real answer.
      if (entry.team && entry.team.error) return 'pendingFacts';
      return smallState(s, fb, cfg);
    }
    // Quiet: the newest merged outsider PR is over quietDays old (or, if none
    // in the sample was merged, the newest closed one is). A repo that is
    // actively rejecting PRs is "hard", not quiet.
    const lastActivity = s.mergedOutside > 0 ? s.lastOutsideMergeAt : s.lastOutsideCloseAt;
    if (now - lastActivity > cfg.quietDays * DAY_MS) return 'quiet';
    // Mostly still open is not the same as rejected: it's a review backlog.
    if (s.waitingOutside / s.judgedOutside > cfg.slowWaitingShare) return 'slow';
    // Still-waiting PRs count as not merged.
    const rate = s.mergedOutside / s.judgedOutside;
    // A sample can land a few points either side of the full count, so near a
    // line the headline doesn't pick a side. 1e-9: 44/100 is a float.
    const near = (line) => cfg.borderlineBand > 0 && Math.abs(rate - line) <= cfg.borderlineBand + 1e-9;
    if (near(cfg.openMergeRate)) return 'aboutHalf';
    if (near(cfg.selectiveMergeRate)) return 'aboutFifth';
    if (rate >= cfg.openMergeRate) return 'open';
    if (rate >= cfg.selectiveMergeRate) return 'selective';
    return 'hard';
  }

  // Outside PRs in the windows (the last 4 months), as the window lines count them.
  function recentOf(entry, byOthers) {
    return (entry.windows || []).reduce((a, w) => {
      const c = byOthers && w.others ? w.others : w;
      return w.error ? a : { n: a.n + (c.judged || 0), m: a.m + (c.merged || 0) };
    }, { n: 0, m: 0 });
  }

  // Fewer than minOutsidePrs outside PRs: an early read from earlyReadMin up,
  // facts only below that, and "none yet" when there are none at all.
  function smallState(s, fb, cfg) {
    const n = s.judgedOutside;
    const young = fb && !fb.error ? fb.young.count : 0;
    if (n + young === 0) return 'noneYet';
    if (n < cfg.earlyReadMin) return 'few';
    const m = s.mergedOutside;
    if (m / n > cfg.earlyOpenShare) return 'earlyOpen';
    // Four PRs all still waiting aren't rejections: that's "mixed", not "hard".
    if (m === 0 && n - s.waitingOutside >= n / 2) return 'earlyHard';
    return 'earlyMixed';
  }

  /**
   * entry: {archived, prsLocked, pushedAt, summary, openPrs} as cached by the worker.
   * openPrs: the repo's total open PR count (from the page, or entry.openPrs).
   */
  function computeVerdict(entry, cfg, now = Date.now(), openPrs = entry.openPrs) {
    const all = entry.summary;
    // Team check pending (the call failed): the numbers may still hold team
    // members. When regulars wrote most of the PRs, they're the likely ones, so
    // the verdict rests on everyone else (vscode, Dec 2026: 100 of 121 with
    // its team, 6 of 18 without, 8 of 20 without its regulars).
    const team = entry.team || {};
    const pending = !!team.error;
    const byOthers = pending && !!all.others && all.regularPrs > all.judgedOutside / 2;
    const s = byOthers ? { ...all, ...all.others } : all;
    let state = pickState(entry, s, cfg, now);
    // Recent trend (arkor, Dec 2026): every merge came from the fallback's older
    // PRs, and the windows hold several outside PRs with none merged. A positive
    // headline would hide that, so the state itself steps down.
    const recent = recentOf(entry, byOthers);
    const fbOk = entry.fallback && !entry.fallback.error && entry.fallback.fetched;
    if (['open', 'selective', 'aboutHalf', 'aboutFifth', 'earlyOpen'].includes(state) && fbOk && recent.n >= cfg.recentNoneMin && recent.m === 0 && s.mergedOutside > 0) state = 'notLately';
    const stats = [];
    const reasons = [];
    // Hover text for a few lines, keyed by the line's exact text.
    const hints = {};
    const openText = Number.isInteger(openPrs) ? `${num(openPrs)} open ${openPrs === 1 ? 'PR' : 'PRs'}` : null;

    // Archived and closed repos: "Worth your time?" already says why, so the
    // numbers hold only the last push, if anything.
    if (state === 'archived') {
      if (entry.pushedAt) reasons.push(`Last code change was pushed ${ago(entry.pushedAt, now)}.`);
    } else if (state === 'locked') {
      // nothing to count: outsiders can't open PRs at all
    } else {
      // Rule 3: always show the sample, never a bare percentage. The line stays
      // short (rule 2): counts, plus a warning only when merges or waits are clearly slow.
      const m = s.mergedOutside;
      const n = s.judgedOutside;
      const windows = entry.windows || [];
      const wt = entry.waiting || null;
      const fb = entry.fallback || null;
      // A "typical" time from one or two PRs would mislead, so it needs enough merges.
      const showTime = m >= cfg.minMergedForTime;
      if (state.startsWith('early')) {
        // Counts only: never a percentage under minOutsidePrs.
        stats.push(`${m} of ${n} merged`, 'limited data');
        hints['limited data'] = `Based on only ${n} outside PRs, opened ${since(entry, cfg)}. One more PR either way could change this.`;
      } else if (state === 'few' || state === 'pendingFacts') {
        const young = fb && !fb.error ? fb.young.count : 0;
        const c = n - m - s.waitingOutside;
        if (m) stats.push(`${m} merged`);
        if (c) stats.push(`${c} closed`);
        if (s.waitingOutside) stats.push(`${s.waitingOutside} still open`);
        if (young) stats.push(`${young} opened in the last ${cfg.minPrAgeDays} days`);
      } else if (state === 'stale') {
        stats.push(`last one opened ${monthYear(fb.lastOutsideOpenedAt)}`);
      } else if (state === 'notLately') {
        stats.push(`${m} of ${n} merged`, `none of the last ${recent.n}`);
        hints[`none of the last ${recent.n}`] = `Outside PRs opened ${cfg.minPrAgeDays} to ${cfg.maxPrAgeDays} days ago.`;
      } else if (state !== 'noneYet') {
        // Every count on the line comes from the windows, so they add up. The
        // still-open search only adds its own phrase when waits are clearly slow.
        if (n > 0) stats.push(`${num(m)} of ${num(n)} merged`);
        if (n > 0 && n < cfg.smallSample) stats.push('small sample');
        if (state === 'aboutHalf' || state === 'aboutFifth') {
          stats.push('close to the line');
          const which = state === 'aboutHalf' ? 'Open from Selective' : 'Selective from Hard';
          hints['close to the line'] = `Close to the line batsy uses to tell ${which}. batsy reads a sample of PRs, and a sample can land several points away from the full count: in our checks usually within 6, once 11.`;
        }
        const longWaits = wt && !wt.error && wt.medianDays !== null && wt.medianDays >= cfg.slowWaitDays;
        // The judged open PRs are all inside the still-open search (both: open,
        // not draft, 30+ days old), so equal counts on an uncapped search mean
        // the same PRs: say it once.
        const samePrs = longWaits && !wt.capped && wt.count === s.waitingOutside;
        if (s.waitingOutside > 0 && !samePrs) stats.push(`${num(s.waitingOutside)} still waiting`);
        if (showTime && s.medianDaysToMerge >= cfg.slowMergeDays) stats.push(`typically ${span(s.medianDaysToMerge)} to merge`);
        if (longWaits) {
          stats.push(`${num(wt.count)} open for ${wt.medianDays >= 730 ? 'years' : 'months'}`);
        }
      }
      // A failed search is named first, so nobody mistakes a gap for a fact.
      const failed = [...windows, ...(wt ? [wt] : []), ...(fb ? [fb] : [])].filter((p) => p.error);
      if (failed.length) stats.push('some data missing');
      if (pending) {
        stats.push('team check pending');
        const when = team.retryAt ? `when you open this repo after ${clockTime(team.retryAt)}` : 'next time you open this repo';
        const basis = byOthers
          ? ` Regulars wrote most of these PRs and may be on the team, so ${state === 'pendingFacts' ? 'these counts leave them out' : 'the verdict counts everyone else'}.`
          : ' Until then, team members may be counted as outside.';
        hints['team check pending'] = `batsy couldn't check yet who is on this repo's team.${basis} It will try again ${when}.`;
      }
      if (state === 'quiet' && s.judgedOutside < cfg.minOutsidePrs) reasons.push(`The last code change was pushed ${ago(entry.pushedAt, now)}.`);
      for (const w of windows) if (w.error) reasons.push(`Missing: PRs opened ${dayRange(w.from, w.to)}. ${missingWhy(w, now)}`);
      if (wt && wt.error) reasons.push(`Missing: how long open PRs have waited. ${missingWhy(wt, now)}`);
      if (fb && fb.error) reasons.push(`Missing: older PRs. ${missingWhy(fb, now)}`);

      for (const w of windows) if (!w.error) reasons.push(windowLine(w, byOthers));
      if (fb && !fb.error) {
        if (fb.total === 0) reasons.push(fb.excluded ? 'Also checked: no PRs ever opened here came from anyone but bots and the team.' : 'Also checked: this repo has never had a pull request.');
        else {
          const which = fb.excluded ? ' not from bots or the team' : '';
          if (fb.complete) reasons.push(`Also checked: every ${fb.excluded ? 'outside ' : ''}PR here, the first in ${monthYear(fb.coveredFrom)}.`);
          else reasons.push(`Also checked: the newest ${fb.fetched} of ${num(fb.total)} PRs${which}, back to ${monthYear(fb.coveredFrom)}.`);
        }
      }
      // The typical time is in "Wait time"; this line only says how recent.
      // PRs younger than minPrAgeDays aren't checked, so on fast repos this is
      // never under that; the second sentence says why.
      if (m > 0) reasons.push(`Newest merge among the outside PRs checked: ${ago(s.lastOutsideMergeAt, now)}. PRs opened in the last ${cfg.minPrAgeDays} days aren't checked yet.`);
      const total = openText ? ` The repo has ${openText} in total.` : '';
      if (wt && !wt.error) reasons.push(`${waitingLine(wt, cfg)}${total}`);
      else if (total) reasons.push(total.trim());
      // Only facts: we don't know why they were closed, so we don't say.
      // Quick closes and a rejection label share one line to keep the panel short.
      const facts = [];
      if (s.quickClosedOutside > 0) {
        facts.push(`${s.quickClosedOutside} of these ${s.quickClosedOutside === 1 ? 'was' : 'were'} closed within ${minutesText(cfg.quickCloseMinutes)} of opening`);
      }
      if (s.rejectLabel) {
        const lead = facts.length ? '' : ' of these';
        facts.push(`${s.rejectLabel.count}${lead} ${s.rejectLabel.count === 1 ? 'was' : 'were'} labelled ${s.rejectLabel.name}`);
      }
      if (facts.length) reasons.push(`${facts.join('; ')}.`);
      // So "0 of 114 merged" isn't read as "nothing gets merged here".
      if (s.botMerged > 0) {
        reasons.push(`${s.botMerged} merged ${s.botMerged === 1 ? 'PR' : 'PRs'} in ${fb && !fb.error ? 'the PRs checked' : 'these windows'} came from bots (not counted as outside).`);
      }
      // Who the PRs came from, as counts only (never names). The team's PRs are
      // already left out of every number above; regulars' records say little
      // about a newcomer's chances, so everyone else's rate is shown apart.
      const teamFound = (s.teamAuthors || 0) > 0;
      const groups = [];
      // The Note's team count (GitHub's label or the list) and this one agree:
      // the list-only PRs are a part of it, not a second group.
      const au = entry.authors;
      const allTeam = Math.max(au ? au.team : 0, s.teamPrs);
      if (teamFound) groups.push(`Left out: ${plural(allTeam, 'team PR')}, ${s.teamPrs === allTeam ? (allTeam === 1 ? 'found' : 'all of them found') : `${num(s.teamPrs)} of them found`} only through GitHub's access list.`);
      // Nothing merged and nobody left out (fastapi): splitting zeros says nothing.
      // When the verdict rests on everyone else, the split is always shown.
      if (s.regularAuthors > 0 && (all.mergedOutside > 0 || teamFound || byOthers)) {
        groups.push(`Regulars (${cfg.regularMinPrs}+ PRs each): ${s.regularMerged} of ${s.regularPrs} merged.`);
        groups.push(`Everyone else: ${s.othersJudged ? `${s.othersMerged} of ${s.othersJudged} merged` : 'none'}.`);
      }
      if (groups.length) {
        const line = groups.join(' ');
        reasons.push(line);
        if (teamFound) hints[line] = TEAM_HINT;
      } else if (m > 0) {
        const people = s.mergedAuthors === 1 ? '1 person' : `${s.mergedAuthors} different people`;
        reasons.push(`Merged PRs came from ${people}.`);
      }
    }

    const mostlyQuick =
      !['archived', 'locked'].includes(state) && s.judgedOutside >= cfg.earlyReadMin && s.quickClosedOutside / s.judgedOutside > cfg.quickCloseMajority;
    const signs = entry.signs || {};
    let nextStep = NEXT_STEPS[state];
    if (state === 'earlyOpen' && signs.contributing) nextStep = "Read the CONTRIBUTING guide, then pick an issue and check it's free.";
    if (state === 'noneYet' && signs.goodFirstIssues > 0) {
      nextStep = signs.goodFirstIssues === 1
        ? 'Start with the good first issue nobody has taken, and comment first so a maintainer knows.'
        : `Start with one of the ${signs.goodFirstIssues} good first issues nobody has taken, and comment first so a maintainer knows.`;
    }
    if (mostlyQuick) nextStep = "Open an issue and get a maintainer's yes before you write code.";
    // Every search the entry holds: the two windows, the still-open one, the fallback.
    const searches = [...(entry.windows || []), entry.waiting || {}, entry.fallback || {}];
    // When a search hit the search limit, the content script asks again once it resets.
    const limitedAt = searches.filter((p) => p.error === 'searchLimited').map((p) => p.resetAt || now + 60000)
      .concat(searches.filter((p) => p.spreadLimitedAt).map((p) => p.spreadLimitedAt));
    const retryAt = limitedAt.length ? Math.max(...limitedAt) : null;
    const wt = entry.waiting || null;
    const failed = searches.some((p) => p.error);
    // answers: the questions at the top of the panel. reasons: the numbers
    // behind them, under "Details".
    const answers = answerLines(state, s, all, { wt, byOthers, pending, failed, team, pushedAt: entry.pushedAt, entry }, cfg, now);
    let headline = HEADLINES[state];
    if (state === 'few') {
      const k = s.judgedOutside + (entry.fallback && !entry.fallback.error ? entry.fallback.young.count : 0);
      headline = `Only ${plural(k, 'outside PR')} so far`;
    }
    if (state === 'noneYet' && !(entry.fallback && !entry.fallback.error && entry.fallback.complete)) headline = 'No recent outside PRs';
    // wantsSigns: the content script asks for them once, when the panel opens.
    const wantsSigns = !NO_SIGNS.has(state) && !entry.signs;
    return { state, headline, stats, answers, reasons: reasons.slice(0, MAX_REASONS), hints, nextStep, retryAt, wantsSigns };
  }

  function minutesText(min) {
    return min === 60 ? 'an hour' : plural(min, 'minute');
  }

  function clockTime(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  // How long the content script waits before asking again after the search
  // limit (it resets every minute): just past the reset, within sane bounds.
  function retryDelay(resetAt, now = Date.now()) {
    const ms = (Number.isFinite(resetAt) ? resetAt - now : 60000) + 1000;
    return Math.min(Math.max(ms, 5000), 120000);
  }

  // "in about 40 seconds", or a clock time if the wait is long.
  function untilText(resetAt, now) {
    const secs = Math.ceil(retryDelay(resetAt, now) / 1000);
    if (secs > 90) return `at ${clockTime(now + secs * 1000)}`;
    return `in about ${Math.max(10, Math.round(secs / 10) * 10)} seconds`;
  }

  // Rule 5: calm, specific, and says what to do.
  function describeError(kind, extra = {}) {
    switch (kind) {
      case 'rateLimited':
        return `GitHub's free hourly limit is used up. Back at ${clockTime(extra.resetAt)}.`;
      case 'searchLimited':
        return `GitHub's free search limit is used up for the moment. batsy will try again on its own ${untilText(extra.resetAt, extra.now || Date.now())}.`;
      case 'searchIncomplete':
        return "GitHub's search stopped before it found any pull requests. Reload the page to try again.";
      case 'slow':
        return 'GitHub is slow to answer. The verdict will appear here on its own.';
      case 'timeout':
        return "GitHub didn't answer in time. Reload the page to try again.";
      case 'network':
        return "Couldn't reach GitHub. Check your connection, then reload the page.";
      case 'http':
        return `GitHub returned an error (HTTP ${extra.status}). Reload the page to try again.`;
      case 'extension':
        return 'batsy was just updated or restarted. Reload the page to see the verdict.';
      default:
        return 'batsy hit an unexpected problem. Reload the page to try again.';
    }
  }

  const api = { computeVerdict, describeError, retryDelay, ago, period, monthYear, HEADLINES, NEXT_STEPS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightVerdict = api;
})(globalThis);
