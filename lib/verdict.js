// Pure: turns a cached repo summary into what the user reads: a state,
// a headline, at most three reasons and one next step. Also the wording
// for every failure, so all user-facing text is testable in Node.
(function (root) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  // The panel's limit. In order: in short, missing parts, the two windows, time to merge,
  // the long waits, quick closes/labels, bots' merges, team/regulars/everyone
  // else; the last ones drop first.
  const MAX_REASONS = 8;

  const HEADLINES = {
    open: 'Open to outside PRs',
    selective: 'Selective about outside PRs',
    hard: 'Hard to get a PR merged here',
    slow: 'Slow to review',
    quiet: 'Quiet lately',
    archived: "Archived. PRs can't be merged.",
    locked: 'Closed to outside PRs. Only collaborators can open them.',
    notEnough: 'Not enough outside PRs to judge',
  };

  // Rule 6: every state ends with one thing the user can do.
  const NEXT_STEPS = {
    open: 'Pick an issue and comment before you start coding.',
    selective: 'Pick a small issue a maintainer asked for, and comment before you start.',
    hard: 'Ask a maintainer in an issue before you invest time, or pick another repo.',
    slow: 'Expect a long wait. Ask in an issue whether a maintainer has time to review before you start.',
    quiet: 'Check whether maintainers still reply to issues before you start.',
    archived: 'Look for an active fork or a similar project to contribute to.',
    locked: 'Help through issues instead, or pick a repo that accepts outside PRs.',
    notEnough: 'Read CONTRIBUTING.md and ask in an issue before you start coding.',
  };

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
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
    const head = `Opened ${dayRange(capped ? w.oldestFetchedAt : w.from, w.to)}${capped ? ` (newest ${w.fetched} of ${w.total})` : ''}`;
    const c = byOthers && w.others ? w.others : w;
    let body;
    if (w.fetched === 0) body = 'no pull requests';
    else if (c.judged === 0) body = byOthers ? 'no PRs from non-maintainers other than regulars' : 'no PRs from non-maintainers';
    else body = `${c.merged} of ${c.judged} merged${c.waiting ? `, ${c.waiting} waiting` : ''}`;
    return `${head}: ${body}.`;
  }

  const TEAM_HINT = "Team: people who can be assigned issues here. Some can't be seen without signing in, so a few may still count as outside.";

  const num = (n) => n.toLocaleString('en-US');

  // The third search: GitHub's total of PRs open over minPrAgeDays, then how
  // many of the ones checked (oldest first, at most 100) are from non-maintainers.
  function waitingLine(wt, cfg) {
    const old = `open for more than ${cfg.minPrAgeDays} days`;
    if (wt.total === 0) return `No PR has been left ${old}.`;
    const head = `${num(wt.total)} ${wt.total === 1 ? 'PR has' : 'PRs have'} been ${old}`;
    if (wt.count === 0) return `${head}; ${wt.capped ? `none of the oldest ${wt.checked} checked is` : 'none is'} from a non-maintainer.`;
    const who = `${wt.capped ? `of the oldest ${wt.checked} checked, ` : ''}${wt.count} ${wt.count === 1 ? 'is' : 'are'} from non-maintainers`;
    const how =
      wt.medianDays !== null ? `, typically waiting ${span(wt.medianDays)}, the longest ${span(wt.longestDays)}` : `, the longest waiting ${span(wt.longestDays)}`;
    return `${head}; ${who}${how}.`;
  }

  // "about 4 times in 10": merge odds in words, from the same counts as the line.
  function odds(merged, judged) {
    const n = Math.round((merged / judged) * 10);
    if (n === 0) return 'less than 1 time in 10';
    if (n === 10) return merged === judged ? 'every time' : 'almost every time';
    return `about ${n} ${n === 1 ? 'time' : 'times'} in 10`;
  }

  // The panel's first line: one or two sentences from numbers already fetched.
  // Each part is skipped when its data is missing.
  function inShort(s, windows, wt, cfg, byOthers) {
    const first = [];
    if (windows.length && windows.every((w) => !w.error)) {
      const total = windows.reduce((a, w) => a + w.total, 0);
      const opened = total === 0 ? 'no PRs were' : `${num(total)} ${total === 1 ? 'PR was' : 'PRs were'}`;
      first.push(`${opened} opened here in the ${cfg.maxPrAgeDays - cfg.minPrAgeDays} days checked`);
    }
    // When the team wrote most of what looked like outside PRs, that's the story.
    const checked = (s.teamPrs || 0) + s.judgedOutside;
    if (s.teamPrs > s.judgedOutside) first.push(`the team wrote ${s.teamPrs} of the ${checked} PRs checked`);
    const second = [];
    if (s.judgedOutside >= cfg.minOutsidePrs) {
      const time = s.mergedOutside >= cfg.minMergedForTime ? `, typically in ${duration(s.medianDaysToMerge)}` : '';
      // Odds from under smallSample PRs are said to be from a small sample, and
      // odds without the regulars say so.
      const small = s.judgedOutside < cfg.smallSample;
      const lead = small && byOthers ? 'in a small sample without regulars, ' : small ? 'in a small sample, ' : byOthers ? 'without regulars, ' : '';
      second.push(
        s.mergedOutside === 0
          ? `${lead}none of the ${s.judgedOutside} outside PRs checked was merged`
          : `${lead}outside PRs get merged ${odds(s.mergedOutside, s.judgedOutside)}${time}`,
      );
    }
    // GitHub's total counts everyone's PRs, maintainers' too, so it says "in total".
    if (wt && !wt.error && wt.total > 0) {
      second.push(`${num(wt.total)} ${wt.total === 1 ? 'PR in total has' : 'PRs in total have'} been open over ${cfg.minPrAgeDays} days`);
    }
    const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
    const sentences = [first.join('; '), second.join(', and ')].filter(Boolean).map((t) => `${cap(t)}.`);
    return sentences.length ? `In short: ${sentences.join(' ')}` : null;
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
    // Too few PRs to judge and no code pushed for quietDays: the repo itself
    // has gone quiet. (The windows only reach maxPrAgeDays back, so the
    // merge-based check below can't see 180 days of silence on its own.)
    if (s.judgedOutside < cfg.minOutsidePrs) {
      return entry.pushedAt && now - entry.pushedAt > cfg.quietDays * DAY_MS ? 'quiet' : 'notEnough';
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
    if (rate >= cfg.openMergeRate) return 'open';
    if (rate >= cfg.selectiveMergeRate) return 'selective';
    return 'hard';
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
    const state = pickState(entry, s, cfg, now);
    const stats = [];
    const reasons = [];
    // Hover text for a few lines, keyed by the line's exact text.
    const hints = {};
    const openText = Number.isInteger(openPrs) ? `${openPrs} open ${openPrs === 1 ? 'PR' : 'PRs'}` : null;

    if (state === 'archived') {
      reasons.push('The owner archived this repository, so it is read-only.');
      if (entry.pushedAt) reasons.push(`Last code change was pushed ${ago(entry.pushedAt, now)}.`);
    } else if (state === 'locked') {
      reasons.push("The repo's settings only let collaborators open pull requests.");
      reasons.push('A PR from anyone else cannot be opened at all, however good it is.');
    } else {
      // Rule 3: always show the sample, never a bare percentage. The line stays
      // short (rule 2): counts, plus a warning only when merges or waits are clearly slow.
      const m = s.mergedOutside;
      const windows = entry.windows || [];
      const wt = entry.waiting || null;
      // A "typical" time from one or two PRs would mislead, so it needs enough merges.
      const showTime = m >= cfg.minMergedForTime;
      // Every count on the line comes from the windows, so they add up. The
      // still-open search only adds its own phrase when waits are clearly slow.
      if (s.judgedOutside > 0) stats.push(`${m} of ${s.judgedOutside} merged`);
      if (s.judgedOutside > 0 && s.judgedOutside < cfg.smallSample) stats.push('small sample');
      if (s.waitingOutside > 0) stats.push(`${s.waitingOutside} still waiting`);
      if (showTime && s.medianDaysToMerge >= cfg.slowMergeDays) stats.push(`typically ${span(s.medianDaysToMerge)} to merge`);
      if (wt && !wt.error && wt.medianDays !== null && wt.medianDays >= cfg.slowWaitDays) {
        stats.push(`${wt.count} open for ${wt.medianDays >= 730 ? 'years' : 'months'}`);
      }
      // A failed search is named first, so nobody mistakes a gap for a fact.
      const failed = [...windows, ...(wt ? [wt] : [])].filter((p) => p.error);
      if (failed.length) stats.push('some data missing');
      if (pending) {
        stats.push('team check pending');
        const when = team.retryAt ? `when you open this repo after ${clockTime(team.retryAt)}` : 'next time you open this repo';
        const basis = byOthers
          ? ' Regulars wrote most of these PRs and may be on the team, so the verdict counts everyone else.'
          : ' Until then, team members may be counted as outside.';
        hints['team check pending'] = `batsy couldn't check yet who is on this repo's team.${basis} It will try again ${when}.`;
      }
      const short = inShort(s, windows, wt, cfg, byOthers);
      if (short) reasons.push(short);
      if (state === 'quiet' && s.judgedOutside < cfg.minOutsidePrs) reasons.push(`The last code change was pushed ${ago(entry.pushedAt, now)}.`);
      for (const w of windows) if (w.error) reasons.push(`Missing: PRs opened ${dayRange(w.from, w.to)}. ${missingWhy(w, now)}`);
      if (wt && wt.error) reasons.push(`Missing: how long open PRs have waited. ${missingWhy(wt, now)}`);

      for (const w of windows) if (!w.error) reasons.push(windowLine(w, byOthers));
      // The typical time is in "In short"; this line only says how recent.
      if (m > 0) reasons.push(`Last outside PR merged ${ago(s.lastOutsideMergeAt, now)}.`);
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
        reasons.push(`${s.botMerged} merged ${s.botMerged === 1 ? 'PR' : 'PRs'} in these windows came from bots (not counted as outside).`);
      }
      // Who the PRs came from, as counts only (never names). The team's PRs are
      // already left out of every number above; regulars' records say little
      // about a newcomer's chances, so everyone else's rate is shown apart.
      const teamFound = (s.teamAuthors || 0) > 0;
      const groups = [];
      if (teamFound) groups.push(`Left out as team: ${s.teamAuthors} ${s.teamAuthors === 1 ? 'person' : 'people'}, ${plural(s.teamPrs, 'PR')}.`);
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
      !['archived', 'locked'].includes(state) && s.judgedOutside > 0 && s.quickClosedOutside / s.judgedOutside > cfg.quickCloseMajority;
    const nextStep = mostlyQuick ? "Open an issue and get a maintainer's yes before you write code." : NEXT_STEPS[state];
    // When a search hit the search limit, the content script asks again once it resets.
    const limitedAt = [...(entry.windows || []), entry.waiting || {}].filter((p) => p.error === 'searchLimited').map((p) => p.resetAt || now + 60000);
    const retryAt = limitedAt.length ? Math.max(...limitedAt) : null;
    return { state, headline: HEADLINES[state], stats, reasons: reasons.slice(0, MAX_REASONS), hints, nextStep, retryAt };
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

  const api = { computeVerdict, describeError, retryDelay, ago, period, HEADLINES, NEXT_STEPS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightVerdict = api;
})(globalThis);
