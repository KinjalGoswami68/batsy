// The badge must draw every piece of text as plain text, never as HTML, and its
// hover text must reach screen readers too. Run with: node --test
//
// Node has no browser page, so this gives ui/badge.js a tiny stand-in DOM that
// records exactly how text is inserted, and fails if anything tries to set HTML.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CFG = require('../config.js');
const { summarizePrs } = require('../lib/prs.js');
const { computeVerdict } = require('../lib/verdict.js');

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.attributes = {};
    this.childNodes = [];
    this.style = {};
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  addEventListener() {}
  // Like the real DOM: a string given to append() becomes a Text node.
  append(...items) {
    for (const item of items) this.childNodes.push(typeof item === 'string' ? { nodeType: 3, data: item } : item);
  }
  replaceChildren(...items) { this.childNodes = []; this.append(...items); }
  attachShadow() { this.shadowRoot = new FakeNode('#shadow-root'); return this.shadowRoot; }
  get textContent() { return this.childNodes.map((c) => (c.nodeType === 3 ? c.data : c.textContent)).join(''); }
  set textContent(v) { this.childNodes = [{ nodeType: 3, data: String(v) }]; }
  // Any of these would parse HTML: using them is a failure.
  set innerHTML(_) { throw new Error('innerHTML used'); }
  set outerHTML(_) { throw new Error('outerHTML used'); }
  insertAdjacentHTML() { throw new Error('insertAdjacentHTML used'); }
  *walk() { yield this; for (const c of this.childNodes) if (c instanceof FakeNode) yield* c.walk(); }
}

test('hover text: a title for the mouse, the same words for screen readers, all plain text', () => {
  globalThis.document = { createElement: (tag) => new FakeNode(tag) };
  try {
    const Badge = require('../ui/badge.js');
    const pandas = require('./fixtures/pandas-search-30d.json');
    const now = Date.parse(pandas.fetched_at);
    const verdict = computeVerdict({ archived: false, pushedAt: now, team: { error: 'rateLimited', retryAt: now + 30 * 60000 }, summary: summarizePrs(pandas.items, CFG, now) }, CFG, now);
    // Even if a hint held markup, it would only ever be text.
    verdict.hints['team check pending'] += ' <img src=x onerror=alert(1)>';
    const host = Badge.createHost('preflight-root');
    Badge.render(host, { kind: 'verdict', verdict }, undefined, null, () => {});

    const nodes = [...host.shadowRoot.walk()];
    const tag = nodes.find((n) => n.attributes.title && n.textContent === 'team check pending');
    assert.ok(tag, 'the tag carries its hover text');
    assert.match(tag.attributes.title, /It will try again when you open this repo after /);
    // The button's label reads the hint aloud, since a title alone isn't reliable.
    const button = nodes.find((n) => n.tagName === 'BUTTON');
    assert.match(button.attributes['aria-label'], /team check pending\. batsy couldn't check yet who is on this repo's team/);
    assert.ok(!nodes.some((n) => n.tagName === 'IMG'));
    assert.ok(!nodes.some((n) => 'onerror' in n.attributes));
    // No "About this repo" and no footnote any more.
    assert.ok(!host.shadowRoot.textContent.includes('About this repo'));
    assert.ok(!nodes.some((n) => n.attributes.class === 'note'));
  } finally {
    delete globalThis.document;
  }
});

test('panel: answer lines first, then the next step, then the numbers behind a closed toggle', () => {
  globalThis.document = { createElement: (tag) => new FakeNode(tag) };
  try {
    const Badge = require('../ui/badge.js');
    const pandas = require('./fixtures/pandas-search-30d.json');
    const now = Date.parse(pandas.fetched_at);
    const verdict = computeVerdict({ archived: false, pushedAt: now, team: { error: 'rateLimited', retryAt: now + 30 * 60000 }, summary: summarizePrs(pandas.items, CFG, now) }, CFG, now);
    const host = Badge.createHost('preflight-root');
    Badge.render(host, { kind: 'verdict', verdict }, undefined, null, () => {});
    const panel = [...host.shadowRoot.walk()].find((n) => n.attributes.id === 'pf-panel');
    const kids = panel.childNodes;
    const labels = kids.filter((n) => n.attributes.class === 'answer').map((p) => p.childNodes[0].textContent.trim());
    assert.deepEqual(labels.slice(0, 2), ['Worth your time?', 'Track record:']);
    assert.equal(labels.at(-1), 'Next step:');
    assert.ok(labels.includes('Note:')); // pending team is always worth a warning
    // A native <details>: Enter and Space open it, screen readers hear open/closed.
    const details = kids.at(-1);
    assert.equal(details.tagName, 'DETAILS');
    assert.equal(details.getAttribute('open'), null); // closed by default
    assert.equal(details.childNodes[0].tagName, 'SUMMARY');
    assert.equal(details.childNodes[0].textContent, 'Details');
    assert.equal(details.childNodes[1].childNodes.length, verdict.reasons.length);
    // The warning's hover text sits on its own sentence.
    const watch = kids.find((n) => n.attributes.class === 'answer' && n.childNodes[0].textContent.startsWith('Note'));
    assert.match([...watch.walk()].find((n) => n.attributes.title).attributes.title, /^batsy couldn't check yet/);
  } finally {
    delete globalThis.document;
  }
});

test('panel: no toggle when there are no numbers to show (locked repo)', () => {
  globalThis.document = { createElement: (tag) => new FakeNode(tag) };
  try {
    const Badge = require('../ui/badge.js');
    const verdict = computeVerdict({ archived: false, prsLocked: true, summary: summarizePrs([], CFG, Date.now()) }, CFG, Date.now());
    const host = Badge.createHost('preflight-root');
    Badge.render(host, { kind: 'verdict', verdict }, undefined, null, () => {});
    const nodes = [...host.shadowRoot.walk()];
    assert.ok(!nodes.some((n) => n.tagName === 'DETAILS'));
    assert.match(host.shadowRoot.textContent, /Worth your time\? No\. Only collaborators can open pull requests here\./);
  } finally {
    delete globalThis.document;
  }
});

test('the badge code never uses an HTML-parsing API', () => {
  for (const f of ['ui/badge.js', 'content.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/.test(src), f);
  }
});

test('panel: stays open when the verdict is redrawn, and reports opening', () => {
  globalThis.document = { createElement: (tag) => new FakeNode(tag) };
  try {
    const Badge = require('../ui/badge.js');
    const verdict = computeVerdict({ archived: false, prsLocked: true, summary: summarizePrs([], CFG, Date.now()) }, CFG, Date.now());
    const host = Badge.createHost('preflight-root');
    Badge.render(host, { kind: 'verdict', verdict }, undefined, null, () => {}, null, { open: true });
    const nodes = [...host.shadowRoot.walk()];
    const panel = nodes.find((n) => n.attributes.id === 'pf-panel');
    const button = nodes.find((n) => n.tagName === 'BUTTON');
    assert.equal(panel.getAttribute('hidden'), null); // open
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    Badge.render(host, { kind: 'verdict', verdict: { ...verdict } }, undefined, null, () => {});
    const closed = [...host.shadowRoot.walk()].find((n) => n.attributes.id === 'pf-panel');
    assert.equal(closed.getAttribute('hidden'), ''); // closed by default
  } finally {
    delete globalThis.document;
  }
});

test('the grey "Outside PRs" line shows in every state, even when the headline has no "outside PRs"', () => {
  globalThis.document = { createElement: (tag) => new FakeNode(tag) };
  try {
    const Badge = require('../ui/badge.js');
    const now = Date.now();
    const verdict = computeVerdict({ archived: true, pushedAt: now, summary: summarizePrs([], CFG, now) }, CFG, now);
    assert.ok(!/outside PRs?/.test(verdict.headline));
    const host = Badge.createHost('preflight-root');
    Badge.render(host, { kind: 'verdict', verdict }, undefined, null, () => {});
    const nodes = [...host.shadowRoot.walk()];
    assert.ok(nodes.some((n) => n.attributes.class === 'definition' && /^Outside PRs: pull requests from people who aren't maintainers/.test(n.textContent)));
  } finally {
    delete globalThis.document;
  }
});
