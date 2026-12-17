// tools/audit.js against faked GitHub replies: no network, no real token.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DAY = 24 * 60 * 60 * 1000;
const iso = (daysAgo, plus = 0) => new Date(Date.now() - daysAgo * DAY + plus * DAY).toISOString();
const FAKE_TOKEN = 'fake-token-for-tests-only';

// One repo. Window A (opened 31-75 days ago): 24 outside PRs, 12 merged, plus
// a hidden team member (CONTRIBUTOR, but reviews with push access) with 4
// merged PRs, and one bot PR. maint1 merges everything; user5 reviews without
// push access, so stays outside. Two people are on GitHub's assignable list
// with a CONTRIBUTOR label: triage1 (2 merged PRs, never merges or reviews,
// so truly outside) and pusher2 (1 merged PR, reviews with push access). batsy's search returns only the 12 merged outside PRs of the 24.
// Sorted oldest first (the spread), it returns the 12 unmerged ones instead.
// Window B (76-120 days ago): 10 outside PRs, 2 merged, all returned.
function scenario() {
  const prs = [];
  let n = 1;
  const add = (win, login, merged, opts = {}) => prs.push({ n: n++, win, login, merged, assoc: 'CONTRIBUTOR', bot: false, reviews: [], ...opts });
  for (let i = 0; i < 24; i++) add('A', `user${i}`, i < 12, { inSample: i < 12, reviews: i === 0 ? [['user99', true], ['user5', false], ['pusher2', true]] : [] });
  for (let i = 0; i < 2; i++) add('A', 'triage1', true, { inSample: true });
  add('A', 'pusher2', true, { inSample: true });
  for (let i = 0; i < 4; i++) add('A', 'user99', true, { inSample: true });
  add('A', 'bot1', true, { bot: true, inSample: true });
  for (let i = 0; i < 10; i++) add('B', `user${50 + i}`, i < 2, { inSample: true });
  return prs.map((p) => ({ ...p, created: iso(p.win === 'A' ? 50 : 100), closed: iso(p.win === 'A' ? 50 : 100, 3) }));
}

const restItem = (p) => ({
  number: p.n,
  user: { login: p.bot ? `${p.login}[bot]` : p.login, type: p.bot ? 'Bot' : 'User' },
  author_association: p.assoc,
  state: 'closed',
  draft: false,
  created_at: p.created,
  closed_at: p.closed,
  pull_request: { merged_at: p.merged ? p.closed : null },
  labels: [],
});
const gqlNode = (p) => ({
  number: p.n, createdAt: p.created, closedAt: p.closed, mergedAt: p.merged ? p.closed : null, state: p.merged ? 'MERGED' : 'CLOSED',
  isDraft: false, authorAssociation: p.assoc, mergedBy: p.merged ? { login: 'maint1' } : null,
  author: { login: p.login, __typename: p.bot ? 'Bot' : 'User' }, labels: { nodes: [] },
  reviews: { nodes: p.reviews.map(([login, push]) => ({ authorCanPushToRepository: push, author: { login } })) },
});

const SCHEMA = { pr: { fields: [{ name: 'number' }, { name: 'mergedBy' }] }, review: { fields: [{ name: 'authorCanPushToRepository' }] } };

function fakeGitHub(prs, schema = SCHEMA, { dropFirstGraphql = false } = {}) {
  const calls = [];
  let dropped = !dropFirstGraphql;
  const json = (body, headers = {}) => new Response(JSON.stringify(body), { headers: { 'x-ratelimit-remaining': '50', 'x-ratelimit-reset': '9999999999', ...headers } });
  const winOf = (q) => {
    const m = q.match(/created:(\S+)\.\.(\S+)/);
    return m && (Date.parse(m[2]) > Date.now() - 76 * DAY ? 'A' : 'B');
  };
  globalThis.fetch = async (url, opts = {}) => {
    const auth = opts.headers && (opts.headers.Authorization || opts.headers.authorization);
    calls.push({ url, auth: !!auth });
    if (url === 'https://api.github.com/graphql') {
      if (!dropped) { dropped = true; throw new TypeError('fetch failed'); } // no reply at all, once
      assert.equal(auth, `bearer ${FAKE_TOKEN}`);
      const { query, variables } = JSON.parse(opts.body);
      if (query.includes('__type(name')) return json({ data: schema });
      if (query.includes('repository(')) return json({ data: { repository: { nameWithOwner: 'fake-org/fake-repo', pullRequests: { totalCount: 3 } } } });
      const nodes = prs.filter((p) => p.win === winOf(variables.q)).map(gqlNode);
      return json({ data: { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
    }
    const p = url.replace('https://api.github.com', '');
    if (p === '/repos/fake-org/fake-repo') return json({ full_name: 'fake-org/fake-repo', archived: false, has_pull_requests: true, pushed_at: iso(1) });
    if (p === '/repos/fake-org/fake-repo/assignees?per_page=100') return json([{ login: 'maint1' }, { login: 'triage1' }, { login: 'pusher2' }]);
    if (p.startsWith('/search/issues')) {
      const q = new URL(url).searchParams.get('q');
      const asc = new URL(url).searchParams.get('order') === 'asc';
      const items = q.includes('is:open') ? [] : prs.filter((x) => x.win === winOf(q) && (asc ? !x.inSample : x.inSample)).map(restItem);
      return json({ total_count: q.includes('is:open') ? 0 : prs.filter((x) => x.win === winOf(q)).length, incomplete_results: false, items }, { 'x-ratelimit-resource': 'search' });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return calls;
}

test('audit: label errors and the sample gap are counted apart, counts only, token only to GraphQL', async () => {
  const realFetch = globalThis.fetch;
  process.env.BATSY_AUDIT_TOKEN = FAKE_TOKEN;
  const calls = fakeGitHub(scenario(), SCHEMA, { dropFirstGraphql: true });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'batsy-audit-'));
  const printed = [];
  try {
    const { run, opts } = require('../tools/audit.js');
    opts.retryMs = 1;
    const report = await run(['fake-org/fake-repo'], out, (line) => printed.push(line));
    const [row] = report.rows;
    // Window A is capped, so the audit's batsy reads it from both ends: every
    // PR in A. batsy: 12 + 4 (hidden team) merged of 28 in A, 2 of 10 in B.
    assert.equal(row.spread, true);
    assert.deepEqual(row.batsy, { verdict: 'aboutHalf', merged: 18, judged: 38 });
    // Same PRs, true labels: the hidden team member's 4 go, triage1's 2 come back.
    assert.deepEqual(row.sampleTrueLabels, { merged: 16, judged: 36 });
    // Newest 100 only: the 12 merged in A plus the hidden team's 4.
    assert.deepEqual(row.newestOnly, { verdict: 'open', merged: 18, judged: 26, trueLabels: { merged: 16, judged: 24 } });
    // Whole window: the 12 closed PRs batsy's search didn't return come in.
    // 16 of 36 is 44%: inside the band around 50%.
    assert.deepEqual(row.truth, { verdict: 'aboutHalf', merged: 16, judged: 36, prsInWindow: 42 });
    assert.deepEqual(row.labels, { hiddenTeamAsOutside: 4, outsideAsTeam: 2, botMismatch: 0, checked: 42 });
    assert.deepEqual(row.assignable, { leftOutOnlyByList: 3, truthTeam: 1, authors: 2 }); // triage1 and pusher2
    // Per week, true labels: window A's PRs sit 50 days back, window B's 100.
    const busy = row.weeks.filter((w) => w.window.judged);
    assert.equal(busy.length, 2);
    assert.deepEqual(busy.map((w) => [w.window, w.sample, w.newestOnly]), [
      [{ merged: 2, judged: 10 }, { merged: 2, judged: 10 }, { merged: 2, judged: 10 }], // B: all sampled
      [{ merged: 14, judged: 26 }, { merged: 14, judged: 26 }, { merged: 14, judged: 14 }], // A: newest only got just the merged ones
    ]);
    assert.ok(row.weeks.every((w) => /^\d{4}-\d{2}-\d{2}$/.test(w.from)));
    assert.deepEqual(report.summary.largestSampleGapPoints, { repo: 'fake-org/fake-repo', gap: 0 });
    // Newest only: 67% against 44%, 23 points; the spread read the whole window.
    assert.deepEqual(report.summary.spreadEffect, { gaps: [{ repo: 'fake-org/fake-repo', newestOnly: 23, spread: 0 }], verdictMatchedNewestOnly: 0 });
    assert.equal(report.summary.verdictMatched, 1); // about half (47%) against about half (44%)
    // The dropped GraphQL request was asked again.
    assert.equal(calls.filter((c) => c.url.endsWith('/graphql')).length >= 2, true);
    // A second run never replaces the first report.
    await run(['fake-org/fake-repo'], out, () => {});
    const files = fs.readdirSync(out);
    assert.equal(files.length, 2);
    assert.ok(files.every((f) => /^audit-\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?\.json$/.test(f)), files.join());
    // batsy's side never carries the token; only GraphQL does.
    assert.ok(calls.filter((c) => !c.url.endsWith('/graphql')).every((c) => !c.auth));
    // Nothing written or printed holds a username or the token.
    const written = fs.readdirSync(out).map((f) => fs.readFileSync(path.join(out, f), 'utf8')).join('\n') + printed.join('\n');
    assert.ok(!/user\d|maint1|bot1|triage1|pusher2/.test(written));
    assert.match(report.limit, /never merged or reviewed/);
    assert.ok(!written.includes(FAKE_TOKEN));
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.BATSY_AUDIT_TOKEN;
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('audit: stops before any audit when GitHub lacks a field the team truth needs', async () => {
  const realFetch = globalThis.fetch;
  process.env.BATSY_AUDIT_TOKEN = FAKE_TOKEN;
  const calls = fakeGitHub(scenario(), { pr: { fields: [{ name: 'mergedBy' }] }, review: { fields: [{ name: 'state' }] } });
  try {
    const { run } = require('../tools/audit.js');
    await assert.rejects(run(['fake-org/fake-repo'], os.tmpdir(), () => {}), /no PullRequestReview\.authorCanPushToRepository/);
    assert.equal(calls.length, 1); // only the schema check
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.BATSY_AUDIT_TOKEN;
  }
});
