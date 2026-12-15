// PR-page lookup for the background worker (loaded by background.js after
// issue.js): "Your PR tracker".
//
// Calls per PR page, cached 1 hour:
//   not signed in, or the header shows another author: 0 (content.js doesn't ask)
//   header unreadable and not the author: 1 (the PR)
//   own open PR: 2 (the PR, its timeline), 3 on PRs with 100+ events,
//     0 searches,
//     plus the repo verdict if it isn't cached (24 hours)
//   contributor context (viewer on the saved team list, not the author):
//     the PR (shared with the above) + 2 searches, cached 1 hour; 0 searches
//     when the PR is merged or closed, or its author is a maintainer or on the team
//   merged PR (the header says "merged N commits into"): 0 (content.js doesn't ask)

// The author's public PR counts. Only the counts are kept, 1 hour.
async function getContext(owner, repo, number, facts) {
  const key = `${CACHE_PREFIXES.who}${owner}/${repo}#${number}`.toLowerCase();
  const { [key]: cached } = await chrome.storage.local.get(key);
  if (cached && Date.now() - cached.fetchedAt < CFG.issueCacheMs) return cached.counts;
  const login = facts.author;
  if (!login || facts.authorIsBot || !/^[a-z0-9-]{1,39}$/i.test(login)) return null;
  const { [`${CACHE_PREFIXES.repo}${owner}/${repo}`.toLowerCase()]: r } = await chrome.storage.local.get(`${CACHE_PREFIXES.repo}${owner}/${repo}`.toLowerCase());
  const full = (r && r.fullName) || `${owner}/${repo}`;
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  try {
    const here = await searchPullRequests(`repo:${full} is:pr author:${login}`, 'desc', 100);
    const week = await searchPullRequests(`is:pr author:${login} created:>=${since}`, 'desc', 1);
    const counts = PreflightMyPr.contextCounts(here.items, here.total_count, number, facts.createdAt, week.total_count);
    await chrome.storage.local.set({ [key]: { fetchedAt: Date.now(), counts } });
    return counts;
  } catch {
    return null; // any call failed: no line
  }
}

async function refreshPr(owner, repo, number, viewer, team = []) {
  await checkBudget(1);
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`;
  let issue;
  try {
    ({ data: issue } = await ghFetch(base));
  } catch (e) {
    if (e.kind === 'gone') return { fetchedAt: Date.now(), gone: true };
    throw e;
  }
  if (!issue.pull_request) return { fetchedAt: Date.now(), gone: true };
  let facts = PreflightMyPr.prFacts(issue);
  // The timeline only for a PR the tracker may speak about: saves a call for everyone else.
  if (PreflightMyPr.wantsTracker(facts, viewer, team)) {
    await checkBudget(1);
    facts = PreflightMyPr.prFacts(issue, (await readTimeline(base)).events);
  }
  return { fetchedAt: Date.now(), facts };
}

// What the tracker needs from the repo verdict (cached 24 hours), or null.
async function repoForTracker(owner, repo) {
  await getRepoVerdict(owner, repo, 0).catch(() => null);
  const key = `${CACHE_PREFIXES.repo}${owner}/${repo}`.toLowerCase();
  const { [key]: e } = await chrome.storage.local.get(key);
  if (!e || e.gone || !e.summary) return null;
  const s = e.summary;
  if (e.archived) return { archived: true };
  const teamPending = !!(e.team && e.team.error);
  return { archived: false, teamPending, merged: s.mergedOutside, judged: s.judgedOutside, median: s.medianDaysToMerge, evidence: e.evidence || null };
}

async function teamLogins(owner, repo) {
  const { [teamKey(owner, repo)]: t } = await chrome.storage.local.get(teamKey(owner, repo));
  return t ? t.logins.concat(Object.keys(t.checked || {}).filter((l) => t.checked[l])) : [];
}

// viewer: the signed-in username read from the page. It only shapes the reply:
// it's never cached and never sent to GitHub.
// checksFailing: true only when the page's merge box says checks failed.
// otherAuthor: the page header shows someone else wrote this PR.
async function getPrStatus(owner, repo, number, viewer, checksFailing = null, otherAuthor = false) {
  const team = await teamLogins(owner, repo);
  const onTeam = team.includes(viewer.toLowerCase());
  if (otherAuthor && !onTeam) return { status: 'gone' }; // 0 calls
  const key = `${CACHE_PREFIXES.pr}${owner}/${repo}#${number}`.toLowerCase();
  const { [key]: cached } = await chrome.storage.local.get(key);
  const now = Date.now();
  // A saved entry without the timeline is enough unless this viewer is its author.
  const fresh = cached && now - cached.fetchedAt < CFG.issueCacheMs && (cached.gone || cached.facts.timeline || !PreflightMyPr.wantsTracker(cached.facts, viewer, team));
  let entry = fresh ? cached : null;
  if (!entry) {
    if (!inFlight.has(key)) {
      const job = refreshPr(owner, repo, number, viewer, team).then(async (e) => (await chrome.storage.local.set({ [key]: e }), e));
      inFlight.set(key, job.finally(() => inFlight.delete(key)));
    }
    try {
      entry = await inFlight.get(key);
    } catch (e) {
      return { status: 'error', kind: e.kind || 'internal', resetAt: e.resetAt, httpStatus: e.status };
    }
  }
  if (entry.gone) return { status: 'gone' };
  const own = entry.facts.author && entry.facts.author.toLowerCase() === viewer.toLowerCase();
  if (onTeam && !own) {
    // Merged, closed, or the author is on the team: no line and no searches.
    if (!PreflightMyPr.wantsContext(entry.facts, viewer, team)) return { status: 'gone' };
    const counts = await getContext(owner, repo, number, entry.facts);
    const line = counts && PreflightMyPr.contextLine(counts);
    return line ? { status: 'ok', issue: line } : { status: 'gone' };
  }
  if (!PreflightMyPr.wantsTracker(entry.facts, viewer, team)) return { status: 'gone' };
  const repoInfo = await repoForTracker(owner, repo);
  const ctx = { viewer, teamLogins: team, teamPending: !repoInfo || repoInfo.teamPending, checksFailing, repo: repoInfo, now: Date.now() };
  const line = PreflightMyPr.trackerLine(entry.facts, ctx, CFG);
  return line ? { status: 'ok', issue: line } : { status: 'gone' };
}
