// Pure URL parsing: no browser APIs, so the same file runs as a content script
// and inside Node's test runner.
(function (root) {
  'use strict';

  // First path segments that are GitHub's own pages, not a user or org.
  // GitHub won't let anyone register these names, so a URL starting with one
  // is never a repo (e.g. /settings/profile must not become owner "settings").
  // Lowercase; matching is case-insensitive because GitHub's routing is.
  const RESERVED = new Set([
    'about', 'account', 'advisories', 'apps', 'blog', 'business', 'codespaces',
    'collections', 'contact', 'copilot', 'customer-stories', 'dashboard',
    'discussions', 'edu', 'education', 'enterprise', 'enterprises', 'events',
    'explore', 'features', 'git-guides', 'github-copilot', 'home', 'issues',
    'join', 'login', 'logout', 'marketplace', 'mobile', 'models', 'new',
    'nonprofit', 'notifications', 'open-source', 'organizations', 'orgs',
    'partners', 'premium-support', 'pricing', 'pulls', 'readme', 'repositories',
    'resources', 'search', 'security', 'session', 'sessions', 'settings',
    'signup', 'site', 'sitemap', 'solutions', 'sponsors', 'stars', 'team',
    'teams', 'topics', 'trending', 'users', 'watching', 'why-github',
  ]);

  // GitHub's own naming rules; anything else can't be a real owner/repo.
  const OWNER_RE = /^[a-z0-9](?:[a-z0-9-]{0,38})$/i;
  const REPO_RE = /^[a-z0-9._-]{1,100}$/i;
  const PR_TABS = new Set(['files', 'commits', 'checks']);

  /**
   * Returns {owner, repo, type: 'repo'} for a repo home page,
   * {owner, repo, type: 'issues'} for the issues list,
   * {owner, repo, type: 'issue', number} for a single issue,
   * {owner, repo, type: 'pull', number} for a pull request (any of its four tabs),
   * or null for every other page (so the caller shows nothing).
   */
  function parseGitHubUrl(href) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    if (url.protocol !== 'https:' || url.hostname !== 'github.com') return null;

    // filter(Boolean) drops the empty pieces from leading/trailing slashes.
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null; // home page, profiles, org pages

    const [owner, repo, section, num, ...rest] = parts;
    if (RESERVED.has(owner.toLowerCase()) || !OWNER_RE.test(owner)) return null;
    if (!REPO_RE.test(repo) || repo === '.' || repo === '..') return null;

    if (parts.length === 2) return { owner, repo, type: 'repo' };
    // The issues list is where people pick an issue, so the verdict helps there.
    if (section === 'issues' && parts.length === 3) return { owner, repo, type: 'issues' };

    if (section === 'issues' && /^\d+$/.test(num || '') && rest.length === 0) {
      return { owner, repo, type: 'issue', number: Number(num) };
    }
    // A PR's conversation, commits, checks and files tabs are one page for batsy.
    if (section === 'pull' && /^\d+$/.test(num || '') && (rest.length === 0 || (rest.length === 1 && PR_TABS.has(rest[0])))) {
      return { owner, repo, type: 'pull', number: Number(num) };
    }
    return null;
  }

  /**
   * GitHub embeds its repo tabs as JSON in the page. Returns the Pull requests
   * tab's open count, or null. Only a tab whose link is this repo's /pulls
   * counts, so a half-swapped page can't give another repo's number.
   */
  function findOpenPrCount(json, owner, repo) {
    const want = `/${owner}/${repo}/pulls`.toLowerCase();
    const seen = new Set();
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 15 || seen.has(node)) return null;
      seen.add(node);
      if (node.id === 'pull-requests' && typeof node.href === 'string' && node.href.toLowerCase() === want) {
        return Number.isInteger(node.count) && node.count >= 0 ? node.count : null;
      }
      for (const value of Object.values(node)) {
        const found = walk(value, depth + 1);
        if (found !== null) return found;
      }
      return null;
    };
    return walk(json, 0);
  }

  // One box of GitHub's PR header: its text and its first profile link.
  // { merged: true } for "user merged N commits into": there the link is whoever
  // merged it, never taken as the author. { author } for "user wants to merge".
  // null when the box isn't the header or the link doesn't look like a user.
  function readPrHeader(text, href, linkText) {
    if (/merged \d+ commits? into/.test(text)) return { merged: true };
    if (!/wants to merge/.test(text) || !href) return null;
    const login = href.slice(1);
    return /^[a-z0-9-]{1,39}$/i.test(login) && (linkText || '').trim() === login ? { author: login } : null;
  }

  const api = { parseGitHubUrl, findOpenPrCount, readPrHeader, RESERVED };

  // Node (tests) gets a module export; the browser gets one global namespace.
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightUrl = api;
})(globalThis);
