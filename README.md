# batsy

Website: https://batsy.pages.dev

Before you spend a weekend on a pull request, batsy tells you whether it is
likely to be looked at.

Open any public GitHub repo and batsy shows one line under the repo tabs. It
tells you whether pull requests from outside contributors get merged there and
what to do next. On an issue it also tells you whether someone has already
taken it.

You don't need an account or a token, and there's nothing to set up.

![batsy on the flask repo (dark theme): "Closed to outside PRs. Only collaborators can open them."](docs/screenshots/flask-closed.png)

![batsy on the pandas repo (dark theme) with its details panel open](docs/screenshots/pandas-panel.png)

## Install

### Microsoft Edge

Install batsy from the [Microsoft Edge Add-ons store](https://microsoftedge.microsoft.com/addons/detail/batsy/gojdmegbphhgajpcbbdelkhgalhdajol): open the link in Edge,
click "Get", then "Add extension". The store link only works in Microsoft Edge.

### Chrome

batsy isn't in the Chrome Web Store yet. To install it:

1. Download the zip from the [latest release](https://github.com/KinjalGoswami68/batsy/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on "Developer mode" (top right).
3. Click "Load unpacked" and choose the unzipped folder.
4. Open any public repo on GitHub, for example https://github.com/pandas-dev/pandas.

## What you'll see

### On a repo, its issues list, or an issue

| Line | What it means |
|---|---|
| ✓ Open to outside PRs | More than 56% of recent outside PRs were merged. |
| ◐ About half of outside PRs get merged | 44 to 56% were merged. Close to the line between Open and Selective, so batsy doesn't pick a side. |
| ◐ Selective about outside PRs | Some get merged (more than 26% and less than 44%). |
| ◐ About 1 in 5 outside PRs get merged | 14 to 26% were merged. Close to the line between Selective and Hard. |
| ✕ Hard to get a PR merged here | Fewer than 14% get merged. |
| ◐ Open in the past, not lately | Older outside PRs got merged, but none of the 3 or more opened in the last 4 months. |
| ◷ Slow to review | Most recent outside PRs are still waiting for a decision. |
| ◌ Quiet lately | No outside PR has been merged for 6 months, or there are too few recent outside PRs to judge and no code has been pushed for 6 months. |
| ⊗ Closed to outside PRs | The repo's settings let only collaborators open PRs. |
| ⊘ Archived | The repo is read-only. |
| ✓ ✕ ◐ Mostly merged so far, None merged so far, Mixed results so far | An early read from 3 to 9 outside PRs, tagged "limited data". More than half merged is "Mostly merged so far"; none merged (with most closed) is "None merged so far". |
| ? Only 2 outside PRs so far | 1 or 2 outside PRs: what happened to them, with no leaning. |
| ○ No outside PRs here yet | None found among every PR the repo has had. |
| ◌ No recent outside PRs | The newest outside PR is over a year old. Only the facts and its date. |
| ? Not judged yet | A small repo whose team list couldn't be fetched yet. Only the facts until batsy retries the team check. |

Most lines show their evidence, for example "Selective about outside PRs · 15 of 45
merged · 17 still waiting". Archived and Closed show only the headline.

Click the line, or press Enter on it, to open the panel. It answers a few
questions in plain words, leaving out any it has nothing to say about:

- "Worth your time?": Yes, Maybe, Probably not, No, Only if you can wait, or Can't tell yet, with one reason.
- "Track record": what happened to other people's outside PRs, for example "Out of 10 outside PRs, about 4 got merged, 3 are still waiting after a month, 3 were closed." It describes the past and doesn't predict your PR.
- "Wait time": how long merged PRs typically took, and how long open ones have waited when that's very long.
- "What gets merged": the label on at least half of the outside PRs merged here, for example "mostly bug (27 of 36)". Labels about a PR's state (size, needs review, awaiting review) are skipped. No line with fewer than 5 merges, a tie, no label on half, a team check still pending, or "Open in the past, not lately".
- "Activity": when code was last pushed, and, once you open the panel, a link to the CONTRIBUTING guide. Only what's found is mentioned.
- "Where to start": how many good first issues have no assignee and no linked PR, linking to that list on GitHub. Shown only when there's at least one.
- "Note": at most two things that matter most for this repo, such as the team writing most of the PRs, many PRs closed within an hour, spam or AI labels, a small sample, or a team check that is still pending.
- "Next step": always one.

The counts behind these (each window, long-open PRs, bots, regulars and team)
are under "Details", closed until you open it.

On the issues list there's also a link, "Show issues nobody has taken". It
opens GitHub's own search for open issues with no assignee and no linked PR.

### On an issue

One more line sits above the repo verdict. batsy shows the first of these that
applies:

1. The issue is closed.
2. It's assigned to someone.
3. A PR is already open for it. If the PR is yours and you're signed in, it says so.
4. Someone asked to take it in the last 30 days.
5. Someone asked long ago and no PR followed. Ask if it's still taken.
6. PRs for it were closed without merging. Read why first.
7. It looks free. Comment before you start.

### On your own pull request

When you're signed in and open a PR you wrote that is still open, one line says
where you stand. batsy never posts, comments or clicks anything. It shows the
first of these that applies:

1. The repo is archived, so the PR can't be merged.
2. It's a draft, and most maintainers wait until it's marked ready.
3. A maintainer asked for changes and you haven't replied since.
4. A maintainer approved it. Merging is up to them (from 14 days, it's fair to ask).
5. GitHub's merge box on the page says checks failed.
6. Review bots submitted reviews (not approvals) and you haven't replied since:
   check what they flagged before you ask a maintainer. Plain bot comments, like
   welcome or CLA messages, don't count. Bots never count as a maintainer's reply.
7. You commented less than a week ago and no maintainer has replied: give it a week.
8. You've commented twice or more since a maintainer last replied, over a week ago:
   try another channel the project lists, or move on.
9. How long you've waited against how long merged outside PRs here took. Up to
   twice that (and at least a week) is "still normal"; after that it's fair to
   ask politely. If very few outside PRs here were merged after waiting as long
   as you have, it says that instead. With too few merges to compare, it gives
   the wait alone, and from 14 days says it's fair to ask once. Past 60 days
   with too little history to compare, it suggests asking once whether the PR
   is still wanted, and says so when no maintainer has commented.

Rules 7 and 8 are skipped when the repo's team couldn't be checked, because a
hidden team member's reply could be missed. On PRs by maintainers, closed or merged PRs, and other people's PRs it shows
nothing.

### For maintainers: who opened this PR

If you're on a repo's team (batsy saw you in its team list on a repo page in the
last 7 days) and view an open PR from outside the team, one line gives public facts about the
author, for example "First PR to this repo. 0 merged here before. Opened 41 PRs
across GitHub in the last 7 days." Counts only: never a label or a score. It costs
1 request and 2 searches per PR, kept 1 hour, and is hidden if any of them fails.
Nothing shows on merged or closed PRs (the 7-day count would describe today,
not when the PR was made), or when the author is a maintainer or on the team
list; those cost no searches.

## How the numbers work

| Term | What it means |
|---|---|
| Outside PR | A pull request whose author is not an owner, member or collaborator of the repo, is not a bot, and is not on the team. |
| Team | People GitHub lets be assigned issues in the repo (one list, kept 7 days). Some of them show up as plain contributors, because their organisation membership is private, so without this check their PRs would count as outside. This list means "people with access to this repo", not "people who can merge": on some repos it includes people with triage access who can't merge, so a few real outside PRs are left out (see How accurate is it). The panel says how many team PRs were left out and how many of those only this list found ("Left out: 147 team PRs, 49 of them found only through GitHub's access list"), never who. |
| Regulars | Outside authors with 3 or more PRs in the sample. The panel gives their merge rate and everyone else's apart, since a regular's record says little about a newcomer's chances. |
| Sample | PRs opened 30 to 120 days ago, in two windows: 30 to 75 days ago and 75 to 120 days ago. GitHub returns at most 100 PRs per search, so when a window has more, batsy reads its 100 newest and its 100 oldest (two searches) and the panel names both stretches and how many PRs the window had. The verdict and "m of n merged" use both windows together. |
| Still waiting | Outside PRs in the two windows that are still open (not drafts). They count as not merged. Every count on the line comes from the windows, so the numbers add up. |
| Long-open PRs | A separate search counts every PR still open after 30 days, however old (GitHub's total), then checks the oldest 100 and says how many are from outside and how long they've waited. |
| Small sample | Added to the line when 10 to 29 outside PRs were judged. |
| Small repos | When the two windows hold fewer than 10 outside PRs (and neither hit the 100 cap), one more search fetches the repo's newest 100 PRs of any age, with no far limit. Only PRs 30+ days old are judged; younger ones are just reported. Below 10 there's never a percentage or an "out of 10" line, and the panel always says how far back the PRs go ("since March 2025"). |
| Track record | The same counts as the line, scaled to 10 and rounded so the parts add up to 10. A part that isn't zero but rounds to zero says "fewer than 1". When nothing was merged it gives the real counts instead ("105 were closed, 2 are still waiting"). Shown only when there are at least 10 outside PRs. |
| Clearly slow | Said in the line itself when merged PRs typically took 30 days or more ("typically 45 days to merge"), or when at least 5 outside PRs have been open over 30 days and they've typically waited 90 days or more ("38 open for months"). |

Why 30 days: a PR that is still open after two weeks is normal, and after a
month it means something. Newer PRs haven't had a fair chance yet. Counting
only the new ones that closed fast would make busy repos look quicker than
they are.

Known limitation: some team members can't be seen without signing in, so a few
may still count as outside.

If GitHub's team list can't be fetched (usually because the free hourly limit is
used up), the line is tagged "team check pending", and hovering it says when
batsy will try again. If regulars wrote more than half the PRs checked, they may
well be the team, so the verdict and the answers count everyone else instead.
batsy keeps a trimmed copy of that repo's PRs and, on a visit after GitHub's
limit resets, retries only the team list and recounts from the copy, without
searching again. The copy is deleted once the team list arrives.

All thresholds are in [`config.js`](config.js).

## How accurate is it

On 17 Dec 2026 I checked batsy against the full record on 32 repos. On each repo, batsy ran exactly as the extension does, without a token. Then a separate script, using my own token, read every pull request opened in the same window (31 to 120 days back), who really had push access, and what happened to each one.

- 28 repos had outside PRs to compare (3 have PRs locked, and batsy's own repo had none in the window). batsy's verdict matched the full count on 25 of them.
- Its merge share was on average 1.2 points from the full count, using the same PRs with correct labels. The largest gap was 7.0 points, on litellm.
- 161 of 7,614 sampled PRs (2.1%) had the wrong team or bot label. 117 were outside PRs counted as team, mostly through GitHub's assignable list (42 on scikit-learn). 38 were team PRs that looked like outside ones (26 on chroma). 6 were bot mix-ups.
- The 3 misses:
  - scikit-learn: "About 1 in 5" (34 of 210, 16%) against Selective (89 of 308, 29%). 42 of the sampled PRs came from 2 people on the assignable list, whom batsy treated as the team, though neither merged or reviewed with push access in the window. Counted as outside, the same PRs give 29%.
  - httpx: "Quiet lately" against Slow. Only 8 PRs were opened in the window. 5 merged ones came from 1 person on the assignable list; batsy counted them as team, so it saw no recent outside merge.
  - litellm: Selective (35 of 133, 26.3%) against "About 1 in 5" (656 of 3,855, 17%). 12,229 PRs were opened in the window and batsy reads at most 400. The sample alone was 7 points high, and 10 wrong labels pushed it just past the 26% top of the "About 1 in 5" band.

### Reading both ends of a busy window

GitHub's search returns at most 100 PRs per window. Until 0.5.2 batsy read only the newest 100, so on a busy repo it saw just the last few days of each window. Now, when a window holds more than 100, it also reads the oldest 100. The same audit measured both ways, from the same replies:

| | Newest 100 only | Newest and oldest 100 |
|---|---|---|
| Verdict matched (28 repos) | 24 | 25 |
| Average gap to the full count (20 repos with a capped window) | 4.0 points | 1.2 points |
| Largest gap | 21.6 points (litellm) | 7.0 points (litellm) |

- The gap got smaller on 12 of the 20 repos, larger on 2 (vscode 5.4 to 6.1, django 0.9 to 1.6) and stayed about the same on 6.
- The verdict it fixed was pandas: 28 of 55 merged from the newest PRs only (51%, "About half"), 53 of 121 reading both ends (43.8%, just under the "About half" band, so Selective), against 241 of 601 (40%, Selective) in the full window.
- On the very busiest repos batsy still reads a slice. On pandas, godot, vscode and litellm, both ends together covered only 3 to 5 of each window's 13 weeks (the newest 100 alone: 2 or 3). litellm's 7-point gap comes from that.
- It costs up to 2 more searches per repo page, out of GitHub's 10 free searches a minute.

Limits: one day, 28 comparable repos, all picked by me, not at random. The full count can still miss someone with push access who didn't merge or review in that window, so label errors can be undercounted. The scikit-learn and httpx misses depend on this: if those people really do have access, batsy's label was right there.

Three changes came from the earlier audits: near the 50% and 20% lines the headline says "About half" or "About 1 in 5" instead of picking a side; the team is described as "people with access to this repo", since that list can include people who can't merge; and on busy repos, where batsy reads less than a quarter of the recent PRs, a note says the share can be several points off.

## Not yet tested

This is an early release. These have not been checked by hand in Chrome yet:

- GitHub's light theme. The dark theme has been checked.
- What happens when GitHub can't be reached and you click "Try again".
- The pull request line: how GitHub's header shows the author was checked on a
  signed-out page only.

If something looks wrong, please open an issue.

## Privacy

batsy has no server and tracks nothing. Full details are in
[PRIVACY.md](PRIVACY.md). In short:

- It only talks to GitHub's public API (`api.github.com`). It doesn't use cookies or a login.
- Results are saved on your computer only. That includes each repo's team list
  (usernames from GitHub), used only to leave their PRs out of the counts.
- If you're signed in to GitHub, batsy reads your username from the page so it
  can say "Your PR". It never sends it anywhere. GitHub's public data kept on
  your computer (issue details for 1 hour, team lists for 7 days) can include
  your username, for example when you're assigned to an issue.

## Permissions

| Permission | Why |
|---|---|
| `storage` | Saves results on your computer so repeat visits cost no API calls. |
| Content script on `https://github.com/*` | Draws the badge on GitHub pages. It does nothing on other sites. |

No host permissions are needed, because GitHub's API lets any site or
extension read public data.

## GitHub's free limits

Without signing in, GitHub allows 60 API requests per hour and 10 search
requests per minute, per internet connection. For each repo, once a day, batsy
uses 1 API request plus 3 searches (5 on busy repos, where a window holds more than 100 PRs and is read from both ends), and 1 more request once a week for the team
list. On repos whose team list is longer than 100 people, it also checks up to 5
regular authors one by one (1 request each). Small repos (fewer than 10 outside
PRs in the two samples) get 1 more search reaching further back. Any repo, only if you open
the panel, gets 1 request and 1 search for its activity (a CONTRIBUTING file, good first issues). It keeps 2 searches spare, so in one minute it loads 2 quiet repos or 1 busy one
in full; the next shows what it got and fills in the rest on its own after the
limit resets. Repos you opened in the last day cost nothing. Issues use 1 to
4 per issue per hour. Before it reaches the limit it stops and tells you when the
limit resets; for the search limit, which resets within a minute, it tries again
on its own. If one of a repo's searches fails, the panel shows the others and
says which part is missing. If it has a saved result for that repo, it shows that too.

## Development

There is no build step and there are no dependencies. Tests use Node's
built-in runner and saved API responses, so they never touch the network:

```powershell
node --test
```

To build the release zip (extension files only, no tests):

```powershell
powershell -ExecutionPolicy Bypass -File tools/make-zip.ps1
```

MIT licence.
