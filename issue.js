// Issue-page lookup for the background worker (loaded by background.js).
// Uses the worker's shared helpers: ghFetch, checkBudget, hasBudget, cachedLookup, CFG.
// Bump CACHE_PREFIXES.issue in background.js when the cached facts change shape.
//
// Call budget per issue:
//   hourly limit: 1 (issue) + 1 (timeline, only if open and unassigned)
//                 + 1 (newest timeline page, only for issues with 100+ events)
//   search limit: 1 (PRs mentioning the issue, only if no open PR is known yet)

// The timeline is oldest-first, so on long issues the newest events (recent
// claims) are on the last page. Read page 1, and the last page if there is one.
async function readTimeline(base) {
  const first = await ghFetch(`${base}/timeline?per_page=100`);
  if (!first.hasNext) return { events: first.data, truncated: false };
  if (first.lastPath && (await hasBudget(1))) {
    try {
      const last = await ghFetch(first.lastPath);
      // With exactly two pages nothing is skipped.
      const skipped = !/[?&]page=2(&|$)/.test(first.lastPath);
      return { events: first.data.concat(last.data), truncated: skipped ? 'middle' : false };
    } catch {
      // The extra page is a bonus; without it we still have the oldest 100.
    }
  }
  return { events: first.data, truncated: true };
}

// GitHub search finds PRs the timeline leaves out (e.g. from blocked accounts).
// It has its own per-minute limit; if it fails, the timeline's count stands.
async function searchPrs(owner, repo, number) {
  if (!(await hasBudget(1, 'rateSearch'))) return null;
  try {
    const q = encodeURIComponent(`repo:${owner}/${repo} is:pr ${number}`);
    return (await ghFetch(`/search/issues?q=${q}&per_page=100`)).data;
  } catch {
    return null;
  }
}

async function refreshIssue(owner, repo, number) {
  let entry;
  try {
    await checkBudget(2);
    const full = `${owner}/${repo}`;
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`;
    const { data: issue } = await ghFetch(base);
    // The issues API also returns PRs; the issue line is for issues only.
    if (issue.pull_request) throw new ApiError('gone');

    let facts;
    // Closed or assigned already decides the line (levels 1-2): no more calls.
    if (issue.state !== 'open' || (issue.assignees || []).length > 0) {
      facts = PreflightClaims.extractIssueFacts(issue, [], CFG, { repo: full });
    } else {
      const { events, truncated } = await readTimeline(base);
      facts = PreflightClaims.extractIssueFacts(issue, events, CFG, { repo: full, truncated });
      // An open PR already decides the line (level 3), so search only if none is known.
      if (!facts.prs.some((p) => p.open)) {
        facts = PreflightClaims.addSearchResults(facts, await searchPrs(owner, repo, number), { repo: full, number });
      }
    }
    entry = { fetchedAt: Date.now(), facts };
  } catch (e) {
    if (e.kind !== 'gone') throw e;
    entry = { fetchedAt: Date.now(), gone: true };
  }
  return entry;
}

function getIssueStatus(owner, repo, number, viewer) {
  const key = `${CACHE_PREFIXES.issue}${owner}/${repo}#${number}`.toLowerCase();
  // The viewer only shapes the reply ("Your PR"); the cached facts are the same for everyone.
  return cachedLookup(key, CFG.issueCacheMs, () => refreshIssue(owner, repo, number), (entry, now) =>
    entry.gone
      ? { status: 'gone' }
      : { status: 'ok', fetchedAt: entry.fetchedAt, issue: PreflightClaims.issueStatus(entry.facts, CFG, now, viewer) },
  );
}
