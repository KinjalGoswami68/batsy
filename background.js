// Background service worker: the only part of batsy that uses the network.
// It owns the cache and the rate-limit count. Chrome stops this worker after
// ~30 s idle and wipes its variables, so anything that must last goes in
// chrome.storage.local, never in a global.
if (typeof importScripts === 'function') {
  importScripts('config.js', 'lib/url.js', 'lib/prs.js', 'lib/verdict.js', 'lib/claims.js', 'lib/mypr.js');
}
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
      // 204 (e.g. "yes, this person can be assigned") has no body.
      data: text ? JSON.parse(text) : null,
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

// One search request (its own per-minute limit). The search limit resets within
// a minute, so it gets its own error kind: the content script waits for the
// reset and asks again on its own.
// No fallback on purpose. The old one (the newest-100 pulls list) held only
// PRs too young to judge on busy repos, so every search failure came out as
// "not enough PRs · 0 of 0" and was cached for a day.
async function searchPullRequests(query, order, perPage = CFG.prSampleSize) {
  const limited = (resetAt) => new ApiError('searchLimited', { resetAt });
  try {
    await checkBudget(1, 'rateSearch');
  } catch (e) {
    throw limited(e.resetAt);
  }
  let data;
  try {
    ({ data } = await ghFetch(`/search/issues?q=${encodeURIComponent(query)}&sort=created&order=${order}&per_page=${perPage}`));
  } catch (e) {
    throw e.kind === 'rateLimited' ? limited(e.resetAt) : e;
  }
  // GitHub stopped the search early and found nothing: unknown, not "no PRs".
  if (data.incomplete_results && data.items.length === 0) throw new ApiError('searchIncomplete');
  return data;
}

// The PRs to judge, in three searches run one after another (GitHub's
// secondary limit punishes bursts):
//   1. opened minPrAgeDays to windowSplitDays ago, newest 100
//   2. opened windowSplitDays to maxPrAgeDays ago, newest 100
//   3. still open and older than minPrAgeDays, oldest 100 first, so the longest
//      wait is always seen
// Younger PRs haven't had a fair chance yet. A failed search becomes {error}
// so the others are still shown; only if both windows fail is it an error.
// full: the repo's current name from its details, so a renamed repo's
// searches work (search doesn't follow renames: HTTP 422).
async function samplePrs(full, now) {
  const base = `repo:${full} is:pr`;
  const dates = PreflightPrs.searchDates(CFG, now);
  const run = async (query, order, perPage) => {
    try {
      return { data: await searchPullRequests(query, order, perPage) };
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      return { error: e.kind, resetAt: e.resetAt, status: e.status };
    }
  };

  const found = [];
  for (const w of dates.windows) {
    const query = `${base} created:${w.from}..${w.to}`;
    const got = await run(query, 'desc');
    // Capped: also read the window's oldest PRs. If that search fails, the
    // newest ones still count on their own.
    if (CFG.spreadSample && got.data && got.data.total_count > got.data.items.length) {
      const oldest = await run(query, 'asc');
      if (oldest.data) got.data = PreflightPrs.spreadWindow(got.data, oldest.data);
      // Out of searches: the newest count for now, asked again after the reset.
      else if (oldest.error === 'searchLimited') got.data = { ...got.data, spreadLimitedAt: oldest.resetAt || now + 60000 };
    }
    found.push({ ...w, ...got });
  }
  if (found.every((w) => w.error)) {
    const e = found[0];
    throw new ApiError(e.error, { resetAt: e.resetAt, status: e.status });
  }
  const waiting = await run(`${base} is:open draft:false created:<${dates.waitingBefore}`, 'asc');
  return { found, waiting: waiting.error ? waiting : waiting.data, run };
}

// The fallback search: the newest PRs of any age, no far limit, leaving out
// bots and the team (see fallbackQuery). Only when the windows held fewer than
// minOutsidePrs outside PRs and both loaded. Any age, so an outside PR opened
// last week isn't missed; only 30+ day old ones are judged.
function needsFallback(found, sample) {
  if (found.some((w) => w.error)) return false;
  return PreflightPrs.countedOutside(sample.summary, !!sample.team.error) < CFG.minOutsidePrs;
}

// When to try a failed team call again: when GitHub's hourly limit resets, from
// the error or the last rate-limit headers seen; teamRetryMs only if neither is known.
async function teamRetryAt(e) {
  if (e.resetAt) return e.resetAt;
  const { rate } = await chrome.storage.local.get('rate');
  return rate && rate.resetAt > Date.now() ? rate.resetAt : Date.now() + CFG.teamRetryMs;
}

// The team: people GitHub lets be assigned issues here (anyone with push
// access, whatever their association says). Kept 7 days apart from the PR
// data, and only in this browser: the panel shows counts, never names.
// When the list is longer than one page, the few regulars in the sample are
// asked about one by one instead (204 = can be assigned, 404 = can't).
async function getTeam(base, key, prs, now) {
  const { [key]: cached } = await chrome.storage.local.get(key);
  let team = cached && now - cached.fetchedAt < CFG.teamCacheMs ? cached : null;
  try {
    if (!team) {
      await checkBudget(1);
      const { data, hasNext } = await ghFetch(`${base}/assignees?per_page=100`);
      team = { fetchedAt: now, logins: data.map((u) => u.login.toLowerCase()), full: hasNext, checked: {} };
    }
  } catch (e) {
    // An older list is better than none; otherwise the panel says so.
    if (cached) return { logins: cached.logins.concat(Object.keys(cached.checked).filter((l) => cached.checked[l])) };
    return { error: e.kind, status: e.status, retryAt: await teamRetryAt(e) };
  }
  if (team.full) {
    const known = new Set(team.logins.concat(Object.keys(team.checked)));
    const toAsk = PreflightPrs.regularsToCheck(prs, CFG, now, known).slice(0, CFG.maxTeamChecks);
    for (const login of toAsk) {
      if (!(await hasBudget(1))) break;
      try {
        await ghFetch(`${base}/assignees/${encodeURIComponent(login)}`);
        team.checked[login] = true;
      } catch (e) {
        if (e.kind === 'gone') team.checked[login] = false;
        else break; // unknown, so ask again next time
      }
    }
  }
  await chrome.storage.local.set({ [key]: team });
  return { logins: team.logins.concat(Object.keys(team.checked).filter((l) => team.checked[l])) };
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

const teamKey = (owner, repo) => `${CACHE_PREFIXES.team}${owner}/${repo}`.toLowerCase();

// Only the fields lib/prs.js reads: about 80 KB for godot's 300 PRs. Kept only
// while the team is unknown.
function trimReply(data) {
  return {
    total_count: data.total_count,
    items: data.items.map((p) => ({
      number: p.number,
      user: p.user ? { login: p.user.login, type: p.user.type } : null,
      author_association: p.author_association,
      state: p.state,
      draft: p.draft,
      created_at: p.created_at,
      closed_at: p.closed_at,
      merged_at: p.merged_at !== undefined ? p.merged_at : (p.pull_request && p.pull_request.merged_at) || null,
      labels: (p.labels || []).map((l) => ({ name: l.name })),
    })),
    spread: data.spread,
  };
}

// A failed team call is tried again on its own once GitHub's limit has reset
// (team.retryAt), and the counts are recomputed from the saved PRs. No new searches.
async function retryTeam(key, owner, repo) {
  const { [key]: entry } = await chrome.storage.local.get(key);
  const now = Date.now();
  if (!entry || !entry.pending || entry.partial || now - entry.fetchedAt >= CFG.repoCacheMs || now < (entry.team.retryAt || 0)) return;
  const jobKey = `${key}#team`;
  if (!inFlight.has(jobKey)) {
    const job = (async () => {
      const { found, waiting, fallback } = entry.pending;
      const prs = found.flatMap((w) => (w.data ? w.data.items : []));
      const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
      const team = await getTeam(base, teamKey(owner, repo), prs, now);
      if (team.error) return chrome.storage.local.set({ [key]: { ...entry, team: { error: team.error, status: team.status, retryAt: team.retryAt } } });
      const { pending, ...rest } = entry; // the saved PRs go once the team is known
      return chrome.storage.local.set({ [key]: { ...rest, ...PreflightPrs.summarizeSearches(found, waiting, CFG, entry.fetchedAt, team, fallback || null) } });
    })();
    inFlight.set(jobKey, job.finally(() => inFlight.delete(jobKey)));
  }
  await inFlight.get(jobKey).catch(() => {});
}

async function refreshRepo(owner, repo, needOpenCount) {
  let entry;
  try {
    await checkBudget(1);
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const { data: details } = await ghFetch(base);
    // The repo's own setting, from the API: outsiders can't open PRs at all.
    const prsLocked = details.pull_request_creation_policy === 'collaborators_only' || details.has_pull_requests === false;
    // Archived or locked repos can't take outside PRs, so skip the PR searches.
    const now = Date.now();
    let sample;
    if (details.archived || prsLocked) {
      sample = { summary: PreflightPrs.summarizePrs([], CFG, now), windows: [], waiting: null, team: null };
    } else {
      const full = details.full_name || `${owner}/${repo}`;
      const { found, waiting, run } = await samplePrs(full, now);
      const prs = found.flatMap((w) => (w.data ? w.data.items : []));
      const team = await getTeam(base, teamKey(owner, repo), prs, now);
      // Only the counts the panel prints are kept (cached for a day, so small).
      sample = PreflightPrs.summarizeSearches(found, waiting, CFG, now, team);
      let fallback = null;
      if (needsFallback(found, sample)) {
        const { query, excluded } = PreflightPrs.fallbackQuery(full, prs, team.logins ? new Set(team.logins) : null, CFG);
        fallback = { ...(await run(query, 'desc', CFG.fallbackSampleSize)), excluded };
        sample = PreflightPrs.summarizeSearches(found, waiting, CFG, now, team, fallback);
      }
      // Team unknown: keep a trimmed copy of the PRs, so a later retry of
      // that one call can recompute the counts without searching again.
      if (team.error) {
        sample.pending = {
          found: found.map((w) => (w.data ? { ...w, data: trimReply(w.data) } : w)),
          waiting: waiting.error ? waiting : trimReply(waiting),
          fallback: fallback && fallback.data ? { ...fallback, data: trimReply(fallback.data) } : fallback,
        };
      }
    }
    entry = {
      fetchedAt: now,
      // The current name: search doesn't follow renamed repos (arkor, Dec 2026).
      fullName: details.full_name,
      archived: details.archived,
      prsLocked,
      pushedAt: Date.parse(details.pushed_at) || null,
      ...sample,
      // A search failed: show what the others found, but don't keep it for a day.
      partial: [...sample.windows, sample.waiting, sample.fallback].some((p) => p && (p.error || p.spreadLimitedAt)),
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
// repo v10: the fallback search (small repos) and its young outside PRs.
// repo v12: authors count outside drafts apart; process labels grew (Dec 2026).
// repo v13: prefixed labels (ai/kind:bugfix) and bot: labels no longer count as rejections.
// team: the assignable list (logins, kept 7 days, never shown).
// signs: a small repo's CONTRIBUTING file and good first issue count (24 hours).
// pr: a PR's state, author and (own open PRs) timeline events, 1 hour.
// who: three counts about a PR's author, for the repo's team, 1 hour.
const CACHE_PREFIXES = { repo: 'repo:v13:', issue: 'issue:v3:', team: 'team:v1:', signs: 'signs:v2:', pr: 'pr:v1:', who: 'who:v1:' };

/**
 * Cache first; otherwise one shared fetch. On failure, reply with the error
 * plus the last saved result if there is one (rule 5).
 */
async function cachedLookup(key, maxAgeMs, refresh, toReply) {
  const { [key]: cached } = await chrome.storage.local.get(key);
  const now = Date.now();
  const maxAge = cached && cached.gone ? CFG.goneCacheMs : maxAgeMs;
  // A partial result (one search failed) is never fresh: it's only a fallback.
  if (cached && !cached.partial && now - cached.fetchedAt < maxAge) return toReply(cached, now);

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
// Activity for any repo, only when the panel is opened: whether GitHub
// reports a CONTRIBUTING file, and where (1 hourly call) and how many open good first
// issues there are (1 search). Kept 24 hours; a part that failed is just left
// out, and asked again next time.
async function getSigns(owner, repo, full = `${owner}/${repo}`) {
  const key = `${CACHE_PREFIXES.signs}${owner}/${repo}`.toLowerCase();
  const { [key]: cached } = await chrome.storage.local.get(key);
  if (cached && !cached.partial && Date.now() - cached.fetchedAt < CFG.repoCacheMs) return cached;
  const signs = { fetchedAt: Date.now(), partial: false };
  try {
    await checkBudget(1);
    const { data } = await ghFetch(`/repos/${full.split('/').map(encodeURIComponent).join('/')}/community/profile`);
    const guide = data.files && data.files.contributing;
    signs.contributing = !!guide;
    // Only a github.com address becomes a link in the panel.
    if (guide && typeof guide.html_url === 'string' && guide.html_url.startsWith('https://github.com/')) signs.contributingUrl = guide.html_url;
  } catch {
    signs.partial = true;
  }
  try {
    await checkBudget(1, 'rateSearch');
    // Good first issues nobody has taken (no assignee, no linked PR): the
    // panel links to the same filter on GitHub's own issue list.
    const labels = CFG.goodFirstIssueLabels.map((l) => `"${l}"`).join(',');
    const filter = `is:issue is:open no:assignee -linked:pr label:${labels}`;
    signs.goodFirstIssues = (await ghFetch(`/search/issues?q=${encodeURIComponent(`repo:${full} ${filter}`)}&per_page=1`)).data.total_count;
    signs.startUrl = `https://github.com/${full}/issues?q=${encodeURIComponent(filter)}`;
  } catch {
    signs.partial = true;
  }
  await chrome.storage.local.set({ [key]: signs });
  return signs;
}

// withSigns: the panel was opened on a small repo (see getSigns).
async function getRepoVerdict(owner, repo, pageOpenPrs, withSigns = false) {
  const key = `${CACHE_PREFIXES.repo}${owner}/${repo}`.toLowerCase();
  await retryTeam(key, owner, repo);
  const { [key]: saved } = withSigns ? await chrome.storage.local.get(key) : {};
  const signs = withSigns ? await getSigns(owner, repo, saved && saved.fullName) : undefined;
  return cachedLookup(key, CFG.repoCacheMs, () => refreshRepo(owner, repo, pageOpenPrs === null), (entry, now) =>
    entry.gone
      ? { status: 'gone' }
      : {
          status: 'ok',
          fetchedAt: entry.fetchedAt,
          verdict: PreflightVerdict.computeVerdict(signs ? { ...entry, signs } : entry, CFG, now, pageOpenPrs !== null ? pageOpenPrs : entry.openPrs),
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
    work = getRepoVerdict(page.owner, page.repo, openPrs, msg.signs === true);
  } else if (msg.type === 'issueStatus') {
    const page = PreflightUrl.parseGitHubUrl(`https://github.com/${msg.owner}/${msg.repo}/issues/${msg.number}`);
    if (!page || page.type !== 'issue') return false;
    // The signed-in username read from the page, only to say "Your PR". It
    // stays in this browser: it's never cached or sent to GitHub.
    const viewer = typeof msg.viewer === 'string' && /^[a-z0-9-]{1,39}$/i.test(msg.viewer) ? msg.viewer : null;
    work = getIssueStatus(page.owner, page.repo, page.number, viewer);
  } else if (msg.type === 'prStatus') {
    const page = PreflightUrl.parseGitHubUrl(`https://github.com/${msg.owner}/${msg.repo}/pull/${msg.number}`);
    const viewer = typeof msg.viewer === 'string' && /^[a-z0-9-]{1,39}$/i.test(msg.viewer) ? msg.viewer : null;
    if (!page || page.type !== 'pull' || !viewer) return false;
    work = getPrStatus(page.owner, page.repo, page.number, viewer, msg.checksFailing === true, msg.otherAuthor === true);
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

if (typeof importScripts === 'function') {
  importScripts('issue.js', 'pr.js');
}
