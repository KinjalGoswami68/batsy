// Runs the real background.js in a sandbox with fake chrome.* and fetch,
// so we can count API calls without touching the network or the rate limit.
// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const flaskRepo = require('./fixtures/flask-repo.json'); // collaborators_only
const atomRepo = require('./fixtures/atom-repo.json');
const pandasRepo = require('./fixtures/pandas-repo.json');
const pandasSearch = require('./fixtures/pandas-search-30d.json');

function reply(body, status = 200, remaining = '50') {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'x-ratelimit-remaining': remaining, 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) },
  });
}

// routes: { '/repos/o/r': () => Response, ... }; unknown paths are a test failure.
function startWorker(routes, store = {}) {
  const calls = [];
  let onMessage;
  const chrome = {
    storage: {
      local: {
        async get(key) {
          if (key === null) return structuredClone(store);
          return key in store ? { [key]: structuredClone(store[key]) } : {};
        },
        async set(obj) { Object.assign(store, structuredClone(obj)); },
        async remove(keys) { keys.forEach((k) => delete store[k]); },
      },
    },
    runtime: {
      id: 'self',
      getURL: (p) => `ext://${p}`,
      onMessage: { addListener: (fn) => { onMessage = fn; } },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
    },
  };
  async function fakeFetch(url) {
    const p = url.replace('https://api.github.com', '');
    calls.push(p);
    if (!routes[p]) throw new Error(`unexpected fetch ${p}`);
    return routes[p]();
  }
  const ctx = vm.createContext({ chrome, fetch: fakeFetch, AbortController, setTimeout, clearTimeout, btoa, URL, console });
  ctx.importScripts = (...files) => files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f }));
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });

  const send = (msg) =>
    new Promise((resolve) => {
      const keepOpen = onMessage(msg, { id: 'self' }, resolve);
      if (keepOpen !== true) resolve('ignored');
    });
  return { send, calls, store };
}

// ---- Repo page ----
const DAY = 24 * 60 * 60 * 1000;
// The worker's search for PRs opened before the age cutoff (same date maths).
const searchPath = (full) => {
  const cutoff = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
  return `/search/issues?q=${encodeURIComponent(`repo:${full} is:pr created:<${cutoff}`)}&sort=created&order=desc&per_page=100`;
};
const searchOk = (body) => () => new Response(JSON.stringify(body), {
  headers: { 'x-ratelimit-remaining': '9', 'x-ratelimit-reset': '9999999999', 'x-ratelimit-resource': 'search' },
});
const PANDAS = '/repos/pandas-dev/pandas';
const PANDAS_SEARCH = searchPath('pandas-dev/pandas');
const PANDAS_OPEN = `${PANDAS}/pulls?state=open&per_page=1`;
const pandasRoutes = () => ({ [PANDAS]: () => reply(pandasRepo), [PANDAS_SEARCH]: searchOk(pandasSearch) });
// openPrs: the count the content script read from the page.
const ask = { type: 'repoVerdict', owner: 'pandas-dev', repo: 'pandas', openPrs: 349 };
const KEY = 'repo:v5:pandas-dev/pandas';

test('first visit: 1 hourly call + 1 search; repeat visit: 0', async () => {
  const w = startWorker(pandasRoutes());
  const first = await w.send(ask);
  assert.equal(first.status, 'ok');
  assert.deepEqual([...first.verdict.stats], ['15 of 45 merged', '17 still waiting']); // copy: sandbox arrays differ
  assert.ok(first.verdict.reasons.includes('The repo has 349 open PRs in total.'));
  assert.deepEqual(w.calls, [PANDAS, PANDAS_SEARCH]);
  // "About this repo" comes from the same repo call: no extra request.
  assert.equal(first.verdict.project.facts.split(' · ').slice(0, 3).join(' · '), 'Python · 50,815 stars · BSD-3-Clause');
  const again = await w.send(ask);
  assert.equal(again.status, 'ok');
  assert.equal(w.calls.length, 2);
  assert.equal(w.store.rate.remaining, 50); // hourly budget read from headers
  assert.equal(w.store.rateSearch.remaining, 9); // search budget tracked separately
});

test('open PR count: from the page when given, else one tiny call', async () => {
  const counted = () => new Response('[{}]', {
    headers: { 'x-ratelimit-remaining': '48', 'x-ratelimit-reset': '9999999999',
      link: '<https://api.github.com/repositories/1/pulls?state=open&per_page=1&page=2>; rel="next", <https://api.github.com/repositories/1/pulls?state=open&per_page=1&page=349>; rel="last"' },
  });
  const w = startWorker({ ...pandasRoutes(), [PANDAS_OPEN]: counted });
  const r = await w.send({ ...ask, openPrs: undefined });
  assert.deepEqual(w.calls, [PANDAS, PANDAS_SEARCH, PANDAS_OPEN]);
  assert.ok(r.verdict.reasons.includes('The repo has 349 open PRs in total.'));
  // A bad value from the page is ignored, not trusted.
  const w2 = startWorker({ ...pandasRoutes(), [PANDAS_OPEN]: counted });
  await w2.send({ ...ask, openPrs: -5 });
  assert.ok(w2.calls.includes(PANDAS_OPEN));
});

// A failed search used to fall back to the newest-100 pulls list. On busy
// repos those are all too young to judge, so every failure showed up as
// "Not enough outside PRs to judge · 0 of 0 merged" and was cached for a day.
const searchFail = (status, headers, body = { message: 'x' }) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 40), 'x-ratelimit-resource': 'search', ...headers } });
const SEARCH_FAILURES = {
  'limit used up (403, 0 left)': [searchFail(403, { 'x-ratelimit-remaining': '0' }), 'searchLimited'],
  'secondary limit (403, some left)': [searchFail(403, { 'x-ratelimit-remaining': '7', 'retry-after': '60' }), 'searchLimited'],
  'too many requests (429)': [searchFail(429, { 'x-ratelimit-remaining': '5', 'retry-after': '30' }), 'searchLimited'],
  'query rejected (422)': [searchFail(422, { 'x-ratelimit-remaining': '8' }), 'http'],
  'timed out': [() => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }, 'timeout'],
  'stopped early with no items': [searchOk({ total_count: 0, incomplete_results: true, items: [] }), 'searchIncomplete'],
};
for (const [name, [route, kind]] of Object.entries(SEARCH_FAILURES)) {
  test(`search failure is an error, never "0 of 0", and isn't cached: ${name}`, async () => {
    const w = startWorker({ [PANDAS]: () => reply(pandasRepo), [PANDAS_SEARCH]: route });
    const r = await w.send(ask);
    assert.equal(r.status, 'error');
    assert.equal(r.kind, kind);
    if (kind === 'searchLimited') assert.ok(r.resetAt > Date.now());
    assert.deepEqual(w.calls, [PANDAS, PANDAS_SEARCH]); // no fallback call
    assert.equal(w.store[KEY], undefined);
  });
}

test('search limit already known to be spent: no search call, a searchLimited error', async () => {
  const resetAt = Date.now() + 30000;
  const w = startWorker(pandasRoutes(), { rateSearch: { remaining: 1, resetAt } });
  const r = await w.send(ask);
  assert.equal(r.kind, 'searchLimited');
  assert.equal(r.resetAt, resetAt);
  assert.deepEqual(w.calls, [PANDAS]);
  assert.equal(w.store[KEY], undefined);
});

test('search limit with a saved result: the error comes with the saved verdict', async () => {
  const fresh = startWorker(pandasRoutes());
  await fresh.send(ask);
  const w = startWorker(pandasRoutes(), { rateSearch: { remaining: 0, resetAt: Date.now() + 30000 } });
  w.store[KEY] = { ...fresh.store[KEY], fetchedAt: Date.now() - 2 * DAY };
  const r = await w.send(ask);
  assert.equal(r.kind, 'searchLimited');
  assert.equal(r.cached.verdict.stats[0], '15 of 45 merged');
});

test('a search that really finds nothing: "not enough", in words, with no "0 of 0"', async () => {
  const w = startWorker({ [PANDAS]: () => reply(pandasRepo), [PANDAS_SEARCH]: searchOk({ total_count: 0, incomplete_results: false, items: [] }) });
  const r = await w.send(ask);
  assert.equal(r.status, 'ok');
  assert.equal(r.verdict.state, 'notEnough');
  assert.deepEqual([...r.verdict.stats], []);
  assert.ok(!JSON.stringify(r.verdict).includes('0 of 0'));
  assert.equal(r.verdict.reasons[0], 'This repo has no pull requests opened more than 30 days ago.');
  assert.ok(w.store[KEY]); // a real answer is cached
});

test('collaborators-only repo: closed to outside PRs, no PR sample fetched', async () => {
  const w = startWorker({ '/repos/pallets/flask': () => reply(flaskRepo) });
  const r = await w.send({ type: 'repoVerdict', owner: 'pallets', repo: 'flask', openPrs: 3 });
  assert.equal(r.verdict.state, 'locked');
  assert.equal(r.verdict.headline, 'Closed to outside PRs. Only collaborators can open them.');
  assert.deepEqual(w.calls, ['/repos/pallets/flask']);
});

test('the cache holds a small summary, not the 2 MB response', async () => {
  const w = startWorker(pandasRoutes());
  await w.send(ask);
  // About 650 bytes: the PR summary plus "About this repo" (description capped at 140 characters).
  assert.ok(JSON.stringify(w.store[KEY]).length < 1000);
});

test('two tabs asking at once share one fetch', async () => {
  const w = startWorker(pandasRoutes());
  const [a, b] = await Promise.all([w.send(ask), w.send(ask)]);
  assert.equal(a.status, 'ok');
  assert.equal(b.status, 'ok');
  assert.equal(w.calls.length, 2);
});

test('archived repo skips the PR sample', async () => {
  const w = startWorker({ '/repos/atom/atom': () => reply(atomRepo) });
  const r = await w.send({ type: 'repoVerdict', owner: 'atom', repo: 'atom', openPrs: 0 });
  assert.equal(r.verdict.state, 'archived');
  assert.deepEqual(w.calls, ['/repos/atom/atom']);
});

test('404 (missing or private) replies "gone" and is cached', async () => {
  const w = startWorker({ '/repos/me/secret': () => reply({ message: 'Not Found' }, 404) });
  const ask404 = { type: 'repoVerdict', owner: 'me', repo: 'secret' };
  assert.equal((await w.send(ask404)).status, 'gone');
  assert.equal((await w.send(ask404)).status, 'gone');
  assert.equal(w.calls.length, 1);
});

test('stops before the budget hits zero, and falls back to an old result', async () => {
  const resetAt = Date.now() + 30 * 60 * 1000;
  const w = startWorker(pandasRoutes(), { rate: { remaining: 2, resetAt } });
  const r = await w.send(ask);
  assert.equal(w.calls.length, 0);
  assert.equal(r.status, 'error');
  assert.equal(r.kind, 'rateLimited');
  assert.equal(r.resetAt, resetAt);
  assert.equal(r.cached, null);

  // An expired (2-day-old) entry is still shown while rate-limited.
  const w2 = startWorker(pandasRoutes(), { rate: { remaining: 0, resetAt } });
  const fresh = startWorker(pandasRoutes());
  await fresh.send(ask);
  w2.store[KEY] = { ...fresh.store[KEY], fetchedAt: Date.now() - 2 * DAY };
  const r2 = await w2.send(ask);
  assert.equal(r2.kind, 'rateLimited');
  assert.equal(r2.cached.verdict.stats[0], '15 of 45 merged');
});

test('GitHub answering 403 with 0 remaining is reported as rate limited', async () => {
  const w = startWorker({ [PANDAS]: () => reply({ message: 'API rate limit exceeded' }, 403, '0') });
  const r = await w.send(ask);
  assert.equal(r.kind, 'rateLimited');
  assert.ok(r.resetAt > Date.now());
});

test('server errors and network failures give a specific kind', async () => {
  const w = startWorker({ [PANDAS]: () => reply({}, 502) });
  const r = await w.send(ask);
  assert.equal(r.kind, 'http');
  assert.equal(r.httpStatus, 502);
  const w2 = startWorker({ [PANDAS]: () => { throw new TypeError('Failed to fetch'); } });
  assert.equal((await w2.send(ask)).kind, 'network');
});

test('an aborted (too slow) request is reported as a timeout, and nothing is cached', async () => {
  const abort = () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); };
  const w = startWorker({ [PANDAS]: abort });
  assert.equal((await w.send(ask)).kind, 'timeout');
  assert.equal(w.store[KEY], undefined);
});

test('the fetch timeout is long enough for a slow 2 MB response', () => {
  const CFG = require('../config.js');
  assert.ok(CFG.fetchTimeoutMs > CFG.uiWaitMs);
  assert.ok(CFG.fetchTimeoutMs < 30000); // Chrome kills a worker waiting >30 s
});

test('rejects requests that are not a real repo', async () => {
  const w = startWorker({});
  assert.equal(await w.send({ type: 'repoVerdict', owner: 'settings', repo: 'profile' }), 'ignored');
  assert.equal(await w.send({ type: 'somethingElse' }), 'ignored');
  assert.equal(w.calls.length, 0);
});

test('no size logging is left in the worker', () => {
  const src = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
  assert.ok(!/console\.log/.test(src));
  assert.ok(!('logNetwork' in require('../config.js')));
});

test('cache entries from an older format are ignored and refetched', async () => {
  // v4 entries may hold a "0 of 0" that was really a failed search.
  const w = startWorker(pandasRoutes(), { 'repo:v4:pandas-dev/pandas': { fetchedAt: Date.now(), archived: false, summary: { judgedOutside: 0, mergedOutside: 0 } } });
  const r = await w.send(ask);
  assert.equal(r.status, 'ok');
  assert.equal(w.calls.length, 2);
});

// ---- Issue page (M2) ----
const flaskIssue = require('./fixtures/flask-issue-6146.json');
const flaskTimeline = require('./fixtures/flask-issue-6146-timeline.json');
const ISSUE = '/repos/pallets/flask/issues/6146';
const TIMELINE = `${ISSUE}/timeline?per_page=100`;
const askIssue = { type: 'issueStatus', owner: 'pallets', repo: 'flask', number: 6146 };
const SEARCH = '/search/issues?q=repo%3Apallets%2Fflask%20is%3Apr%206146&per_page=100';
const flaskSearch = require('./fixtures/flask-search-6146.json');
const searchReply = () => new Response(JSON.stringify(flaskSearch), {
  headers: { 'x-ratelimit-remaining': '9', 'x-ratelimit-reset': '9999999999', 'x-ratelimit-resource': 'search' },
});

test('open unassigned issue: 2 hourly calls + 1 search, then cached (0 calls)', async () => {
  const w = startWorker({ [ISSUE]: () => reply(flaskIssue), [TIMELINE]: () => reply(flaskTimeline), [SEARCH]: searchReply });
  const r = await w.send(askIssue);
  assert.equal(r.status, 'ok');
  assert.equal(r.issue.level, 6); // flask #6146: 7 PRs closed without merging
  assert.match(r.issue.parts[0], /^7 PRs for this/);
  assert.deepEqual(w.calls, [ISSUE, TIMELINE, SEARCH]);
  // Search's own limit is tracked separately and doesn't overwrite the hourly one.
  assert.equal(w.store.rateSearch.remaining, 9);
  assert.equal(w.store.rate.remaining, 50);
  await w.send(askIssue);
  assert.equal(w.calls.length, 3);
  assert.ok(w.store['issue:v3:pallets/flask#6146']);
});

test('closed or assigned issue: 1 call, timeline skipped', async () => {
  for (const issue of [{ ...flaskIssue, state: 'closed' }, { ...flaskIssue, assignees: [{ login: 'someone' }] }]) {
    const w = startWorker({ [ISSUE]: () => reply(issue) });
    const r = await w.send(askIssue);
    assert.ok([1, 2].includes(r.issue.level));
    assert.deepEqual(w.calls, [ISSUE]);
  }
});

test('an "issue" that is really a PR replies gone', async () => {
  const w = startWorker({ [ISSUE]: () => reply({ ...flaskIssue, pull_request: { url: 'x' } }) });
  assert.equal((await w.send(askIssue)).status, 'gone');
  assert.equal(w.calls.length, 1);
});

test('search failing falls back to the timeline count ("At least")', async () => {
  const w = startWorker({ [ISSUE]: () => reply(flaskIssue), [TIMELINE]: () => reply(flaskTimeline), [SEARCH]: () => reply({}, 503) });
  const r = await w.send(askIssue);
  assert.equal(r.status, 'ok');
  assert.match(r.issue.parts[0], /^At least 1 PR for this/);
});

test('search is skipped when its own limit is used up', async () => {
  const w = startWorker({ [ISSUE]: () => reply(flaskIssue), [TIMELINE]: () => reply(flaskTimeline) },
    { rateSearch: { remaining: 0, resetAt: Date.now() + 30000 } });
  const r = await w.send(askIssue);
  assert.deepEqual(w.calls, [ISSUE, TIMELINE]);
  assert.match(r.issue.parts[0], /^At least 1/);
});

const pagedTimeline = (last, remaining = '40') => () => new Response(JSON.stringify(flaskTimeline), {
  headers: { 'x-ratelimit-remaining': remaining, 'x-ratelimit-reset': '9999999999',
    link: '<https://api.github.com/repositories/1/issues/6146/timeline?per_page=100&page=2>; rel="next", ' +
      '<https://api.github.com/repositories/1/issues/6146/timeline?per_page=100&page=' + last + '>; rel="last"' },
});
const LAST5 = '/repositories/1/issues/6146/timeline?per_page=100&page=5';

test('long issue: also reads the newest (last) timeline page, 3 hourly calls', async () => {
  const w = startWorker({ [ISSUE]: () => reply(flaskIssue), [TIMELINE]: pagedTimeline(5), [LAST5]: () => reply([]), [SEARCH]: searchReply });
  const r = await w.send(askIssue);
  assert.deepEqual(w.calls, [ISSUE, TIMELINE, LAST5, SEARCH]);
  assert.match(r.issue.notes.join(''), /oldest 100 and the newest/);
});

test('long issue with exactly two pages: nothing skipped, no note', async () => {
  const LAST2 = '/repositories/1/issues/6146/timeline?per_page=100&page=2';
  const w = startWorker({ [ISSUE]: () => reply(flaskIssue), [TIMELINE]: pagedTimeline(2), [LAST2]: () => reply([]), [SEARCH]: searchReply });
  const r = await w.send(askIssue);
  assert.equal(r.issue.notes.length, 0);
});

test('long issue without budget for the last page: oldest 100 only, and says so', async () => {
  const w = startWorker({ [ISSUE]: () => reply(flaskIssue), [TIMELINE]: pagedTimeline(5, '2'), [SEARCH]: searchReply });
  const r = await w.send(askIssue);
  assert.ok(!w.calls.includes(LAST5));
  assert.match(r.issue.notes.join(''), /Only the first 100 timeline events/);
});

test('the viewer name only shapes the reply and is never stored', async () => {
  const w = startWorker({ [ISSUE]: () => reply(flaskIssue), [TIMELINE]: () => reply(flaskTimeline), [SEARCH]: searchReply });
  await w.send({ ...askIssue, viewer: 'KinjalGoswami68' });
  assert.ok(!JSON.stringify(w.store).includes('KinjalGoswami68'));
  const bad = await w.send({ ...askIssue, viewer: '<script>' }); // invalid name is ignored, not an error
  assert.equal(bad.status, 'ok');
});

test('issue requests with a bad number are refused', async () => {
  const w = startWorker({});
  assert.equal(await w.send({ ...askIssue, number: 'abc' }), 'ignored');
  assert.equal(w.calls.length, 0);
});
