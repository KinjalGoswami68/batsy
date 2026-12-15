// Content script: works out which repo (and issue) is on screen, asks the
// background worker about them, and keeps exactly one badge on the page.
// No network calls here.
(() => {
  'use strict';

  // Chrome can inject us twice (e.g. after an extension reload); one copy is enough.
  if (globalThis.__preflightLoaded) return;
  globalThis.__preflightLoaded = true;

  const ROOT_ID = 'preflight-root';
  const POLL_MS = 500;
  const CFG = globalThis.PREFLIGHT_CONFIG;
  const { parseGitHubUrl, findOpenPrCount } = globalThis.PreflightUrl;
  const { describeError, retryDelay, ago } = globalThis.PreflightVerdict;
  const Badge = globalThis.PreflightBadge;
  // Up to two worker fetches back to back, plus slack: past this, something is
  // wrong beyond a slow network, so stop waiting for good.
  const HARD_STOP_MS = 2 * CFG.fetchTimeoutMs + 5000;

  // Two independent slots: the repo verdict and (on issue pages) the issue line.
  // Each remembers which page it belongs to, the request that fills it, and
  // its current view. Kept here so GitHub wiping and us redrawing the badge
  // never costs another request. view === null: nothing to show.
  const slots = {
    repo: { key: null, msg: null, view: null, open: false, signsAsked: null },
    issue: { key: null, msg: null, view: null },
    pull: { key: null, msg: null, view: null },
  };
  let assets = null;

  function timeout(ms) {
    return new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('timeout'), { kind: 'timeout' })), ms));
  }

  // Message passing: we send the worker a small request object; it replies
  // with a plain object. Like an HTTP call, but inside the browser.
  async function ask(msg, ms) {
    try {
      return await Promise.race([chrome.runtime.sendMessage(msg), timeout(ms)]);
    } catch (e) {
      // After the extension is reloaded, this old copy of the script can't reach it.
      const invalidated = /context invalidated/i.test(e.message || '');
      throw Object.assign(e, { kind: e.kind || (invalidated ? 'extension' : 'internal') });
    }
  }

  function viewFromReply(reply) {
    if (reply.status === 'gone') return null; // missing, private, or a PR: show nothing
    if (reply.status === 'ok') return reply.verdict ? { kind: 'verdict', verdict: reply.verdict } : { kind: 'issue', issue: reply.issue };
    const text = describeError(reply.kind, { resetAt: reply.resetAt, status: reply.httpStatus });
    if (reply.cached) {
      const note = `${text} Showing the result saved ${ago(reply.cached.fetchedAt, Date.now())}.`;
      if (reply.cached.verdict) return { kind: 'verdict', verdict: reply.cached.verdict, note };
      return { kind: 'issue', issue: reply.cached.issue, note };
    }
    // No "Try again" for the search limit: batsy already retries by itself.
    return { kind: 'message', text, retry: reply.kind !== 'searchLimited' };
  }

  async function fill(name) {
    const slot = slots[name];
    const { key, msg } = slot;
    const stillHere = () => slot.key === key;
    // Rule 4: after 8 s, say we're still waiting instead of leaving a silent
    // placeholder. The request keeps going, and its answer replaces this message.
    const slow = setTimeout(() => {
      if (stillHere() && slot.view && slot.view.kind === 'loading') {
        slot.view = { kind: 'message', text: describeError('slow') };
        sync();
      }
    }, CFG.uiWaitMs);

    let view;
    let reply = null;
    try {
      reply = await ask(msg, HARD_STOP_MS);
      view = viewFromReply(reply);
    } catch (e) {
      view = { kind: 'message', text: describeError(e.kind), retry: true };
    } finally {
      clearTimeout(slow);
    }
    if (!stillHere()) return; // user moved on meanwhile
    // A quiet line that fails just stays hidden: it may not have been for this user at all.
    slot.view = slot.quiet && view && view.kind === 'message' ? null : view;
    sync();
    // The search limit resets within a minute: ask again just after it does,
    // keeping the current message (or saved result) on screen meanwhile.
    // Also when only some searches hit it: the verdict then carries retryAt.
    const limitedAt =
      reply && reply.status === 'error' && reply.kind === 'searchLimited'
        ? reply.resetAt
        : reply && reply.status === 'ok' && reply.verdict && reply.verdict.retryAt;
    if (limitedAt) {
      clearTimeout(slot.again);
      slot.again = setTimeout(() => {
        if (stillHere()) fill(name);
      }, retryDelay(limitedAt));
    }
  }

  // The signed-in username, which GitHub puts in a <meta> tag on every page
  // (empty when signed out). Read locally, only to say "Your PR".
  function viewerLogin() {
    const meta = document.querySelector('meta[name="user-login"]');
    return (meta && meta.content) || null;
  }

  // The repo's open PR count, from the tab data GitHub embeds in the page
  // (0 API calls). null if it isn't there; the worker then counts it itself.
  function pageOpenPrs(owner, repo) {
    for (const script of document.querySelectorAll('script[type="application/json"]')) {
      if (!script.textContent.includes('"id":"pull-requests"')) continue;
      try {
        const count = findOpenPrCount(JSON.parse(script.textContent), owner, repo);
        if (count !== null) return count;
      } catch {
        // not JSON we understand; keep looking
      }
    }
    return null;
  }

  // GitHub's own issue search: open, nobody assigned, no linked PR.
  function untakenIssuesLink(page) {
    const q = 'is:issue is:open no:assignee -linked:pr';
    return {
      href: `https://github.com/${page.owner}/${page.repo}/issues?q=${encodeURIComponent(q)}`,
      label: 'Show issues nobody has taken',
      title: "Open issues with no assignee and no linked pull request. Comments asking to take an issue aren't checked.",
    };
  }

  // The PR's author as GitHub's header shows it ("user wants to merge…"), or
  // null when the header can't be read. Only a pre-filter: every fact that
  // changes the line comes from the API.
  function headerAuthor() {
    for (const box of document.querySelectorAll('[class*="summaryContainer"]')) {
      if (!/wants to merge|merged \d+ commits? into/.test(box.textContent)) continue;
      const a = box.querySelector('a[href^="/"]');
      const login = a && a.getAttribute('href').slice(1);
      if (login && /^[a-z0-9-]{1,39}$/i.test(login) && a.textContent.trim() === login) return login;
    }
    return null;
  }

  // GitHub's merge box saying checks failed (rule 5). Only these exact
  // headings count, so a comment quoting them can't trigger it; not found
  // means no claim at all. Read at most every 5 s: PR pages can be big.
  const FAILED_CHECKS = /^(Some checks were not successful|All checks have failed)$/;
  let checksSeen = { at: 0, failing: false };
  function checksFailing() {
    if (Date.now() - checksSeen.at < 5000) return checksSeen.failing;
    const main = document.querySelector('main');
    const failing = !!main && [...main.querySelectorAll('h2, h3, h4, strong, span')].some((n) => n.childElementCount === 0 && FAILED_CHECKS.test(n.textContent.trim()));
    checksSeen = { at: Date.now(), failing };
    return failing;
  }

  // Point a slot at a page; only fetches when the page actually changed.
  // quiet: no placeholder while waiting (a PR line that may well be empty).
  function aim(name, key, msg, quiet = false) {
    const slot = slots[name];
    if (slot.key === key) return;
    Object.assign(slot, { key, msg, quiet, view: key && !quiet ? { kind: 'loading' } : null, open: false });
    if (key) fill(name);
  }

  // Small repos: signs of life cost 2 more calls, so they're fetched only when
  // someone opens the panel, once per repo. The verdict comes back with them and
  // is redrawn with the panel still open.
  function onPanelToggle(open) {
    const slot = slots.repo;
    slot.open = open;
    const v = slot.view;
    if (!open || !v || v.kind !== 'verdict' || !v.verdict.wantsSigns || slot.signsAsked === slot.key) return;
    slot.signsAsked = slot.key;
    slot.msg = { ...slot.msg, signs: true };
    fill('repo');
  }

  // "Try again": back to the placeholder (same height, so no page shift) and ask again.
  function retry() {
    for (const name of Object.keys(slots)) {
      const slot = slots[name];
      if (slot.view && slot.view.retry) {
        slot.view = { kind: 'loading' };
        fill(name);
      }
    }
    sync();
  }

  // Just under the repo tabs on repo, issues-list and issue pages; <main> as a fallback.
  function findAnchor() {
    return document.getElementById('repo-content-pjax-container') || document.querySelector('main');
  }

  // One host on the page, healthy and in place (see sync), or null.
  function placeHost(anchor) {
    const hosts = [...document.querySelectorAll(`#${ROOT_ID}`)];
    let host = hosts.shift() || null;
    hosts.forEach((h) => h.remove());
    if (host && (host.parentElement !== anchor || !host.shadowRoot)) {
      host.remove();
      host = null;
    }
    if (!host) {
      host = Badge.createHost(ROOT_ID);
      anchor.prepend(host);
    }
    return host;
  }

  // PR pages: the PR line alone, or nothing.
  function syncPull(pullKey) {
    const view = pullKey ? slots.pull.view : null;
    if (!view) return document.querySelectorAll(`#${ROOT_ID}`).forEach((h) => h.remove());
    const anchor = findAnchor();
    if (anchor) Badge.render(placeHost(anchor), null, view, assets, retry);
  }

  // Idempotent: makes the page match the URL, whatever state it was left in.
  // Safe to call as often as we like, which is what makes the cheap poll OK.
  function sync() {
    const page = parseGitHubUrl(location.href);
    const repoKey = page ? `${page.owner}/${page.repo}`.toLowerCase() : null;
    const issueKey = page && page.type === 'issue' ? `${repoKey}#${page.number}` : null;
    // PR pages: only the PR line, and only when signed in. A header that shows
    // someone else as the author costs no calls, unless the viewer is on the
    // repo's saved team list (checked in the worker, from its cache).
    const isPull = !!page && page.type === 'pull';
    const viewer = isPull ? viewerLogin() : null;
    const author = viewer ? headerAuthor() : null;
    const ownGuess = !!author && author.toLowerCase() === viewer.toLowerCase();
    const pullKey = viewer ? `${repoKey}!${page.number}` : null;
    const failing = pullKey && slots.pull.view ? checksFailing() : false;
    aim('pull', pullKey, pullKey && { type: 'prStatus', owner: page.owner, repo: page.repo, number: page.number, viewer, checksFailing: failing, otherAuthor: !!author && !ownGuess }, !ownGuess);
    // The merge box loads late: ask again (from the cache, 0 calls) when it shows failed checks.
    if (pullKey && slots.pull.msg && slots.pull.msg.checksFailing !== failing) {
      slots.pull.msg = { ...slots.pull.msg, checksFailing: failing };
      fill('pull');
    }
    if (isPull) return syncPull(pullKey);
    aim('repo', repoKey, page && { type: 'repoVerdict', owner: page.owner, repo: page.repo, openPrs: pageOpenPrs(page.owner, page.repo) });
    aim('issue', issueKey, issueKey && { type: 'issueStatus', owner: page.owner, repo: page.repo, number: page.number, viewer: viewerLogin() });

    const hosts = [...document.querySelectorAll(`#${ROOT_ID}`)];
    // No repo verdict means a private/missing repo or not a repo page: show nothing.
    if (!slots.repo.view) {
      hosts.forEach((h) => h.remove());
      return;
    }

    const anchor = findAnchor();
    if (!anchor) return; // page still rendering; next tick will retry

    // Keep at most one badge, and only a healthy one in the right place.
    // Turbo's back/forward cache restores clones, and clones drop shadow roots.
    let host = hosts.shift() || null;
    hosts.forEach((h) => h.remove());
    if (host && (host.parentElement !== anchor || !host.shadowRoot)) {
      host.remove();
      host = null;
    }
    if (!host) {
      host = Badge.createHost(ROOT_ID);
      anchor.prepend(host);
    }
    // undefined = not an issue page; null = issue page but nothing to say (e.g. it's a PR).
    const extraLink = page.type === 'issues' ? untakenIssuesLink(page) : null;
    Badge.render(host, slots.repo.view, issueKey ? slots.issue.view : undefined, assets, retry, extraLink, { open: slots.repo.open, onToggle: onPanelToggle });
  }

  ask({ type: 'assets' }, CFG.uiWaitMs)
    .then((a) => {
      assets = a;
      sync();
    })
    .catch(() => {}); // without assets the badge still works, just unstyled

  // GitHub mixes Turbo navigation (fires turbo:load) with React apps like the
  // issues UI (fire nothing reliable). The poll also catches GitHub re-rendering
  // over our badge without a URL change.
  document.addEventListener('turbo:load', sync);
  window.addEventListener('popstate', sync);
  setInterval(() => {
    if (!document.hidden) sync(); // background tabs don't need work
  }, POLL_MS);
  sync();
})();
