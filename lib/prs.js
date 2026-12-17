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

  // Labels a bot adds ("bot: merge") say nothing about the PR itself.
  const botLabel = (name) => /^bot:/i.test(name);
  // A namespaced label ("ai/kind:bugfix", "kind/spam") is about its last part:
  // "ai/" there is a team's area, not "AI-generated" (Chrome test, Dec 2026).
  const lastPart = (name) => name.split(/[/:]/).pop();

  // The most common rejection-style label on unmerged PRs, or null.
  function topRejectLabel(unmerged, cfg) {
    const counts = new Map();
    for (const p of unmerged) {
      for (const l of p.labels || []) {
        if (!botLabel(l.name) && isRejectLabel(lastPart(l.name), cfg.rejectLabelKeywords)) counts.set(l.name, (counts.get(l.name) || 0) + 1);
      }
    }
    let best = null;
    for (const [name, count] of counts) if (!best || count > best.count) best = { name, count };
    return best && best.count >= cfg.minLabelledPrs ? best : null;
  }

  // "What gets merged": the label on at least half of all merged outside PRs
  // (unlabelled ones count in the total), from minMergedForTime merges up.
  // A tie or a process label (size/M, needs review) gives nothing.
  function topMergedLabel(merged, cfg) {
    if (merged.length < cfg.minMergedForTime) return null;
    const counts = new Map();
    for (const p of merged) {
      for (const name of new Set((p.labels || []).map((l) => l.name))) {
        if (!botLabel(name) && !isRejectLabel(name, cfg.processLabelKeywords)) counts.set(name, (counts.get(name) || 0) + 1);
      }
    }
    const [best, next] = [...counts].sort((a, b) => b[1] - a[1]);
    if (!best || (next && next[1] === best[1]) || best[1] < merged.length / 2) return null;
    return { name: best[0].slice(0, 40), count: best[1], of: merged.length };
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
  const login = (p) => (p.user ? p.user.login.toLowerCase() : '');

  // The outside PRs to judge, and the team's PRs set apart.
  function judgedPrs(prs, cfg, now, team) {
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
    return { judged: candidates.filter((p) => !isTeam(p)), teamPrs: candidates.filter(isTeam) };
  }

  // Lowercase logins with regularMinPrs+ judged PRs.
  function regularsOf(judged, cfg) {
    const perAuthor = new Map();
    for (const p of judged) perAuthor.set(login(p), (perAuthor.get(login(p)) || 0) + 1);
    return new Set([...perAuthor].filter(([, n]) => n >= cfg.regularMinPrs).map(([l]) => l));
  }

  function summarizePrs(prs, cfg, now = Date.now(), team = null) {
    const { judged, teamPrs } = judgedPrs(prs, cfg, now, team);
    // Regular contributors: their PRs can swamp the sample (and some may be
    // team members batsy couldn't see), so the panel also shows everyone else,
    // and when the team couldn't be checked the verdict can rest on them.
    const regulars = regularsOf(judged, cfg);
    const others = judged.filter((p) => !regulars.has(login(p)));
    return {
      sampleSize: prs.length,
      ...coreSummary(judged, cfg),
      // Bots' merged PRs, same age rule: they're left out of every count above,
      // and on some repos (fastapi) they're most of what gets merged.
      botMerged: prs
        .map(normalize)
        .filter((p) => isBot(p.user) && p.merged_at && now - Date.parse(p.created_at) >= cfg.minPrAgeDays * DAY_MS).length,
      // Only for all outside PRs: the panel never shows it with regulars left out.
      mergedLabel: topMergedLabel(judged.filter((p) => p.state === 'closed' && p.merged_at), cfg),
      teamAuthors: new Set(teamPrs.map(login)).size,
      teamPrs: teamPrs.length,
      regularAuthors: regulars.size,
      regularMerged: judged.filter((p) => regulars.has(login(p)) && p.state === 'closed' && p.merged_at).length,
      regularPrs: judged.length - others.length,
      othersJudged: others.length,
      othersMerged: others.filter((p) => p.state === 'closed' && p.merged_at).length,
      // The same counts without the regulars.
      others: coreSummary(others, cfg),
    };
  }

  // The counts the verdict reads, for any set of judged PRs.
  function coreSummary(judged, cfg) {
    const closed = judged.filter((p) => p.state === 'closed');
    const waiting = judged.filter((p) => p.state === 'open');
    const opened = judged.map((p) => Date.parse(p.created_at));
    const merged = closed.filter((p) => p.merged_at);
    const quickClosed = closed.filter(
      (p) => !p.merged_at && Date.parse(p.closed_at) - Date.parse(p.created_at) < cfg.quickCloseMinutes * 60 * 1000,
    );
    const mergeDays = merged.map((p) => (Date.parse(p.merged_at) - Date.parse(p.created_at)) / DAY_MS);
    return {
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

  // One window read from both ends: the newest and the oldest PRs, each once.
  // spread: the newest day of the oldest batch and the oldest day of the newest
  // batch, so the panel can name the two stretches read.
  function spreadWindow(newest, oldest) {
    const seen = new Set(newest.items.map((p) => p.number));
    const added = oldest.items.filter((p) => !seen.has(p.number));
    const items = newest.items.concat(added);
    const times = (list) => list.map((p) => Date.parse(p.created_at)).filter(Number.isFinite);
    // Named only when the oldest end added PRs and some in between are still unread.
    const spread = added.length && items.length < newest.total_count ? { oldestTo: Math.max(...times(added)), newestFrom: Math.min(...times(newest.items)), newest: newest.items.length, oldest: added.length } : null;
    return { ...newest, items, spread };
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

  // Who wrote the windows' PRs: outside, the team (maintainers by GitHub's
  // label, or on the team list) and bots. The user reads team as one group.
  function authorsOf(items, team) {
    const isTeam = (p) => MAINTAINER_ROLES.has(p.author_association) || (!!team && team.has(login(p)));
    const bots = items.filter((p) => isBot(p.user)).length;
    const teamPrs = items.filter((p) => !isBot(p.user) && isTeam(p)).length;
    // Open drafts aren't judged, so they're counted apart: the outside count
    // then matches the line's (vscode, Dec 2026: 41 against 39).
    const drafts = items.filter((p) => !isBot(p.user) && !isTeam(p) && p.state === 'open' && p.draft).length;
    return { checked: items.length, bots, team: teamPrs, drafts, outside: items.length - bots - teamPrs - drafts };
  }

  // The fallback query: the newest PRs of any age, leaving out the authors the
  // windows showed are surely not outside, so a flood of bot or team PRs can't
  // hide the older outside ones. Never regulars: with the team unknown they may
  // be real outsiders. Bots are GitHub Apps: "app/name".
  function fallbackQuery(full, items, team, cfg) {
    const counts = new Map();
    for (const p of items) {
      if (!p.user) continue;
      const sure = isBot(p.user) || MAINTAINER_ROLES.has(p.author_association) || (!!team && team.has(login(p)));
      if (!sure) continue;
      const term = isBot(p.user) ? `app/${p.user.login.replace(/\[bot\]$/i, '')}` : p.user.login;
      counts.set(term, (counts.get(term) || 0) + 1);
    }
    let query = `repo:${full} is:pr`;
    let excluded = 0;
    for (const [term] of [...counts].sort((a, b) => b[1] - a[1])) {
      const next = `${query} -author:${term}`;
      if (excluded === cfg.maxExcludedAuthors || next.length > cfg.maxSearchQueryLength) break;
      query = next;
      excluded += 1;
    }
    return { query, excluded };
  }

  // One PR can be in a window and in the fallback search: count it once.
  function union(lists) {
    const seen = new Map();
    for (const p of lists.flat()) seen.set(p.number !== undefined ? p.number : `${p.created_at}|${login(p)}`, p);
    return [...seen.values()];
  }

  // The fallback search (newest PRs of any age), when it ran: how far back it
  // reaches and the outside PRs too young to judge, which are only reported.
  function fallbackInfo(fallback, items, cfg, now, team) {
    if (fallback.error) return { error: fallback.error, resetAt: fallback.resetAt, status: fallback.status };
    const opened = items.map((p) => Date.parse(p.created_at)).filter(Number.isFinite);
    const outside = items.map(normalize).filter((p) => isOutsider(p) && !(team && team.has(login(p))));
    const young = outside.filter((p) => now - Date.parse(p.created_at) < cfg.minPrAgeDays * DAY_MS && !(p.state === 'open' && p.draft));
    return {
      total: fallback.data.total_count,
      fetched: fallback.data.items.length,
      excluded: fallback.excluded || 0,
      // Every PR the repo has ever had, so "none yet" can be said as a fact.
      complete: fallback.data.total_count <= fallback.data.items.length,
      coveredFrom: opened.length ? Math.min(...opened) : null,
      lastOutsideOpenedAt: outside.length ? Math.max(...outside.map((p) => Date.parse(p.created_at))) : null,
      young: {
        count: young.length,
        merged: young.filter((p) => p.merged_at).length,
        open: young.filter((p) => p.state === 'open').length,
      },
    };
  }

  /**
   * What gets cached from the searches. windows: [{from, to, data} or
   * {from, to, error, resetAt, status}] with from/to as 'YYYY-MM-DD'; waiting:
   * the third search's reply, or {error, ...}; fallback: null when it didn't
   * run, else {data} or {error, ...}. Only counts are kept, not PRs.
   */
  function summarizeSearches(windows, waiting, cfg, now = Date.now(), teamInfo = null, fallback = null) {
    const windowItems = windows.flatMap((w) => (w.data ? w.data.items : []));
    const items = fallback && fallback.data ? union([windowItems, fallback.data.items]) : windowItems;
    const team = teamInfo && teamInfo.logins ? new Set(teamInfo.logins) : null;
    // Regulars over both windows together, so each window can count everyone else.
    const regulars = regularsOf(judgedPrs(items, cfg, now, team).judged, cfg);
    return {
      summary: summarizePrs(items, cfg, now, team),
      // Only whether the team check worked, and when to try again; the logins
      // themselves stay out of the result.
      team: teamInfo && teamInfo.error ? { error: teamInfo.error, status: teamInfo.status, retryAt: teamInfo.retryAt || null } : { checked: !!team },
      windows: windows.map((w) => {
        const from = Date.parse(w.from);
        const to = Date.parse(w.to);
        if (!w.data) return { from, to, error: w.error, resetAt: w.resetAt, status: w.status };
        const s = summarizePrs(w.data.items, cfg, now, team);
        const rest = judgedPrs(w.data.items, cfg, now, team).judged.filter((p) => !regulars.has(login(p)));
        const opened = w.data.items.map((p) => Date.parse(p.created_at)).filter(Number.isFinite);
        return {
          from,
          to,
          total: w.data.total_count,
          fetched: w.data.items.length,
          // When GitHub had more than one search returns, the panel gives the dates actually checked.
          oldestFetchedAt: opened.length ? Math.min(...opened) : null,
          spread: w.data.spread || null,
          spreadLimitedAt: w.data.spreadLimitedAt || null,
          judged: s.judgedOutside,
          merged: s.mergedOutside,
          waiting: s.waitingOutside,
          // Everyone but the regulars, for when the verdict rests on them.
          others: {
            judged: rest.length,
            merged: rest.filter((p) => p.state === 'closed' && p.merged_at).length,
            waiting: rest.filter((p) => p.state === 'open').length,
          },
        };
      }),
      waiting: waiting.error ? waiting : summarizeWaiting(waiting.items, waiting.total_count, cfg, now, team),
      fallback: fallback ? fallbackInfo(fallback, items, cfg, now, team) : null,
      authors: authorsOf(windowItems, team),
      evidence: evidenceOf(judgedPrs(items, cfg, now, team).judged, now),
    };
  }

  // For the PR tracker's "very few were merged after waiting this long" (rule
  // 7c): each judged outside PR as [age in days, outcome, days to outcome].
  // About 10 bytes each; no names.
  function evidenceOf(judged, now) {
    const days = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / DAY_MS);
    return judged.map((p) => {
      const age = Math.floor((now - Date.parse(p.created_at)) / DAY_MS);
      if (p.state === 'open') return [age, 'o', null];
      return p.merged_at ? [age, 'm', days(p.created_at, p.merged_at)] : [age, 'c', days(p.created_at, p.closed_at)];
    });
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

  // The count the verdict will rest on: everyone, or everyone but the regulars
  // when the team is unknown and regulars wrote most PRs (see computeVerdict).
  // Fewer than minOutsidePrs of these is what triggers the fallback search.
  function countedOutside(summary, teamPending) {
    return teamPending && summary.regularPrs > summary.judgedOutside / 2 ? summary.othersJudged : summary.judgedOutside;
  }

  const api = {
    countedOutside,
    fallbackQuery,
    isBot,
    isOutsider,
    median,
    isRejectLabel,
    spreadWindow,
    summarizePrs,
    summarizeWaiting,
    searchDates,
    summarizeSearches,
    regularsToCheck,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightPrs = api;
})(globalThis);
