# batsy privacy policy

Last updated: 3 December 2026

batsy is a browser extension that shows whether a GitHub repository accepts
pull requests from outside contributors. It has no server and no account.
The extension's author receives no data from it at all.

## What batsy reads

- **The address of the GitHub page you're on**, to tell which repo or issue
  you're looking at. It's used inside your browser only.
- **Numbers GitHub shows on the page**: the open pull request count in the
  repo's tabs. That count is used inside your browser only.
- **Your GitHub username, if you're signed in.** GitHub puts it in the page
  (`<meta name="user-login">`). batsy uses it only to say "Your PR" instead of
  "A PR". It is never stored and never sent anywhere.

## What batsy sends, and to whom

batsy only sends requests to **GitHub's public API** (`api.github.com`) to read
public information about the repo or issue you're viewing:

- the repo's details, three searches of its pull requests (two samples by when they were opened, and the ones still open after 30 days), and its open pull request count;
- on an issue page: the issue, its timeline, and a search for pull requests that mention it.

These requests carry **no cookies, no login and no token**. GitHub sees them the
way it sees any visitor's request: it can see your IP address and which public
repo was asked about. That's GitHub's normal operation, governed by
[GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

batsy sends nothing to anyone else. There are **no analytics, no tracking,
no advertising and no remote logging**.

## What batsy stores

Results (verdicts and the counts behind them) and GitHub's rate-limit numbers
are kept in your browser's extension storage (`chrome.storage.local`), on your
computer only. Repo results are refreshed after 24 hours and issue results after
1 hour. Entries older than 7 days are deleted automatically.

To delete everything, remove the extension from `chrome://extensions`.

## Permissions

- `storage`: to keep the results above on your computer.
- Running on `https://github.com/*`: to draw the badge on GitHub pages. batsy
  does nothing on any other site.

## Contact

Questions or concerns: open an issue in this project's GitHub repository.
