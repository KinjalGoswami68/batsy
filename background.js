// Background service worker: the only part of batsy that uses the network.
// It owns the cache and the rate-limit count. Chrome stops this worker after
// ~30 s idle and wipes its variables, so anything that must last goes in
// chrome.storage.local, never in a global.
importScripts('config.js', 'lib/url.js', 'lib/prs.js', 'lib/verdict.js', 'lib/claims.js');
// issue.js (the issue-page lookup) is loaded at the end, once the helpers it uses exist.

const CFG = PREFLIGHT_CONFIG;
const API = 'https://api.github.com';

class ApiError extends Error {
  constructor(kind, extra = {}) {
    super(kind);
    this.kind = kind;
    Object.assign(this, extra);
  }
}

// Returns {data, hasNext, lastPath}: hasNext is true when GitHub has another
// page, and lastPath is the API path of the last page (from the Link header).
async function ghFetch(path) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CFG.fetchTimeoutMs);
  try {
    let res;
    try {
      // credentials: 'omit' so no cookies or identity ever go with the request.
      res = await fetch(API + path, { signal: ctrl.signal, credentials: 'omit' });
    } catch (e) {
      throw new ApiError(e.name === 'AbortError' ? 'timeout' : 'network');
    }

    // Read the budget from every response, errors included (404s count too).
    // Search has its own, separate limit, so it's tracked under its own key.
    const remaining = res.headers.get('x-ratelimit-remaining');
    const resetAt = Number(res.headers.get('x-ratelimit-reset')) * 1000;
    if (remaining !== null) {
      const key = res.headers.get('x-ratelimit-resource') === 'search' ? 'rateSearch' : 'rate';
      await chrome.storage.local.set({ [key]: { remaining: Number(remaining), resetAt } });
    }

    if (res.status === 404 || res.status === 451) throw new ApiError('gone');
    if (res.status === 403 || res.status === 429) {
      // remaining "0" is the hourly limit; otherwise a short secondary limit.
      const retryAt = remaining === '0' ? resetAt : Date.now() + Number(res.headers.get('retry-after') || 60) * 1000;
      throw new ApiError('rateLimited', { resetAt: retryAt });
    }
    if (!res.ok) throw new ApiError('http', { status: res.status });
    const text = await res.text();
    const link = res.headers.get('link') || '';
    const last = link.match(/<([^>]+)>;\s*rel="last"/);
    return {
      data: JSON.parse(text),
      hasNext: /rel="next"/.test(link),
      lastPath: last && last[1].startsWith(API) ? last[1].slice(API.length) : null,
    };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(e.name === 'AbortError' ? 'timeout' : 'network'); // body read failed
  } finally {
    clearTimeout(timer);
  }
}

// Refuse before calling if the calls would eat into the reserve.
// key 'rate' is the hourly limit; 'rateSearch' is search's per-minute limit.
async function checkBudget(calls, key = 'rate') {
  const { [key]: rate } = await chrome.storage.local.get(key);
  if (rate && Date.now() < rate.resetAt && rate.remaining - calls < CFG.rateLimitReserve) {
    throw new ApiError('rateLimited', { resetAt: rate.resetAt });
  }
}

async function hasBudget(calls, key) {
  try {
    await checkBudget(calls, key);
    return true;
  } catch {
    return false;
  }
}

// The PRs to judge: the newest 100 opened at least minPrAgeDays ago, via search
// (its own per-minute limit). On busy repos the newest 100 PRs span only days,
// so they'd all be too young; searching "created before the cutoff" gets PRs
// that have had a fair chance.
// No fallback on purpose. The old one (the newest-100 pulls list) held only
// PRs too young to judge on busy repos, so every search failure came out as
// "not enough PRs · 0 of 0" and was cached for a day. A failure is now an error
// the line names, and nothing is cached.
async function samplePrs(owner, repo) {
  // The search limit resets within a minute, so it gets its own error kind:
  // the content script waits for the reset and asks again on its own.
  const limited = (resetAt) => new ApiError('searchLimited', { resetAt });
  try {
    await checkBudget(1, 'rateSearch');
  } catch (e) {
    throw limited(e.resetAt);
  }
  const cutoff = new Date(Date.now() - CFG.minPrAgeDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const q = encodeURIComponent(`repo:${owner}/${repo} is:pr created:<${cutoff}`);
  let data;
  try {
    ({ data } = await ghFetch(`/search/issues?q=${q}&sort=created&order=desc&per_page=${CFG.prSampleSize}`));
  } catch (e) {
    throw e.kind === 'rateLimited' ? limited(e.resetAt) : e;
  }
  // GitHub stopped the search early and found nothing: unknown, not "no PRs".
  if (data.incomplete_results && data.items.length === 0) throw new ApiError('searchIncomplete');
  return data.items;
}

// Total open PRs, only when the page didn't show it: one tiny request whose
// "last page" link, at one PR per page, is the count.
async function countOpenPrs(base) {
  if (!(await hasBudget(1))) return null;
  try {
    const { data, lastPath } = await ghFetch(`${base}/pulls?state=open&per_page=1`);
    const page = lastPath && lastPath.match(/[?&]page=(\d+)/);
    return page ? Number(page[1]) : data.length;
  } catch {
    return null;
  }
}

async function refreshRepo(owner, repo, needOpenCount) {
  let entry;
  try {
    await checkBudget(1);
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const { data: details } = await ghFetch(base);
    // The repo's own setting, from the API: outsiders can't open PRs at all.
    const prsLocked = details.pull_request_creation_policy === 'collaborators_only' || details.has_pull_requests === false;
    // Archived or locked repos can't take outside PRs, so skip the PR sample.
    const prs = details.archived || prsLocked ? [] : await samplePrs(owner, repo);
    entry = {
      fetchedAt: Date.now(),
      archived: details.archived,
      prsLocked,
      pushedAt: Date.parse(details.pushed_at) || null,
      // For the panel's "About this repo" line. Same call, nothing extra fetched.
      project: PreflightVerdict.projectFields(details),
      summary: PreflightPrs.summarizePrs(prs, CFG, Date.now()),
      openPrs: needOpenCount && !details.archived ? await countOpenPrs(base) : null,
    };
  } catch (e) {
    if (e.kind !== 'gone') throw e;
    entry = { fetchedAt: Date.now(), gone: true };
  }
  return entry;
}

// Two tabs opening the same page share one fetch instead of spending double.
const inFlight = new Map();

// Bump a version whenever a cached shape changes, so old entries are
// ignored (and pruned) instead of breaking the code that reads them.
// repo v5: v4 entries may hold a "0 of 0" that was really a failed search.
const CACHE_PREFIXES = { repo: 'repo:v5:', issue: 'issue:v3:' };

/**
 * Cache first; otherwise one shared fetch. On failure, reply with the error
 * plus the last saved result if there is one (rule 5).
 */
async function cachedLookup(key, maxAgeMs, refresh, toReply) {
  const { [key]: cached } = await chrome.storage.local.get(key);
  const now = Date.now();
  const maxAge = cached && cached.gone ? CFG.goneCacheMs : maxAgeMs;
  if (cached && now - cached.fetchedAt < maxAge) return toReply(cached, now);

  if (!inFlight.has(key)) {
    const job = refresh().then(async (entry) => {
      await chrome.storage.local.set({ [key]: entry });
      return entry;
    });
    inFlight.set(key, job.finally(() => inFlight.delete(key)));
  }
  try {
    return toReply(await inFlight.get(key), Date.now());
  } catch (e) {
    const fallback = cached && !cached.gone ? toReply(cached, now) : null;
    return { status: 'error', kind: e.kind || 'internal', resetAt: e.resetAt, httpStatus: e.status, cached: fallback };
  }
}

// pageOpenPrs: the open PR count the content script read from the page, or
// null. Only when it's missing does a refresh spend a call on counting.
function getRepoVerdict(owner, repo, pageOpenPrs) {
  const key = `${CACHE_PREFIXES.repo}${owner}/${repo}`.toLowerCase();
  return cachedLookup(key, CFG.repoCacheMs, () => refreshRepo(owner, repo, pageOpenPrs === null), (entry, now) =>
    entry.gone
      ? { status: 'gone' }
      : {
          status: 'ok',
          fetchedAt: entry.fetchedAt,
          verdict: PreflightVerdict.computeVerdict(entry, CFG, now, pageOpenPrs !== null ? pageOpenPrs : entry.openPrs),
        },
  );
}

// The badge's CSS and bat mark live in extension files. The content script
// can't read those without exposing them to github.com (which would let any
// page detect batsy), so the worker reads them and passes the text along.
let assets = null;
async function getAssets() {
  if (!assets) {
    const [css, png] = await Promise.all([
      fetch(chrome.runtime.getURL('ui/badge.css')).then((r) => r.text()),
      // The bat without its dark square; badge.css adds the square back in light mode only.
      fetch(chrome.runtime.getURL('icons/mark32.png')).then((r) => r.arrayBuffer()),
    ]);
    const icon = 'data:image/png;base64,' + btoa(String.fromCharCode(...new Uint8Array(png)));
    assets = { css, icon };
  }
  return assets;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg) return false;
  let work;
  if (msg.type === 'assets') {
    work = getAssets();
  } else if (msg.type === 'repoVerdict') {
    // Don't trust the sender's strings: re-check they form a real repo URL.
    const page = PreflightUrl.parseGitHubUrl(`https://github.com/${msg.owner}/${msg.repo}`);
    if (!page) return false;
    const openPrs = Number.isInteger(msg.openPrs) && msg.openPrs >= 0 ? msg.openPrs : null;
    work = getRepoVerdict(page.owner, page.repo, openPrs);
  } else if (msg.type === 'issueStatus') {
    const page = PreflightUrl.parseGitHubUrl(`https://github.com/${msg.owner}/${msg.repo}/issues/${msg.number}`);
    if (!page || page.type !== 'issue') return false;
    // The signed-in username read from the page, only to say "Your PR". It
    // stays in this browser: it's never cached or sent to GitHub.
    const viewer = typeof msg.viewer === 'string' && /^[a-z0-9-]{1,39}$/i.test(msg.viewer) ? msg.viewer : null;
    work = getIssueStatus(page.owner, page.repo, page.number, viewer);
  } else {
    return false;
  }
  work.then(sendResponse, () => sendResponse({ status: 'error', kind: 'internal' }));
  return true; // literal true keeps the reply channel open for the async answer
});

// Drop cache entries too old to be useful even as a fallback, or from an older format.
async function pruneCache() {
  const all = await chrome.storage.local.get(null);
  const old = Object.keys(all).filter(
    (k) =>
      Object.keys(CACHE_PREFIXES).some((kind) => k.startsWith(`${kind}:`)) &&
      (!Object.values(CACHE_PREFIXES).some((p) => k.startsWith(p)) || Date.now() - all[k].fetchedAt > CFG.cacheKeepMs),
  );
  if (old.length) await chrome.storage.local.remove(old);
}
chrome.runtime.onStartup.addListener(pruneCache);
chrome.runtime.onInstalled.addListener(pruneCache);

importScripts('issue.js');
