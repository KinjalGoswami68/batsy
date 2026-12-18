# batsy privacy policy

Last updated: 18 December 2026

batsy is a browser extension that shows whether a GitHub repository accepts
pull requests from outside contributors. It has no server and no account.
The extension's author receives no data from it at all.

## What batsy reads

- **The address of the GitHub page you're on**, to tell which repo or issue
  you're looking at. It's used inside your browser only.
- **Numbers GitHub shows on the page**: the open pull request count in the
  repo's tabs. That count is used inside your browser only.
- **Your GitHub username, if you're signed in.** GitHub puts it in the page
  (`<meta name="user-login">`). batsy uses it only to tell whether a PR is
  yours, for example to say "Your PR" instead of "A PR", or to show how your
  own open pull request is doing. It is never sent
  anywhere. batsy doesn't save it on its own, but GitHub's public data that
  batsy keeps on your computer (issue and pull request details for 1 hour, a repo's team list
  for 7 days) can include your username, for example when you're assigned to
  an issue or opened a PR for it.

## What batsy sends, and to whom

batsy only sends requests to **GitHub's public API** (`api.github.com`) to read
public information about the repo or issue you're viewing:

- the repo's details, three searches of its pull requests (two samples by when they were opened, and the ones still open after 30 days), on small repos a fourth search for its newest pull requests of any age, and its open pull request count. That fourth search names the repo's team members and bots (public GitHub usernames batsy saw in the first searches) so their pull requests are left out;
- only when you open the panel: whether GitHub reports a CONTRIBUTING file, and a search counting open issues labelled "good first issue" with no assignee and no linked pull request;
- the repo's list of people who can be assigned issues (its team), and, when that list is longer than 100 people, up to 5 checks of single PR authors against it;
- on an issue page: the issue, its timeline, and a search for pull requests that mention it;
- on a pull request page, only when you're signed in and the page doesn't show someone else as its author: the pull request, and if it's your own open one, its timeline (comments, reviews and when it was marked ready);
- on a pull request page, only when you're on that repo's team list (saved from a visit to the repo page) and didn't write the pull request: two searches that name its author's public GitHub username, counting their pull requests to this repo and their public pull requests across GitHub in the last 7 days.

These requests carry **no cookies, no login and no token**. GitHub sees them the
way it sees any visitor's request: it can see your IP address and which public
repo was asked about. That's GitHub's normal operation, governed by
[GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

batsy sends nothing to anyone else. There are **no analytics, no tracking,
no advertising and no remote logging**.

## What batsy stores

Results (verdicts and the counts behind them) and GitHub's rate-limit numbers
are kept in your browser's extension storage (`chrome.storage.local`), on your
computer only. Repo results are refreshed after 24 hours, and issue and pull request results after
1 hour. A pull request result holds GitHub's public data about it, including
its author's username and the usernames of people who commented or reviewed.
For a pull request's author, batsy keeps only three counts (earlier pull requests to
the repo, how many were merged, pull requests opened in the last 7 days), for 1 hour,
and never any label or judgement about them. Entries older than 7 days are deleted automatically.

The team list holds the GitHub usernames GitHub returned for that repo. It is
stored the same way, on your computer only, refreshed after 7 days, and used
only to leave those people's pull requests out of the counts. batsy never shows
these names and never sends them anywhere.

If the team list can't be fetched, batsy keeps a trimmed copy of that repo's
public pull request data (authors' usernames, dates, states and labels) on your
computer, so it can recount later without searching again. The copy is deleted
as soon as the team list arrives, and with the rest of the entry otherwise.

To delete everything, remove the extension from `chrome://extensions`.

## Permissions

- `storage`: to keep the results above on your computer.
- Running on `https://github.com/*`: to draw the badge on GitHub pages. batsy
  does nothing on any other site.

## The website

This policy is about the extension. Its website, batsy.pages.dev, counts
visits with Cloudflare Web Analytics, to see how many visits it gets and
which of its addresses people opened (for example /in for a link in a post).
It uses no cookies, stores nothing in your browser and doesn't identify you.
The site is hosted on Cloudflare Pages, so Cloudflare sees each request the
way any web host does. The extension itself sends nothing to Cloudflare.

## Contact

Questions or concerns: open an issue in this project's GitHub repository.
