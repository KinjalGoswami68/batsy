// Checks on the website in site/ (the Cloudflare Pages web root).
// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SITE = path.join(__dirname, '..', 'site');
const read = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
// (fonts/ holds the font's own licence text, which isn't ours to word.)
const textFiles = walk(SITE).filter((f) => /\.(html|css|js|txt)$|_headers$|_redirects$/.test(f) && !f.includes(`${path.sep}fonts${path.sep}`));
const htmlFiles = textFiles.filter((f) => f.endsWith('.html'));
const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

test('demo data is exactly what batsy\'s own code produces today', () => {
  const { build, render, OUT } = require('../tools/demo-data.js');
  // Line endings are ignored: git on Windows checks files out with CRLF.
  const lf = (s) => s.replace(/\r\n/g, '\n');
  assert.equal(lf(fs.readFileSync(OUT, 'utf8')), lf(render(build())), 'run: node tools/demo-data.js');
});

test('every bat frame is exactly symmetric', () => {
  const Art = require('../site/js/ascii/art.js');
  for (const [name, f] of Object.entries(Art.hero)) {
    const left = f.left.split('\n');
    const right = f.right.split('\n');
    left.forEach((row, i) => assert.equal(right[i], Art.mirror(row), `hero ${name} row ${i}`));
    for (const row of f.body.split('\n')) assert.equal(row, Art.mirror(row), `hero ${name} body`);
  }
  for (const kind of ['medium', 'small', 'tiny']) {
    Art[kind].forEach((frame, i) => frame.forEach((row) => assert.equal(row, Art.mirror(row), `${kind} frame ${i}`)));
  }
  for (const pattern of ['membrane', 'flock']) Art[pattern].forEach((row) => assert.equal(row, Art.mirror(row), pattern));
});

test('the hero bat\'s frames are all the same size, so flapping never moves the page', () => {
  const Art = require('../site/js/ascii/art.js');
  const size = (f) => ['left', 'body', 'right'].map((k) => f[k].split('\n').map((r) => r.length).join(','));
  const base = size(Art.hero.level);
  for (const name of ['up', 'down']) assert.deepEqual(size(Art.hero[name]), base, name);
  for (const kind of ['medium', 'small', 'tiny']) {
    const dims = Art[kind].map((frame) => `${frame.length}x${frame[0].length}:${frame.every((r) => r.length === frame[0].length)}`);
    assert.equal(new Set(dims).size, 1, kind);
  }
  // Wing frames really differ from one another (the flap is visible).
  assert.notEqual(Art.hero.up.left, Art.hero.level.left);
  assert.notEqual(Art.hero.level.left, Art.hero.down.left);
});

const heroHtml = () => read('index.html').match(/<section id="hero"[\s\S]*?<\/section>/)[0];

test('first screen: release pill, one headline, one "Get batsy" button to Install, the facts and three columns', () => {
  const html = read('index.html');
  const hero = heroHtml();
  assert.equal((hero.match(/<h1\b/g) || []).length, 1);
  assert.match(hero, />Does this repo merge <em>outside PRs\?<\/em><\/h1>/);
  assert.match(hero, /<a class="release" href="https:\/\/github\.com\/KinjalGoswami68\/batsy\/releases\/tag\/v0\.5\.2">batsy 0\.5\.2 is out /);
  assert.match(read('../manifest.json'), /"version": "0\.5\.2"/, 'the pill names the current version');
  // A plain link: Tab reaches it, Enter follows it to Install. It shows a focus ring.
  const buttons = hero.match(/<a class="(?:btn|cta)"[^>]*>[^<]*<\/a>/g) || [];
  assert.deepEqual(buttons, ['<a class="cta" href="#install">Get batsy</a>']);
  assert.ok(!/tabindex="-1"/.test(hero));
  assert.match(read('css/hero.css'), /#hero \.cta:focus-visible \{ outline: 2px solid var\(--beige\); outline-offset: 4px; \}/);
  assert.match(hero, /<p class="sub">batsy answers that in one line on every GitHub repo and issue page\.<\/p>/);
  assert.match(hero, /<p class="facts">Free\. Chrome and Edge\. No sign-in\.<\/p>/);
  const cols = [...hero.matchAll(/<li><h2>([^<]+)<\/h2><p>([^<]+)<\/p><\/li>/g)].map((m) => m[1]);
  assert.deepEqual(cols, ['On a repo', 'On an issue', 'On your own PR']);
  const nav = html.match(/<header class="nav"[\s\S]*?<\/header>/)[0];
  assert.ok(!/class="btn"/.test(nav), 'no second button in the navigation');
});

test('stats live on stats.html and are linked from the footer', () => {
  const footer = read('index.html').match(/<footer[\s\S]*?<\/footer>/)[0];
  assert.match(footer, /href="stats\.html"/);
  assert.match(read('stats.html'), /data-batsy-stats/);
});

test('honest labels: no page says "users"', () => {
  // (The CSS property "user-select" is not a label, so it's allowed.)
  for (const f of textFiles) assert.ok(!/\busers?\b(?!-)/i.test(fs.readFileSync(f, 'utf8')), path.relative(SITE, f));
});

test('nothing loads from other websites (no trackers, no CDNs)', () => {
  for (const f of htmlFiles) {
    const html = fs.readFileSync(f, 'utf8');
    // (A canonical link names the page's address; it loads nothing.)
    for (const m of html.matchAll(/<(?:script|link(?![^>]*rel="canonical")|img)\b[^>]*(?:src|href)="([^"]+)"/g)) {
      assert.ok(!/^(https?:)?\/\//.test(m[1]), `${path.relative(SITE, f)} loads ${m[1]}`);
    }
  }
});

test('no inline styles or scripts, so the strict security policy holds', () => {
  for (const f of htmlFiles) {
    const html = fs.readFileSync(f, 'utf8');
    const rel = path.relative(SITE, f);
    assert.ok(!/\sstyle="/.test(html), `${rel}: style attribute`);
    assert.ok(!/<style\b/.test(html), `${rel}: <style>`);
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(html), `${rel}: inline <script>`);
    assert.ok(!/\son[a-z]+="/.test(html), `${rel}: inline event handler`);
  }
  // The only outside hosts: Cloudflare Web Analytics (its script, and where it
  // reports: the site's own /cdn-cgi/rum when Pages adds it) and GitHub's API
  // for the stats page.
  const csp = read('_headers').match(/Content-Security-Policy: (.*)/)[1].trim();
  assert.equal(csp, "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src https://api.github.com https://cloudflareinsights.com 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'");
});

test('/in, /x and /ig serve the home page, and its links work from there', () => {
  const rules = read('_redirects').split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#')).map((l) => l.trim().split(/\s+/));
  assert.deepEqual(rules, [['/in', '/', '200'], ['/x', '/', '200'], ['/ig', '/', '200']]);
  // Search engines treat all of them as the home page.
  assert.match(read('index.html'), /<link rel="canonical" href="https:\/\/batsy\.pages\.dev\/" \/>/);
  // No file or folder already answers at those paths.
  for (const [from] of rules) assert.ok(!fs.existsSync(path.join(SITE, from)) && !fs.existsSync(path.join(SITE, `${from}.html`)), from);
  // Every local link and asset resolves to the same file from /in as from /.
  const html = read('index.html');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((r) => !/^(https?:|mailto:|#)/.test(r));
  assert.ok(refs.length > 5);
  for (const [from] of rules) {
    for (const r of refs) assert.equal(new URL(r, `https://batsy.pages.dev${from}`).href, new URL(r, 'https://batsy.pages.dev/').href, `${from}: ${r}`);
  }
});

test('privacy: one line in the footer, next to the policy link; the nav points at it', () => {
  const html = read('index.html');
  assert.ok(!/<section[^>]*id="privacy"/.test(html), 'no privacy section');
  const footer = html.match(/<footer[\s\S]*?<\/footer>/)[0];
  assert.match(footer, /<p class="footer-note footer-privacy" id="privacy"><a href="https:\/\/github\.com\/KinjalGoswami68\/batsy\/blob\/main\/PRIVACY\.md">Privacy policy<\/a>\. No account, no server, no tracking in the extension\. This site counts visits without cookies\.<\/p>/);
  assert.match(html, /<a href="#privacy" data-flock>Privacy<\/a>/);
});

test('every local file a page refers to exists', () => {
  for (const f of htmlFiles) {
    const html = fs.readFileSync(f, 'utf8');
    for (const m of html.matchAll(/(?:src|href)="([^"#?]+)(?:[#?][^"]*)?"/g)) {
      const ref = m[1];
      if (/^(https?:|mailto:)/.test(ref) || ref === '/') continue;
      const target = ref.startsWith('/') ? path.join(SITE, ref) : path.join(path.dirname(f), ref);
      assert.ok(fs.existsSync(target), `${path.relative(SITE, f)} -> ${ref}`);
    }
  }
});

test('the hero has only the rotating bat: no smoke, sky bats, REC, corner marks or old ASCII bat', () => {
  const html = read('index.html');
  for (const gone of ['data-smoke', 'data-sky', 'data-rec', 'class="marks"', 'data-emblem', 'chrome-bat', 'nv-grain', 'id="bg"']) assert.ok(!html.includes(gone), gone);
  for (const f of ['bat', 'goo-button']) assert.ok(html.includes(`src="js/gl/${f}.js"`), f);
  // No line field behind the hero: the plain near-black of the page.
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'site', 'js', 'gl', 'line-ripple.js')));
  assert.ok(!/line-ripple|LineRipple|id="lines"|#lines/.test(html + read('js/hero.js') + read('css/hero.css')));
  // The liquid chrome background is gone; the bat lives on in bat.js.
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'site', 'js', 'gl', 'liquid-chrome.js')));
  assert.ok(!/liquid-chrome|LiquidChrome/.test(html + read('js/hero.js')));
});

test('hero bat: centred above the headline, drawn 2:1 at 1.5 times its old height, limited by the screen height', () => {
  const css = read('css/hero.css');
  assert.match(css, /#slot \{ position: relative; width: clamp\(240px, min\(60vw, 61vh\), 450px\); aspect-ratio: 2 \/ 1;/);
  // the canvas must not size the slot, or its default 150px height stretches the bat
  assert.match(css, /#bat, #fallback \{ position: absolute; inset: 0;/);
  assert.ok(heroHtml().indexOf('id="slot"') < heroHtml().indexOf('<h1'));
});

test('morph line: decoration hidden from screen readers, exactly the five verdict words', () => {
  const morph = heroHtml().match(/<p class="morph" aria-hidden="true">[\s\S]*?<\/p>/)[0];
  const words = [...morph.matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(words, ['Open.', 'Selective.', 'Slow.', 'Hard.', 'Closed.']);
  // Each is a real verdict word from lib/verdict.js.
  const { HEADLINES } = require('../lib/verdict.js');
  for (const w of words) assert.ok(Object.values(HEADLINES).some((h) => h.startsWith(w.slice(0, -1))), w);
  // 5 words x 2.4 s = the 12 s loop in the CSS.
  const css = read('css/hero.css');
  assert.match(css, /animation: morph 12s ease-in-out infinite;/);
  assert.equal((css.match(/animation-delay: [\d.]+s/g) || []).join(), 'animation-delay: 2.4s,animation-delay: 4.8s,animation-delay: 7.2s,animation-delay: 9.6s');
});

test('hero motion: paused off screen, still with reduced motion, plain pill only without motion or WebGL', () => {
  const css = read('css/hero.css');
  const js = read('js/hero.js');
  assert.match(js, /new IntersectionObserver/);
  assert.match(js, /classList\.toggle\('is-off', !onScreen\)/);
  assert.match(js, /if \(!onScreen \|\| document\.hidden\) \{ running = false; return; \}/);
  assert.match(css, /#hero\.is-off \.morph-words span \{ animation-play-state: paused; \}/);
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)[1];
  assert.match(reduced, /animation: none;/);
  // The goo runs wherever motion is allowed and WebGL works, phones included; otherwise the CSS pill.
  assert.match(js, /if \(!reduce && typeof GooButton === 'function'\)/);
  assert.match(js, /var touch = window\.matchMedia\('\(hover: none\)'\)\.matches;/);
  assert.match(js, /GooButton\(cta, document\.getElementById\('goo'\), \{ touch: touch \}\)/);
  // Too slow even at its lowest resolution: the goo gives up and the plain pill comes back.
  assert.match(js, /if \(goo && goo\.frame\(now\) === false\) \{ goo = null; hero\.classList\.remove\('goo-on'\);/);
  assert.match(css, /#hero \.cta \{[^}]*color: var\(--ink\);\s+background: var\(--beige\);/);
  assert.match(css, /#goo \{ display: none;/);
  assert.match(css, /#hero\.goo-on #goo \{ display: block; \}/);
  // The goo's canvas reaches past the button, but the hero never scrolls sideways.
  assert.match(css, /overflow-x: clip;/);
});

test('goo on touch screens: follows a finger without blocking scroll, plays on its own, steps down when slow', () => {
  const goo = read('js/gl/goo-button.js');
  // Passive touch listeners only: the page keeps scrolling, and the tap still follows the link.
  for (const ev of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) assert.match(goo, new RegExp(`addEventListener\\('${ev}', \\w+, \\{ passive: true \\}\\)`), ev);
  assert.ok(!/preventDefault|touch-action/.test(goo + read('css/hero.css')));
  // It lets go a moment after the finger lifts.
  assert.match(goo, /now - ptr\.upAt > 450/);
  // The unseen pointer comes by only on touch screens, and a finger takes over.
  assert.match(goo, /if \(touch && !on\) \{ const v = visitor\(dt\);/);
  // Slow moving frames: a quarter less resolution each time, never under 0.8 px per CSS px, then give up.
  assert.match(goo, /if \(\+\+slowN > 45 && slowMs > 38\)/);
  assert.match(goo, /if \(dpr \* res \* 0\.75 < 0\.8\) return false;/);
  assert.match(goo, /gl\.uniform1f\(U\.uDpr, dpr \* res\)/);
});

test('the goo button is ours: no names, pointers or ghosts from the reference', () => {
  for (const f of ['index.html', 'js/hero.js', 'js/gl/goo-button.js', 'js/gl/bat.js', 'css/hero.css']) {
    assert.ok(!/venom|glove|ghost|originkit|framer|symbiote/i.test(read(f)), f);
  }
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'site', 'js', 'gl', 'venom.js')));
});

test('in-page links point at sections that exist', () => {
  const html = read('index.html');
  for (const m of html.matchAll(/href="#([^"]+)"/g)) assert.match(html, new RegExp(`id="${m[1]}"`), `#${m[1]}`);
});

test('the site stays out of the extension zip', () => {
  assert.ok(!/site/.test(fs.readFileSync(path.join(__dirname, '..', 'tools', 'make-zip.ps1'), 'utf8')));
});

// ---------- Below the hero ----------
const page = () => read('index.html');
const belowHero = () => page().split('<!-- ============ Before and after ============ -->')[1].split('</main>')[0];
const section = (id) => belowHero().match(new RegExp(`<section class="band[^"]*" id="${id}"[\\s\\S]*?<\\/section>`))[0];
const demo = () => {
  const sandbox = { window: {} };
  require('node:vm').runInNewContext(read('js/demo-data.js'), sandbox);
  return sandbox.window.BATSY_DEMO;
};

const SECTIONS = ['demo', 'repo', 'issue', 'mypr', 'verdicts', 'how', 'accuracy', 'install'];
const HEADINGS = {
  demo: 'You fix a bug, open a pull request, and nobody ever looks at it.',
  repo: "What you'll see on a repo",
  issue: "What you'll see on an issue",
  mypr: "What you'll see on your own pull request",
  verdicts: 'What each verdict means',
  how: 'How batsy gets its answers.',
  install: 'Two ways to install.',
};

test('below the hero: eight sections in order, with their headings', () => {
  const ids = [...belowHero().matchAll(/<section class="band[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, SECTIONS);
  for (const [id, h] of Object.entries(HEADINGS)) assert.ok(section(id).includes(`<h2 class="big" id="${id}-title">${h}</h2>`), id);
  // The first heading has a plain paragraph under it, before the two frames.
  assert.match(section('demo'), /<\/h2>\s*<p class="intro">Some projects merge work from new people in a few days\. Others leave it open for months, or only merge work from their own team\. The repo page looks the same either way\. batsy adds one line that tells you which kind it is\.<\/p>\s*<\/header>/);
  assert.deepEqual([...section('demo').matchAll(/<figcaption class="shot-label">([^<]+)</g)].map((m) => m[1]), ['Without batsy', 'With batsy']);
  // On a repo: the panel walk-through first, then the three verdict lines.
  assert.ok(section('repo').indexOf('class="panel-notes"') < section('repo').indexOf('data-line="apap"'));
  for (const l of ['apap', 'peft', 'fastapi']) assert.match(section('repo'), new RegExp(`data-line="${l}"`));
  assert.match(section('issue'), /data-line="apap-248"/);
  assert.match(section('mypr'), /data-line="my-pr"/);
  // The hero is untouched and still comes first.
  assert.ok(page().indexOf('<section id="hero"') < page().indexOf('id="demo"'));
});

test('below the hero: only the two browser frames, no scroll pop-ups, no italics', () => {
  const html = belowHero();
  const frames = [...html.matchAll(/class="mock"[^>]*data-frame="(with|without)"[^>]*data-example="([^"]+)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(frames, [['without', 'godot'], ['with', 'godot']]);
  assert.equal((html.match(/class="mock"/g) || []).length, 2);
  assert.ok(/class="shot shot-before"[\s\S]*class="shot shot-after"/.test(section('demo')));
  assert.ok(!/data-reveal|<em\b|<i\b/.test(html));
  assert.ok(!/IntersectionObserver|data-reveal/.test(read('js/site.js') + read('js/demo.js') + read('css/site.css')));
  // The small "without" frame sits low on the left; the big "with" frame runs off the right edge.
  assert.match(read('css/site.css'), /\.shot-after \{[^}]*margin-right: calc\(-1 \* var\(--bleed\)/);
  assert.match(read('css/site.css'), /main \{\s*overflow-x: clip;/);
});

test('accuracy: one huge number, measured, with its date and the README link', () => {
  const acc = section('accuracy');
  // 161 of 7,614 sampled PRs had a wrong team or bot label in the 17 Dec 2026 audit.
  const share = (Math.round(((7614 - 161) / 7614) * 1000) / 10).toFixed(1);
  assert.match(acc, new RegExp(`<p class="huge">${share.replace('.', '\\.')}%</p>`));
  assert.match(acc, /<p class="huge-text">of 7,614 pull requests sorted correctly as team, bot or outsider<\/p>/);
  assert.match(acc, /<p class="huge-note">Checked on 17 Dec 2026\. <a href="https:\/\/github\.com\/KinjalGoswami68\/batsy#how-accurate-is-it">See how it was measured\.<\/a><\/p>/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8'), /^## How accurate is it$/m);
  // No other numbers in the section.
  const text = acc.replace(/<p class="kicker">[^<]*<\/p>/, '').replace(/<[^>]+>/g, ' ').replace(/https?:\S+/g, '');
  assert.deepEqual(text.match(/\d(?:[\d,.]*\d)?%?/g), ['97.9%', '7,614', '17', '2026']);
});

test('examples: only repos that matched in the audit, each with its real capture date', () => {
  const data = demo();
  const ids = Array.from(data.examples, (e) => e.id);
  assert.deepEqual(ids, ['godot', 'apap', 'peft', 'fastapi', 'apap-248', 'my-pr']);
  // The 4 misses of the 17 Dec 2026 audit never appear on the site.
  for (const missed of ['pandas', 'scikit-learn', 'httpx', 'litellm']) {
    assert.ok(!page().includes(missed) && !read('js/demo-data.js').includes(missed), missed);
  }
  for (const e of data.examples) assert.match(e.captured, /^2026-12-\d\dT/, e.id);
  // Every slot on the page has its example, and every example shows a date.
  for (const m of belowHero().matchAll(/data-(?:line|example|when)="([^"]+)"/g)) assert.ok(ids.includes(m[1]), m[1]);
  for (const id of ['godot', 'apap', 'peft', 'fastapi', 'apap-248', 'my-pr']) assert.match(belowHero(), new RegExp(`data-when="${id}"`), id);
  assert.match(section('demo'), /Counts from public GitHub data\./);
  for (const id of ['repo', 'issue', 'mypr']) assert.match(section(id), /Counts from public GitHub data\./, id);
  // The lines are batsy's own wording.
  const byId = Object.fromEntries(data.examples.map((e) => [e.id, e]));
  assert.equal(byId.apap.verdict.state, 'open');
  assert.equal(byId.peft.verdict.state, 'aboutHalf');
  assert.equal(byId.fastapi.verdict.state, 'hard');
  assert.equal(byId['apap-248'].issue.level, 3);
  assert.match(byId['my-pr'].line.parts.join(''), /^You've waited \d+ days\. Merged ones here took about \d+ days\./);
});

test('examples: counts only, no usernames', () => {
  const text = read('js/demo-data.js');
  assert.ok(!/user\d|KinjalGoswami68|"login"/i.test(text));
});

test('below the hero: no claims we never measured', () => {
  const text = belowHero().replace(/<[^>]+>/g, ' ');
  assert.ok(!/100\s?%|predicts?|saves?\b[^.]{0,30}\bhours?/i.test(text));
});

test('hero: no pop-up cards and no empty scroll space after them', () => {
  const hero = page().split('<!-- ============ Before and after ============ -->')[0];
  assert.ok(!/class="card|data-step|class="col /.test(hero));
  assert.match(read('css/hero.css'), /#hero \{[^}]*height: 100vh;/);
  assert.ok(!/420vh|\.card\b/.test(read('css/hero.css')));
  assert.ok(!/\.card|STEPS/.test(read('js/hero.js')));
});

test('below the hero: no numbered labels, no italic lines under headings, no maintainer line', () => {
  const html = belowHero();
  assert.ok(!/class="kicker"|class="dek"|class="maintainers"|On the repo's team/.test(html));
  assert.ok(!/\.kicker \{|\.dek \{|\.maintainers \{|\.privacy \{/.test(read('css/site.css')));
});

// The CSS for everything below the hero: the frames, batsy's lines and the sections.
const belowCss = () => {
  const css = read('css/site.css');
  return css.slice(css.indexOf('/* The browser frames show dark GitHub'), css.indexOf('/* ---------- Footer'));
};

test('colours below the hero: every section on the same near-black, no glows, no red or blue', () => {
  const kinds = [...belowHero().matchAll(/<section class="(band[^"]*)" id="([^"]+)"/g)].map((m) => m[2] + ':' + m[1]);
  assert.deepEqual(kinds, SECTIONS.map((id) => id + ':band band-ink'));
  assert.ok(!/band-paper/.test(page() + read('css/site.css')), 'no paper sections');
  assert.match(read('css/site.css'), /\.band-ink,\n\.wordmark \{\s*--band-bg: #0c0c0d;/);
  // Between sections only a very faint hairline.
  assert.match(read('css/site.css'), /\.band \+ \.band \{\s*border-top: 1px solid rgba\(255, 255, 255, 0\.06\);/);
  // The one gradient: the first section's top fades from see-through to black, so the hero melts in.
  const fade = /#demo \{\s*background: linear-gradient\(180deg, rgba\(12, 12, 13, 0\), var\(--band-bg\)[^;]*;\s*\}/;
  assert.match(read('css/site.css'), fade);
  const css = belowCss().replace(fade, '');
  for (const gone of ['gradient(', 'ff2d55', 'b0123a', '255, 45, 85', '37, 62, 131', 'cherry', '4493f8', 'f78166', '#6f8dff']) {
    assert.ok(!css.includes(gone), gone);
  }
});

test('every text colour below the hero passes normal contrast (4.5:1) on its background', () => {
  const lum = (hex) => {
    const c = hex.match(/\w\w/g).map((h) => parseInt(h, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const css = belowCss();
  const vars = (sel) => Object.fromEntries([...css.match(new RegExp(sel + ' \\{([^}]*)\\}'))[1].matchAll(/(--[\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));
  for (const sel of ['\\.band-ink,\\n\\.wordmark']) {
    const v = vars(sel);
    for (const t of ['--text', '--text-strong', '--text-dim', '--text-faint']) assert.ok(ratio(v[t], v['--band-bg']) >= 4.5, sel + t);
  }
  const frame = vars('\\.mock');
  for (const t of ['--gh-fg', '--gh-muted', '--gh-success', '--gh-attention', '--gh-danger']) assert.ok(ratio(frame[t], frame['--gh-bg']) >= 4.5, t);
  const dark = vars('\\.answer-line,\\n\\.panel-line');
  for (const t of ['--gh-fg', '--gh-muted', '--gh-accent']) assert.ok(ratio(dark[t], vars('\\.band-ink,\\n\\.wordmark')['--band-bg']) >= 4.5, t);
});

test('wordmark: the whole word in beige on black, sliced once by a thin gap in the background colour', () => {
  // The wordmark is the last thing before the footer.
  assert.match(belowHero(), /<p class="wordmark" aria-hidden="true">batsy<\/p>\s*$/);
  const css = belowCss();
  const mark = css.match(/\.wordmark \{([^}]*font:[^}]*)\}/)[1];
  assert.match(mark, /color: var\(--text-strong\);/);
  assert.ok(!/overflow: hidden|height:/.test(mark), 'nothing cut off');
  assert.match(css, /\.wordmark::after \{[^}]*height: 6px;[^}]*background: var\(--band-bg\);/);
});

test('every answer: the list holds every headline in lib/verdict.js, once each', () => {
  const { HEADLINES } = require('../lib/verdict.js');
  const states = [...section('verdicts').matchAll(/data-verdict-line="(\w+)"/g)].map((m) => m[1]);
  // Ordered by merge rate on the page, so compare as sets.
  assert.deepEqual([...states].sort(), Object.keys(HEADLINES).sort());
  assert.equal(JSON.stringify(demo().verdicts), JSON.stringify(Object.entries(HEADLINES).map(([state, headline]) => ({ state, headline }))));
  // The cut-offs in the sentences are the ones in config.js.
  const CFG = require('../config.js');
  const pct = (x) => Math.round(x * 100);
  const v = section('verdicts');
  assert.match(v, new RegExp(`Between ${pct(CFG.openMergeRate - CFG.borderlineBand)} and ${pct(CFG.openMergeRate + CFG.borderlineBand)} in every 100`));
  assert.match(v, new RegExp(`Between ${pct(CFG.selectiveMergeRate - CFG.borderlineBand)} and ${pct(CFG.selectiveMergeRate + CFG.borderlineBand)} in every 100`));
  assert.match(v, new RegExp(`Fewer than ${pct(CFG.selectiveMergeRate - CFG.borderlineBand)} in every 100`));
  assert.match(v, new RegExp(`${CFG.earlyReadMin} to ${CFG.minOutsidePrs - 1} outside PRs`));
  assert.match(v, new RegExp(`No outside PR merged in ${CFG.quietDays} days`));
});

test('issue checks: same order and marks as the extension', () => {
  const badge = fs.readFileSync(path.join(__dirname, '..', 'ui/badge.js'), 'utf8');
  const glyphs = Function(`return ${badge.match(/const ISSUE_GLYPHS = (\{[^}]*\})/)[1]}`)();
  const rows = [...section('issue').matchAll(/<li data-level="(\w+)"><span class="b-glyph" aria-hidden="true">([^<]+)<\/span>/g)];
  assert.deepEqual(rows.map((m) => m[1]), ['1', '2', '3', 'own', '4', '5', '6', '7']);
  for (const [, level, glyph] of rows) assert.equal(glyph, glyphs[level], level);
});

test('panel lines: every labelled row exists in the godot panel', () => {
  const godot = demo().examples.find((e) => e.id === 'godot').verdict;
  const labels = [...section('repo').matchAll(/data-label="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(labels.length, 7);
  for (const l of labels) assert.ok(l === 'Next step' || godot.answers.some((a) => a.label === l), l);
});

test('nav: a plain star link', () => {
  assert.match(page(), /<li class="nav-optional"><a href="https:\/\/github\.com\/KinjalGoswami68\/batsy" target="_blank" rel="noopener"><span class="star" aria-hidden="true">★<\/span> Star on GitHub/);
  // No live star count: nothing on the page calls GitHub's API.
  assert.ok(!/api\.github\.com/.test(page() + read('js/site.js') + read('js/demo.js')));
});

test('install: the Edge column tells Chrome users where to go', () => {
  assert.match(section('install'), /The store link only works in Microsoft Edge\. On Chrome, use the Chrome steps\./);
});

// ---------- One palette on the home page ----------
// A colour counts as red, blue or purple when it is clearly tinted (max - min
// channel above 0.08) and its hue is under 20 or from 180 to 360 degrees.
// Warm beige (hue about 35) and plain greys pass.
const tinted = ([r, g, b]) => {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), c = max - min;
  if (max === 0 || c / Math.max(max, 1) <= 0.08) return false;
  let h = max === r ? ((g - b) / c) % 6 : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
  h = (h * 60 + 360) % 360;
  return h < 20 || h >= 180;
};
const coloursIn = (text) => {
  const out = [];
  for (const m of text.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    out.push([m[0], h.match(/../g).map((x) => parseInt(x, 16) / 255)]);
  }
  for (const m of text.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g)) out.push([m[0], [m[1], m[2], m[3]].map((x) => x / 255)]);
  for (const m of text.matchAll(/(?<!normalize\()vec3\(([\d.]+),([\d.]+),([\d.]+)\)/g)) out.push([m[0], [m[1], m[2], m[3]].map(Number)]);
  return out;
};
const allowedCss = (css) => {
  // The frames and batsy's lines keep their real colours: the verdict marks and the bat icon's square.
  const start = css.indexOf('/* The browser frames show dark GitHub');
  return css.slice(0, start) + css.slice(css.indexOf('/* ---------- Below the hero'));
};

test('home page: no red, blue or purple in the hero, the background, the nav or the page', () => {
  for (const f of ['css/hero.css', 'js/gl/bat.js', 'js/gl/goo-button.js', 'js/hero.js', 'index.html']) {
    for (const [txt, rgb] of coloursIn(read(f))) assert.ok(!tinted(rgb), `${f}: ${txt}`);
  }
  // site.css is shared with stats and 404. On the home page every palette variable
  // is reset, and every literal colour in a rule that reaches the home page is either
  // neutral or behind a variable the home page sets.
  const css = read('css/site.css');
  const home = css.match(/body:has\(#hero\) \{([^}]*)\}/)[1];
  for (const [txt, rgb] of coloursIn(home)) assert.ok(!tinted(rgb), `home palette: ${txt}`);
  for (const m of css.match(/:root \{([^}]*)\}/)[1].matchAll(/(--[\w-]+): ([^;]+);/g)) {
    if (coloursIn(m[2]).some(([, rgb]) => tinted(rgb))) assert.ok(home.includes(`${m[1]}:`), `${m[1]} is reset on the home page`);
  }
  // Class names and ids the home page really uses: in its HTML, or added by its scripts.
  const src = read('index.html') + read('js/site.js') + read('js/demo.js');
  const used = new Set([...src.matchAll(/(?:class="|class: '|classList\.(?:add|toggle)\('|id=")([^"']+)/g)].flatMap((m) => m[1].split(/\s+/)));
  for (const rule of allowedCss(css).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const reaches = rule[1].split(',').some((sel) => [...sel.matchAll(/[.#]([\w-]+)/g)].every((c) => used.has(c[1])));
    // body's glowing room background is replaced on the home page by flat near-black.
    if (rule[1].trim() === 'body') { assert.match(home, /background: #0c0c0d;/); continue; }
    if (!reaches || /^\s*:root\s*$/.test(rule[1]) || /@keyframes|^\s*(from|to|\d+%)\s*$/.test(rule[1])) continue;
    // The verdict marks keep their real green, amber and red.
    const literal = rule[2].replace(/var\(--[\w-]+,[^;]*\)/g, '').replace(/--gh-(success|attention|danger): [^;]+;/g, '');
    for (const [txt, rgb] of coloursIn(literal)) assert.ok(!tinted(rgb), `${rule[1].trim()}: ${txt}`);
  }
});

test('hero palette: beige "outside PRs?", a paper button with black text, a beige logo mark', () => {
  const hero = read('css/hero.css');
  assert.match(hero, /--beige: #efe9de;/);
  assert.match(hero, /#hero h1 em \{ color: var\(--beige\); \}/);
  assert.match(hero, /#hero \.cta \{[^}]*color: var\(--ink\);\s+background: var\(--beige\);/);
  // The goo is the same warm beige, a touch darker so its shine shows.
  const [gr, gg, gb] = read('js/gl/goo-button.js').match(/const BASE = \[([\d.]+), ([\d.]+), ([\d.]+)\]/).slice(1).map(Number);
  assert.ok(gr > gg && gg > gb && gr - gb < 0.1, 'warm beige goo');
  assert.match(hero, /--ink: #0c0c0d;/);
  assert.match(read('css/site.css'), /body:has\(#hero\) \{[^}]*--cherry-hi: #efe9de;/);
});
