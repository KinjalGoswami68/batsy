// Builds site/js/demo-data.js: the examples in the website's live demo.
// Every line of text comes from batsy's own code (lib/), run on real data
// saved in test/fixtures, so the demo can't drift from what the extension says.
// Run from the project folder:  node tools/demo-data.js
// test/demo-data.test.js fails if the committed file is out of date.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CFG = require('../config.js');
const { summarizePrs, searchDates, summarizeSearches } = require('../lib/prs.js');
const { computeVerdict, HEADLINES } = require('../lib/verdict.js');
const { extractIssueFacts, addSearchResults, issueStatus } = require('../lib/claims.js');
const { prFacts, trackerLine } = require('../lib/mypr.js');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures', `${name}.json`), 'utf8'));
// When the issue examples were fetched; their ages ("asked 3 days ago") are relative to this.
const CAPTURED = '2026-12-03T16:02:33Z';
const NOW = Date.parse(CAPTURED);

// windows: the fixture prefix of the three saved searches (two windows, then
// still-waiting) and the assignable list (the team), turned into the cached
// entry exactly as the worker does.
function repoVerdict({ windows, repo, openPrs = null }) {
  const archived = Boolean(repo && repo.archived);
  const prsLocked = Boolean(repo && repo.pull_request_creation_policy === 'collaborators_only');
  const search = (part) => fixture(`${windows}-search-${part}`);
  const now = windows ? Date.parse(search('w1').fetched_at) : NOW;
  const d = searchDates(CFG, now);
  const sample = windows
    ? summarizeSearches(
        [{ ...d.windows[0], data: search('w1') }, { ...d.windows[1], data: search('w2') }],
        search('waiting'),
        CFG,
        now,
        { logins: fixture(`${windows}-assignees`).people.map((p) => p.login.toLowerCase()) },
      )
    : { summary: summarizePrs([], CFG, now), windows: [], waiting: null };
  const pushedAt = repo && repo.pushed_at ? Date.parse(repo.pushed_at) : null;
  const v = computeVerdict({ archived, prsLocked, pushedAt, ...sample }, CFG, now, openPrs);
  return { state: v.state, headline: v.headline, stats: v.stats, answers: v.answers, reasons: v.reasons, hints: v.hints, nextStep: v.nextStep, sample };
}
// The repo examples' capture time, from their saved searches.
const capturedAt = (windows) => fixture(`${windows}-search-w1`).fetched_at;
const strip = ({ sample, ...v }) => v;

function issueLine({ issue, timeline, search, repo, number }) {
  let facts = extractIssueFacts(fixture(issue), fixture(timeline), CFG, { repo });
  if (search) facts = addSearchResults(facts, fixture(search), { repo, number });
  const s = issueStatus(facts, CFG, NOW, null);
  return { level: s.level, parts: s.parts, notes: s.notes, own: Boolean(s.own) };
}

// The tracker on Kinjal's own open PR (huggingface/peft#4323), with the
// peft repo numbers batsy kept from the same visit, exactly as pr.js passes them.
function myPrLine() {
  const pr = fixture('peft-pr-4323');
  const team = fixture('peft-assignees').people.map((p) => p.login.toLowerCase());
  const { sample: s } = repoVerdict({ windows: 'peft', repo: fixture('peft-repo') });
  const repo = { archived: false, teamPending: false, merged: s.summary.mergedOutside, judged: s.summary.judgedOutside, median: s.summary.medianDaysToMerge, evidence: s.evidence || null };
  const facts = prFacts(pr, fixture('peft-pr-4323-timeline').events);
  const line = trackerLine(facts, { viewer: pr.user.login, teamLogins: team, teamPending: false, checksFailing: false, repo, now: Date.parse(pr.fetched_at) }, CFG);
  return { rule: line.rule, parts: line.parts.map((x) => (typeof x === 'string' ? x : x.text)) };
}

const apap = repoVerdict({ windows: 'apap' });

// Only repos whose verdict matched the full count in the 17 Dec 2026 audit
// (godot, apap, fastapi, peft) are shown on the site.
function build() {
  return {
    examples: [
      { id: 'godot', kind: 'repo', owner: 'godotengine', repo: 'godot', openPrs: null, captured: capturedAt('godot'), verdict: strip(repoVerdict({ windows: 'godot', repo: fixture('godot-repo') })) },
      { id: 'apap', kind: 'repo', owner: 'accordproject', repo: 'apap', openPrs: null, captured: capturedAt('apap'), verdict: strip(apap) },
      { id: 'peft', kind: 'repo', owner: 'huggingface', repo: 'peft', openPrs: null, captured: capturedAt('peft'), verdict: strip(repoVerdict({ windows: 'peft', repo: fixture('peft-repo') })) },
      { id: 'fastapi', kind: 'repo', owner: 'fastapi', repo: 'fastapi', openPrs: 44, captured: capturedAt('fastapi'), verdict: strip(repoVerdict({ windows: 'fastapi', openPrs: 44 })) },
      {
        id: 'apap-248',
        kind: 'issue',
        owner: 'accordproject',
        repo: 'apap',
        captured: CAPTURED,
        issue: { number: 248, ...issueLine({ issue: 'apap-issue-248', timeline: 'apap-issue-248-timeline', repo: 'accordproject/apap', number: 248 }) },
      },
      { id: 'my-pr', kind: 'pull', owner: 'huggingface', repo: 'peft', captured: fixture('peft-pr-4323').fetched_at, line: myPrLine() },
    ],
    // Every headline the extension can show, in its own words, for the
    // "Every answer" list.
    verdicts: Object.entries(HEADLINES).map(([state, headline]) => ({ state, headline })),
  };
}

function render(data) {
  return (
    '// Generated by tools/demo-data.js from batsy\'s own code and saved real data.\n' +
    '// Do not edit by hand: run  node tools/demo-data.js  to rebuild it.\n' +
    `window.BATSY_DEMO = ${JSON.stringify(data, null, 2)};\n`
  );
}

const OUT = path.join(ROOT, 'site/js/demo-data.js');
module.exports = { build, render, OUT };

if (require.main === module) {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, render(build()));
  console.log(`Wrote ${path.relative(ROOT, OUT)}`);
}
