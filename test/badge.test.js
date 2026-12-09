// The badge draws text that other people wrote (a repo's description). It must
// always arrive as plain text, never as HTML. Run with: node --test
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
const { computeVerdict, projectFields } = require('../lib/verdict.js');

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

test('a repo description is drawn as plain text, never as HTML', () => {
  globalThis.document = { createElement: (tag) => new FakeNode(tag) };
  try {
    const Badge = require('../ui/badge.js');
    const attack = '<img src=x onerror=alert(1)>';
    const pandas = require('./fixtures/pandas-search-30d.json');
    const now = Date.parse(pandas.fetched_at);
    const verdict = computeVerdict(
      { archived: false, pushedAt: now, project: projectFields({ description: attack, language: 'Python', stargazers_count: 5, license: null }), summary: summarizePrs(pandas.items, CFG, now) },
      CFG,
      now,
    );
    assert.equal(verdict.project.description, attack); // passed along untouched, not escaped or altered

    const host = Badge.createHost('preflight-root');
    Badge.render(host, { kind: 'verdict', verdict }, undefined, null, () => {});

    const nodes = [...host.shadowRoot.walk()];
    const quote = nodes.find((n) => n.tagName === 'Q');
    assert.ok(quote, 'the description is in a <q>');
    // Exactly one child: a Text node holding the exact string.
    assert.equal(quote.childNodes.length, 1);
    assert.equal(quote.childNodes[0].nodeType, 3);
    assert.equal(quote.childNodes[0].data, attack);
    // No element was made from it: there's no <img> anywhere (no assets were passed,
    // so not even the bat mark), and no element has an onerror attribute.
    assert.ok(!nodes.some((n) => n.tagName === 'IMG'));
    assert.ok(!nodes.some((n) => 'onerror' in n.attributes));
    // Readers see the characters themselves.
    assert.ok(host.shadowRoot.textContent.includes(`About this repo: Python · 5 stars · no licence found · last push today. ${attack}`));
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
