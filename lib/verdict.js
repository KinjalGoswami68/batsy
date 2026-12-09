// Pure: turns a cached repo summary into what the user reads: a state,
// a headline, at most three reasons and one next step. Also the wording
// for every failure, so all user-facing text is testable in Node.
(function (root) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  // The panel's limit. In order: sample, time to merge, open PR count, quick
  // closes/labels, merged authors, last merge; the last ones drop first.
  const MAX_REASONS = 5;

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
    } else if (s.judgedOutside === 0) {
      // Nothing to count, so no "0 of 0": that reads like a broken number.
      // Say in words what the sample held instead.
      const n = s.sampleSize;
      const old = `opened more than ${cfg.minPrAgeDays} days ago`;
      reasons.push(
        n === 0
          ? `This repo has no pull requests ${old}.`
          : `None of the ${n === cfg.prSampleSize ? `${n} most recent` : n} pull requests ${old} came from non-maintainers.`,
      );
      if (openText) reasons.push(`The repo has ${openText} in total.`);
    } else {
      // Rule 3: always show the sample, never a bare percentage. The line stays
      // short (rule 2); time to merge, the period and the open count go in the panel.
      const m = s.mergedOutside;
      const when = s.oldestOpenedAt ? period(s.oldestOpenedAt, s.newestOpenedAt, now) : null;
      // A "typical" time from one or two PRs would mislead, so it needs enough merges.
      const showTime = m >= cfg.minMergedForTime;
      stats.push(`${m} of ${s.judgedOutside} merged`);
      if (s.waitingOutside > 0) stats.push(`${s.waitingOutside} still waiting`);

      const waitingNote = s.waitingOutside > 0 ? `; ${s.waitingOutside} ${s.waitingOutside === 1 ? 'is' : 'are'} still waiting` : '';
      const whenNote = when ? ` (${when})` : '';
      reasons.push(
        `${m} of ${plural(s.judgedOutside, 'pull request')} from non-maintainers${whenNote} ${m === 1 ? 'was' : 'were'} merged${waitingNote}.`,
      );
      reasons.push(showTime ? `Merged ones typically took ${duration(s.medianDaysToMerge)}.` : 'Too few merged PRs to give a typical time.');
      if (openText) reasons.push(`The repo has ${openText} in total.`);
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
      reasons.push(
        s.lastOutsideMergeAt
          ? `Last outside PR merged ${ago(s.lastOutsideMergeAt, now)}.`
          : 'No outside PR was merged in this sample.',
      );
    }

    const mostlyQuick =
      !['archived', 'locked'].includes(state) && s.judgedOutside > 0 && s.quickClosedOutside / s.judgedOutside > cfg.quickCloseMajority;
    const nextStep = mostlyQuick ? "Open an issue and get a maintainer's yes before you write code." : NEXT_STEPS[state];
    return { state, headline: HEADLINES[state], stats, reasons: reasons.slice(0, MAX_REASONS), project: projectSummary(entry, now), nextStep };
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
