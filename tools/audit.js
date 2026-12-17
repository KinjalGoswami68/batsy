// Accuracy audit, developer tool only: never in the zip, never loaded by the
// extension. Compares batsy's answer (its own code, no token) with the truth
// from every PR in the same window (your token). Prints counts only.
//
//   node tools/audit.js pandas-dev/pandas pallets/flask
// with BATSY_AUDIT_TOKEN set in the same window (read with Read-Host -AsSecureString,
// so the token never lands in the command history).
//
// The token is read from the environment, sent only to api.github.com in the
// Authorization header of the truth queries, and never printed or written.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const ROLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// How long to wait before asking GraphQL again (tests shorten it).
const opts = { retryMs: 30000 };

// ---- batsy's side: background.js as Chrome would run it, with no token ----
function startWorker() {
  const store = {};
  const seen = []; // raw search replies, to audit the same PRs batsy judged
  let onMessage;
  const chrome = {
    storage: { local: {
      async get(k) { return k === null ? structuredClone(store) : k in store ? { [k]: structuredClone(store[k]) } : {}; },
      async set(o) { Object.assign(store, structuredClone(o)); },
      async remove(ks) { ks.forEach((k) => delete store[k]); },
    } },
    runtime: { id: 'self', getURL: (p) => `file://${p}`, onMessage: { addListener: (f) => { onMessage = f; } }, onStartup: { addListener() {} }, onInstalled: { addListener() {} } },
  };
  async function fetchNoToken(url, opts) {
    const res = await fetch(url, opts);
    if (url.includes('/search/issues') && res.ok) {
      const u = new URL(url).searchParams;
      seen.push({ q: u.get('q'), order: u.get('order'), data: await res.clone().json() });
    }
    return res;
  }
  const ctx = vm.createContext({ chrome, fetch: fetchNoToken, AbortController, setTimeout, clearTimeout, btoa, URL, console });
  ctx.importScripts = (...fs_) => fs_.forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
    // The spread is always on here: the report rebuilds the newest-only sample
    // from the same replies, so one run measures both.
    if (f === 'config.js') ctx.PREFLIGHT_CONFIG = Object.freeze({ ...ctx.PREFLIGHT_CONFIG, spreadSample: true });
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });
  const send = (msg) => new Promise((resolve) => onMessage(msg, { id: 'self' }, resolve));
  return { send, store, seen, ctx };
}

// Waits for GitHub's free limits instead of letting batsy run short, so its
// answer is the one a user with a fresh limit would get.
async function waitForLimits(store, core, search) {
  for (const [key, need] of [['rate', core], ['rateSearch', search]]) {
    const r = store[key];
    if (r && r.remaining < need && r.resetAt > Date.now()) {
      console.error(`  waiting ${Math.ceil((r.resetAt - Date.now()) / 60000)} min for GitHub's ${key === 'rate' ? 'hourly' : 'search'} limit`);
      await sleep(r.resetAt - Date.now() + 2000);
    }
  }
}

// ---- the truth: every PR in the window, with your token ----
async function gql(query, variables) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        headers: { Authorization: `bearer ${process.env.BATSY_AUDIT_TOKEN}`, 'Content-Type': 'application/json', 'User-Agent': 'batsy-audit' },
        body: JSON.stringify({ query, variables }),
      });
    } catch (e) {
      // No reply at all (pandas, Dec 2026: "fetch failed"): a dropped
      // connection on a heavy page. Wait and ask again, twice.
      if (attempt < 2) { await sleep(opts.retryMs); continue; }
      throw new Error(`GraphQL request failed with no reply, 3 tries (${e.message})`);
    }
    const body = await res.json().catch(() => ({}));
    if (res.ok && !body.errors) return body.data;
    if (attempt < 2 && (res.status >= 500 || res.status === 403)) { await sleep(opts.retryMs); continue; }
    throw new Error(`GraphQL failed (HTTP ${res.status}): ${body.errors ? body.errors.map((e) => e.message).join('; ') : body.message || ''}`);
  }
}

// Push access shows in the data two ways: who merged a PR, and reviews whose
// author can push. The first 30 reviews per PR are read.
const PR_FIELDS = `number createdAt closedAt mergedAt state isDraft authorAssociation
  author { login __typename } mergedBy { login } labels(first: 10) { nodes { name } }
  reviews(first: 30) { nodes { authorCanPushToRepository author { login } } }`;

// Search returns at most 1,000 results, so busy windows are split by date.
async function prsIn(full, from, to) {
  const q = `repo:${full} is:pr created:${from}..${to}`;
  const out = [];
  let after = null;
  for (;;) {
    const d = await gql(`query($q: String!, $after: String) { search(type: ISSUE, query: $q, first: 100, after: $after) {
      issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${PR_FIELDS} } } } }`, { q, after });
    if (!after && d.search.issueCount > 1000 && from !== to) {
      const mid = new Date((Date.parse(from) + Date.parse(to)) / 2).toISOString().slice(0, 10);
      const next = new Date(Date.parse(mid) + 864e5).toISOString().slice(0, 10);
      return [...(await prsIn(full, from, mid)), ...(await prsIn(full, next, to))];
    }
    out.push(...d.search.nodes);
    if (!d.search.pageInfo.hasNextPage) return out;
    after = d.search.pageInfo.endCursor;
  }
}

// GraphQL nodes in the REST search shape lib/prs.js reads.
const asItem = (n) => ({
  number: n.number,
  user: n.author ? { login: n.author.login, type: n.author.__typename === 'Bot' ? 'Bot' : 'User' } : null,
  author_association: n.authorAssociation,
  state: n.state === 'OPEN' ? 'open' : 'closed',
  draft: n.isDraft,
  created_at: n.createdAt,
  closed_at: n.closedAt,
  pull_request: { merged_at: n.mergedAt },
  labels: n.labels.nodes,
  // People with push access seen on this PR (ignored by lib/prs.js).
  pushers: [n.mergedBy && n.mergedBy.login, ...n.reviews.nodes.filter((v) => v.authorCanPushToRepository && v.author).map((v) => v.author.login)].filter(Boolean),
});

const kind = (p, team) => (!p.user || p.user.type === 'Bot' || /\[bot\]$/i.test(p.user.login) ? 'bot'
  : ROLES.has(p.author_association) || team.has(p.user.login.toLowerCase()) ? 'team' : 'outside');

async function auditRepo(w, owner, repo) {
  const meta = await gql(`query($o: String!, $r: String!) { repository(owner: $o, name: $r) {
    nameWithOwner pullRequests(states: OPEN) { totalCount } } }`, { o: owner, r: repo });
  const full = meta.repository.nameWithOwner;
  // batsy, exactly as on a repo page that shows its open PR count.
  let reply;
  for (let attempt = 0; attempt < 3; attempt++) {
    await waitForLimits(w.store, 8, 8);
    w.seen.length = 0;
    reply = await w.send({ type: 'repoVerdict', owner, repo, openPrs: meta.repository.pullRequests.totalCount });
    const e = w.store[`${vm.runInContext('CACHE_PREFIXES.repo', w.ctx)}${owner}/${repo}`.toLowerCase()];
    if (reply.status === 'ok' && e && !e.partial) break;
    Object.keys(w.store).filter((k) => k.startsWith('repo:')).forEach((k) => delete w.store[k]);
    await sleep(65000);
  }
  if (reply.status !== 'ok') return { repo: full, error: reply.kind || reply.status };
  const entry = w.store[`${vm.runInContext('CACHE_PREFIXES.repo', w.ctx)}${owner}/${repo}`.toLowerCase()];
  if (entry.archived || entry.prsLocked) return { repo: full, batsy: { verdict: reply.verdict.state }, truth: { verdict: reply.verdict.state }, note: 'archived or locked: nothing to sample' };
  const { PREFLIGHT_CONFIG: CFG, PreflightPrs: P, PreflightVerdict: V } = w.ctx;
  const teamEntry = Object.entries(w.store).find(([k]) => k.startsWith('team:v1:'));
  const batsyTeam = new Set(teamEntry ? teamEntry[1].logins.concat(Object.keys(teamEntry[1].checked).filter((l) => teamEntry[1].checked[l])) : []);
  delete w.store[teamEntry && teamEntry[0]]; // one repo's team at a time

  // Every PR in batsy's two windows, same dates.
  const dates = P.searchDates(CFG, entry.fetchedAt);
  const truthWindows = [];
  for (const d of dates.windows) truthWindows.push({ ...d, data: { total_count: 0, items: (await prsIn(full, d.from, d.to)).map(asItem) } });
  truthWindows.forEach((t) => { t.data.total_count = t.data.items.length; });
  // The true team, in memory only: anyone who merged a PR or reviewed with push
  // access in the window, plus authors GitHub labels OWNER, MEMBER or COLLABORATOR.
  // Someone with push access who did neither in the window is still missed.
  const all = truthWindows.flatMap((t) => t.data.items);
  const nodesTeam = new Set([
    ...all.flatMap((p) => p.pushers),
    ...all.filter((p) => p.user && p.user.type !== 'Bot' && ROLES.has(p.author_association)).map((p) => p.user.login),
  ].map((l) => l.toLowerCase()));
  const team = { logins: [...nodesTeam] };

  const find = (test, order) => (w.seen.filter((s) => test(s.q) && (!order || s.order === order)).pop() || {}).data;
  const empty = { total_count: 0, items: [] };
  // Each window as batsy read it: newest 100 only, and newest plus oldest 100
  // (the spread, what batsy used here). Same replies, so the two compare fairly.
  const newestWindows = dates.windows.map((d) => ({ ...d, data: find((q) => q.includes(`created:${d.from}..${d.to}`), 'desc') || empty }));
  const batsyWindows = newestWindows.map((n) => {
    const oldest = find((q) => q.includes(`created:${n.from}..${n.to}`), 'asc');
    return oldest ? { ...n, data: P.spreadWindow(n.data, oldest), readBothEnds: true } : n;
  });
  const waiting = find((q) => q.includes('is:open draft:false')) || { total_count: 0, items: [] };
  const fbData = find((q) => q.includes('-author:') || (!q.includes('created:') && !q.includes('is:open')));
  const fallback = entry.fallback && fbData ? { data: fbData, excluded: entry.fallback.excluded } : null;

  // Labels inside batsy's sample: the same PRs, batsy's labels against the truth.
  const truthKind = new Map(truthWindows.flatMap((t) => t.data.items.map((p) => [p.number, kind(p, nodesTeam)])));
  const labels = { hiddenTeamAsOutside: 0, outsideAsTeam: 0, botMismatch: 0, checked: 0 };
  // Left out only because of the assignable list (GitHub's label alone says
  // outside), and how many of those the truth calls team.
  const assignable = { leftOutOnlyByList: 0, truthTeam: 0, authors: 0 };
  const listOnly = new Set(); // logins in memory only; the report keeps the count
  for (const p of batsyWindows.flatMap((b) => b.data.items)) {
    const t = truthKind.get(p.number);
    if (!t) continue;
    const b = kind(p, batsyTeam);
    labels.checked++;
    if (b === 'outside' && t === 'team') labels.hiddenTeamAsOutside++;
    else if (b === 'team' && t === 'outside') labels.outsideAsTeam++;
    else if ((b === 'bot') !== (t === 'bot')) labels.botMismatch++;
    if (b === 'team' && kind(p, new Set()) === 'outside') {
      assignable.leftOutOnlyByList++;
      listOnly.add(p.user.login.toLowerCase());
      if (t === 'team') assignable.truthTeam++;
    }
  }
  assignable.authors = listOnly.size;
  // Merge share per week of the window, true labels, for the whole window and
  // for batsy's sample: shows whether the sampled days were unusual.
  const start = Date.parse(dates.windows[dates.windows.length - 1].from);
  const weekly = (items) => {
    const weeks = [];
    for (const p of items) {
      if (kind(p, nodesTeam) !== 'outside' || (p.state === 'open' && p.draft)) continue;
      const i = Math.floor((Date.parse(p.created_at) - start) / (7 * 864e5));
      const w = (weeks[i] = weeks[i] || { merged: 0, judged: 0 });
      w.judged++;
      if ((p.pull_request && p.pull_request.merged_at) || p.merged_at) w.merged++;
    }
    return weeks;
  };
  const allWeeks = weekly(truthWindows.flatMap((t) => t.data.items));
  const sampleWeeks = weekly(batsyWindows.flatMap((b) => b.data.items));
  const newestWeeks = weekly(newestWindows.flatMap((b) => b.data.items));
  const zero = { merged: 0, judged: 0 };
  // Every week from the window start, empty ones included (weekly() leaves holes).
  const weeks = Array.from({ length: Math.max(allWeeks.length, sampleWeeks.length) }, (_, i) => ({ from: new Date(start + i * 7 * 864e5).toISOString().slice(0, 10), window: allWeeks[i] || zero, sample: sampleWeeks[i] || zero, newestOnly: newestWeeks[i] || zero }));
  const sampleTrue = P.summarizeSearches(batsyWindows, waiting, CFG, entry.fetchedAt, team, fallback);
  const newestTrue = P.summarizeSearches(newestWindows, waiting, CFG, entry.fetchedAt, team, fallback);
  // batsy's own answer had it read only the newest 100 (spreadSample off).
  const newestBatsy = P.summarizeSearches(newestWindows, waiting, CFG, entry.fetchedAt, { logins: [...batsyTeam] }, entry.fallback ? fallback : null);
  const newestVerdict = V.computeVerdict({ ...entry, ...newestBatsy }, CFG, entry.fetchedAt, meta.repository.pullRequests.totalCount);
  const spread = batsyWindows.some((b) => b.readBothEnds);
  const windowNeedsFb = P.countedOutside(P.summarizeSearches(truthWindows, waiting, CFG, entry.fetchedAt, team).summary, false) < CFG.minOutsidePrs;
  const windowTrue = P.summarizeSearches(truthWindows, waiting, CFG, entry.fetchedAt, team, windowNeedsFb ? fallback : null);
  const truthVerdict = V.computeVerdict({ ...entry, ...windowTrue }, CFG, entry.fetchedAt, meta.repository.pullRequests.totalCount);
  const counts = (s) => ({ merged: s.summary.mergedOutside, judged: s.summary.judgedOutside });
  return {
    repo: full,
    batsy: { verdict: reply.verdict.state, ...counts(entry) },
    sampleTrueLabels: counts(sampleTrue),
    spread,
    newestOnly: { verdict: newestVerdict.state, ...counts(newestBatsy), trueLabels: counts(newestTrue) },
    truth: { verdict: truthVerdict.state, ...counts(windowTrue), prsInWindow: truthWindows.reduce((n, t) => n + t.data.items.length, 0) },
    labels,
    assignable,
    weeks,
  };
}

const pct = (c) => (c.judged ? Math.round((100 * c.merged) / c.judged) : null);

async function main() {
  const repos = process.argv.slice(2);
  if (!process.env.BATSY_AUDIT_TOKEN) {
    console.error('BATSY_AUDIT_TOKEN is not set. The truth side needs your read-only token; set it in this PowerShell window and run again. Nothing was fetched.');
    process.exitCode = 1;
    return;
  }
  if (!repos.length || repos.some((r) => !/^[\w.-]+\/[\w.-]+$/.test(r))) {
    console.error('Usage: node tools/audit.js owner/repo [owner/repo ...]');
    process.exitCode = 1;
    return;
  }
  await run(repos, path.join(ROOT, 'dist'));
}

// outDir: where the counts-only report goes (dist/ is git-ignored).
async function run(repos, outDir, log = console.log) {
  // Stop early if GitHub lacks the fields the team truth relies on.
  const schema = await gql('{ pr: __type(name: "PullRequest") { fields { name } } review: __type(name: "PullRequestReview") { fields { name } } }');
  const has = (t, f) => !!schema[t] && schema[t].fields.some((x) => x.name === f);
  const missing = [['pr', 'mergedBy', 'PullRequest.mergedBy'], ['review', 'authorCanPushToRepository', 'PullRequestReview.authorCanPushToRepository']].filter(([t, f]) => !has(t, f)).map(([, , n]) => n);
  if (missing.length) throw new Error(`GraphQL has no ${missing.join(' or ')}: the team truth needs another source. Nothing was audited.`);
  const w = startWorker();
  const rows = [];
  for (const r of repos) {
    console.error(`auditing ${r}`);
    const [owner, repo] = r.split('/');
    try { rows.push(await auditRepo(w, owner, repo)); } catch (e) { rows.push({ repo: r, error: e.message }); }
  }
  const ok = rows.filter((x) => x.batsy && x.batsy.verdict && x.truth && x.truth.verdict);
  const gaps = ok.filter((x) => x.sampleTrueLabels).map((x) => ({ repo: x.repo, gap: Math.abs(pct(x.sampleTrueLabels) - pct(x.truth)) })).filter((g) => Number.isFinite(g.gap));
  const worst = gaps.sort((a, b) => b.gap - a.gap)[0] || null;
  // Where the spread read more PRs: the true-label gap to the whole window, both ways.
  const gapOf = (c, x) => Math.abs(pct(c) - pct(x.truth));
  const spreadEffect = {
    gaps: ok.filter((x) => x.spread).map((x) => ({ repo: x.repo, newestOnly: gapOf(x.newestOnly.trueLabels, x), spread: gapOf(x.sampleTrueLabels, x) })),
    verdictMatchedNewestOnly: ok.filter((x) => (x.newestOnly ? x.newestOnly.verdict : x.batsy.verdict) === x.truth.verdict).length,
  };
  const report = {
    ranAt: new Date().toISOString(),
    note: 'Counts only. weeks = merge share per week of the window (true labels), for the whole window, for batsy\'s sample (newest plus oldest 100 of a capped window) and for the newest 100 only. batsy = its own code without a token. sampleTrueLabels = the PRs batsy sampled, with true team and bot labels. truth = every PR in the same two windows. labels = label errors inside the sample; the sample gap is sampleTrueLabels against truth.',
    limit: 'True team = anyone who merged a PR or reviewed with push access in the window, plus authors GitHub labels OWNER, MEMBER or COLLABORATOR. Someone with push access who never merged or reviewed in the window is still missed, so label errors can be undercounted.',
    summary: { repos: rows.length, compared: ok.length, verdictMatched: ok.filter((x) => x.batsy.verdict === x.truth.verdict).length, largestSampleGapPoints: worst, spreadEffect },
    rows,
  };
  fs.mkdirSync(outDir, { recursive: true });
  // The time is in the name (UTC), and an existing file is never replaced.
  const base = path.join(outDir, `audit-${report.ranAt.slice(0, 16).replace('T', '-').replace(':', '')}`);
  let out = `${base}.json`;
  for (let i = 2; fs.existsSync(out); i++) out = `${base}-${i}.json`;
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  for (const x of rows) {
    if (x.error) { log(`${x.repo}: error (${x.error})`); continue; }
    if (!x.labels) { log(`${x.repo}: ${x.batsy.verdict} (${x.note})`); continue; }
    log(`${x.repo}: batsy ${x.batsy.verdict} ${x.batsy.merged}/${x.batsy.judged} | same PRs, true labels ${x.sampleTrueLabels.merged}/${x.sampleTrueLabels.judged} | newest only ${x.newestOnly.verdict} ${x.newestOnly.merged}/${x.newestOnly.judged} (true labels ${x.newestOnly.trueLabels.merged}/${x.newestOnly.trueLabels.judged}) | whole window ${x.truth.verdict} ${x.truth.merged}/${x.truth.judged} of ${x.truth.prsInWindow} PRs | label errors: ${x.labels.hiddenTeamAsOutside} team as outside, ${x.labels.outsideAsTeam} outside as team, ${x.labels.botMismatch} bot, of ${x.labels.checked} | left out only by the assignable list: ${x.assignable.leftOutOnlyByList}, of which true team: ${x.assignable.truthTeam}, by ${x.assignable.authors} people`);
  }
  log(`Verdict matched on ${report.summary.verdictMatched} of ${ok.length} repos with the spread, ${spreadEffect.verdictMatchedNewestOnly} with the newest 100 only. Largest sample gap: ${worst ? `${worst.gap} points (${worst.repo})` : 'n/a'}. Saved ${path.relative(ROOT, out)}`);
  log(`Limit: ${report.limit}`);
  return report;
}

// exitCode, not process.exit(): exiting with fetches still open crashes Node on Windows.
if (require.main === module) main().catch((e) => { console.error(e.message); process.exitCode = 1; });
else module.exports = { run, opts };
