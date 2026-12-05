// Pure: turns an issue and its timeline into the one line shown on an issue
// page (section 5 of the brief). No browser APIs, so Node tests can load it.
(function (root) {
  'use strict';

  const Prs = typeof module === 'object' && module.exports ? require('./prs.js') : root.PreflightPrs;
  const Verdict = typeof module === 'object' && module.exports ? require('./verdict.js') : root.PreflightVerdict;
  const MAINTAINER_ROLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
  const DAY_MS = 24 * 60 * 60 * 1000;

  // Quoted lines (email replies, "> can I work on this?") repeat someone
  // else's words, so they must not count as a new claim.
  function normalize(body) {
    return (body || '')
      .split('\n')
      .filter((line) => !line.trim().startsWith('>'))
      .join(' ')
      .toLowerCase()
      .replace(/[‘’]/g, "'")
      .replace(/\s+/g, ' ');
  }

  function isClaim(body, phrases) {
    const text = normalize(body);
    return phrases.some((p) => text.includes(p));
  }

  /**
   * Reduces the API responses to the few facts we need (and cache).
   * repo: "owner/name" of the issue's repo, to tell local PRs from other repos'.
   * truncated: the timeline had more than one page and we only read the first.
   */
  function extractIssueFacts(issue, timeline, cfg, { repo, truncated = false }) {
    const claims = [];
    const prs = new Map(); // one entry per PR, even if it was cross-referenced twice
    for (const e of timeline) {
      if (
        e.event === 'commented' &&
        e.user &&
        !Prs.isBot(e.user) &&
        !MAINTAINER_ROLES.has(e.author_association) &&
        isClaim(e.body, cfg.claimPhrases)
      ) {
        claims.push({ login: e.user.login, at: Date.parse(e.created_at) });
      }
      const src = e.event === 'cross-referenced' && e.source && e.source.issue;
      if (src && src.pull_request) {
        const full = src.repository.full_name;
        prs.set(`${full}#${src.number}`, {
          label: full.toLowerCase() === repo.toLowerCase() ? `#${src.number}` : `${full}#${src.number}`,
          url: src.html_url,
          author: src.user ? src.user.login : null,
          open: src.state === 'open',
          merged: Boolean(src.pull_request.merged_at),
          at: Date.parse(e.created_at),
        });
      }
    }
    return {
      state: issue.state,
      assignees: (issue.assignees || []).map((a) => a.login),
      claims,
      prs: [...prs.values()],
      truncated,
    };
  }

  /**
   * Adds PRs found by GitHub search ("repo:o/r is:pr N"), which catches PRs
   * the timeline leaves out. Search matches the number anywhere, so each hit
   * is checked here: a closed PR must mention #N in its title or description;
   * an open PR must say it fixes/closes/resolves #N.
   * search: the API response, or null if the search request failed.
   */
  function addSearchResults(facts, search, { repo, number }) {
    if (!search) return { ...facts, prsExact: false };
    const escRepo = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // "#N" or the issue's full URL, not followed by another digit (#12 must not match #123).
    const ref = String.raw`(?:#|https://github\.com/` + escRepo + String.raw`/issues/)` + number + String.raw`(?!\d)`;
    const mentions = new RegExp(String.raw`(^|[^\w/])#` + number + String.raw`(?!\d)|/issues/` + number + String.raw`(?!\d)`);
    const closes = new RegExp(String.raw`\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\b:?\s+` + ref, 'i');
    const prs = new Map(facts.prs.map((p) => [p.label, p]));
    for (const item of search.items || []) {
      const text = `${item.title || ''}\n${item.body || ''}`;
      const open = item.state === 'open';
      if (open ? !closes.test(text) : !mentions.test(text)) continue;
      const label = `#${item.number}`;
      if (prs.has(label)) continue; // the timeline already knew this one
      prs.set(label, {
        label,
        url: item.html_url,
        author: item.user ? item.user.login : null,
        open,
        merged: Boolean(item.pull_request && item.pull_request.merged_at),
        at: Date.parse(item.created_at),
      });
    }
    // Exact only if search returned every match in one page.
    const exact = !search.incomplete_results && (search.items || []).length >= search.total_count;
    return { ...facts, prs: [...prs.values()], prsExact: exact };
  }

  function names(logins) {
    const at = logins.map((l) => `@${l}`);
    return at.length <= 2 ? at.join(' and ') : `${at.slice(0, 2).join(', ')} and ${at.length - 2} more`;
  }

  // Up to two PR links ("#1, #2"), then "and N more".
  function prLinks(prs) {
    const parts = prs.slice(0, 2).flatMap((p, i) => [i ? ', ' : '', { href: p.url, label: p.label }]).filter(Boolean);
    if (prs.length > 2) parts.push(` and ${prs.length - 2} more`);
    return parts;
  }

  const newestFirst = (list) => [...list].sort((a, b) => b.at - a.at);
  const same = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase();

  /**
   * The highest-priority line that applies. Returns {level, parts, notes}:
   * parts mixes plain strings and {href, label} links, so the UI can draw
   * links without parsing text; notes are extra details for the panel.
   * viewer: the signed-in GitHub username read from the page, or null.
   */
  function issueStatus(facts, cfg, now = Date.now(), viewer = null) {
    const notes = [];
    if (facts.truncated === 'middle') {
      notes.push('This issue has a long history: the oldest 100 and the newest timeline events were checked, but the ones in between were skipped.');
    } else if (facts.truncated) {
      notes.push('Only the first 100 timeline events were checked. They are the oldest, so newer comments and linked PRs may be missed.');
    }
    const result = (level, parts) => ({ level, parts, notes });

    // Rule 6: every line ends with something the user can do.
    if (facts.state === 'closed') return result(1, ['This issue is closed. Pick an open issue.']);
    if (facts.assignees.length) {
      return result(2, [`Already assigned to ${names(facts.assignees)}. Pick another issue, or ask if they're still on it.`]);
    }

    const open = newestFirst(facts.prs.filter((p) => p.open));
    const mine = open.find((p) => same(p.author, viewer));
    if (mine) {
      const others = open.length - 1;
      const also = others ? ` ${others} other ${others === 1 ? 'PR is' : 'PRs are'} also open.` : '';
      // own: the UI shows this as neutral news, not a warning.
      return { ...result(3, ['Your PR ', { href: mine.url, label: mine.label }, ` is open for this.${also} Check its review comments.`]), own: true };
    }
    if (open.length) {
      const lead = open.length === 1 ? 'A PR is already open for this (' : `${open.length} PRs are already open for this (`;
      const review = open.length === 1 ? 'Review that PR' : 'Review those PRs';
      return result(3, [lead, ...prLinks(open), `). ${review}, or pick another issue.`]);
    }

    const claim = facts.claims.reduce((newest, c) => (!newest || c.at > newest.at ? c : newest), null);
    if (claim) {
      const when = Verdict.ago(claim.at, now);
      if (now - claim.at <= cfg.claimStaleDays * DAY_MS) {
        return result(4, [`@${claim.login} asked to take this ${when}.`]);
      }
      // A PR opened after the claim (now closed) means the attempt is over.
      if (!facts.prs.some((p) => p.at > claim.at)) {
        return result(5, [`@${claim.login} asked for this ${when} and no PR followed. Ask if it's still taken.`]);
      }
    }

    // The timeline can leave linked PRs out (e.g. from blocked accounts), so
    // without a complete search result the count is a minimum: "At least".
    const rejected = newestFirst(facts.prs.filter((p) => !p.open && !p.merged));
    if (rejected.length) {
      const n = rejected.length;
      return result(6, [
        `${facts.prsExact ? '' : 'At least '}${n} ${n === 1 ? 'PR' : 'PRs'} for this (`,
        ...prLinks(rejected),
        `) ${n === 1 ? 'was' : 'were'} closed without merging. Read why before you start.`,
      ]);
    }
    return result(7, ['Looks free. Comment before you start.']);
  }

  const api = { normalize, isClaim, extractIssueFacts, addSearchResults, issueStatus };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightClaims = api;
})(globalThis);
