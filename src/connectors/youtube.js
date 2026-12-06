// YouTube channels: YouTube serves each channel as a public Atom feed, so the RSS reader does the fetch.
// `resolveYoutubeChannel` turns any channel page (@handle, /channel/UC..., /c/..., /user/...) into the
// canonical Atom feed URL and verifies that it answers with a real feed.
import { decodeEntities, feedTitle, fetchFeed, stripTags } from './rss.js';

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{20,32}$/;
const YT_FEED_BASE = 'https://www.youtube.com/feeds/videos.xml?channel_id=';
const FEED_ACCEPT = 'application/atom+xml, application/rss+xml, application/xml, text/xml, */*';
const PAGE_ACCEPT = 'text/html, application/xhtml+xml, */*';

// Extract the channel's own UC... identifier from a YouTube channel page HTML.
// Order matters: page-level <link> / <meta> tags and channelMetadataRenderer always name THIS channel,
// whereas generic "channelId" fields later in ytInitialData can belong to featured/related channels.
export function extractYoutubeChannelId(html) {
  const text = String(html ?? '');
  const rssLink = text.match(/<link\b[^>]*type=["']application\/rss\+xml["'][^>]*>/i)?.[0];
  const rssId = rssLink?.match(/channel_id=(UC[A-Za-z0-9_-]{20,32})/)?.[1];
  if (rssId) return rssId;

  for (const m of text.matchAll(/<link\b[^>]*rel=["']canonical["'][^>]*>/gi)) {
    const id = m[0].match(/\/channel\/(UC[A-Za-z0-9_-]{20,32})/)?.[1];
    if (id) return id;
  }

  for (const m of text.matchAll(/<meta\b[^>]*itemprop=["'](?:identifier|channelId)["'][^>]*>/gi)) {
    const id = m[0].match(/content=["'](UC[A-Za-z0-9_-]{20,32})["']/i)?.[1];
    if (id) return id;
  }

  const metaRenderer = text.match(/"channelMetadataRenderer"\s*:\s*\{[\s\S]{0,1500}?"externalId"\s*:\s*"(UC[A-Za-z0-9_-]{20,32})"/)?.[1];
  if (metaRenderer) return metaRenderer;

  const externalId = text.match(/"externalId"\s*:\s*"(UC[A-Za-z0-9_-]{20,32})"/)?.[1];
  if (externalId) return externalId;

  const browseId = text.match(/"browseId"\s*:\s*"(UC[A-Za-z0-9_-]{20,32})"/)?.[1];
  if (browseId) return browseId;

  return null;
}

function htmlTitle(html) {
  const raw = String(html ?? '').match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  if (!raw) return '';
  return stripTags(raw).replace(/\s*-\s*YouTube\s*$/i, '').trim();
}

async function verifyFeed(channelId, fetchFn, fallbackTitle = '') {
  if (!CHANNEL_ID_RE.test(channelId)) throw new Error('Invalid YouTube channel ID.');
  const url = `${YT_FEED_BASE}${channelId}`;
  const res = await fetchFn(url, { accept: FEED_ACCEPT, timeoutMs: 12_000, maxBytes: 1_500_000 });
  if (res.status === 404) throw new Error('YouTube channel feed not found.');
  if (res.status !== 200) throw new Error(`YouTube feed answered HTTP ${res.status}.`);
  const xml = Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body ?? '');
  if (!/<feed[\s>]/i.test(xml.slice(0, 3000))) throw new Error('YouTube did not return a valid channel feed.');
  const title = feedTitle(xml) || fallbackTitle || channelId;
  return { channelId, url, title };
}

export async function resolveYoutubeChannel(rawUrl, fetchFn) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new Error('That is not a valid YouTube address.'); }
  if (u.pathname === '/feeds/videos.xml') {
    const id = u.searchParams.get('channel_id') ?? '';
    return verifyFeed(id, fetchFn);
  }
  const directId = u.pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{20,32})(?:\/|$)/)?.[1];
  if (directId) return verifyFeed(directId, fetchFn);

  const page = await fetchFn(u.href, {
    accept: PAGE_ACCEPT,
    timeoutMs: 15_000,
    maxBytes: 2_500_000,
    headers: { 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'SOCS=CAI' },
  });
  if (page.status === 404) throw new Error('YouTube channel not found.');
  if (page.status !== 200) throw new Error(`YouTube answered HTTP ${page.status}.`);
  const html = Buffer.isBuffer(page.body) ? page.body.toString('utf8') : String(page.body ?? '');
  const channelId = extractYoutubeChannelId(html);
  if (!channelId) throw new Error('Could not find the YouTube channel ID on that page.');
  return verifyFeed(channelId, fetchFn, decodeEntities(htmlTitle(html)));
}

export const youtube = {
  type: 'youtube',
  title: 'YouTube channel',
  configSchema: {
    type: 'object',
    required: ['url'],
    properties: {
      url: { type: 'string', format: 'uri', description: 'The channel feed, e.g. https://www.youtube.com/feeds/videos.xml?channel_id=...' },
    },
  },
  credentials: [],
  defaultSchedule: { every: '30m' },
  cost: { kind: 'free' },
  fetch: (ctx) => fetchFeed(ctx),
};

export default youtube;
