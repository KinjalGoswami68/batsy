// Draws the badge. Only DOM work here: no network, no extension APIs.
// content.js decides *what* to show and hands it a "view" object.
(function (root) {
  'use strict';

  const OUTSIDE_TIP = "Pull requests from people who aren't maintainers of this repo.";
  const GLYPHS = { open: '✓', selective: '◐', hard: '✕', aboutHalf: '◐', aboutFifth: '◐', slow: '◷', quiet: '◌', archived: '⊘', locked: '⊗', notLately: '◐', earlyOpen: '✓', earlyHard: '✕', earlyMixed: '◐', few: '?', noneYet: '○', stale: '◌', partial: '?', pendingFacts: '?' };
  // Issue levels 1-7: closed, assigned, PR open, recent claim, stale claim,
  // PRs closed without merging, free. "own": the viewer's own PR is open,
  // which is news, not a warning, so it gets a neutral mark.
  // "who": facts about a PR's author for maintainers; muted, never a judgement.
  const ISSUE_GLYPHS = { 1: '⊘', 2: '!', 3: '!', 4: '!', 5: '?', 6: '!', 7: '✓', own: '●', who: 'ⓘ' };
  // Must match badge.css: .line min-height, and .unit's padding + border.
  const LINE_HEIGHT = 28;
  const UNIT_EXTRA = 2 * 4 + 2 * 1;
  // GitHub's own layout classes: same max width and side padding as the page
  // content, so the line lines up with it on every page type.
  const HOST_CLASSES = 'container-xl px-3 px-md-4 px-lg-5 mt-3';

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...children.filter((c) => c !== null && c !== undefined));
    return node;
  }

  /** Creates the host element. render() reserves its height before any data exists. */
  function createHost(id) {
    const host = el('div', { id, class: HOST_CLASSES });
    host.attachShadow({ mode: 'open' });
    return host;
  }

  // Wraps the words "outside PRs" in a span carrying the explanation tooltip.
  function headlineNode(text) {
    const hit = /outside PRs?/.exec(text);
    if (!hit) return el('span', { class: 'headline' }, text);
    const end = hit.index + hit[0].length;
    return el('span', { class: 'headline' }, text.slice(0, hit.index), el('span', { class: 'tip', title: OUTSIDE_TIP }, hit[0]), text.slice(end));
  }

  // A line or tag with hover text (mouse) and the same words for screen
  // readers, who don't get title tooltips reliably.
  function withHint(text, hint) {
    if (!hint) return text;
    return el('span', {}, el('span', { class: 'tip', title: hint }, text), el('span', { class: 'sr-only' }, ` (${hint})`));
  }

  // An answer line's words, with hover text on each part that has some, and links.
  function answerText(a) {
    return (a.parts || [a])
      .flatMap((p, i) => [i && p.glue !== '' ? ' ' : null, p.href ? el('a', { href: p.href, target: '_top' }, p.text) : withHint(p.text, p.hint)])
      .filter((x) => x !== null);
  }

  // panelState: {open, onToggle}. The panel stays open when the view is redrawn
  // (signs of life arriving after it was opened).
  function verdictNodes(view, panelState = {}) {
    const v = view.verdict;
    const hints = v.hints || {};
    const line = [v.headline, ...v.stats].join(' · ');
    const statHints = v.stats.filter((s) => hints[s]).map((s) => hints[s]);
    // "Outside PRs" is explained three ways (rule 9): a hover tooltip for mouse
    // users, a description screen readers announce with the button, and the
    // first line of the panel, which keyboard users open with Enter.
    // Every state, not only headlines that say "outside PRs": the panel and
    // Details use the term everywhere.
    const explains = true;
    const definition = `Outside PRs: ${OUTSIDE_TIP.charAt(0).toLowerCase()}${OUTSIDE_TIP.slice(1)}`;
    const summary = el(
      'button',
      {
        class: 'summary',
        type: 'button',
        'aria-expanded': String(!!panelState.open),
        'aria-controls': 'pf-panel',
        'aria-label': `batsy: ${line}. ${statHints.map((h) => `${h} `).join('')}Show details`,
        ...(explains ? { 'aria-describedby': 'pf-outside-def' } : {}),
      },
      el('span', { class: 'glyph', 'aria-hidden': 'true' }, GLYPHS[v.state]),
      headlineNode(v.headline),
      // The button's aria-label already carries the hints, so here they're hover only.
      ...v.stats.flatMap((s) => [' · ', hints[s] ? el('span', { class: 'tip', title: hints[s] }, s) : s]),
      explains ? el('span', { class: 'sr-only', id: 'pf-outside-def' }, definition) : null,
    );
    const panel = el(
      'div',
      { class: 'panel', id: 'pf-panel', ...(panelState.open ? {} : { hidden: '' }) },
      explains ? el('p', { class: 'definition' }, definition) : null,
      ...(v.answers || []).map((a) => el('p', { class: 'answer' }, el('strong', {}, `${a.label}${a.label.endsWith('?') ? '' : ':'} `), ...answerText(a))),
      el('p', { class: 'answer' }, el('strong', {}, 'Next step: '), v.nextStep),
      // <details> opens with Enter or Space and tells screen readers whether
      // it's open, with no script of ours. Closed by default.
      v.reasons.length
        ? el('details', { class: 'numbers' }, el('summary', {}, 'Details'), el('ul', {}, ...v.reasons.map((r) => el('li', {}, withHint(r, hints[r])))))
        : null,
      view.note ? el('p', { class: 'note' }, view.note) : null,
    );
    summary.addEventListener('click', () => {
      const open = summary.getAttribute('aria-expanded') !== 'true';
      summary.setAttribute('aria-expanded', String(open));
      panel.hidden = !open;
      if (panelState.onToggle) panelState.onToggle(open);
    });
    return [summary, panel];
  }

  // A one-line message: loading text, an error (with "Try again"), or "still waiting".
  function messageNode(view, loadingText, onRetry) {
    const text = view.kind === 'loading' ? loadingText : view.text;
    // role=status makes screen readers announce the text when it changes.
    const body = el('span', { class: 'message', role: 'status' }, text);
    if (view.retry && onRetry) {
      // Rule 6: an error line still offers something to do.
      const retry = el('button', { class: 'retry', type: 'button' }, 'Try again');
      retry.addEventListener('click', onRetry);
      body.append(' ', retry);
    }
    return body;
  }

  // The issue line: strings and {href, label} links from lib/claims.js.
  // Extra details (e.g. "only the first 100 events were checked") go in a
  // panel behind a small ⓘ button, so the line itself stays one glance.
  // Returns [line, panel or null].
  function issueNodes(view) {
    const { level, parts, notes = [], own } = view.issue;
    const details = [...notes, view.note].filter(Boolean);
    const line = el(
      'span',
      { class: 'issue', role: 'status' },
      el('span', { class: 'glyph', 'aria-hidden': 'true' }, ISSUE_GLYPHS[own ? 'own' : level]),
      ...parts.map((p) => (typeof p === 'string' ? p : p.href ? el('a', { href: p.href, target: '_top' }, p.label) : withHint(p.text, p.hint))),
    );
    if (!details.length) return [line, null];
    const panel = el('div', { class: 'panel', id: 'pf-issue-panel', hidden: '' }, el('ul', {}, ...details.map((d) => el('li', {}, d))));
    const more = el('button', { class: 'more', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'pf-issue-panel', 'aria-label': 'More about this check' }, 'ⓘ');
    more.addEventListener('click', () => {
      const open = more.getAttribute('aria-expanded') !== 'true';
      more.setAttribute('aria-expanded', String(open));
      panel.hidden = !open;
    });
    line.append(' ', more);
    return [line, panel];
  }

  /**
   * repoView and issueView are each one of:
   *   {kind: 'loading'} | {kind: 'message', text, retry?} | null (nothing to show)
   *   repo only:  {kind: 'verdict', verdict, note?}
   *   issue only: {kind: 'issue', issue: {level, parts}, note?}
   * issueView is undefined on pages that aren't a single issue.
   * On PR pages repoView is null and issueView is the PR line, shown alone.
   * onRetry is called when "Try again" is pressed.
   * extraLink: optional {href, label, title} shown after the repo line.
   * panelState: optional {open, onToggle(open)} for the repo panel.
   * Skips work if nothing changed, because content.js calls this every 500 ms.
   */
  function render(host, repoView, issueView, assets, onRetry, extraLink = null, panelState = {}) {
    const extraKey = extraLink ? extraLink.href : null;
    if (host.__pfRepo === repoView && host.__pfIssue === issueView && host.__pfAssets === assets && host.__pfExtra === extraKey) return;
    Object.assign(host, { __pfRepo: repoView, __pfIssue: issueView, __pfAssets: assets, __pfExtra: extraKey });

    // Reserve the final height up front (inline, so it holds before our CSS
    // arrives): data filling in later then never pushes the page down.
    host.style.minHeight = issueView && repoView ? `${2 * LINE_HEIGHT + UNIT_EXTRA}px` : `${LINE_HEIGHT}px`;

    const style = el('style');
    style.textContent = assets ? assets.css : '';
    const mark = assets ? el('img', { class: 'mark', src: assets.icon, alt: 'batsy', title: 'batsy' }) : null;

    let repoBody;
    let panel = null;
    if (!repoView) {
      const [prBody, prPanel] = issueView.kind === 'issue' ? issueNodes(issueView) : [messageNode(issueView, 'batsy is checking your PR…', onRetry), null];
      const level = issueView.issue ? String(issueView.issue.level) : issueView.kind;
      host.shadowRoot.replaceChildren(style, el('div', { class: 'line', 'data-level': level }, mark, prBody), ...(prPanel ? [prPanel] : []));
      return;
    }
    if (repoView.kind === 'verdict') [repoBody, panel] = verdictNodes(repoView, panelState);
    else repoBody = messageNode(repoView, 'batsy is checking this repo…', onRetry);
    const repoState = repoView.verdict ? repoView.verdict.state : repoView.kind;

    const extra = extraLink ? el('a', { class: 'extra', href: extraLink.href, title: extraLink.title, target: '_top' }, extraLink.label) : null;

    const out = [style];
    let issuePanel = null;
    if (issueView) {
      // Issue line first, the repo verdict under it in smaller text (section 5),
      // inside one bordered box so they read as one unit.
      let issueBody;
      if (issueView.kind === 'issue') [issueBody, issuePanel] = issueNodes(issueView);
      else issueBody = messageNode(issueView, 'batsy is checking this issue…', onRetry);
      const level = issueView.issue ? (issueView.issue.own ? 'own' : String(issueView.issue.level)) : issueView.kind;
      out.push(
        el(
          'div',
          { class: 'unit' },
          el('div', { class: 'line', 'data-level': level }, mark, issueBody),
          el('div', { class: 'line small', 'data-state': repoState }, repoBody),
        ),
      );
    } else {
      out.push(el('div', { class: 'line', 'data-state': repoState }, mark, repoBody, extra));
    }
    if (issuePanel) out.push(issuePanel);
    if (panel) out.push(panel);
    host.shadowRoot.replaceChildren(...out);
  }

  const api = { createHost, render };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PreflightBadge = api;
})(globalThis);
