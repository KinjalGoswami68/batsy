// batsy site stats: release downloads, stars and the latest version, fetched
// live in the visitor's browser from GitHub's public API (no token).
// Drop-in: paste the stats block from stats.html into a page, with its
// stylesheet link (css/stats.css) and this script. It only reads public GitHub data; the extension itself is untouched.
(function (root) {
  'use strict';

  const API = 'https://api.github.com';
  const DEFAULT_REPO = 'KinjalGoswami68/batsy';
  // Reloads within this window reuse the saved numbers instead of spending
  // the visitor's 60-requests-per-hour GitHub allowance.
  const CACHE_MS = 10 * 60 * 1000;
  const CACHE_PREFIX = 'batsy-stats:v1:';
  // Safety cap on release pages (100 per page); far more than batsy needs.
  const MAX_PAGES = 10;

  // ---------- Pure parts (tested in Node) ----------

  // Sum of download_count over every asset of every release given.
  function sumDownloads(releases) {
    return releases.reduce(
      (total, release) =>
        total + (release.assets || []).reduce((s, asset) => s + (Number.isFinite(asset.download_count) ? asset.download_count : 0), 0),
      0,
    );
  }

  // The newest published release that isn't a draft or pre-release, or null.
  // published_at, not created_at: created_at moves when a tag is moved.
  function latestRelease(releases) {
    const stable = releases.filter((r) => !r.draft && !r.prerelease && r.published_at);
    stable.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
    return stable[0] || null;
  }

  function summarize(releases, repoInfo) {
    const latest = latestRelease(releases);
    return {
      totalDownloads: sumDownloads(releases),
      latestDownloads: latest ? sumDownloads([latest]) : null,
      stars: Number.isInteger(repoInfo.stargazers_count) ? repoInfo.stargazers_count : null,
      latestTag: latest ? latest.tag_name : null,
      latestDate: latest ? latest.published_at : null,
      latestUrl: latest ? latest.html_url : null,
    };
  }

  // URL of the next page from GitHub's Link header, or null.
  function nextLink(header) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(header || '');
    return match ? match[1] : null;
  }

  async function getJson(fetchFn, url) {
    const res = await fetchFn(url, { credentials: 'omit' });
    // 403/429 (rate limit) and every other failure land here.
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
    return { data: await res.json(), next: nextLink(res.headers.get('link')) };
  }

  async function fetchStats(fetchFn, repo) {
    const releases = [];
    let url = `${API}/repos/${repo}/releases?per_page=100`;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const result = await getJson(fetchFn, url);
      releases.push(...result.data);
      url = result.next;
    }
    const { data: repoInfo } = await getJson(fetchFn, `${API}/repos/${repo}`);
    return summarize(releases, repoInfo);
  }

  // Browser storage can be missing or blocked (private mode, settings): then
  // we simply don't save, and nothing breaks.
  function readSaved(storage, key) {
    try {
      const value = JSON.parse(storage.getItem(key));
      return value && typeof value.savedAt === 'number' && value.stats ? value : null;
    } catch {
      return null;
    }
  }

  function writeSaved(storage, key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
    } catch {
      // not saving is fine
    }
  }

  /**
   * Returns {stats, source, savedAt}. source is:
   *   'live'        just fetched from GitHub
   *   'saved'       saved less than 10 minutes ago, so GitHub wasn't asked
   *   'saved-stale' GitHub failed; these are the last saved numbers
   *   'none'        GitHub failed and nothing was saved: stats is null
   * On failure it never invents numbers: no zeros, only saved data or null.
   */
  async function loadStats({ fetchFn, storage, repo = DEFAULT_REPO, now = Date.now() }) {
    const key = CACHE_PREFIX + repo;
    const saved = storage ? readSaved(storage, key) : null;
    if (saved && now - saved.savedAt < CACHE_MS) return { stats: saved.stats, source: 'saved', savedAt: saved.savedAt };
    try {
      const stats = await fetchStats(fetchFn, repo);
      if (storage) writeSaved(storage, key, { savedAt: now, stats });
      return { stats, source: 'live', savedAt: now };
    } catch {
      if (saved) return { stats: saved.stats, source: 'saved-stale', savedAt: saved.savedAt };
      return { stats: null, source: 'none', savedAt: null };
    }
  }

  function formatNumber(n) {
    return Number.isFinite(n) ? new Intl.NumberFormat('en').format(n) : null;
  }

  function formatDate(iso) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function formatTime(ms) {
    return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }

  /**
   * What to show. Every value is a string, or null for "not available"
   * (drawn as a dash). A failure never turns into "0".
   */
  function viewModel(result) {
    const s = result.stats;
    let note = '';
    if (result.source === 'saved-stale') note = `Couldn't reach GitHub just now. Showing numbers saved at ${formatTime(result.savedAt)}.`;
    if (result.source === 'none') note = "Couldn't reach GitHub just now. Try again in a few minutes.";
    return {
      total: s ? formatNumber(s.totalDownloads) : null,
      latest: s ? formatNumber(s.latestDownloads) : null,
      stars: s ? formatNumber(s.stars) : null,
      version: s && s.latestTag ? s.latestTag : null,
      versionUrl: s && s.latestUrl ? s.latestUrl : null,
      versionDate: s ? formatDate(s.latestDate) : null,
      note,
    };
  }

  // ---------- Browser parts ----------

  // A dash on screen, "Not available" for screen readers.
  function dash(doc) {
    const frag = doc.createDocumentFragment();
    const shown = doc.createElement('span');
    shown.setAttribute('aria-hidden', 'true');
    shown.textContent = '—';
    const spoken = doc.createElement('span');
    spoken.className = 'batsy-sr';
    spoken.textContent = 'Not available';
    frag.append(shown, spoken);
    return frag;
  }

  function fill(block, name, text) {
    const el = block.querySelector(`[data-stat="${name}"]`);
    if (el) el.replaceChildren(text === null ? dash(block.ownerDocument) : text);
  }

  function render(block, v) {
    const doc = block.ownerDocument;
    fill(block, 'total', v.total);
    fill(block, 'latest', v.latest);
    fill(block, 'stars', v.stars);
    const version = block.querySelector('[data-stat="version"]');
    if (version) {
      if (v.version === null) {
        version.replaceChildren(dash(doc));
      } else {
        const name = v.versionUrl ? doc.createElement('a') : doc.createElement('span');
        if (v.versionUrl) name.href = v.versionUrl;
        name.textContent = v.version;
        const when = doc.createElement('small');
        when.textContent = v.versionDate ? `released ${v.versionDate}` : '';
        version.replaceChildren(name, when);
      }
    }
    const note = block.querySelector('[data-stat="note"]');
    if (note) note.textContent = v.note;
    block.removeAttribute('aria-busy');
  }

  function safeStorage() {
    try {
      return root.localStorage;
    } catch {
      return null;
    }
  }

  async function start(doc) {
    const blocks = doc.querySelectorAll('[data-batsy-stats]');
    if (!blocks.length) return;
    for (const block of blocks) {
      block.setAttribute('aria-busy', 'true');
      const result = await loadStats({
        fetchFn: root.fetch.bind(root),
        storage: safeStorage(),
        repo: block.getAttribute('data-repo') || DEFAULT_REPO,
      });
      render(block, viewModel(result));
    }
  }

  const api = { sumDownloads, latestRelease, summarize, nextLink, loadStats, viewModel, CACHE_MS };
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else if (root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', () => start(root.document));
    else start(root.document);
  }
})(globalThis);
