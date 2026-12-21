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
const pandasW1 = require('./fixtures/pandas-search-w1.json');
const pandasW2 = require('./fixtures/pandas-search-w2.json');
const pandasWaiting = require('./fixtures/pandas-search-waiting.json');
const pandasTeam = require('./fixtures/pandas-assignees.json');

function reply(body, status = 200, remaining = '50') {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'x-ratelimit-remaining': remaining, 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) },
  });
}

// routes: { '/repos/o/r': () => Response, ... }; unknown paths are a test failure.
// cfg: config values to change for one test (the real config.js is frozen).
function startWorker(routes, store = {}, cfg = null) {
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
  ctx.importScripts = (...files) => files.forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
    if (f === 'config.js' && cfg) ctx.PREFLIGHT_CONFIG = Object.freeze({ ...ctx.PREFLIGHT_CONFIG, ...cfg });
  });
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
// The worker's three searches (same date maths): two windows of PRs opened
// 30-75 and 75-120 days ago, then outside PRs still open after 30 days.
const cut = (days) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
const searchUrl = (q, order) => `/search/issues?q=${encodeURIComponent(q)}&sort=created&order=${order}&per_page=100`;
const searchPaths = (full) => [
  searchUrl(`repo:${full} is:pr created:${cut(75)}..${cut(31)}`, 'desc'),
  searchUrl(`repo:${full} is:pr created:${cut(120)}..${cut(76)}`, 'desc'),
  searchUrl(`repo:${full} is:pr is:open draft:false created:<${cut(30)}`, 'asc'),
];
const searchOk = (body) => () => new Response(JSON.stringify(body), {
  headers: { 'x-ratelimit-remaining': '9', 'x-ratelimit-reset': '9999999999', 'x-ratelimit-resource': 'search' },
});
const empty = { total_count: 0, incomplete_results: false, items: [] };
const PANDAS = '/repos/pandas-dev/pandas';
const [W1, W2, WAITING] = searchPaths('pandas-dev/pandas');
// Both pandas windows are capped: with spreadSample on, each is also read oldest first.
const [W1_OLD, W2_OLD] = [W1, W2].map((u) => searchUrl(decodeURIComponent(new URL(u, 'https://x').searchParams.get('q')), 'asc'));
const SEARCHES = [W1, W2, WAITING];
const PANDAS_OPEN = `${PANDAS}/pulls?state=open&per_page=1`;
// The assignable list (the team), asked for after the searches.
const TEAM = `${PANDAS}/assignees?per_page=100`;
const pandasRoutes = () => ({
  [PANDAS]: () => reply(pandasRepo),
  [W1]: searchOk(pandasW1),
  [W2]: searchOk(pandasW2),
  // The oldest end returns the same PRs here, so the counts stay those of the
  // newest 100; the spread test gives it different PRs.
  [W1_OLD]: searchOk(pandasW1),
  [W2_OLD]: searchOk(pandasW2),
  [WAITING]: searchOk(pandasWaiting),
  [TEAM]: () => reply(pandasTeam.people),
});
// openPrs: the count the content script read from the page.
const ask = { type: 'repoVerdict', owner: 'pandas-dev', repo: 'pandas', openPrs: 349 };
const KEY = 'repo:v13:pandas-dev/pandas';
const TEAM_KEY = 'team:v1:pandas-dev/pandas';

test('first visit: 2 hourly calls + 3 searches; repeat visit: 0', async () => {
  const w = startWorker(pandasRoutes());
  const first = await w.send(ask);
  assert.equal(first.status, 'ok');
  // Every count on the line is from the two windows: 8 of 33 plus 10 of 15,
  // with 12 + 2 still waiting. pandas' long waits aren't flagged: its waiting
  // search hit GitHub's cap, so there's no typical wait to judge.
  assert.deepEqual([...first.verdict.stats], ['18 of 48 merged', '14 still waiting']); // copy: sandbox arrays differ
  assert.deepEqual(w.calls, [PANDAS, ...SEARCHES, TEAM]);
  assert.ok(first.verdict.reasons.some((r) => r.endsWith('The repo has 349 open PRs in total.')));
  // No footnote and no "About this repo"; the description isn't even stored.
  assert.equal(first.verdict.footnote, undefined);
  assert.equal(first.verdict.project, undefined);
  assert.ok(!JSON.stringify(w.store[KEY]).includes('Flexible and powerful'));
  // The first line sums it up from the same numbers.
  assert.equal(first.verdict.answers[1].text, 'Out of 10 outside PRs, about 4 got merged, 3 are still waiting after a month, 3 were closed.');
  const again = await w.send(ask);
  assert.equal(again.status, 'ok');
  assert.equal(w.calls.length, 5);
  assert.equal(w.store.rate.remaining, 50); // hourly budget read from headers
  assert.equal(w.store.rateSearch.remaining, 9); // search budget tracked separately
});

test('the three searches run one after another, never at the same time', async () => {
  let running = 0;
  let most = 0;
  const slow = (body) => async () => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((ok) => setTimeout(ok, 5));
    running -= 1;
    return searchOk(body)();
  };
  const w = startWorker({ ...pandasRoutes(), [W1]: slow(pandasW1), [W2]: slow(pandasW2), [WAITING]: slow(pandasWaiting) });
  await w.send(ask);
  assert.equal(most, 1);
});

test('open PR count: from the page when given, else one tiny call', async () => {
  const counted = () => new Response('[{}]', {
    headers: { 'x-ratelimit-remaining': '48', 'x-ratelimit-reset': '9999999999',
      link: '<https://api.github.com/repositories/1/pulls?state=open&per_page=1&page=2>; rel="next", <https://api.github.com/repositories/1/pulls?state=open&per_page=1&page=349>; rel="last"' },
  });
  const w = startWorker({ ...pandasRoutes(), [PANDAS_OPEN]: counted });
  const r = await w.send({ ...ask, openPrs: undefined });
  assert.deepEqual(w.calls, [PANDAS, ...SEARCHES, TEAM, PANDAS_OPEN]);
  assert.ok(r.verdict.reasons.some((x) => x.endsWith('The repo has 349 open PRs in total.')));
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
  test(`both windows failing is an error, never "0 of 0", and isn't cached: ${name}`, async () => {
    const w = startWorker({ [PANDAS]: () => reply(pandasRepo), [W1]: route, [W2]: route, [WAITING]: searchOk(pandasWaiting) });
    const r = await w.send(ask);
    assert.equal(r.status, 'error');
    assert.equal(r.kind, kind);
    if (kind === 'searchLimited') assert.ok(r.resetAt > Date.now());
    assert.equal(w.calls[0], PANDAS);
    assert.equal(w.calls[1], W1);
    assert.ok(!w.calls.includes(WAITING)); // no point spending the third search
    assert.equal(w.store[KEY], undefined);
  });

  test(`one window failing still shows the rest and names the gap: ${name}`, async () => {
    const w = startWorker({ ...pandasRoutes(), [W2]: route });
    const r = await w.send(ask);
    assert.equal(r.status, 'ok');
    // Only the first window counts now: 8 of 33. When GitHub said 0 searches
    // are left, the still-waiting search is skipped too, and named as missing.
    const noneLeft = name === 'limit used up (403, 0 left)';
    // 24%: within the band around 20%, so the line says it's close.
    assert.deepEqual([...r.verdict.stats], ['8 of 33 merged', 'close to the line', '12 still waiting', 'some data missing']);
    assert.match(r.verdict.reasons[0], /^Missing: PRs opened \d+ [A-Z][a-z]{2}–\d+ [A-Z][a-z]{2}\. /);
    if (noneLeft) assert.match(r.verdict.reasons[1], /^Missing: how long open PRs have waited\. /);
    // The end date moves with today's date, so it's matched loosely.
    assert.ok(r.verdict.reasons.some((x) => /^Opened 9( Nov)?–\d+ [A-Z][a-z]{2} \(newest 100 of 944 PRs, 33 from outside\): 8 of 33 merged, 12 waiting\.$/.test(x)));
    if (kind === 'searchLimited') {
      assert.match(r.verdict.reasons[0], /batsy will try again on its own/);
      assert.ok(r.verdict.retryAt > Date.now()); // the content script asks again then
    } else {
      assert.match(r.verdict.reasons[0], /Reload the page to try again\.$/);
      assert.equal(r.verdict.retryAt, null);
    }
    // Kept only as a fallback: the next visit asks GitHub again.
    assert.equal(w.store[KEY].partial, true);
    await w.send(ask);
    assert.equal(w.calls.filter((c) => c === PANDAS).length, 2);
  });
}

test('the still-waiting search failing: windows shown, the waiting line names the gap', async () => {
  const w = startWorker({ ...pandasRoutes(), [WAITING]: SEARCH_FAILURES['limit used up (403, 0 left)'][0] });
  const r = await w.send(ask);
  assert.equal(r.status, 'ok');
  assert.deepEqual([...r.verdict.stats], ['18 of 48 merged', '14 still waiting', 'some data missing']);
  assert.match(r.verdict.reasons[0], /^Missing: how long open PRs have waited\. GitHub's free search limit was used up\. batsy will try again on its own in about \d+ seconds\.$/);
  assert.ok(r.verdict.retryAt > Date.now());
});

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
  assert.equal(r.cached.verdict.stats[0], '18 of 48 merged');
});

// The fallback search: newest 100 PRs of any age, only when the windows are small.
const FALLBACK = searchUrl('repo:pandas-dev/pandas is:pr', 'desc');
// With windows that hold bots or the team, the fallback leaves them out (same code as the worker).
const { fallbackQuery } = require('../lib/prs.js');
const CFG = require('../config.js');
const PANDAS_TEAM = new Set(pandasTeam.people.map((p) => p.login.toLowerCase()));
const fallbackUrl = (w1, w2, team = PANDAS_TEAM) => searchUrl(fallbackQuery('pandas-dev/pandas', [...w1.items, ...w2.items], team, CFG).query, 'desc');

test('searches that really find nothing: the fallback runs once, then "none yet", never "0 of 0"', async () => {
  const w = startWorker({ ...pandasRoutes(), [W1]: searchOk(empty), [W2]: searchOk(empty), [WAITING]: searchOk(empty), [FALLBACK]: searchOk(empty) });
  const r = await w.send(ask);
  assert.equal(r.status, 'ok');
  assert.equal(r.verdict.state, 'noneYet');
  assert.deepEqual([...r.verdict.stats], []);
  assert.ok(!JSON.stringify(r.verdict).includes('0 of 0'));
  assert.equal(r.verdict.answers[0].text, "No outside PR has been opened here yet.");
  assert.match(r.verdict.reasons[0], /^Opened \d+ [A-Z][a-z]{2}–\d+ [A-Z][a-z]{2}: no pull requests\.$/);
  assert.equal(r.verdict.reasons[2], 'Also checked: this repo has never had a pull request.');
  // 2 hourly (repo, team) + 4 searches: the fallback is the only extra call.
  assert.deepEqual([...w.calls], [PANDAS, W1, W2, WAITING, TEAM, FALLBACK]);
  assert.ok(w.store[KEY]); // a real answer is cached
  assert.equal(w.store[KEY].partial, false);
});

test('fallback: not run with 10+ outside PRs; run even when a window hit the cap, leaving out bots and the team', async () => {
  const big = startWorker(pandasRoutes()); // pandas: both windows capped, 48 outside PRs
  await big.send(ask);
  assert.ok(!big.calls.some((c) => c.includes(encodeURIComponent('is:pr -author:')) || c === FALLBACK));
  // arkor, Dec 2026: window 1 capped by 98 bot PRs, 5 outside PRs in all. The
  // fallback now runs, without the authors that filled the windows.
  const teamOnly = { ...pandasW1, items: pandasW1.items.map((p) => ({ ...p, author_association: 'MEMBER' })) };
  const url = fallbackUrl(teamOnly, teamOnly);
  assert.match(decodeURIComponent(url), /repo:pandas-dev\/pandas is:pr( -author:\S+){1,10}&/);
  assert.ok(decodeURIComponent(url).split('&')[0].length <= CFG.maxSearchQueryLength + 10);
  const capped = startWorker({ ...pandasRoutes(), [W1]: searchOk(teamOnly), [W2]: searchOk(teamOnly), [W1_OLD]: searchOk(teamOnly), [W2_OLD]: searchOk(teamOnly), [url]: searchOk(empty) });
  const r = await capped.send(ask);
  assert.ok(capped.calls.includes(url));
  assert.equal(r.verdict.state, 'noneYet');
  assert.ok(r.verdict.reasons.includes('Also checked: no PRs ever opened here came from anyone but bots and the team.'));
});

test('fallback query: bots as app/name, maintainers and the team list, most PRs first; never regulars', () => {
  const pr = (login, assoc = 'NONE', type = 'User') => ({ user: { login, type }, author_association: assoc });
  const items = [
    ...Array(5).fill(pr('dependabot[bot]', 'CONTRIBUTOR', 'Bot')),
    ...Array(3).fill(pr('lead', 'MEMBER')),
    ...Array(2).fill(pr('Helper')), // on the team list, label CONTRIBUTOR
    ...Array(4).fill(pr('regular1')), // an outside regular: never left out
  ];
  const { query, excluded } = fallbackQuery('o/r', items, new Set(['helper']), CFG);
  assert.equal(query, 'repo:o/r is:pr -author:app/dependabot -author:lead -author:Helper');
  assert.equal(excluded, 3);
  // Team pending: only what GitHub labels says for sure.
  assert.equal(fallbackQuery('o/r', items, null, CFG).query, 'repo:o/r is:pr -author:app/dependabot -author:lead');
  // At most maxExcludedAuthors terms.
  const many = Array.from({ length: 15 }, (_, i) => pr(`m${i}`, 'OWNER'));
  assert.equal(fallbackQuery('o/r', many, null, CFG).excluded, CFG.maxExcludedAuthors);
});

test('fallback hitting the search limit: shown as missing, not cached for a day, retried after the reset', async () => {
  const limited = () => new Response('{"message":"API rate limit exceeded"}', {
    status: 403,
    headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 40), 'x-ratelimit-resource': 'search' },
  });
  const w = startWorker({ ...pandasRoutes(), [W1]: searchOk(empty), [W2]: searchOk(empty), [WAITING]: searchOk(empty), [FALLBACK]: limited });
  const r = await w.send(ask);
  assert.equal(r.verdict.state, 'partial');
  assert.ok(r.verdict.retryAt > Date.now());
  assert.equal(w.store[KEY].partial, true);
  assert.ok(!JSON.stringify(r.verdict).includes('first'));
});

test('team call failed on a small repo: the fallback PRs are kept too, so the retry recounts without searching', async () => {
  const fx = require('./fixtures/small-5.json');
  const down = () => reply({ message: 'API rate limit exceeded' }, 403, '0');
  const routes = { ...pandasRoutes(), [W1]: searchOk(fx.w1), [W2]: searchOk(fx.w2), [WAITING]: searchOk(fx.waiting), [fallbackUrl(fx.w1, fx.w2, null)]: searchOk(fx.fallback), [TEAM]: down };
  const w = startWorker(routes);
  await w.send(ask);
  const pending = w.store[KEY].pending;
  assert.equal(pending.fallback.data.items.length, fx.fallback.items.length);
  assert.ok(pending.fallback.data.items.every((p) => Number.isInteger(p.number))); // numbers kept, so PRs aren't counted twice
});

test('renamed repo: searches use the name from the details call (search does not follow renames)', async () => {
  const OLD = '/repos/arkorlab/arkor';
  const [RW1, RW2, RWAIT] = searchPaths('arkorlab/fine-tuning');
  const w = startWorker({
    [OLD]: () => reply({ ...pandasRepo, full_name: 'arkorlab/fine-tuning' }),
    [RW1]: searchOk(pandasW1), [RW2]: searchOk(pandasW2), [RWAIT]: searchOk(pandasWaiting),
    [`${OLD}/assignees?per_page=100`]: () => reply(pandasTeam.people),
  });
  const r = await w.send({ type: 'repoVerdict', owner: 'arkorlab', repo: 'arkor', openPrs: 3 });
  assert.equal(r.status, 'ok');
  assert.ok(w.calls.includes(RW1) && !w.calls.some((c) => c.includes('arkorlab%2Farkor')));
  // Panel opened: the activity calls use the current name too, and so does the link.
  const PROFILE = '/repos/arkorlab/fine-tuning/community/profile';
  const GFI = `/search/issues?q=${encodeURIComponent('repo:arkorlab/fine-tuning is:issue is:open no:assignee -linked:pr label:"good first issue","good-first-issue"')}&per_page=1`;
  const w2 = startWorker({ [PROFILE]: () => reply({ files: {} }), [GFI]: searchOk({ total_count: 2, incomplete_results: false, items: [] }) }, structuredClone(w.store));
  const opened = await w2.send({ type: 'repoVerdict', owner: 'arkorlab', repo: 'arkor', openPrs: 3, signs: true });
  assert.deepEqual([...w2.calls], [PROFILE, GFI]);
  assert.match(opened.verdict.answers.find((a) => a.label === 'Where to start').parts[0].href, /^https:\/\/github\.com\/arkorlab\/fine-tuning\/issues\?q=/);
});

test('collaborators-only repo: closed to outside PRs, no PR sample fetched', async () => {
  const w = startWorker({ '/repos/pallets/flask': () => reply(flaskRepo) });
  const r = await w.send({ type: 'repoVerdict', owner: 'pallets', repo: 'flask', openPrs: 3 });
  assert.equal(r.verdict.state, 'locked');
  assert.equal(r.verdict.headline, 'Closed to outside PRs. Only collaborators can open them.');
  assert.deepEqual(w.calls, ['/repos/pallets/flask']);
});

test('the cache holds a small summary, not the 2 MB responses', async () => {
  const w = startWorker(pandasRoutes());
  await w.send(ask);
  // About 1.1 KB: the PR summary, the counts per window and for the waiting
  // search, plus "About this repo" (description capped at 140 characters).
  // Plus about 10 bytes per judged outside PR for the PR tracker (rule 7c).
  assert.ok(JSON.stringify(w.store[KEY]).length < 1650 + 14 * w.store[KEY].evidence.length);
});

test('two tabs asking at once share one fetch', async () => {
  const w = startWorker(pandasRoutes());
  const [a, b] = await Promise.all([w.send(ask), w.send(ask)]);
  assert.equal(a.status, 'ok');
  assert.equal(b.status, 'ok');
  assert.equal(w.calls.length, 5); // 1 repo + 3 searches + team;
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
  assert.equal(r2.cached.verdict.stats[0], '18 of 48 merged');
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
  // v12 entries read busy windows from their newest end only.
  const w = startWorker(pandasRoutes(), { 'repo:v12:pandas-dev/pandas': { fetchedAt: Date.now(), archived: false, summary: { judgedOutside: 0, mergedOutside: 0 } } });
  const r = await w.send(ask);
  assert.equal(r.status, 'ok');
  assert.equal(w.calls.length, 5);
});

// ---- The team (assignable users) ----
const godotRepo = require('./fixtures/godot-repo.json');
const godotTeam = require('./fixtures/godot-assignees.json');
const GODOT = '/repos/godotengine/godot';
const GODOT_TEAM = `${GODOT}/assignees?per_page=100`;
const [GW1, GW2, GWAITING] = searchPaths('godotengine/godot');
const askGodot = { type: 'repoVerdict', owner: 'godotengine', repo: 'godot', openPrs: 100 };
const godotRoutes = () => ({
  [GODOT]: () => reply(godotRepo),
  [GW1]: searchOk(require('./fixtures/godot-search-w1.json')),
  [GW2]: searchOk(require('./fixtures/godot-search-w2.json')),
  [GWAITING]: searchOk(require('./fixtures/godot-search-waiting.json')),
  [GODOT_TEAM]: () => reply(godotTeam.people),
});

test('team: left out of the rate, shown as counts only, never names', async () => {
  const w = startWorker(godotRoutes());
  const r = await w.send(askGodot);
  // godot, 14 Dec 2026: 54 of 128 with the team counted as outside.
  assert.deepEqual([...r.verdict.stats], ['36 of 103 merged', '39 still waiting']);
  const teamLine = "Left out: 94 team PRs, 25 of them found only through GitHub's access list. Regulars (3+ PRs each): 6 of 22 merged. Everyone else: 30 of 81 merged.";
  assert.ok(r.verdict.reasons.includes(teamLine));
  // The caveat is hover text on that line, not a footnote.
  assert.match(r.verdict.hints[teamLine], /^People GitHub lets be assigned issues here\. .*can triage issues and can't merge/);
  // No login reaches the panel or the 24-hour repo entry; only the team entry
  // (kept in this browser) holds them.
  const shown = JSON.stringify(r.verdict) + JSON.stringify(w.store['repo:v13:godotengine/godot']);
  assert.ok(!/user\d+/.test(shown));
  assert.equal(w.store['team:v1:godotengine/godot'].logins.length, 97);
});

test('team list is kept 7 days, apart from the 24-hour PR data', async () => {
  const first = startWorker(pandasRoutes());
  await first.send(ask);
  // PR data 2 days old, team list 2 days old: only the PR data is fetched again.
  const store = structuredClone(first.store);
  store[KEY].fetchedAt -= 2 * DAY;
  store[TEAM_KEY].fetchedAt -= 2 * DAY;
  const w = startWorker(pandasRoutes(), structuredClone(store));
  await w.send(ask);
  assert.deepEqual(w.calls, [PANDAS, ...SEARCHES]);
  // After 8 days the team list is asked for again.
  store[TEAM_KEY].fetchedAt -= 6 * DAY;
  const w2 = startWorker(pandasRoutes(), structuredClone(store));
  await w2.send(ask);
  assert.deepEqual(w2.calls, [PANDAS, ...SEARCHES, TEAM]);
});

test('team call failing: a neutral "team check pending" tag, with the retry time in its hover text', async () => {
  const w = startWorker({ ...pandasRoutes(), [TEAM]: () => reply({}, 500) });
  const r = await w.send(ask);
  assert.equal(r.status, 'ok');
  // pandas' regulars wrote 7 of 48, not most, so the counts stay as they are.
  assert.deepEqual([...r.verdict.stats], ['18 of 48 merged', '14 still waiting', 'team check pending']);
  assert.match(r.verdict.hints['team check pending'], /team members may be counted as outside\. It will try again when you open this repo after /);
  assert.ok(!r.verdict.reasons.some((x) => /couldn't be checked/.test(x)));
  assert.ok(r.verdict.reasons.includes('Regulars (3+ PRs each): 1 of 7 merged. Everyone else: 17 of 41 merged.'));
  // The retry time is GitHub's reset time from the rate-limit headers (an hour here).
  assert.equal(w.store[KEY].team.retryAt, w.store.rate.resetAt);
  // godot without its team list: 54 of 128, as before this check existed, but tagged.
  const g = startWorker({ ...godotRoutes(), [GODOT_TEAM]: () => reply({}, 502) });
  assert.equal((await g.send(askGodot)).verdict.stats[0], '54 of 128 merged');
});

test('hourly limit spent before the team call: retried at the reset time GitHub gave', async () => {
  const resetAt = Date.now() + 25 * 60 * 1000;
  // 3 left: enough for the repo call, then the team call would eat into the reserve.
  const w = startWorker({ ...godotRoutes(), [GODOT]: () => reply(godotRepo, 200, '2') }, {});
  w.store.rate = { remaining: 3, resetAt };
  await w.send(askGodot);
  assert.ok(!w.calls.includes(GODOT_TEAM));
  const KEY_G = 'repo:v13:godotengine/godot';
  assert.equal(w.store[KEY_G].team.error, 'rateLimited');
  assert.ok(w.store[KEY_G].team.retryAt > Date.now());
});

test('team call failed: only that call is retried after the reset time, counts recomputed, no new searches', async () => {
  const failed = startWorker({ ...godotRoutes(), [GODOT_TEAM]: () => reply({}, 502) });
  await failed.send(askGodot);
  const KEY_G = 'repo:v13:godotengine/godot';
  assert.ok(failed.store[KEY_G].pending); // the trimmed PRs, kept for the retry
  // Before the reset time: nothing is fetched.
  const soon = structuredClone(failed.store);
  soon[KEY_G].team.retryAt = Date.now() + 60 * 1000;
  const w1 = startWorker(godotRoutes(), soon);
  assert.equal((await w1.send(askGodot)).verdict.stats[0], '54 of 128 merged');
  assert.deepEqual(w1.calls, []);
  // After it: the team call alone, then the team is left out.
  const later = structuredClone(failed.store);
  later[KEY_G].team.retryAt = Date.now() - 1000;
  const w2 = startWorker(godotRoutes(), structuredClone(later));
  const r = await w2.send(askGodot);
  assert.deepEqual(w2.calls, [GODOT_TEAM]);
  assert.equal(r.verdict.stats[0], '36 of 103 merged');
  assert.ok(r.verdict.reasons.some((x) => x.startsWith("Left out: 94 team PRs, 25 of them found only through GitHub's access list.")));
  // The saved PRs are dropped once the team is known, and the entry is small again.
  assert.equal(w2.store[KEY_G].pending, undefined);
  assert.ok(JSON.stringify(w2.store[KEY_G]).length < 1650 + 14 * w2.store[KEY_G].evidence.length);
  assert.ok(!r.verdict.stats.includes('team check pending'));
  // Failing again moves the next try to the new reset time.
  const again = startWorker({ ...godotRoutes(), [GODOT_TEAM]: () => reply({}, 502) }, structuredClone(later));
  await again.send(askGodot);
  assert.deepEqual(again.calls, [GODOT_TEAM]);
  assert.equal(again.store[KEY_G].team.retryAt, again.store.rate.resetAt);
  assert.ok(again.store[KEY_G].team.retryAt > Date.now());
});

test('team list longer than one page: up to 5 regulars are asked about one by one', async () => {
  const onPage1 = new Set(godotTeam.people.map((p) => p.login.toLowerCase()));
  const asked = [];
  const routes = {
    ...godotRoutes(),
    // Page 1 with a next page, and nobody from this sample on it.
    [GODOT_TEAM]: () => new Response('[]', { headers: { 'x-ratelimit-remaining': '50', 'x-ratelimit-reset': '9999999999', link: '<https://api.github.com/x?page=2>; rel="next"' } }),
  };
  const w = startWorker(new Proxy(routes, {
    get(target, p) {
      const m = typeof p === 'string' && p.match(/^\/repos\/godotengine\/godot\/assignees\/([^/?]+)$/);
      if (!m) return target[p];
      return () => {
        asked.push(m[1]);
        return onPage1.has(m[1]) ? new Response(null, { status: 204, headers: { 'x-ratelimit-remaining': '50' } }) : reply({ message: 'Not Found' }, 404);
      };
    },
  }));
  const r = await w.send(askGodot);
  assert.equal(asked.length, 5);
  const found = asked.filter((l) => onPage1.has(l)).length;
  assert.ok(found > 0);
  assert.match(r.verdict.reasons.find((x) => x.startsWith('Left out:')), /^Left out: \d+ team PRs, \d+ of them found only through GitHub's access list\./);
  // Answers are kept with the list: the next refresh asks only new people.
  const store = structuredClone(w.store);
  store['repo:v13:godotengine/godot'].fetchedAt -= 2 * DAY;
  const before = asked.splice(0);
  const w2 = startWorker(new Proxy(routes, { get: (t, p) => (typeof p === 'string' && p.includes('/assignees/') ? () => { asked.push(p); return reply({}, 404); } : t[p]) }), store);
  await w2.send(askGodot);
  assert.ok(asked.every((p) => !before.some((l) => p.endsWith(`/${l}`))));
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

test('signs of life: 1 hourly + 1 search, only when asked (panel opened), cached 24 hours', async () => {
  const fx = require('./fixtures/small-5.json');
  const PROFILE = `${PANDAS}/community/profile`;
  const GFI = `/search/issues?q=${encodeURIComponent('repo:pandas-dev/pandas is:issue is:open no:assignee -linked:pr label:"good first issue","good-first-issue"')}&per_page=1`;
  const routes = {
    ...pandasRoutes(),
    [W1]: searchOk(fx.w1),
    [W2]: searchOk(fx.w2),
    [WAITING]: searchOk(fx.waiting),
    [fallbackUrl(fx.w1, fx.w2)]: searchOk(fx.fallback),
    [PROFILE]: () => reply({ files: { contributing: { html_url: 'https://github.com/pandas-dev/pandas/blob/main/CONTRIBUTING.md' } } }),
    [GFI]: searchOk({ total_count: 4, incomplete_results: false, items: [] }),
  };
  const w = startWorker(routes);
  const first = await w.send(ask);
  assert.equal(first.verdict.state, 'earlyOpen');
  assert.equal(first.verdict.wantsSigns, true);
  assert.ok(!w.calls.includes(PROFILE) && !w.calls.includes(GFI)); // the line alone costs nothing extra
  const before = w.calls.length;
  const opened = await w.send({ ...ask, signs: true });
  assert.deepEqual([...w.calls.slice(before)], [PROFILE, GFI]);
  assert.equal(opened.verdict.answers.find((a) => a.label === 'Activity').text.split(' · ').slice(1).join(' · '), 'CONTRIBUTING guide available.');
  const start = opened.verdict.answers.find((a) => a.label === 'Where to start');
  assert.equal(start.text, '4 good first issues nobody has taken.');
  assert.equal(start.parts[0].href, `https://github.com/pandas-dev/pandas/issues?q=${encodeURIComponent('is:issue is:open no:assignee -linked:pr label:"good first issue","good-first-issue"')}`);
  assert.equal(opened.verdict.wantsSigns, false);
  assert.equal(opened.verdict.answers.find((a) => a.label === 'Activity').parts.find((p) => p.href).href, 'https://github.com/pandas-dev/pandas/blob/main/CONTRIBUTING.md');
  const again = w.calls.length;
  await w.send({ ...ask, signs: true });
  assert.equal(w.calls.length, again); // cached
});

test('signs of life failing: the parts that failed are left out, and asked again next time', async () => {
  const fx = require('./fixtures/small-5.json');
  const PROFILE = `${PANDAS}/community/profile`;
  const GFI = `/search/issues?q=${encodeURIComponent('repo:pandas-dev/pandas is:issue is:open no:assignee -linked:pr label:"good first issue","good-first-issue"')}&per_page=1`;
  const routes = {
    ...pandasRoutes(),
    [W1]: searchOk(fx.w1),
    [W2]: searchOk(fx.w2),
    [WAITING]: searchOk(fx.waiting),
    [fallbackUrl(fx.w1, fx.w2)]: searchOk(fx.fallback),
    [PROFILE]: () => reply({ message: 'Server Error' }, 502),
    [GFI]: searchOk({ total_count: 2, incomplete_results: false, items: [] }),
  };
  const w = startWorker(routes);
  await w.send(ask);
  const r = await w.send({ ...ask, signs: true });
  assert.equal(r.status, 'ok');
  assert.ok(!r.verdict.answers.find((a) => a.label === 'Activity').text.includes('CONTRIBUTING'));
  assert.equal(w.store['signs:v2:pandas-dev/pandas'].partial, true);
  const before = w.calls.length;
  await w.send({ ...ask, signs: true });
  assert.ok(w.calls.slice(before).includes(PROFILE)); // not cached as if it were an answer
});

test('good first issues: the two-label OR was checked live and matches what batsy sends', () => {
  // 15 Dec 2026, on a repo found by searching all of GitHub: the OR and the
  // single label found the same 80 issues. If the comma meant AND, the OR
  // would have found 0 (none of them has "good-first-issue").
  const fx = require('./fixtures/gfi-or-check.json');
  assert.ok(fx.single.total_count > 0);
  assert.equal(fx.or.total_count, fx.single.total_count);
  assert.deepEqual(fx.or.items.map((i) => i.number).sort(), fx.single.items.map((i) => i.number).sort());
  // batsy builds its label part the same way (the URL itself is checked in the activity tests).
  const labels = CFG.goodFirstIssueLabels.map((l) => `"${l}"`).join(',');
  assert.equal(`repo:owner1/repo1 is:issue is:open label:${labels}`, fx.queries.or);
});

// ---- Your PR tracker ----
const myPr = { ...require('./fixtures/mypr-pr.json'), created_at: new Date(Date.now() - 5 * DAY).toISOString() };
const PR_PATH = `${PANDAS}/issues/501`;
const PR_TIMELINE = `${PR_PATH}/timeline?per_page=100`;
const askPr = (viewer) => ({ type: 'prStatus', owner: 'pandas-dev', repo: 'pandas', number: 501, viewer });

test('PR tracker: own open PR costs the PR + timeline (+ the repo verdict once); a repeat costs 0', async () => {
  const w = startWorker({ ...pandasRoutes(), [PR_PATH]: () => reply(myPr), [PR_TIMELINE]: () => reply([]) });
  const r = await w.send(askPr('user1'));
  assert.equal(r.status, 'ok');
  // pandas: 18 outside merges, median about 2 days, so N = 7: still normal at 5 days.
  assert.equal(r.issue.parts[0], "You've waited 5 days. Merged ones here took about 2 days. Still normal.");
  assert.deepEqual(w.calls.slice(0, 2), [PR_PATH, PR_TIMELINE]);
  assert.ok(w.calls.includes(PANDAS)); // the repo verdict, cached 24 hours
  const before = w.calls.length;
  await w.send(askPr('user1'));
  assert.equal(w.calls.length, before);
  // The viewer shapes the reply only: never stored.
  assert.ok(!JSON.stringify(w.store).includes('"viewer"'));
});

test("PR tracker: someone else's PR costs 1 call (no timeline, no repo verdict) and shows nothing", async () => {
  const w = startWorker({ [PR_PATH]: () => reply(myPr) });
  const r = await w.send(askPr('user2'));
  assert.equal(r.status, 'gone');
  assert.deepEqual(w.calls, [PR_PATH]);
});

test('PR tracker: not signed in or a bad viewer name is refused before any call', async () => {
  const w = startWorker({});
  assert.equal(await w.send(askPr(null)), 'ignored');
  assert.equal(await w.send(askPr('<script>')), 'ignored');
  assert.equal(w.calls.length, 0);
});

test('PR tracker: an issue number on a PR URL is not a PR, so nothing', async () => {
  const { pull_request, ...plainIssue } = myPr;
  const w = startWorker({ [PR_PATH]: () => reply(plainIssue) });
  assert.equal((await w.send(askPr('user1'))).status, 'gone');
});

test('PR tracker: failed checks read from the page change the line, with no new call', async () => {
  const w = startWorker({ ...pandasRoutes(), [PR_PATH]: () => reply(myPr), [PR_TIMELINE]: () => reply([]) });
  await w.send(askPr('user1'));
  const before = w.calls.length;
  const r = await w.send({ ...askPr('user1'), checksFailing: true });
  assert.equal(r.issue.parts[0], 'Some checks are failing. Fixing them first usually gets a faster review.');
  assert.equal(w.calls.length, before);
});

// ---- Contributor context ----
const whoFx = require('./fixtures/who-search.json');
const theirPr = { ...myPr, created_at: '2026-12-01T12:00:00Z', user: { login: 'user7', type: 'User' } };
const since7 = new Date(Date.now() - 7 * DAY).toISOString().slice(0, 10);
const WHO_HERE = searchUrl('repo:pandas-dev/pandas is:pr author:user7', 'desc');
const WHO_WEEK = `/search/issues?q=${encodeURIComponent(`is:pr author:user7 created:>=${since7}`)}&sort=created&order=desc&per_page=1`;
const teamStore = () => ({ [TEAM_KEY]: { fetchedAt: Date.now(), logins: ['maint1'], full: false, checked: {} } });
const askWho = (viewer, otherAuthor = true) => ({ ...askPr(viewer), otherAuthor });

test('contributor context: not on the saved team list and another author in the header: 0 calls', async () => {
  const w = startWorker({}, teamStore());
  assert.equal((await w.send(askWho('someone'))).status, 'gone');
  assert.equal(w.calls.length, 0);
  const none = startWorker({}); // no saved team list at all
  assert.equal((await none.send(askWho('maint1'))).status, 'gone');
  assert.equal(none.calls.length, 0);
});

test('contributor context: on the team list, the PR + 2 searches, cached 1 hour, counts only', async () => {
  const w = startWorker({ [PR_PATH]: () => reply(theirPr), [WHO_HERE]: searchOk(whoFx.here), [WHO_WEEK]: searchOk(whoFx.week) }, teamStore());
  const r = await w.send(askWho('maint1'));
  assert.equal(r.status, 'ok');
  assert.equal(r.issue.parts[0].text, '2 earlier PRs to this repo. 1 merged here before. Opened 41 PRs across GitHub in the last 7 days.');
  assert.deepEqual([...w.calls], [PR_PATH, WHO_HERE, WHO_WEEK]);
  await w.send(askWho('maint1'));
  assert.equal(w.calls.length, 3);
  // Only counts are kept about the author; nothing about the viewer.
  const who = Object.entries(w.store).find(([k]) => k.startsWith('who:v1:'))[1];
  assert.deepEqual(Object.keys(who.counts).sort(), ['atLeast', 'earlier', 'merged', 'week']);
  const { [TEAM_KEY]: saved, ...rest } = w.store;
  assert.ok(!JSON.stringify(rest).includes('maint1')); // the viewer is only in the team list GitHub returned
});

test('contributor context: a failed search, a bot author, or the viewer\'s own PR: no line', async () => {
  const down = () => reply({ message: 'API rate limit exceeded' }, 403, '0');
  const failed = startWorker({ [PR_PATH]: () => reply(theirPr), [WHO_HERE]: searchOk(whoFx.here), [WHO_WEEK]: down }, teamStore());
  assert.equal((await failed.send(askWho('maint1'))).status, 'gone');
  const bot = startWorker({ [PR_PATH]: () => reply({ ...theirPr, user: { login: 'dependabot[bot]', type: 'Bot' } }) }, teamStore());
  assert.equal((await bot.send(askWho('maint1'))).status, 'gone');
  assert.deepEqual([...bot.calls], [PR_PATH]);
  // A team member's own PR: neither the context nor the tracker.
  const own = startWorker({ [PR_PATH]: () => reply({ ...theirPr, user: { login: 'maint1', type: 'User' } }) }, teamStore());
  assert.equal((await own.send(askWho('maint1', false))).status, 'gone');
});

test('contributor context: merged, closed, or a maintainer\'s PR: the PR call only, 0 searches', async () => {
  const cases = [
    { ...theirPr, state: 'closed', pull_request: { ...theirPr.pull_request, merged_at: '2026-12-10T00:00:00Z' } },
    { ...theirPr, state: 'closed' },
    { ...theirPr, author_association: 'OWNER' },
    { ...theirPr, author_association: 'MEMBER' },
    { ...theirPr, author_association: 'COLLABORATOR' },
  ];
  for (const pr of cases) {
    const w = startWorker({ [PR_PATH]: () => reply(pr), [WHO_HERE]: searchOk(whoFx.here), [WHO_WEEK]: searchOk(whoFx.week) }, teamStore());
    assert.equal((await w.send(askWho('maint1'))).status, 'gone');
    assert.deepEqual([...w.calls], [PR_PATH]);
  }
  // On the saved team list but GitHub calls them CONTRIBUTOR (a hidden org member).
  const store = teamStore();
  store[TEAM_KEY].logins.push('user7');
  const w = startWorker({ [PR_PATH]: () => reply(theirPr), [WHO_HERE]: searchOk(whoFx.here), [WHO_WEEK]: searchOk(whoFx.week) }, store);
  assert.equal((await w.send(askWho('maint1'))).status, 'gone');
  assert.deepEqual([...w.calls], [PR_PATH]);
});

// ---- Sample spread (spreadSample) ----
test('spread: a capped window is also read from its oldest end; a failed extra search keeps the newest', async () => {
  const d = (days) => new Date(Date.now() - days * DAY).toISOString();
  // The oldest batch of each window: copies of the newest with new numbers and early dates.
  const older = (fx, days) => ({ ...fx, items: fx.items.map((p) => ({ ...p, number: p.number + 100000, created_at: d(days), closed_at: p.closed_at && d(days - 2), pull_request: { ...p.pull_request, merged_at: p.pull_request && p.pull_request.merged_at ? d(days - 2) : null } })) });
  const on = { spreadSample: true };
  const w = startWorker({ ...pandasRoutes(), [W1_OLD]: searchOk(older(pandasW1, 74)), [W2_OLD]: searchOk(older(pandasW2, 119)) }, {}, on);
  const r = await w.send(ask);
  assert.deepEqual([...w.calls], [PANDAS, W1, W1_OLD, W2, W2_OLD, WAITING, TEAM]);
  const line = r.verdict.reasons.find((x) => x.startsWith('Opened') && x.includes('newest 100 and oldest 100 of 944 PRs'));
  assert.match(line, /^Opened \d+( [A-Z][a-z]{2})?(–\d+ [A-Z][a-z]{2})? and \d+( [A-Z][a-z]{2})?–\d+ [A-Z][a-z]{2} \(newest 100 and oldest 100 of 944 PRs, \d+ from outside\): /);
  // Twice the PRs read, so the busy-repo note counts 400.
  assert.match(r.verdict.answers.find((a) => a.label === 'Note').text, /batsy read 400 of its 1,786 recent PRs/);
  // The oldest-end search fails: the window still counts, from its newest PRs.
  const down = () => reply({ message: 'Validation Failed' }, 422, '50');
  const w2 = startWorker({ ...pandasRoutes(), [W1_OLD]: down, [W2_OLD]: down }, {}, on);
  const r2 = await w2.send(ask);
  assert.equal(r2.status, 'ok');
  assert.deepEqual([...r2.verdict.stats], ['18 of 48 merged', '14 still waiting']);
  // Only the oldest-end search hits the limit (the rest go through): the newest
  // count shows, but it isn't kept for a day, and batsy asks again after the reset.
  const w3 = startWorker({ ...pandasRoutes(), [W2_OLD]: SEARCH_FAILURES['too many requests (429)'][0] }, {}, on);
  const r3 = await w3.send(ask);
  assert.equal(r3.status, 'ok');
  assert.ok(w3.calls.includes(WAITING));
  assert.ok(r3.verdict.retryAt > Date.now());
  assert.equal(w3.store[KEY].partial, true);
  await w3.send(ask);
  assert.equal(w3.calls.filter((c) => c === PANDAS).length, 2);
  // Off (the default, as in 0.5.1): 3 searches, no oldest-end ones.
  const off = startWorker(pandasRoutes());
  await off.send(ask);
  assert.deepEqual([...off.calls], [PANDAS, W1, W2, WAITING, TEAM]);
});

test('Firefox MV3: manifest background.scripts loads without importScripts', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.ok(Array.isArray(manifest.background.scripts) && manifest.background.scripts.length > 0);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.ok(manifest.browser_specific_settings && manifest.browser_specific_settings.gecko && manifest.browser_specific_settings.gecko.id);
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'] });

  let listener = null;
  const ctx = {
    URL, URLSearchParams, Date, Math, Set, Map, JSON, Number, Object, Array, String, RegExp, Error, Promise,
    AbortController, setTimeout, clearTimeout, fetch: async () => { throw new Error('no network'); },
    chrome: {
      storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
      runtime: {
        id: 'batsy-firefox-test',
        getURL: (p) => `moz-extension://test/${p}`,
        onMessage: { addListener: (fn) => { listener = fn; } },
        onStartup: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
      },
    },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const file of manifest.background.scripts) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
  }
  assert.equal(typeof listener, 'function');
  assert.equal(typeof ctx.getIssueStatus, 'function');
  assert.equal(typeof ctx.getPrStatus, 'function');
});
