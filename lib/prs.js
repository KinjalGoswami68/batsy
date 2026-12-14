// Pure: turns a page of closed PRs from the GitHub API into the few numbers
// the verdict needs. No browser APIs, so Node tests can load it.
(function (root) {
  'use strict';

  const MAINTAINER_ROLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
  const DAY_MS = 24 * 60 * 60 * 1000;

  function isBot(user) {
    // type "Bot" covers GitHub Apps; the [bot] suffix catches older bot accounts.
    return !!user && (user.type === 'Bot' || /\[bot\]$/i.test(user.login || ''));
  }

  // Known noise: org members with private membership show as CONTRIBUTOR/NONE,
  // so they count as outsiders here. The API gives us no way to tell.
  function isOutsider(pr) {
    return !MAINTAINER_ROLES.has(pr.author_association) && !isBot(pr.user);
  }

  function median(nums) {
    if (nums.length === 0) return null;
    const s = [...nums].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function newest(prs, field) {
    const times = prs.map((p) => Date.parse(p[field])).filter(Number.isFinite);
    return times.length ? Math.max(...times) : null;
  }

  // Whole-word match, so "ai" matches "rejected AI" or "ai-generated" but not "maintainer".
  function isRejectLabel(name, keywords) {
    const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return keywords.some((k) => new RegExp(`(^|[^a-z0-9])${escape(k)}($|[^a-z0-9])`, 'i').test(name));
  }

  // The most common rejection-style label on unmerged PRs, or null.
  function topRejectLabel(unmerged, cfg) {
    const counts = new Map();
    for (const p of unmerged) {
      for (const l of p.labels || []) {
        if (isRejectLabel(l.name, cfg.rejectLabelKeywords)) counts.set(l.name, (counts.get(l.name) || 0) + 1);
      }
    }
    let best = null;
    for (const [name, count] of counts) if (!best || count > best.count) best = { name, count };
    return best && best.count >= cfg.minLabelledPrs ? best : null;
  }

  // Search results keep the merge date in pull_request.merged_at; the pulls
  // list has it at the top level. Same shape either way after this.
  function normalize(p) {
    if (p.merged_at !== undefined) return p;
    return { ...p, merged_at: (p.pull_request && p.pull_request.merged_at) || null };
  }

  /**
   * Summary of outsider PRs in the sample, from either the PR search
   * ("created before cutoff") or the newest-100 pulls list.
   * We cache this (~300 bytes) instead of the raw API response (~2 MB).
   * cfg needs minPrAgeDays, quickCloseMinutes, rejectLabelKeywords, minLabelledPrs, regularMinPrs.
   */
  function summarizePrs(prs, cfg, now = Date.now(), team = null) {
    const login = (p) => (p.user ? p.user.login.toLowerCase() : '');
    // Old enough to have had a fair chance, in any state (see minPrAgeDays in
    // config.js). Open drafts are the author's unfinished work, not a request
    // for review, so they don't count.
    const candidates = prs
      .map(normalize)
      .filter(isOutsider)
      .filter((p) => now - Date.parse(p.created_at) >= cfg.minPrAgeDays * DAY_MS && !(p.state === 'open' && p.draft));
    // team: lowercase logins of people who can be assigned issues here. Their
    // association can read CONTRIBUTOR when their org membership is private,
    // so without this they'd count as outsiders and lift the merge rate.
    const isTeam = (p) => !!team && team.has(login(p));
    const teamPrs = candidates.filter(isTeam);
    const judged = candidates.filter((p) => !isTeam(p));
    const closed = judged.filter((p) => p.state === 'closed');
    const waiting = judged.filter((p) => p.state === 'open');
    const opened = judged.map((p) => Date.parse(p.created_at));
    const merged = closed.filter((p) => p.merged_at);
    const quickClosed = closed.filter(
      (p) => !p.merged_at && Date.parse(p.closed_at) - Date.parse(p.created_at) < cfg.quickCloseMinutes * 60 * 1000,
    );
    const mergeDays = merged.map((p) => (Date.parse(p.merged_at) - Date.parse(p.created_at)) / DAY_MS);
    // Regular contributors: people with regularMinPrs+ judged PRs. Their PRs can
    // swamp the sample (and some may be private org members), so the panel can
    // also show how everyone else fared.
    const perAuthor = new Map();
    for (const p of judged) perAuthor.set(login(p), (perAuthor.get(login(p)) || 0) + 1);
    const regulars = new Set([...perAuthor].filter(([, n]) => n >= cfg.regularMinPrs).map(([l]) => l));
    const others = judged.filter((p) => !regulars.has(login(p)));
    return {
      sampleSize: prs.length,
      judgedOutside: closed.length + waiting.length,
      mergedOutside: merged.length,
      waitingOutside: waiting.length,
      quickClosedOutside: quickClosed.length,
      rejectLabel: topRejectLabel(closed.filter((p) => !p.merged_at), cfg),
      medianDaysToMerge: median(mergeDays),
      lastOutsideMergeAt: newest(merged, 'merged_at'),
      lastOutsideCloseAt: newest(closed, 'closed_at'),
      // How many different people the merged PRs came from: one regular
      // outside contributor reads very differently from many newcomers.
      mergedAuthors: new Set(merged.map(login)).size,
      // Bots' merged PRs, same age rule: they're left out of every count above,
      // and on some repos (fastapi) they're most of what gets merged.
      botMerged: prs
        .map(normalize)
        .filter((p) => isBot(p.user) && p.merged_at && now - Date.parse(p.created_at) >= cfg.minPrAgeDays * DAY_MS).length,
      teamAuthors: new Set(teamPrs.map(login)).size,
      teamPrs: teamPrs.length,
      regularAuthors: regulars.size,
      regularMerged: judged.filter((p) => regulars.has(login(p)) && p.state === 'closed' && p.merged_at).length,
      regularPrs: judged.length - others.length,
      othersJudged: others.length,
      othersMerged: others.filter((p) => p.state === 'closed' && p.merged_at).length,
      // The period the judged PRs were opened in, so the panel can say so.
      oldestOpenedAt: opened.length ? Math.min(...opened) : null,
      newestOpenedAt: opened.length ? Math.max(...opened) : null,
    };
  }

  /**
   * The third search: open PRs older than minPrAgeDays, oldest first. Counts the
   * outside ones (drafts aren't asking for review) and how long they've waited.
   * capped: GitHub had more than it returned, so the count is a minimum and the
   * typical wait (from the oldest ones only) would be too high, so it's left out.
   */
  function summarizeWaiting(prs, totalCount, cfg, now = Date.now(), team = null) {
    const waiting = prs
      .filter(isOutsider)
      .filter((p) => !(team && p.user && team.has(p.user.login.toLowerCase())))
      .filter((p) => p.state === 'open' && !p.draft && now - Date.parse(p.created_at) >= cfg.minPrAgeDays * DAY_MS);
    const days = waiting.map((p) => (now - Date.parse(p.created_at)) / DAY_MS);
    const capped = totalCount > prs.length;
    return {
      // GitHub's count of every open non-draft PR this old, maintainers' too.
      total: totalCount,
      count: waiting.length,
      capped,
      medianDays: !capped && days.length >= cfg.minWaitingForTypical ? median(days) : null,
      longestDays: days.length ? Math.max(...days) : null,
      checked: prs.length,
    };
  }

  // The search dates (UTC days) for the two windows and the waiting search.
  // A range's dates are both included, so each window ends a day before the next starts.
  function searchDates(cfg, now = Date.now()) {
    const cut = (days) => new Date(now - days * DAY_MS).toISOString().slice(0, 10);
    return {
      windows: [
        { from: cut(cfg.windowSplitDays), to: cut(cfg.minPrAgeDays + 1) },
        { from: cut(cfg.maxPrAgeDays), to: cut(cfg.windowSplitDays + 1) },
      ],
      waitingBefore: cut(cfg.minPrAgeDays),
    };
  }

  /**
   * What gets cached from the three searches. windows: [{from, to, data} or
   * {from, to, error, resetAt, status}] with from/to as 'YYYY-MM-DD'; waiting:
   * the third search's reply, or {error, ...}. Only counts are kept, not PRs.
   */
  function summarizeSearches(windows, waiting, cfg, now = Date.now(), teamInfo = null) {
    const items = windows.flatMap((w) => (w.data ? w.data.items : []));
    const team = teamInfo && teamInfo.logins ? new Set(teamInfo.logins) : null;
    return {
      summary: summarizePrs(items, cfg, now, team),
      // Only whether the team check worked; the logins themselves stay out of the result.
      team: teamInfo && teamInfo.error ? { error: teamInfo.error, status: teamInfo.status } : { checked: !!team },
      windows: windows.map((w) => {
        const from = Date.parse(w.from);
        const to = Date.parse(w.to);
        if (!w.data) return { from, to, error: w.error, resetAt: w.resetAt, status: w.status };
        const s = summarizePrs(w.data.items, cfg, now, team);
        const opened = w.data.items.map((p) => Date.parse(p.created_at)).filter(Number.isFinite);
        return {
          from,
          to,
          total: w.data.total_count,
          fetched: w.data.items.length,
          // When GitHub had more than one search returns, the panel gives the dates actually checked.
          oldestFetchedAt: opened.length ? Math.min(...opened) : null,
          judged: s.judgedOutside,
          merged: s.mergedOutside,
          waiting: s.waitingOutside,
        };
      }),
      waiting: waiting.error ? waiting : summarizeWaiting(waiting.items, waiting.total_count, cfg, now, team),
    };
  }

  // Outside authors with regularMinPrs+ judged PRs who aren't already known as
  // team, most PRs first. When the assignable list is longer than one page, the
  // worker asks GitHub about these few people one by one.
  function regularsToCheck(prs, cfg, now = Date.now(), team = null) {
    const counts = new Map();
    for (const p of prs.map(normalize).filter(isOutsider)) {
      const login = p.user ? p.user.login.toLowerCase() : '';
      if (!login || (team && team.has(login))) continue;
      if (now - Date.parse(p.created_at) < cfg.minPrAgeDays * DAY_MS || (p.state === 'open' && p.draft)) continue;
      counts.set(login, (counts.get(login) || 0) + 1);
    }
    return [...counts]
      .filter(([, n]) => n >= cfg.regularMinPrs)
      .sort((a, b) => b[1] - a[1])
      .map(([login]) => login);
  }

  const api = {
    isBot,
    isOutsider,
    median,
    isRejectLabel,
    summarizePrs,
    summarizeWaiting,
    searchDates,
    summarizeSearches,
    regularsToCheck,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightPrs = api;
})(globalThis);
