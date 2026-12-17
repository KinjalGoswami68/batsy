// The live demo: a mock GitHub page where visitors switch between real
// examples and see batsy's line and panel change. All wording comes from
// demo-data.js, which tools/demo-data.js generates with batsy's own code.
(function () {
  'use strict';

  const data = window.BATSY_DEMO;
  const switcher = document.querySelector('[data-switcher]');
  const mock = document.querySelector('[data-mock]');
  const status = document.querySelector('[data-demo-status]');
  if (!data || !switcher || !mock) return;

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

  const tabLabel = (ex) => (ex.kind === 'issue' ? `${ex.repo} · issue #${ex.issue.number}` : `${ex.owner}/${ex.repo}`);
  const tabGlyph = (ex) => (ex.kind === 'issue' ? ISSUE_GLYPHS[ex.issue.own ? 'own' : ex.issue.level] : GLYPHS[ex.verdict.state]);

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
      ...(verdict.answers || []).map((a) =>
        el('p', {}, el('strong', {}, `${a.label}${a.label.endsWith('?') ? '' : ':'} `), ...(a.parts || [a]).flatMap((p, i) => [i && p.glue !== '' ? ' ' : null, p.href ? el('a', { href: p.href }, p.text) : p.hint ? el('span', { class: 'b-tip', title: p.hint }, p.text) : p.text])),
      ),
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

  function render(ex) {
    const isIssue = ex.kind === 'issue';
    const path = `github.com/${ex.owner}/${ex.repo}${isIssue ? `/issues/${ex.issue.number}` : ''}`;
    const [summary, panel] = verdictNodes(ex.verdict, `demo-panel-${ex.id}`);

    const tabs = el(
      'ul',
      { class: 'mock-tabs', 'aria-hidden': 'true' },
      el('li', { class: isIssue ? null : 'is-current' }, 'Code'),
      el('li', { class: isIssue ? 'is-current' : null }, 'Issues'),
      el('li', {}, 'Pull requests', ex.openPrs !== null ? el('span', { class: 'mock-count' }, String(ex.openPrs)) : null),
      el('li', {}, 'Actions'),
      el('li', {}, 'Insights'),
    );

    const head = el(
      'div',
      { class: 'mock-head' },
      el(
        'div',
        { class: 'mock-repo' },
        el('span', { class: 'owner' }, ex.owner),
        el('span', { 'aria-hidden': 'true' }, '/'),
        el('span', { class: 'name' }, ex.repo),
        el('span', { class: 'mock-pill' }, ex.verdict.state === 'archived' ? 'Public archive' : 'Public'),
      ),
      tabs,
    );

    let body;
    if (isIssue) {
      body = el(
        'div',
        { class: 'mock-body' },
        el('h3', { class: 'mock-issue-title' }, `${ex.issue.title} `, el('span', {}, `#${ex.issue.number}`)),
        el('span', { class: 'mock-issue-state' }, 'Open'),
        el(
          'div',
          { class: 'b-unit' },
          el('div', { class: 'b-line', 'data-level': ex.issue.own ? 'own' : String(ex.issue.level) }, mark(), issueNode(ex.issue, ex.owner, ex.repo)),
          el('div', { class: 'b-line b-small', 'data-state': ex.verdict.state }, summary),
        ),
        panel,
        el('div', { class: 'mock-ghost', 'aria-hidden': 'true' }, el('span'), el('span'), el('span')),
      );
    } else {
      body = el(
        'div',
        { class: 'mock-body' },
        el('div', { class: 'b-line', 'data-state': ex.verdict.state }, mark(), summary),
        panel,
        el('div', { class: 'mock-ghost', 'aria-hidden': 'true' }, el('span'), el('span'), el('span'), el('span')),
      );
    }

    const page = el(
      'div',
      { class: 'mock-page' },
      el('div', { class: 'mock-chrome', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'), el('span', { class: 'mock-url' }, path)),
      head,
      body,
    );
    mock.replaceChildren(page);

    // One short sentence for screen readers instead of re-reading the whole mock.
    if (status) {
      const issueText = isIssue ? `${ex.issue.parts.map((p) => (typeof p === 'string' ? p : p.label)).join('')} ` : '';
      status.textContent = `Showing ${tabLabel(ex)}. ${issueText}${[ex.verdict.headline, ...ex.verdict.stats].join(', ')}.`;
    }
  }

  // ---------- Switcher (an ARIA tab list with arrow-key support) ----------

  const tabs = data.examples.map((ex, index) => {
    const tab = el(
      'button',
      { class: 'switch', type: 'button', role: 'tab', id: `demo-tab-${ex.id}`, 'aria-controls': 'demo-panel', 'aria-selected': 'false', tabindex: '-1' },
      el('span', { class: 'switch-glyph', 'aria-hidden': 'true' }, tabGlyph(ex)),
      tabLabel(ex),
    );
    tab.addEventListener('click', () => select(index));
    return tab;
  });
  switcher.replaceChildren(...tabs);

  function select(index, focus = false) {
    tabs.forEach((tab, i) => {
      const on = i === index;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
    });
    mock.setAttribute('aria-labelledby', tabs[index].id);
    if (focus) tabs[index].focus();
    render(data.examples[index]);
  }

  switcher.addEventListener('keydown', (event) => {
    const current = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    const last = tabs.length - 1;
    const next = { ArrowRight: current + 1, ArrowDown: current + 1, ArrowLeft: current - 1, ArrowUp: current - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select((next + tabs.length) % tabs.length, true);
  });

  // Start on pandas: it shows the most of what batsy can say.
  const startAt = Math.max(0, data.examples.findIndex((ex) => ex.id === 'pandas'));
  select(startAt);
})();
