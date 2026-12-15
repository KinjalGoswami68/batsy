// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseGitHubUrl } = require('../lib/url.js');

const G = 'https://github.com';

test('repo home pages', () => {
  assert.deepEqual(parseGitHubUrl(`${G}/pallets/flask`), { owner: 'pallets', repo: 'flask', type: 'repo' });
  assert.deepEqual(parseGitHubUrl(`${G}/pallets/flask/`), { owner: 'pallets', repo: 'flask', type: 'repo' });
  assert.deepEqual(parseGitHubUrl(`${G}/pallets/flask?tab=readme#top`), { owner: 'pallets', repo: 'flask', type: 'repo' });
  assert.deepEqual(parseGitHubUrl(`${G}/vercel/next.js`), { owner: 'vercel', repo: 'next.js', type: 'repo' });
  // "github" is a real org, not a reserved path.
  assert.deepEqual(parseGitHubUrl(`${G}/github/docs`), { owner: 'github', repo: 'docs', type: 'repo' });
});

test('single issue pages', () => {
  assert.deepEqual(parseGitHubUrl(`${G}/pallets/flask/issues/5000`), { owner: 'pallets', repo: 'flask', type: 'issue', number: 5000 });
  assert.deepEqual(parseGitHubUrl(`${G}/pallets/flask/issues/5000#issuecomment-1`), { owner: 'pallets', repo: 'flask', type: 'issue', number: 5000 });
});

test('issues list page', () => {
  assert.deepEqual(parseGitHubUrl(`${G}/pallets/flask/issues`), { owner: 'pallets', repo: 'flask', type: 'issues' });
  assert.deepEqual(parseGitHubUrl(`${G}/pallets/flask/issues/?q=is%3Aopen`), { owner: 'pallets', repo: 'flask', type: 'issues' });
});

test('GitHub own pages are never repos (trap 1)', () => {
  for (const path of [
    '/settings/profile', '/orgs/pallets/people', '/marketplace/actions', '/topics/python',
    '/explore/repos', '/notifications/beta', '/search/code', '/sponsors/someone',
    '/SETTINGS/profile', '/users/someone/projects', '/organizations/new',
  ]) {
    assert.equal(parseGitHubUrl(G + path), null, path);
  }
});

test('other pages show nothing', () => {
  for (const url of [
    `${G}/`, `${G}/pallets`, `${G}/search?q=flask`,
    `${G}/pallets/flask/pull/5000/extra`, `${G}/pallets/flask/pull/abc`, `${G}/pallets/flask/pulls`, `${G}/pallets/flask/issues/new`,
    `${G}/pallets/flask/tree/main/src`, `${G}/pallets/flask/issues/5000/extra`,
    'https://gist.github.com/someone/abc', 'http://github.com/pallets/flask',
    'https://github.com.evil.example/pallets/flask', 'not a url',
  ]) {
    assert.equal(parseGitHubUrl(url), null, url);
  }
});

test('a pull request is one page type on all four tabs', () => {
  for (const tab of ['', '/files', '/commits', '/checks']) {
    assert.deepEqual(parseGitHubUrl(`${G}/pallets/flask/pull/5000${tab}`), { owner: 'pallets', repo: 'flask', type: 'pull', number: 5000 });
  }
  assert.equal(parseGitHubUrl(`${G}/pallets/flask/pull/5000/files/abc`), null);
});

test('invalid owner or repo names are rejected', () => {
  assert.equal(parseGitHubUrl(`${G}/-bad/repo`), null);
  assert.equal(parseGitHubUrl(`${G}/owner/..`), null);
  assert.equal(parseGitHubUrl(`${G}/own%20er/repo`), null);
});

test('open PR count from the page data GitHub embeds (real flask page, Dec 2026)', () => {
  const { findOpenPrCount } = require('../lib/url.js');
  const nav = require('./fixtures/flask-page-nav.json');
  assert.equal(findOpenPrCount(nav, 'pallets', 'flask'), 3);
  assert.equal(findOpenPrCount(nav, 'Pallets', 'Flask'), 3); // case-insensitive, like GitHub
  // Another repo's data (e.g. a half-swapped page) must not be used.
  assert.equal(findOpenPrCount(nav, 'pandas-dev', 'pandas'), null);
  assert.equal(findOpenPrCount({}, 'pallets', 'flask'), null);
  assert.equal(findOpenPrCount({ a: { id: 'pull-requests', href: '/pallets/flask/pulls', count: '3' } }, 'pallets', 'flask'), null);
});

test('PR header: the author from "wants to merge", never the person who merged', () => {
  const { readPrHeader } = require('../lib/url.js');
  assert.deepEqual(readPrHeader('user1 wants to merge 4 commits into main from user1:fix', '/user1', 'user1'), { author: 'user1' });
  // Merged: the first link is whoever merged it, so no author at all.
  assert.deepEqual(readPrHeader('KinjalGoswami68 merged 4 commits into main from user1:fix', '/KinjalGoswami68', 'KinjalGoswami68'), { merged: true });
  assert.deepEqual(readPrHeader('user2 merged 1 commit into main from user1:fix', '/user2', 'user2'), { merged: true });
  assert.equal(readPrHeader('Some other box', '/user1', 'user1'), null);
  assert.equal(readPrHeader('user1 wants to merge 4 commits into main', '/user1', 'someone else'), null);
  assert.equal(readPrHeader('user1 wants to merge 4 commits into main', '/orgs/x/teams', 'x'), null);
});
