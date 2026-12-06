// GitHub releases (the releases.atom feed of a repository).
//
// "v2.1.307" alone says nothing, so the product name goes in front. Only STABLE releases are news: a tag or
// title with alpha / beta / rc / preview / nightly / canary / dev / pre, or a "1.2.3-something" version, is
// dropped (the title of an ollama pre-release can read "v0.40.9" while its tag says "-rc1", so the tag counts too).
import { fetchFeed } from './rss.js';

const PRE = /(?:^|[^a-z])(?:alpha|beta|rc\d*|preview|nightly|canary|dev|pre|snapshot|insiders?|experimental)(?:[^a-z]|$)|\d+\.\d+\.\d+-[\w.]+/i;
const BIG_NOTES = /\b(breaking|new model|security|deprecat\w*|migration)\b/i;
const VER_RE = /v?\d+(?:\.\d+)+\S*/;
const DATE_VER_RE = /\b\d{4}-\d{2}-\d{2}\b/;

export const tagOf = (url = '') => {
  const raw = String(url).split('/releases/tag/')[1] ?? '';
  try { return decodeURIComponent(raw); } catch { return raw; }
};
const versionOf = (s) => String(s ?? '').match(/(\d+)\.(\d+)(?:\.(\d+))?/)?.slice(1, 3).map(Number) ?? null;
export const isPrerelease = (title, url = '') => PRE.test(String(title ?? '')) || PRE.test(tagOf(url));

function releaseVersion(title, url) {
  const t = String(title ?? '');
  const tag = tagOf(url);
  return t.match(VER_RE)?.[0] ?? tag.match(VER_RE)?.[0] ?? t.match(DATE_VER_RE)?.[0] ?? tag.match(DATE_VER_RE)?.[0] ?? '';
}

export function stableReleases(items, { label = 'Release', limit = 3 } = {}) {
  const withVer = (Array.isArray(items) ? items : [])
    .map((item) => ({ item, ver: releaseVersion(item.title, item.url) }))
    .filter(({ item, ver }) => Boolean(ver) && !isPrerelease(item.title, item.url))
    .sort((a, b) => b.item.ts - a.item.ts);
  const seen = new Set();
  const deduped = withVer.filter(({ ver }) => {
    const base = ver.match(/\d+\.\d+\.\d+/)?.[0] ?? ver;
    return !seen.has(base) && seen.add(base);
  });
  return deduped.slice(0, limit).map(({ item, ver }) => {
    const idx = withVer.findIndex((entry) => entry.item === item);
    const cur = versionOf(ver);
    const nextEntry = withVer[idx + 1];
    const prev = nextEntry ? versionOf(nextEntry.ver) : null;
    const bodyLen = item.meta?.bodyLen ?? 0;
    const stepChanged = !nextEntry || (cur && prev ? (cur[0] !== prev[0] || cur[1] !== prev[1]) : true);
    const substantial = stepChanged || bodyLen > 3000 || BIG_NOTES.test(item.snippet ?? '');
    return {
      ...item,
      title: `${label} ${ver} released`,
      snippet: (item.snippet ?? '').slice(0, 300),
      meta: { release: true, repo: true, substantial },
    };
  });
}

export async function verifyGithubReleases(url, fetchFn) {
  const res = await fetchFn(url, { accept: 'application/atom+xml, application/xml, text/xml, */*', timeoutMs: 12_000, maxBytes: 1_500_000 });
  if (res.status === 404) throw new Error('GitHub repository not found (or it is private).');
  if (res.status !== 200) throw new Error(`GitHub answered HTTP ${res.status}.`);
  const xml = Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body ?? '');
  if (!/<feed[\s>]/i.test(xml.slice(0, 3000))) throw new Error('GitHub did not return a valid releases feed.');
  return true;
}

export const githubReleases = {
  type: 'github-releases',
  title: 'GitHub releases',
  configSchema: {
    type: 'object',
    required: ['url'],
    properties: {
      url: { type: 'string', format: 'uri', description: 'The repository release feed, e.g. https://github.com/owner/repo/releases.atom' },
      label: { type: 'string', description: 'Product name put in front of the version (defaults to the instance name).' },
    },
  },
  credentials: [],
  defaultSchedule: { every: '30m' },
  cost: { kind: 'free' },
  async fetch(ctx) {
    const label = ctx.config.label ?? ctx.config.name ?? 'Release';
    const items = await fetchFeed(ctx, { url: ctx.config.url, limit: 40, keepBodyLen: true });
    return stableReleases(items, { label, limit: ctx.config.limit ?? 3 });
  },
};

export default githubReleases;
