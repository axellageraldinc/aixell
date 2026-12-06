// GitHub user or organization watcher: tracks new repositories and stable releases across a user's
// or org's public repos. Uses ETag (304 Not Modified costs zero API quota) and fetches individual
// release feeds via public releases.atom (also zero API quota). Works without a token, and
// automatically uses a GitHub token when one is configured.
import { fetchJson } from './http.js';
import { fetchFeed } from './rss.js';
import { stableReleases } from './github-releases.js';

const API = 'https://api.github.com';
const DAY_MS = 86_400_000;
const NEW_REPO_MAX_AGE_MS = 72 * 3_600_000;
const RELEASE_WINDOW_MS = 7 * DAY_MS;
const PAUSE_MS = 30 * 60_000;
const MAX_RELEASE_REPOS = 6;
const REPOS_PER_PAGE = 10;

const GH_HEADERS = (token) => ({
  Accept: 'application/vnd.github+json',
  'User-Agent': 'aixell-fresh',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

const headerOf = (headers, name) => {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) ?? '';
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === lower) return String(v ?? '');
  return '';
};

export function ownerOf(config = {}) {
  if (typeof config.owner === 'string' && config.owner.trim()) return config.owner.trim();
  const raw = String(config.url ?? '').trim();
  const match = raw.match(/github\.com\/(?:orgs\/)?([A-Za-z0-9-]{1,39})(?:\/|$|\?)/i);
  return match?.[1] ?? '';
}

export async function resolveGithubUser(owner, fetchFn, { token = null } = {}) {
  const clean = String(owner ?? '').trim();
  if (!clean) throw new Error('A GitHub username is required.');
  const apiUrl = `${API}/users/${encodeURIComponent(clean)}`;
  const res = await fetchFn(apiUrl, { accept: 'application/vnd.github+json', headers: GH_HEADERS(token), timeoutMs: 12_000, maxBytes: 512_000 });
  if (res.status === 404) throw new Error('GitHub user or organization not found.');
  if (res.status === 200) {
    let data = null;
    try { data = JSON.parse(Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body ?? '')); } catch { /* ignore */ }
    const login = data?.login || clean;
    const title = String(data?.name || login).trim();
    return { owner: login, url: `https://github.com/${login}`, title };
  }
  if (res.status === 403 || res.status === 429) {
    // Unauthenticated API limit reached: fall back to checking the public profile page.
    const page = await fetchFn(`https://github.com/${encodeURIComponent(clean)}`, { accept: 'text/html', timeoutMs: 12_000, maxBytes: 512_000 });
    if (page.status === 404) throw new Error('GitHub user or organization not found.');
    if (page.status === 200) return { owner: clean, url: `https://github.com/${clean}`, title: clean };
  }
  throw new Error(`GitHub answered HTTP ${res.status}.`);
}

function newRepoCandidate(repo, owner, cat, now) {
  const created = Date.parse(repo.created_at) || 0;
  if (!created || now - created > NEW_REPO_MAX_AGE_MS) return null;
  const desc = String(repo.description ?? '').replace(/\s+/g, ' ').trim();
  const topics = Array.isArray(repo.topics) ? repo.topics.slice(0, 5).map(String) : [];
  const full = repo.full_name || `${owner}/${repo.name}`;
  const license = repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION' ? repo.license.spdx_id : '';
  return {
    title: `${full}: ${desc || 'New GitHub repository'}`.slice(0, 160),
    url: repo.html_url || `https://github.com/${full}`,
    snippet: `${desc || `New repository by ${owner}.`}${topics.length ? ` Topics: ${topics.join(', ')}.` : ''}`.slice(0, 300),
    ts: created,
    image: null,
    cat,
    meta: {
      via: 'github-user',
      owner,
      repo: full,
      watched: true,
      gh: { repo: full, stars: repo.stargazers_count ?? 0, d24: 0, d7: 0, today: 0, lang: repo.language ?? '', license, topics, coba: '', created, young: true },
    },
  };
}

export const githubUser = {
  type: 'github-user',
  title: 'GitHub user',
  configSchema: {
    type: 'object',
    required: ['url'],
    properties: {
      url: { type: 'string', format: 'uri', description: 'GitHub profile URL, e.g. https://github.com/owner' },
      owner: { type: 'string', description: 'GitHub username or organization login.' },
    },
  },
  credentials: [{ key: 'token', label: 'GitHub token', secret: true, required: false }],
  defaultSchedule: { every: '60m' },
  cost: { kind: 'free' },
  async fetch(ctx) {
    const owner = ownerOf(ctx.config);
    if (!owner) throw new Error('no GitHub user configured');
    const now = ctx.now ? ctx.now() : Date.now();
    const state = ctx.state;
    const pauseUntil = state?.get?.('gh-user-pause', 0) ?? 0;
    if (!ctx.force && pauseUntil > now) return [];

    const token = ctx.secret?.('token') ?? null;
    const prevEtag = ctx.force ? '' : (state?.get?.('gh-user-etag', '') ?? '');
    const url = `${API}/users/${encodeURIComponent(owner)}/repos?sort=pushed&direction=desc&per_page=${REPOS_PER_PAGE}`;
    const res = await fetchJson(ctx, url, {
      timeoutMs: 15_000,
      headers: { ...GH_HEADERS(token), ...(prevEtag ? { 'If-None-Match': prevEtag } : {}) },
    });

    if (res.status === 304) return [];
    if (res.status === 403 || res.status === 429) {
      state?.set?.('gh-user-pause', now + PAUSE_MS);
      throw new Error('github rate limited');
    }
    if (res.status === 404) throw new Error(`github user ${owner} not found`);
    if (res.status !== 200 || !Array.isArray(res.data)) throw new Error(`github ${res.status}`);

    const etag = headerOf(res.headers, 'etag');
    if (etag) state?.set?.('gh-user-etag', etag);
    if (pauseUntil) state?.set?.('gh-user-pause', 0);

    const cat = ctx.config.cat;
    const repos = res.data.filter((r) => r && !r.fork && !r.archived && !r.disabled && r.name);
    const prevPushed = state?.get?.('gh-user-pushed', {}) ?? {};
    const nextPushed = { ...prevPushed };
    const candidates = [];

    for (const repo of repos) {
      const card = newRepoCandidate(repo, owner, cat, now);
      if (card) candidates.push(card);
    }

    const active = repos
      .filter((r) => {
        const pushed = Date.parse(r.pushed_at) || 0;
        if (pushed && now - pushed > RELEASE_WINDOW_MS) return false;
        return ctx.force || prevPushed[r.full_name] !== r.pushed_at;
      })
      .slice(0, MAX_RELEASE_REPOS);

    for (const repo of active) {
      const full = repo.full_name || `${owner}/${repo.name}`;
      try {
        const feedItems = await fetchFeed(ctx, { url: `https://github.com/${full}/releases.atom`, limit: 20, keepBodyLen: true });
        const rels = stableReleases(feedItems, { label: repo.name, limit: 2 });
        for (const rel of rels) {
          candidates.push({ ...rel, cat, meta: { ...rel.meta, via: 'github-user', owner, watched: true } });
        }
        nextPushed[full] = repo.pushed_at ?? '';
      } catch {
        // One repo failing its release feed should not break the whole user watch.
      }
    }

    const keys = Object.keys(nextPushed);
    if (keys.length > 50) for (const k of keys.slice(0, keys.length - 50)) delete nextPushed[k];
    state?.set?.('gh-user-pushed', nextPushed);

    const limit = Number.isFinite(ctx.config.limit) ? ctx.config.limit : 10;
    return candidates.sort((a, b) => b.ts - a.ts).slice(0, limit);
  },
};

export default githubUser;
