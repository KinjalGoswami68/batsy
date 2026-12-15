// "Your PR tracker": one line on the signed-in user's
// own open PR. Pure functions, no browser APIs, so Node's tests can run them.
(function (root) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const ROLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
  const lower = (s) => (s || '').toLowerCase();
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  // Review bots and other apps: never a maintainer's reply, never the user's follow-up.
  const isBot = (u) => u.type === 'Bot' || /\[bot\]$/i.test(u.login || '');
  const took = (days) => (days < 1 ? 'less than a day' : `about ${plural(Math.round(days), 'day')}`);

  // The facts kept for 1 hour, from /issues/{n} and (own open PRs only) its
  // timeline. Usernames are GitHub's public ones; nothing else about people.
  function prFacts(issue, events = null) {
    const at = (s) => Date.parse(s);
    const ev = events || [];
    const ready = ev.filter((e) => e.event === 'ready_for_review').map((e) => at(e.created_at)).filter(Number.isFinite);
    return {
      state: issue.state,
      merged: !!(issue.pull_request && issue.pull_request.merged_at),
      draft: !!issue.draft,
      createdAt: at(issue.created_at),
      author: issue.user ? issue.user.login : null,
      authorIsBot: !!issue.user && issue.user.type === 'Bot',
      association: issue.author_association,
      timeline: !!events,
      readyAt: ready.length ? Math.max(...ready) : null,
      comments: ev.filter((e) => e.event === 'commented' && e.user).map((e) => ({ login: e.user.login, assoc: e.author_association, at: at(e.created_at), bot: isBot(e.user) })),
      // Seen live (pandas, Dec 2026): review states are lowercase ("approved",
      // "commented"). "changes_requested" is assumed; compared case-insensitively.
      reviews: ev
        .filter((e) => e.event === 'reviewed' && e.user)
        .map((e) => ({ login: e.user.login, assoc: e.author_association, at: at(e.submitted_at), state: lower(e.state), bot: isBot(e.user) })),
    };
  }

  const isOwn = (facts, viewer) => !!viewer && !!facts.author && lower(facts.author) === lower(viewer);
  // An open PR by the viewer that isn't from a maintainer: the only case with a line.
  function wantsTracker(facts, viewer, teamLogins = []) {
    if (!isOwn(facts, viewer) || facts.state !== 'open' || facts.merged) return false;
    return !ROLES.has(facts.association) && !teamLogins.includes(lower(viewer));
  }

  // Contributor context: open PRs from outside only. On a merged or
  // closed PR the 7-day count would describe today, not when the PR was made.
  function wantsContext(facts, viewer, teamLogins = []) {
    if (facts.state !== 'open' || facts.merged || !facts.author || facts.authorIsBot || isOwn(facts, viewer)) return false;
    return !ROLES.has(facts.association) && !teamLogins.includes(lower(facts.author));
  }

  // Rule 7c's evidence: of the outside PRs old enough to have had the full
  // follow window after day X, how many were still open at day X, and how many
  // of those were merged within the window. evidence: [ageDays, outcome, days].
  // Returns the hover text, null, or false when there are too few PRs to tell.
  function veryFew(evidence, wait, cfg) {
    if (!evidence) return false;
    const x = Math.min(wait, cfg.trackerMaxCheckDays);
    const f = cfg.trackerFollowWindowDays;
    const pool = evidence.filter(([age, o, d]) => age >= x + f && (o === 'o' || d > x));
    if (pool.length < cfg.trackerMinEvidence) return false;
    const merged = pool.filter(([, o, d]) => o === 'm' && d <= x + f).length;
    if (merged / pool.length > cfg.trackerVeryFewShare) return null;
    return `Of ${pool.length} outside PRs still open after ${x} days, ${merged} ${merged === 1 ? 'was' : 'were'} merged in the next ${f} days. Only PRs opened at least ${x + f} days ago are counted, so each had the full ${f} days.`;
  }

  // Rules 7a-8d: how long the user has waited against what's normal here.
  // repo: {merged, judged, median, evidence} from the repo verdict, or null.
  // replied: a maintainer commented or reviewed (null: unknown, team unchecked).
  function timing(facts, repo, cfg, now, replied = null) {
    const wait = Math.floor((now - (facts.readyAt || facts.createdAt)) / DAY_MS);
    const waited = wait < 1 ? "You've waited less than a day." : `You've waited ${plural(wait, 'day')}.`;
    const ask = wait >= cfg.trackerAskDays ? " It's fair to ask politely once." : '';
    if (!repo) {
      const note = "How long merged PRs here usually take didn't load. It fills in after GitHub's limit resets.";
      return { rule: '8d', text: `${waited}${ask}`, notes: [note] };
    }
    if (repo.merged === 0 && repo.judged >= cfg.minOutsidePrs) {
      return { rule: '8c', text: `${waited} None of the ${repo.judged} outside PRs batsy checked here was merged. Next step: Ask once whether it's wanted before doing more work.` };
    }
    if (repo.merged < cfg.minMergedForTime) {
      return { rule: wait >= cfg.trackerAskDays ? '8b' : '8a', text: `${waited} Too few outside PRs here were merged to say what's normal.${ask}` };
    }
    const normal = `Merged ones here took ${took(repo.median)}.`;
    const n = Math.max(2 * repo.median, cfg.trackerMinNormalDays);
    if (wait < n) return { rule: '7a', text: `${waited} ${normal} Still normal.` };
    // Checked only once the wait reaches N, so it never contradicts "Still normal".
    const hint = veryFew(repo.evidence, wait, cfg);
    if (hint) return { rule: '7c', text: `${waited} Very few outside PRs here were merged after waiting this long.`, hint };
    // A very long wait the evidence can't speak to: ask once, not "politely now".
    if (hint === false && wait > cfg.trackerLongWaitDays) {
      const none = replied === false ? 'No maintainer has commented yet. ' : '';
      return { rule: '7d', text: `${waited} ${normal} ${none}Ask once whether it's still wanted.` };
    }
    return { rule: '7b', text: `${waited} ${normal} It's fair to ask politely now.` };
  }

  // Rules 3-6b: what the conversation says. A reviewer or replier counts as a
  // maintainer by GitHub's association or the saved team list.
  function conversation(facts, ctx, cfg) {
    const me = lower(ctx.viewer);
    const team = ctx.teamLogins || [];
    const maint = (x) => !x.bot && lower(x.login) !== me && (ROLES.has(x.assoc) || team.includes(lower(x.login)));
    const age = (t) => Math.floor((ctx.now - t) / DAY_MS);
    const when = (t) => (age(t) < 1 ? 'today' : age(t) === 1 ? '1 day ago' : `${age(t)} days ago`);
    const mine = facts.comments.filter((c) => lower(c.login) === me);
    // The latest maintainer review that decided something; "commented" reviews don't.
    const decisive = facts.reviews
      .filter((r) => maint(r) && (r.state === 'approved' || r.state === 'changes_requested'))
      .sort((a, b) => a.at - b.at)
      .pop();
    if (decisive && decisive.state === 'changes_requested' && !mine.some((c) => c.at > decisive.at)) {
      return { rule: '3', text: `A maintainer asked for changes ${when(decisive.at)}. Once you've pushed fixes, reply to their comments so they know.` };
    }
    if (decisive && decisive.state === 'approved') {
      const nudge = age(decisive.at) >= cfg.trackerAskDays ? " It's fair to ask politely if anything else is needed." : '';
      return { rule: '4', text: `A maintainer approved this ${when(decisive.at)}. Merging is up to them now.${nudge}` };
    }
    // Only from GitHub's merge box on the page; when it isn't found, no claim either way.
    if (ctx.checksFailing === true) return { rule: '5', text: 'Some checks are failing. Fixing them first usually gets a faster review.' };
    // Bot reviews the user hasn't answered: their move, whatever the bots said.
    // Only submitted reviews: welcome and CLA bots post plain comments on every
    // PR. Approvals need no reply.
    const lastMine = mine.length ? Math.max(...mine.map((c) => c.at)) : 0;
    const bots = new Set(facts.reviews.filter((r) => r.bot && r.state !== 'approved' && r.at > lastMine).map((r) => lower(r.login)));
    if (bots.size) {
      return { rule: 'bots', text: `${plural(bots.size, 'review bot')} commented on this PR and there's no reply from you. Check what they flagged before you ask a maintainer.` };
    }
    // 6 and 6b say no maintainer replied: with the team unchecked a hidden
    // member's reply could be missed, so they're skipped.
    if (ctx.teamPending || !mine.length) return null;
    const replies = [...facts.comments, ...facts.reviews].filter(maint).map((x) => x.at);
    const lastReply = replies.length ? Math.max(...replies) : 0;
    const since = mine.filter((c) => c.at > lastReply);
    const last = Math.max(...mine.map((c) => c.at));
    if (last > lastReply && age(last) < cfg.trackerFollowUpWaitDays) {
      return { rule: '6', text: `You last commented ${when(last)}. Give it at least a week before asking again.` };
    }
    if (since.length >= 2 && age(last) > cfg.trackerFollowUpWaitDays) {
      return { rule: '6b', text: `You've commented ${since.length} times and no maintainer has replied yet. Try another channel the project lists, or move on.` };
    }
    return null;
  }

  // Whether a maintainer (not a bot) commented or reviewed; null when the team
  // couldn't be checked, since a hidden member's reply could be missed.
  function replied(facts, ctx) {
    if (ctx.teamPending) return null;
    const me = lower(ctx.viewer);
    const team = ctx.teamLogins || [];
    return [...facts.comments, ...facts.reviews].some((x) => !x.bot && lower(x.login) !== me && (ROLES.has(x.assoc) || team.includes(lower(x.login))));
  }

  /**
   * The tracker line, or null (rule 0: not the author, closed, or a maintainer).
   * ctx: {viewer, teamLogins, teamPending, checksFailing, repo: {archived, merged, judged, median, evidence} | null, now}
   * Returns {rule, level, parts, notes} in the issue line's shape.
   */
  function trackerLine(facts, ctx, cfg) {
    if (!wantsTracker(facts, ctx.viewer, ctx.teamLogins)) return null;
    let out;
    if (ctx.repo && ctx.repo.archived) out = { rule: '1', text: "This repo is archived, so your PR can't be merged." };
    else if (facts.draft) out = { rule: '2', text: "Your PR is a draft. Most maintainers wait until it's marked ready for review." };
    else out = conversation(facts, ctx, cfg) || timing(facts, ctx.repo, cfg, ctx.now, replied(facts, ctx));
    return {
      rule: out.rule,
      level: out.rule === '1' ? 1 : 'own',
      parts: [out.hint ? { text: out.text, hint: out.hint } : out.text],
      notes: out.notes || [],
    };
  }

  // Contributor context: public counts about a PR's
  // author, for the repo's team. Facts only: never a label, a score or a verdict.
  // items: the author's PRs in this repo (newest 100); total: GitHub's count of them.
  function contextCounts(items, total, number, createdAt, week) {
    const earlier = items.filter((p) => p.number !== number && Date.parse(p.created_at) < createdAt);
    const merged = earlier.filter((p) => p.pull_request && p.pull_request.merged_at).length;
    return { earlier: earlier.length, merged, atLeast: total > items.length, week };
  }

  function contextLine(c) {
    // More PRs than one search returns and none of them older: unknown, so no line.
    if (c.atLeast && c.earlier === 0) return null;
    const lead = c.atLeast ? 'At least ' : '';
    const here = c.earlier === 0 ? 'First PR to this repo.' : `${lead}${plural(c.earlier, 'earlier PR')} to this repo.`;
    const text = `${here} ${lead}${c.merged} merged here before. Opened ${plural(c.week, 'PR')} across GitHub in the last 7 days.`;
    return { rule: 'who', level: 'who', parts: [{ text, hint: "Public pull requests only, from GitHub's search." }], notes: [] };
  }

  const api = { prFacts, wantsTracker, wantsContext, trackerLine, veryFew, contextCounts, contextLine, ROLES };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightMyPr = api;
})(globalThis);
