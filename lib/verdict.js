// Pure: turns a cached repo summary into what the user reads: a state,
// a headline, at most three reasons and one next step. Also the wording
// for every failure, so all user-facing text is testable in Node.
(function (root) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  // The panel's limit. In order: missing parts, the two windows, time to merge,
  // the long waits, quick closes/labels, who the PRs came from; the last ones drop first.
  const MAX_REASONS = 6;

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

  // One search window: "Opened 26 Sep to 9 Nov: 12 of 15 outside PRs merged, 1 still waiting."
  // When GitHub had more PRs than one search returns, the dates are the ones
  // actually checked, and the line says how many it couldn't see.
  function windowLine(w) {
    const capped = w.total > w.fetched;
    const head = `Opened ${dayMonth(capped ? w.oldestFetchedAt : w.from)} to ${dayMonth(w.to)}`;
    let body;
    if (w.fetched === 0) body = 'no pull requests';
    else if (w.judged === 0) body = 'no pull requests from non-maintainers';
    else body = `${w.merged} of ${w.judged} outside ${w.judged === 1 ? 'PR' : 'PRs'} merged${w.waiting ? `, ${w.waiting} still waiting` : ''}`;
    const note = capped
      ? ` That's only the newest ${w.fetched} of the ${w.total} PRs opened ${dayMonth(w.from)} to ${dayMonth(w.to)}: GitHub returns at most ${w.fetched} per search.`
      : '';
    return `${head}: ${body}.${note}`;
  }

  // The third search: outside PRs still open after minPrAgeDays.
  function waitingLine(wt, cfg) {
    const old = `open for more than ${cfg.minPrAgeDays} days`;
    if (wt.count === 0) {
      return wt.capped
        ? `None of the ${wt.checked} oldest open PRs is from a non-maintainer.`
        : `No PR from a non-maintainer has been left ${old}.`;
    }
    const who = `${wt.capped ? 'At least ' : ''}${plural(wt.count, 'PR')} from non-maintainers ${wt.count === 1 ? 'has' : 'have'} been ${old}`;
    const how =
      wt.medianDays !== null ? `; they've typically waited ${span(wt.medianDays)}, the longest ${span(wt.longestDays)}` : `, the longest for ${span(wt.longestDays)}`;
    const cap = wt.capped ? ` GitHub returns at most ${wt.checked} per search, so there may be more.` : '';
    return `${who}${how}.${cap}`;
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

  // The few repo details the panel shows, picked from the repo API response
  // (already fetched for the archived flag). Kept small: it's cached for a day.
  const MAX_DESCRIPTION = 140;
  function projectFields(details) {
    const d = (details.description || '').trim().replace(/\s+/g, ' ');
    const spdx = details.license ? details.license.spdx_id : null;
    return {
      description: d.length > MAX_DESCRIPTION ? `${d.slice(0, MAX_DESCRIPTION - 1).trimEnd()}…` : d || null,
      language: details.language || null,
      stars: Number.isInteger(details.stargazers_count) ? details.stargazers_count : null,
      // GitHub says NOASSERTION when it found a licence file it can't name.
      license: !details.license ? null : spdx && spdx !== 'NOASSERTION' ? spdx : 'other',
    };
  }

  // "Python · 50,815 stars · BSD-3-Clause · last push 6 days ago", plus the
  // owner's own description. null when nothing is known (older cache entries).
  function projectSummary(entry, now) {
    const p = entry.project;
    if (!p) return null;
    const facts = [];
    if (p.language) facts.push(p.language);
    if (p.stars !== null) facts.push(`${p.stars.toLocaleString('en-US')} ${p.stars === 1 ? 'star' : 'stars'}`);
    facts.push(p.license === 'other' ? 'custom licence' : p.license || 'no licence found');
    if (entry.pushedAt) facts.push(`last push ${ago(entry.pushedAt, now)}`);
    return { facts: facts.join(' · '), description: p.description };
  }

  function pickState(entry, cfg, now) {
    const s = entry.summary;
    if (entry.archived) return 'archived';
    if (entry.prsLocked) return 'locked';
    if (s.judgedOutside < cfg.minOutsidePrs) return 'notEnough';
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
    const state = pickState(entry, cfg, now);
    const s = entry.summary;
    const stats = [];
    const reasons = [];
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
      if (s.judgedOutside > 0) stats.push(`${m} of ${s.judgedOutside} merged`);
      if (showTime && s.medianDaysToMerge >= cfg.slowMergeDays) stats.push(`typically ${span(s.medianDaysToMerge)} to merge`);
      if (wt && !wt.error && wt.count > 0) {
        const n = `${wt.capped ? 'at least ' : ''}${wt.count} still waiting`;
        stats.push(wt.medianDays !== null && wt.medianDays >= cfg.slowWaitDays ? `${n}, typically ${span(wt.medianDays)}` : n);
      }
      // A failed search is named first, so nobody mistakes a gap for a fact.
      const failed = [...windows, ...(wt ? [wt] : [])].filter((p) => p.error);
      if (failed.length) stats.push('some data missing');
      for (const w of windows) if (w.error) reasons.push(`Missing: PRs opened ${dayMonth(w.from)} to ${dayMonth(w.to)}. ${missingWhy(w, now)}`);
      if (wt && wt.error) reasons.push(`Missing: how long open PRs have waited. ${missingWhy(wt, now)}`);

      for (const w of windows) if (!w.error) reasons.push(windowLine(w));
      if (m > 0) {
        const time = showTime ? `Merged ones typically took ${duration(s.medianDaysToMerge)}.` : 'Too few merged PRs to give a typical time.';
        reasons.push(`${time} The last of these was merged ${ago(s.lastOutsideMergeAt, now)}.`);
      }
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
      // Who the PRs came from. When a few regular contributors wrote a big share
      // of the sample, their record says little about a newcomer's chances, so
      // that line (with everyone else's rate) replaces the merged-authors count.
      const regulars = s.regularAuthors > 0 && s.regularPrs / s.judgedOutside >= cfg.regularShareToMention;
      if (regulars) {
        const who = s.regularAuthors === 1 ? '1 regular contributor' : `${s.regularAuthors} regular contributors`;
        const each = `(${cfg.regularMinPrs} or more PRs ${s.regularAuthors === 1 ? 'in this sample' : 'each'})`;
        reasons.push(
          s.othersJudged === 0
            ? `All of these came from ${who} ${each}.`
            : `${s.regularPrs} of these came from ${who} ${each}. Among everyone else, ${s.othersMerged} of ${s.othersJudged} ${s.othersMerged === 1 ? 'was' : 'were'} merged.`,
        );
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
    return { state, headline: HEADLINES[state], stats, reasons: reasons.slice(0, MAX_REASONS), project: projectSummary(entry, now), nextStep, retryAt };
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

  const api = { computeVerdict, describeError, retryDelay, projectFields, ago, period, HEADLINES, NEXT_STEPS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightVerdict = api;
})(globalThis);
