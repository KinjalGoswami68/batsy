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
| ✓ Open to outside PRs | At least half of recent outside PRs were merged. |
| ◐ Selective about outside PRs | Some get merged (20 to 50%). |
| ✕ Hard to get a PR merged here | Fewer than 1 in 5 get merged. |
| ◷ Slow to review | Most recent outside PRs are still waiting for a decision. |
| ◌ Quiet lately | No outside PR has been merged for 6 months. |
| ⊗ Closed to outside PRs | The repo's settings let only collaborators open PRs. |
| ⊘ Archived | The repo is read-only. |
| ? Not enough outside PRs to judge | Fewer than 10 to go on. |

Most lines show their evidence, for example "Selective about outside PRs · 15 of 45
merged · 17 still waiting". Archived and Closed show only the headline.

Click the line, or press Enter on it, to see the details. Depending on the repo,
these can include what "outside PRs" means, when those PRs were opened, how long
merges typically took, the repo's total open PRs and how many different people got
PRs merged. It always includes one suggested next step.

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

## How the numbers work

| Term | What it means |
|---|---|
| Outside PR | A pull request whose author is not an owner, member or collaborator of the repo, and is not a bot. |
| Sample | The 100 newest PRs that were opened at least 30 days ago. |
| Still waiting | Open PRs in that sample. They count as not merged. |

Why 30 days: a PR that is still open after two weeks is normal, and after a
month it means something. Newer PRs haven't had a fair chance yet. Counting
only the new ones that closed fast would make busy repos look quicker than
they are.

Known limitation: organisation members who keep their membership private look
like outsiders to GitHub's API, so batsy counts them as outsiders.

All thresholds are in [`config.js`](config.js).

## Not yet tested

This is an early release. These have not been checked by hand in Chrome yet:

- GitHub's light theme. The dark theme has been checked.
- What happens when GitHub can't be reached and you click "Try again".

If something looks wrong, please open an issue.

## Privacy

batsy has no server and tracks nothing. Full details are in
[PRIVACY.md](PRIVACY.md). In short:

- It only talks to GitHub's public API (`api.github.com`). It doesn't use cookies or a login.
- Results are saved on your computer only.
- If you're signed in to GitHub, batsy reads your username from the page so it
  can say "Your PR". The username is never stored or sent anywhere.

## Permissions

| Permission | Why |
|---|---|
| `storage` | Saves results on your computer so repeat visits cost no API calls. |
| Content script on `https://github.com/*` | Draws the badge on GitHub pages. It does nothing on other sites. |

No host permissions are needed, because GitHub's API lets any site or
extension read public data.

## GitHub's free limits

Without signing in, GitHub allows 60 API requests per hour and 10 search
requests per minute, per internet connection. batsy uses about 2 per repo per
day and 1 to 4 per issue per hour. Before it reaches the limit it stops and tells you when the limit resets. If it has
a saved result for that repo, it shows that too.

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
