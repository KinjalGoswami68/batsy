// The examples below the hero: a GitHub repo page without and with batsy,
// and batsy's line on a repo, an issue and your own PR. All wording comes from
// demo-data.js, which tools/demo-data.js generates with batsy's own code.
(function () {
  'use strict';

  const data = window.BATSY_DEMO;
  if (!data) return;
  const byId = Object.fromEntries(data.examples.map((ex) => [ex.id, ex]));

  // Same glyphs as the extension (ui/badge.js).
  const GLYPHS = { open: '✓', selective: '◐', hard: '✕', aboutHalf: '◐', aboutFifth: '◐', slow: '◷', quiet: '◌', archived: '⊘', locked: '⊗', notLately: '◐', earlyOpen: '✓', earlyHard: '✕', earlyMixed: '◐', few: '?', noneYet: '○', stale: '◌', partial: '?', pendingFacts: '?' };
  const ISSUE_GLYPHS = { 1: '⊘', 2: '!', 3: '!', 4: '!', 5: '?', 6: '!', 7: '✓', own: '●' };
  const OUTSIDE_TIP = "Pull requests from people who aren't maintainers of this repo.";

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === false || value === null || value === undefined) continue;
      node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  }


  // ---------- batsy's line and panel ----------

  function headlineNode(text) {
    const i = text.indexOf('outside PRs');
    if (i < 0) return el('span', { class: 'b-headline' }, text);
    return el(
      'span',
      { class: 'b-headline' },
      text.slice(0, i),
      el('span', { class: 'b-tip', title: OUTSIDE_TIP }, 'outside PRs'),
      text.slice(i + 'outside PRs'.length),
    );
  }

  // One panel line: bold label, then the words, links and hover hints.
  function answerP(a) {
    return el('p', {}, el('strong', {}, `${a.label}${a.label.endsWith('?') ? '' : ':'} `), ...(a.parts || [a]).flatMap((p, i) => [i && p.glue !== '' ? ' ' : null, p.href ? el('a', { href: p.href }, p.text) : p.hint ? el('span', { class: 'b-tip', title: p.hint }, p.text) : p.text]));
  }

  function verdictNodes(verdict, panelId) {
    const line = [verdict.headline, ...verdict.stats].join(' · ');
    const hints = verdict.hints || {};
    const button = el(
      'button',
      { class: 'b-summary', type: 'button', 'aria-expanded': 'true', 'aria-controls': panelId, 'aria-label': `batsy: ${line}. Show details` },
      el('span', { class: 'b-glyph', 'aria-hidden': 'true' }, GLYPHS[verdict.state]),
      headlineNode(verdict.headline),
      ...verdict.stats.flatMap((s) => [' · ', hints[s] ? el('span', { class: 'b-tip', title: hints[s] }, s) : s]),
    );
    const panel = el(
      'div',
      { class: 'b-panel', id: panelId },
      verdict.headline.includes('outside PRs') ? el('p', { class: 'b-definition' }, `Outside PRs: ${OUTSIDE_TIP.charAt(0).toLowerCase()}${OUTSIDE_TIP.slice(1)}`) : null,
      // Same lines, hover text and "Details" toggle as the extension.
      ...(verdict.answers || []).map(answerP),
      el('p', {}, el('strong', {}, 'Next step: '), verdict.nextStep),
      verdict.reasons.length
        ? el(
            'details',
            { class: 'b-numbers' },
            el('summary', {}, 'Details'),
            el('ul', {}, ...verdict.reasons.map((r) => el('li', {}, hints[r] ? el('span', { class: 'b-tip', title: hints[r] }, r) : r))),
          )
        : null,
    );
    button.addEventListener('click', () => {
      const open = button.getAttribute('aria-expanded') !== 'true';
      button.setAttribute('aria-expanded', String(open));
      panel.hidden = !open;
    });
    return [button, panel];
  }

  const mark = () => el('img', { class: 'b-mark', src: 'assets/mark32.png', alt: 'batsy', width: 16, height: 16 });

  function issueNode(issue, owner, repo) {
    return el(
      'span',
      { class: 'b-issue' },
      el('span', { class: 'b-glyph', 'aria-hidden': 'true' }, ISSUE_GLYPHS[issue.own ? 'own' : issue.level]),
      ...issue.parts.map((p) => {
        if (typeof p === 'string') return p;
        // Links in the data point at the real PRs on GitHub.
        return el('a', { href: p.href || `https://github.com/${owner}/${repo}` }, p.label);
      }),
    );
  }

  // ---------- The mock page ----------

  // A GitHub repo page, without batsy or with its line and open panel.
  function frame(ex, withBatsy) {
    const tabs = el(
      'ul',
      { class: 'mock-tabs', 'aria-hidden': 'true' },
      el('li', { class: 'is-current' }, 'Code'),
      el('li', {}, 'Issues'),
      el('li', {}, 'Pull requests', ex.openPrs !== null ? el('span', { class: 'mock-count' }, String(ex.openPrs)) : null),
      el('li', {}, 'Actions'),
      el('li', {}, 'Insights'),
    );
    const head = el(
      'div',
      { class: 'mock-head' },
      el('div', { class: 'mock-repo' }, el('span', { class: 'owner' }, ex.owner), el('span', { 'aria-hidden': 'true' }, '/'), el('span', { class: 'name' }, ex.repo), el('span', { class: 'mock-pill' }, 'Public')),
      tabs,
    );
    const ghost = el('div', { class: 'mock-ghost', 'aria-hidden': 'true' }, el('span'), el('span'), el('span'), el('span'));
    let body;
    if (withBatsy) {
      const [summary, panel] = verdictNodes(ex.verdict, `frame-panel-${ex.id}`);
      body = el('div', { class: 'mock-body' }, el('div', { class: 'b-line', 'data-state': ex.verdict.state }, mark(), summary), panel, ghost);
    } else {
      body = el('div', { class: 'mock-body' }, ghost);
    }
    return el('div', { class: 'mock-page' }, el('div', { class: 'mock-chrome', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'), el('span', { class: 'mock-url' }, `github.com/${ex.owner}/${ex.repo}`)), head, body);
  }

  // batsy's one line on its own, as it reads on a repo, an issue or your PR.
  function line(ex) {
    if (ex.kind === 'issue') return el('div', { class: 'b-line', 'data-level': String(ex.issue.level) }, mark(), issueNode(ex.issue, ex.owner, ex.repo));
    if (ex.kind === 'pull') {
      return el('div', { class: 'b-line', 'data-level': 'own' }, mark(), el('span', { class: 'b-issue' }, el('span', { class: 'b-glyph', 'aria-hidden': 'true' }, ISSUE_GLYPHS.own), ...ex.line.parts));
    }
    const v = ex.verdict;
    const hints = v.hints || {};
    return el(
      'div',
      { class: 'b-line', 'data-state': v.state },
      mark(),
      el('span', { class: 'b-summary' }, el('span', { class: 'b-glyph', 'aria-hidden': 'true' }, GLYPHS[v.state]), headlineNode(v.headline), ...v.stats.flatMap((s) => [' · ', hints[s] ? el('span', { class: 'b-tip', title: hints[s] }, s) : s])),
    );
  }

  // "14 Dec 2026", in UTC like the capture times.
  const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const where = (ex) => (ex.kind === 'issue' ? `${ex.owner}/${ex.repo} issue #${ex.issue.number}` : ex.kind === 'pull' ? `a PR on ${ex.owner}/${ex.repo}` : `${ex.owner}/${ex.repo}`);

  for (const node of document.querySelectorAll('[data-frame]')) {
    const ex = byId[node.getAttribute('data-example')];
    if (!ex) continue;
    node.replaceChildren(frame(ex, node.getAttribute('data-frame') === 'with'));
  }
  for (const node of document.querySelectorAll('[data-line]')) {
    const ex = byId[node.getAttribute('data-line')];
    if (ex) node.replaceChildren(line(ex));
  }
  // "What the panel tells you": one real panel line per row.
  for (const node of document.querySelectorAll('[data-panel-line]')) {
    const ex = byId[node.getAttribute('data-panel-line')];
    const label = node.getAttribute('data-label');
    if (!ex) continue;
    const a = label === 'Next step' ? { label, text: ex.verdict.nextStep } : ex.verdict.answers.find((x) => x.label === label);
    if (a) node.replaceChildren(el('div', { class: 'b-panel' }, answerP(a)));
  }
  // "Every answer": each headline with its mark, as the extension draws it.
  const headlines = Object.fromEntries((data.verdicts || []).map((v) => [v.state, v.headline]));
  for (const node of document.querySelectorAll('[data-verdict-line]')) {
    const state = node.getAttribute('data-verdict-line');
    if (!headlines[state]) continue;
    node.replaceChildren(el('div', { class: 'b-line', 'data-state': state }, el('span', { class: 'b-summary' }, el('span', { class: 'b-glyph', 'aria-hidden': 'true' }, GLYPHS[state]), headlineNode(headlines[state]))));
  }
  for (const node of document.querySelectorAll('[data-when]')) {
    const ex = byId[node.getAttribute('data-when')];
    if (ex) node.textContent = `${where(ex)}, ${day(ex.captured)}.`;
  }
})();
