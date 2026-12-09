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
  function summarizePrs(prs, cfg, now = Date.now()) {
    // Old enough to have had a fair chance, in any state (see minPrAgeDays in
    // config.js). Open drafts are the author's unfinished work, not a request
    // for review, so they don't count.
    const judged = prs
      .map(normalize)
      .filter(isOutsider)
      .filter((p) => now - Date.parse(p.created_at) >= cfg.minPrAgeDays * DAY_MS && !(p.state === 'open' && p.draft));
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
    const login = (p) => (p.user ? p.user.login.toLowerCase() : '');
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
      regularAuthors: regulars.size,
      regularPrs: judged.length - others.length,
      othersJudged: others.length,
      othersMerged: others.filter((p) => p.state === 'closed' && p.merged_at).length,
      // The period the judged PRs were opened in, so the panel can say so.
      oldestOpenedAt: opened.length ? Math.min(...opened) : null,
      newestOpenedAt: opened.length ? Math.max(...opened) : null,
    };
  }

  const api = { isBot, isOutsider, median, isRejectLabel, summarizePrs };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightPrs = api;
})(globalThis);
