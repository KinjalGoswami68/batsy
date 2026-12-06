// Tests for the website stats block (site/stats.js). Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sumDownloads, latestRelease, summarize, nextLink, loadStats, viewModel, CACHE_MS } = require('../site/stats.js');

const releasesFixture = require('./fixtures/batsy-releases.json');
const repoFixture = require('./fixtures/batsy-repo-stats.json');
const API = 'https://api.github.com/repos/KinjalGoswami68/batsy';
const RELEASES = `${API}/releases?per_page=100`;

const rel = (tag, published, counts, extra = {}) => ({
  tag_name: tag,
  published_at: published,
  html_url: `https://github.com/x/y/releases/tag/${tag}`,
  assets: counts.map((n, i) => ({ name: `a${i}.zip`, download_count: n })),
  ...extra,
});

function json(body, { status = 200, link = '' } = {}) {
  return new Response(JSON.stringify(body), { status, headers: link ? { link } : {} });
}
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    if (!routes[url]) throw new TypeError('Failed to fetch');
    return routes[url]();
  };
  return { fn, calls };
}
function memoryStorage(initial = {}) {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); } };
}

test('real fixture: batsy on GitHub (Dec 2026)', () => {
  const s = summarize(releasesFixture, repoFixture);
  assert.equal(s.totalDownloads, 3);
  assert.equal(s.latestDownloads, 3);
  assert.equal(s.stars, 0);
  assert.equal(s.latestTag, 'v0.2.0');
  // published_at, not created_at (created_at moved when the tag was moved).
  assert.equal(s.latestDate, '2026-12-05T12:36:37Z');
});

test('total downloads: every asset of every release, pre-releases included', () => {
  const releases = [rel('v2', '2026-03-01T00:00:00Z', [5, 7]), rel('v1', '2026-01-01T00:00:00Z', [10]), rel('v3-beta', '2026-04-01T00:00:00Z', [2], { prerelease: true })];
  assert.equal(sumDownloads(releases), 24);
  assert.equal(sumDownloads([]), 0);
  assert.equal(sumDownloads([{ tag_name: 'x' }]), 0); // release with no assets
  assert.equal(sumDownloads([{ assets: [{ download_count: undefined }, { download_count: 4 }] }]), 4);
});

test('latest version: newest published, ignoring pre-releases and drafts', () => {
  const releases = [
    rel('v1', '2026-01-01T00:00:00Z', [10]),
    rel('v3-beta', '2026-04-01T00:00:00Z', [2], { prerelease: true }),
    rel('v4', '2026-05-01T00:00:00Z', [0], { draft: true }),
    rel('v2', '2026-03-01T00:00:00Z', [5, 7]),
  ];
  assert.equal(latestRelease(releases).tag_name, 'v2');
  const s = summarize(releases, { stargazers_count: 12 });
  assert.equal(s.latestDownloads, 12);
  assert.equal(s.totalDownloads, 24);
  assert.equal(summarize([], {}).latestTag, null);
  assert.equal(summarize([], {}).stars, null);
});

test('Link header: next page found, last page ends the loop', () => {
  assert.equal(nextLink('<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=3>; rel="last"'), 'https://api.github.com/x?page=2');
  assert.equal(nextLink('<https://api.github.com/x?page=1>; rel="prev"'), null);
  assert.equal(nextLink(null), null);
});

test('more than one page of releases is followed and counted', async () => {
  const page2 = 'https://api.github.com/repositories/1/releases?per_page=100&page=2';
  const { fn, calls } = fakeFetch({
    [RELEASES]: () => json([rel('v2', '2026-03-01T00:00:00Z', [5])], { link: `<${page2}>; rel="next"` }),
    [page2]: () => json([rel('v1', '2026-01-01T00:00:00Z', [10])]),
    [API]: () => json({ stargazers_count: 1 }),
  });
  const r = await loadStats({ fetchFn: fn, storage: memoryStorage(), now: 1e12 });
  assert.equal(r.source, 'live');
  assert.equal(r.stats.totalDownloads, 15);
  assert.deepEqual(calls, [RELEASES, page2, API]);
});

test('saved numbers are reused for 10 minutes, then refreshed', async () => {
  const storage = memoryStorage();
  const routes = { [RELEASES]: () => json(releasesFixture), [API]: () => json(repoFixture) };
  const t0 = 1e12;
  const first = fakeFetch(routes);
  assert.equal((await loadStats({ fetchFn: first.fn, storage, now: t0 })).source, 'live');
  assert.equal(first.calls.length, 2);

  const again = fakeFetch(routes);
  const cached = await loadStats({ fetchFn: again.fn, storage, now: t0 + CACHE_MS - 1 });
  assert.equal(cached.source, 'saved');
  assert.equal(again.calls.length, 0); // no API calls within 10 minutes

  const later = fakeFetch(routes);
  assert.equal((await loadStats({ fetchFn: later.fn, storage, now: t0 + CACHE_MS + 1 })).source, 'live');
  assert.equal(later.calls.length, 2);
});

test('GitHub failing or rate-limited: last saved numbers, never zeros', async () => {
  const storage = memoryStorage();
  const ok = fakeFetch({ [RELEASES]: () => json(releasesFixture), [API]: () => json(repoFixture) });
  await loadStats({ fetchFn: ok.fn, storage, now: 1e12 });

  const limited = fakeFetch({ [RELEASES]: () => json({ message: 'API rate limit exceeded' }, { status: 403 }) });
  const r = await loadStats({ fetchFn: limited.fn, storage, now: 1e12 + 60 * 60 * 1000 });
  assert.equal(r.source, 'saved-stale');
  assert.equal(r.stats.totalDownloads, 3);
  assert.match(viewModel(r).note, /^Couldn't reach GitHub just now\. Showing numbers saved at \d\d:\d\d\.$/);
});

test('GitHub failing with nothing saved: dashes (null), not zeros', async () => {
  const offline = fakeFetch({});
  const r = await loadStats({ fetchFn: offline.fn, storage: memoryStorage(), now: 1e12 });
  assert.equal(r.source, 'none');
  assert.equal(r.stats, null);
  const v = viewModel(r);
  for (const key of ['total', 'latest', 'stars', 'version', 'versionDate']) assert.equal(v[key], null, key);
  assert.match(v.note, /Couldn't reach GitHub/);
});

test('a real zero from GitHub is shown as 0 (it is data, not a fallback)', () => {
  const v = viewModel({ source: 'live', stats: summarize(releasesFixture, repoFixture) });
  assert.equal(v.stars, '0');
  assert.equal(v.total, '3');
  assert.equal(v.version, 'v0.2.0');
  assert.equal(v.versionDate, '5 Dec 2026');
  assert.equal(v.note, '');
});

test('storage that is blocked or broken never stops the numbers', async () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const ok = fakeFetch({ [RELEASES]: () => json(releasesFixture), [API]: () => json(repoFixture) });
  assert.equal((await loadStats({ fetchFn: ok.fn, storage: broken, now: 1e12 })).stats.totalDownloads, 3);
  const corrupt = memoryStorage({ 'batsy-stats:v1:KinjalGoswami68/batsy': '{not json' });
  assert.equal((await loadStats({ fetchFn: ok.fn, storage: corrupt, now: 1e12 })).source, 'live');
  assert.equal((await loadStats({ fetchFn: ok.fn, storage: null, now: 1e12 })).source, 'live');
});

test('honest labels: the site files never say "users"', () => {
  for (const f of ['stats.js', 'stats.html']) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'site', f), 'utf8');
    assert.ok(!/\busers?\b/i.test(text), f);
  }
});

test('the extension is untouched: the release zip list has no site files', () => {
  const zipScript = fs.readFileSync(path.join(__dirname, '..', 'tools', 'make-zip.ps1'), 'utf8');
  assert.ok(!/site/.test(zipScript));
});
