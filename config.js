// Every tunable number in one place. These are starting guesses from the brief;
// change them here, not in the code that uses them.
(function (root) {
  'use strict';

  const PREFLIGHT_CONFIG = Object.freeze({
    // Verdict thresholds, applied to outsider PRs only.
    openMergeRate: 0.5, // at or above: "Open to outside PRs"
    selectiveMergeRate: 0.2, // at or above (and below open): "Selective"
    // Within this of either line, the headline is the same on both sides ("About
    // half", "About 1 in 5"): the accuracy audit (Dec 2026) found samples up to
    // 6 points from the full count.
    borderlineBand: 0.06,
    minOutsidePrs: 10, // at or above: a full verdict. Below: the small-repo grades
    // Small repos (fewer than minOutsidePrs outside PRs, even after the fallback search):
    earlyReadMin: 3, // 3 to 9: an early read ("Mostly merged so far"); 1 or 2: facts only
    mostMergedShare: 0.6, // Open state: above this, "Most outside PRs here get merged"; else "About half"
    recentNoneMin: 3, // fallback used and the windows hold this many outside PRs, none merged: "Maybe"
    earlyOpenShare: 0.5, // more than this merged: "Mostly merged so far"
    fallbackSampleSize: 100, // the fallback search: newest PRs of any age (100 is GitHub's max)
    staleOutsideDays: 365, // newest outside PR older than this: facts and its date, no verdict
    // The fallback search leaves out authors the windows showed are surely not
    // outside (bots, maintainers, the team list), most PRs first. 10 terms and a
    // 234-character query were accepted live (Dec 2026); GitHub's documented cap is 256.
    maxExcludedAuthors: 10,
    maxSearchQueryLength: 250,
    // Activity (small repos only, fetched when the panel is opened): open
    // issues with any of these labels count as good first issues.
    goodFirstIssueLabels: ['good first issue', 'good-first-issue'],
    quietDays: 180, // no outsider merge for this long: "Quiet lately"

    // One API page; 100 is GitHub's maximum per_page.
    prSampleSize: 100,
    // Only PRs opened at least this many days ago are judged, whatever their
    // state. Younger ones haven't had a fair chance yet. Counting the young ones
    // that closed fast while dropping the young ones still open would make busy
    // repos look quick (survivorship bias). Open PRs this old count as "still waiting".
    // 30, not 14: a PR still open after 2 weeks is normal on healthy repos;
    // after a month it means something (decided Dec 2026 on pandas/fastapi/apap data).
    minPrAgeDays: 30,
    // Two search windows, each up to prSampleSize PRs: opened minPrAgeDays to
    // windowSplitDays ago, and windowSplitDays to maxPrAgeDays ago. One window
    // of 100 covers only days on busy repos; two reach further back for 1 more
    // search. A third search counts outside PRs still open after minPrAgeDays.
    windowSplitDays: 75,
    // A window with more PRs than one search returns is also read from its
    // oldest end (one more search), so the sample isn't only its newest days
    // (Dec 2026 audit, 20 capped repos: average gap to the full count 4.0
    // points from the newest 100 alone, 1.2 reading both ends). Off: it costs
    // 2 more of GitHub's 10 free searches a minute on every busy repo.
    spreadSample: false,
    maxPrAgeDays: 120,
    // "Clearly slow", said in the line itself, not only the panel. A merge that
    // typically takes a month is past the point where minPrAgeDays already calls
    // an open PR overdue. A typical wait of 3 months is more than the whole
    // 30-120 day range the windows look at. Dec 2026 data: merges took 7-8 days
    // (pandas, apap); open outside PRs had waited 52 (pandas), 63 (apap) and
    // 267 days (fastapi), so only fastapi is flagged.
    slowMergeDays: 30,
    slowWaitDays: 90,
    // A "typical" wait from 1-4 PRs would mislead (apap has 2), so below this
    // only the count and the longest wait are shown.
    minWaitingForTypical: 5,
    // If more than this share of judged PRs is still waiting (open, not closed),
    // the repo is "Slow to review" rather than judged on its merge rate.
    slowWaitingShare: 0.5,
    // Unmerged PRs closed this fast are reported as a fact in the panel.
    quickCloseMinutes: 60,
    // When more than this share of the sample was closed that fast, the next
    // step becomes "get a maintainer's yes first".
    quickCloseMajority: 0.5,
    // Below this many merged PRs, a "typical time to merge" isn't shown.
    minMergedForTime: 5,
    // A "regular contributor" has at least this many judged PRs in the sample.
    // The panel gives regulars' and everyone else's merge rates apart, since a
    // regular's record says little about a newcomer's chances.
    regularMinPrs: 3,
    // The team: people GitHub lists as assignable (1 call, up to 100 people).
    // Their association can read CONTRIBUTOR when their org membership is
    // private (godot, Dec 2026: 6 such people, 25 PRs), so they're left out.
    // When the list is longer than one page, up to this many regulars are
    // checked one by one instead (1 call each).
    maxTeamChecks: 5,
    // Fewer judged PRs than this: the line adds "small sample".
    smallSample: 30,
    // "Note" names quick closes when at least this share of the judged
    // outside PRs was closed within quickCloseMinutes (fastapi: 30 of 107).
    quickCloseWarnShare: 0.25,
    // "Note" shows at most this many things, most important first.
    maxWatchOuts: 2,
    // Below this share of the windows' PRs actually read, a Note says the share
    // can be off (pandas, Dec 2026 audit: 200 of 1,822 read, 11 points off).
    thinSampleShare: 0.25,
    // A label on unmerged outsider PRs is reported ("10 of these were labelled
    // rejected AI.") if its name contains one of these as a whole word
    // (case-insensitive) and it covers at least minLabelledPrs PRs. Topic labels
    // like "docs" are ignored on purpose: they say what a PR was, not why it closed.
    rejectLabelKeywords: ['reject', 'rejected', 'spam', 'invalid', 'wontfix', "won't fix", 'ai'],
    minLabelledPrs: 5,
    // "What gets merged": labels on merged outside PRs that say what state a PR
    // is in, not what kind of change it is, are never the answer (whole words).
    processLabelKeywords: ['size', 'status', 'needs', 'review', 'cla', 'dependencies', 'approved', 'lgtm', 'ready', 'merge', 'ci', 'backport', 'stale', 'triage', 'triaged', 'needs-triage', 'awaiting', 'blocked', 'priority', 'wip', 'maintainer'],

    // Issue page: a claim this recent is shown as "asked to take this N days ago".
    // Older, with no PR after it: "...and no PR followed. Ask if it's still taken."
    // (The brief says 14 days for the first; 14-30 days is treated the same way.)
    claimStaleDays: 30,
    // A comment by a non-maintainer containing any of these (lowercase, straight
    // apostrophes) counts as asking to take the issue. Quoted lines are ignored.
    claimPhrases: [
      'can i work on', 'could i work on', 'may i work on', 'can i take this', 'can i take it',
      "i'd like to work on", 'i would like to work on', 'i want to work on', "i'd love to work on",
      // Not "i'll take this" or "let me take this": they also match
      // "I'll take this into account" and "let me take this opportunity".
      "i'd like to take", 'i would like to take', 'happy to take this',
      'let me work on this', "i'll work on this",
      'i will work on this', "i'm working on this", 'i am working on this',
      'please assign', 'assign this to me', 'assign it to me', 'assign me',
    ],

    // Cache lifetimes (milliseconds).
    repoCacheMs: 24 * 60 * 60 * 1000,
    // Teams change slowly, so the assignable list is kept for a week.
    teamCacheMs: 7 * 24 * 60 * 60 * 1000,
    // A failed team call is tried again (that call only) when GitHub's hourly
    // limit resets; this is the wait only when the reset time isn't known.
    teamRetryMs: 10 * 60 * 1000,
    // A 404 is cached too, so private/missing repos don't burn a call on every visit.
    goneCacheMs: 60 * 60 * 1000,
    // Issues change faster than repo stats, so their status is kept for 1 hour.
    issueCacheMs: 60 * 60 * 1000,

    // Your PR tracker. "Normal" lasts until
    // max(2 x the median outside merge time, trackerMinNormalDays).
    trackerMinNormalDays: 7,
    trackerAskDays: 14, // from here the line adds "It's fair to ask politely once."
    trackerFollowUpWaitDays: 7, // rules 6 and 6b: a week between follow-ups
    // Rule 7c: of the outside PRs still open after min(wait, 60) days, at most
    // 10% merged in the next 30 days, counted over at least 10 PRs.
    trackerMaxCheckDays: 60,
    trackerFollowWindowDays: 30,
    trackerMinEvidence: 10,
    trackerVeryFewShare: 0.1,
    // Over this many days with too little 7c evidence: "Ask once whether it's still wanted."
    trackerLongWaitDays: 60,
    // Old entries still serve as a fallback while rate-limited, until this age.
    cacheKeepMs: 7 * 24 * 60 * 60 * 1000,

    // After this long the badge says GitHub is slow, but keeps waiting and
    // fills in the verdict on its own when it arrives (rule 4).
    uiWaitMs: 8000,
    // Each API request is abandoned after this long. The 100-PR response is
    // ~2 MB uncompressed, so slow connections need far more than 8 s. Kept
    // under 30 s because Chrome stops a worker waiting longer on a response.
    fetchTimeoutMs: 25000,
    // Stop this many calls short of GitHub's limit so we never hit zero.
    rateLimitReserve: 2,
  });

  if (typeof module === 'object' && module.exports) module.exports = PREFLIGHT_CONFIG;
  else root.PREFLIGHT_CONFIG = PREFLIGHT_CONFIG;
})(globalThis);
