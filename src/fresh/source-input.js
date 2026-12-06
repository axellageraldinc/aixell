// Pure (no network) classifier for a manually entered watch target. Recognises:
//   - YouTube channel: youtube.com/@name, /channel/UC..., /c/..., /user/..., /feeds/videos.xml?channel_id=...
//   - X account:       x.com/name, twitter.com/name, or @name (no dot)
//   - GitHub repo:     github.com/owner/repo (or .../releases, .../releases.atom)
//   - GitHub user/org: github.com/owner (or github.com/orgs/owner)
//   - Bluesky account: @name.bsky.social or bsky.app/profile/name.bsky.social
//   - Anything else:   a website or RSS/Atom feed URL
//
// An optional `hintKind` ('auto' | 'youtube' | 'x-account' | 'github-user' | 'github-releases' | 'bluesky' | 'rss')
// lets the reader also enter bare handles or slugs (e.g. `owner/repo`, `karpathy`, `@mkbhd`, `UC...`).

const BSKY_HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const X_HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const YT_CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{20,32}$/;
const YT_TABS = new Set(['featured', 'videos', 'shorts', 'streams', 'live', 'podcasts', 'playlists', 'community', 'posts', 'releases', 'courses', 'about', 'store']);

const X_RESERVED = new Set([
  'i', 'home', 'explore', 'search', 'hashtag', 'intent', 'share', 'settings', 'messages',
  'notifications', 'compose', 'login', 'logout', 'signup', 'tos', 'privacy', 'account',
]);
const GH_RESERVED = new Set([
  'settings', 'explore', 'trending', 'topics', 'notifications', 'marketplace', 'sponsors',
  'pulls', 'issues', 'login', 'logout', 'signup', 'join', 'search', 'features', 'pricing',
  'about', 'enterprise', 'organizations', 'orgs', 'codespaces', 'copilot', 'security',
  'site', 'new', 'apps', 'collections', 'events', 'readme', 'customer-stories', 'team',
]);

export const SOURCE_KINDS = ['auto', 'youtube', 'x-account', 'github-user', 'github-releases', 'bluesky', 'rss'];

const xHandleOk = (text) => X_HANDLE_RE.test(text) && !X_RESERVED.has(text.toLowerCase());
const ownerOk = (text) => OWNER_RE.test(text) && !GH_RESERVED.has(text.toLowerCase());
const repoOk = (text) => REPO_RE.test(text) && text !== '.' && text !== '..';
const withScheme = (text) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text.replace(/^\/+/, '')}`);

function parseHttpUrl(text) {
  let url;
  try { url = new URL(withScheme(text)); } catch { return { error: 'That is not a valid address.' }; }
  if (!/^https?:$/.test(url.protocol)) return { error: 'Only http and https addresses are supported.' };
  const host = url.hostname.replace(/^(?:www\.|m\.|mobile\.)/i, '').toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  return { url, host, parts };
}

function githubInput(parts) {
  if (parts[0]?.toLowerCase() === 'orgs' && parts[1]) {
    const owner = parts[1];
    if (!ownerOk(owner)) return { error: 'Use a GitHub address: github.com/owner or github.com/owner/repo.' };
    if (parts.length > 2 && !['repositories', 'people', 'packages', 'projects'].includes(parts[2].toLowerCase())) {
      return { error: 'Use the organization address (github.com/owner), not a page inside it.' };
    }
    return { kind: 'github-user', owner, url: `https://github.com/${owner}`, name: owner };
  }
  const owner = parts[0] ?? '';
  if (!ownerOk(owner)) return { error: 'Use a GitHub address: github.com/owner or github.com/owner/repo.' };
  if (!parts[1]) return { kind: 'github-user', owner, url: `https://github.com/${owner}`, name: owner };
  const repo = parts[1].replace(/\.git$/i, '');
  if (!repoOk(repo)) return { error: 'That GitHub repository name is not valid.' };
  const rest = parts.slice(2);
  const releasePath = !rest.length || (rest.length === 1 && (rest[0] === 'releases' || rest[0] === 'releases.atom'));
  if (!releasePath) return { error: 'Use the repository address (github.com/owner/repo), not a page inside it.' };
  return {
    kind: 'github-releases',
    owner,
    repo,
    url: `https://github.com/${owner}/${repo}/releases.atom`,
    name: `${owner}/${repo}`,
    label: repo,
  };
}

function xInput(parts) {
  const handle = (parts[0] ?? '').replace(/^@/, '');
  if (!xHandleOk(handle)) return { error: 'Use an X account address: x.com/name.' };
  if (parts.length > 1) return { error: 'Use the account address (x.com/name), not a post or a reply.' };
  return { kind: 'x-account', handle, url: `https://x.com/${handle}`, name: `@${handle}` };
}

function youtubeInput(url, host, parts) {
  if (host === 'youtu.be') return { error: 'That is a video. Use the channel address: youtube.com/@name.' };
  if (url.pathname === '/feeds/videos.xml') {
    const channelId = url.searchParams.get('channel_id') ?? '';
    if (!YT_CHANNEL_ID_RE.test(channelId)) return { error: 'That YouTube feed URL is missing a valid channel_id.' };
    return { kind: 'youtube', channelId, url: `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, name: '', resolve: false };
  }
  const first = parts[0] ?? '';
  if (['watch', 'shorts', 'live', 'playlist', 'embed', 'clip'].includes(first.toLowerCase())) {
    return { error: 'That is a video or playlist. Use the channel address: youtube.com/@name.' };
  }
  if (first.startsWith('@') && first.length > 1) {
    if (parts.length > 2 || (parts.length === 2 && !YT_TABS.has(parts[1].toLowerCase()))) {
      return { error: 'Use the channel address: youtube.com/@name.' };
    }
    return { kind: 'youtube', url: `https://www.youtube.com/${first}`, name: '', resolve: true };
  }
  if (first === 'channel' && parts[1]) {
    const channelId = parts[1];
    if (!YT_CHANNEL_ID_RE.test(channelId)) return { error: 'That YouTube channel ID is not valid.' };
    if (parts.length > 3 || (parts.length === 3 && !YT_TABS.has(parts[2].toLowerCase()))) {
      return { error: 'Use the channel address: youtube.com/channel/UC...' };
    }
    return { kind: 'youtube', channelId, url: `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, name: '', resolve: false };
  }
  if ((first === 'c' || first === 'user') && parts[1]) {
    if (parts.length > 3 || (parts.length === 3 && !YT_TABS.has(parts[2].toLowerCase()))) {
      return { error: 'Use the channel address: youtube.com/@name.' };
    }
    return { kind: 'youtube', url: `https://www.youtube.com/${first}/${parts[1]}`, name: '', resolve: true };
  }
  return { error: 'Use a YouTube channel address: youtube.com/@name or youtube.com/channel/UC...' };
}

function withHint(text, hint) {
  if (hint === 'youtube') {
    if (YT_CHANNEL_ID_RE.test(text)) {
      return { kind: 'youtube', channelId: text, url: `https://www.youtube.com/feeds/videos.xml?channel_id=${text}`, name: '', resolve: false };
    }
    if (text.startsWith('@') && !text.includes('/') && !text.includes(' ')) {
      return { kind: 'youtube', url: `https://www.youtube.com/${text}`, name: '', resolve: true };
    }
    if (/^[A-Za-z0-9._-]{2,60}$/.test(text) && !text.includes('.')) {
      return { kind: 'youtube', url: `https://www.youtube.com/@${text}`, name: '', resolve: true };
    }
    const parsed = parseHttpUrl(text);
    if (parsed.error) return parsed;
    if (parsed.host !== 'youtube.com' && !parsed.host.endsWith('.youtube.com') && parsed.host !== 'youtu.be') {
      return { error: 'Use a YouTube channel address: youtube.com/@name or @name.' };
    }
    return youtubeInput(parsed.url, parsed.host, parsed.parts);
  }
  if (hint === 'x-account') {
    const bare = text.replace(/^@/, '');
    if (!text.includes('/') && !text.includes('.')) {
      if (!xHandleOk(bare)) return { error: 'Use an X handle (@name) or x.com/name.' };
      return { kind: 'x-account', handle: bare, url: `https://x.com/${bare}`, name: `@${bare}` };
    }
    const parsed = parseHttpUrl(text);
    if (parsed.error) return parsed;
    if (parsed.host !== 'x.com' && parsed.host !== 'twitter.com') {
      return { error: 'Use an X account address: x.com/name or @name.' };
    }
    return xInput(parsed.parts);
  }
  if (hint === 'github-user') {
    const bare = text.replace(/^@/, '');
    if (!text.includes('/') && !text.includes('.')) {
      if (!ownerOk(bare)) return { error: 'Use a GitHub username or github.com/owner.' };
      return { kind: 'github-user', owner: bare, url: `https://github.com/${bare}`, name: bare };
    }
    const parsed = parseHttpUrl(text);
    if (parsed.error) return parsed;
    if (parsed.host !== 'github.com') return { error: 'Use a GitHub user address: github.com/owner.' };
    const out = githubInput(parsed.parts);
    if (out.error) return out;
    if (out.kind !== 'github-user') return { error: 'That is a repository. Switch type to GitHub repo or enter github.com/owner.' };
    return out;
  }
  if (hint === 'github-releases') {
    const slug = text.replace(/\.git$/i, '').split('/').filter(Boolean);
    if (slug.length === 2 && !text.includes('://') && !slug[0].includes('.')) {
      const [owner, repo] = slug;
      if (!ownerOk(owner) || !repoOk(repo)) return { error: 'Use owner/repo or github.com/owner/repo.' };
      return {
        kind: 'github-releases',
        owner,
        repo,
        url: `https://github.com/${owner}/${repo}/releases.atom`,
        name: `${owner}/${repo}`,
        label: repo,
      };
    }
    const parsed = parseHttpUrl(text);
    if (parsed.error) return parsed;
    if (parsed.host !== 'github.com') return { error: 'Use a GitHub repository address: github.com/owner/repo or owner/repo.' };
    const out = githubInput(parsed.parts);
    if (out.error) return out;
    if (out.kind !== 'github-releases') return { error: 'Use a GitHub repository address: github.com/owner/repo or owner/repo.' };
    return out;
  }
  if (hint === 'bluesky') {
    const bare = text.replace(/^@/, '');
    if (BSKY_HANDLE.test(bare)) return { kind: 'bluesky', url: bare.toLowerCase(), name: `@${bare.toLowerCase()}` };
    const parsed = parseHttpUrl(text);
    if (parsed.error) return parsed;
    if (parsed.host === 'bsky.app' && parsed.parts[0] === 'profile' && parsed.parts[1] && BSKY_HANDLE.test(parsed.parts[1])) {
      const h = parsed.parts[1].toLowerCase();
      return { kind: 'bluesky', url: h, name: `@${h}` };
    }
    return { error: 'Use a Bluesky handle: @name.bsky.social or bsky.app/profile/name.bsky.social.' };
  }
  if (hint === 'rss') {
    const parsed = parseHttpUrl(text);
    if (parsed.error) return parsed;
    return { kind: 'rss', url: parsed.url.href };
  }
  return { error: `Unknown source type: ${hint}.` };
}

export function sourceInputOf(raw, hintKind = '') {
  const text = String(raw ?? '').trim();
  if (text.length < 2) return { error: 'A source address or handle is required.' };
  const hint = String(hintKind ?? '').trim().toLowerCase();
  if (hint && hint !== 'auto') return withHint(text, hint);

  if (text.startsWith('@')) {
    const handle = text.slice(1);
    if (handle.includes('.')) {
      if (!BSKY_HANDLE.test(handle)) return { error: 'That Bluesky handle is not valid.' };
      return { kind: 'bluesky', url: handle.toLowerCase(), name: `@${handle.toLowerCase()}` };
    }
    if (!xHandleOk(handle)) return { error: 'Use an X handle (@name) or a Bluesky handle (@name.bsky.social).' };
    return { kind: 'x-account', handle, url: `https://x.com/${handle}`, name: `@${handle}` };
  }

  if (text.length < 3) return { error: 'A source address is required.' };
  const parsed = parseHttpUrl(text);
  if (parsed.error) return parsed;
  const { url, host, parts } = parsed;
  if (host === 'github.com') return githubInput(parts);
  if (host === 'x.com' || host === 'twitter.com') return xInput(parts);
  if (host === 'bsky.app' && parts[0] === 'profile' && parts[1] && BSKY_HANDLE.test(parts[1])) {
    const h = parts[1].toLowerCase();
    return { kind: 'bluesky', url: h, name: `@${h}` };
  }
  if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') return youtubeInput(url, host, parts);
  return { kind: 'rss', url: url.href };
}
