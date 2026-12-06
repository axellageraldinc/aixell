// Offline unit tests for the watched-source connectors: YouTube resolution & media:description,
// GitHub releases improvements, GitHub user/org watcher, X account watcher, and X API account queries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../helpers/env.js';
import { createBudget } from '../../src/connectors/budget.js';
import { stateFor } from '../../src/connectors/state.js';
import { youtube, extractYoutubeChannelId, resolveYoutubeChannel } from '../../src/connectors/youtube.js';
import { githubReleases, verifyGithubReleases } from '../../src/connectors/github-releases.js';
import { githubUser, resolveGithubUser } from '../../src/connectors/github-user.js';
import { xAccount, handlesOf, parseAccountAnswer } from '../../src/connectors/x-account.js';
import { buildXQuery } from '../../src/providers/x-api.js';

const NOW = Date.UTC(2026, 9, 22, 12, 0);
const YT_ID = 'UCBJycsmduvYEL83R_U4JriQ';
const YT_OTHER = 'UCXuqSBlHAE6Xw-yeJA0Tunw';

function stubFetch(routes) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const handler = typeof routes === 'function' ? routes(String(url), options) : routes[String(url)];
    if (handler === undefined) return { status: 404, url: String(url), type: '', headers: {}, body: Buffer.from('not found') };
    if (typeof handler === 'function') return handler(String(url), options);
    if (typeof handler === 'string') return { status: 200, url: String(url), type: '', headers: {}, body: Buffer.from(handler) };
    return { status: 200, url: String(url), type: '', headers: {}, body: Buffer.from(''), ...handler };
  };
  return { fetch, calls };
}

const YT_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>Demo Tech Channel</title>
  <entry>
    <title>Hands-on benchmark of the new open-weight GPU</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abc123xyz"/>
    <published>2026-10-22T09:00:00+00:00</published>
    <media:group>
      <media:thumbnail url="https://i1.ytimg.com/vi/abc123xyz/hqdefault.jpg" width="480" height="360"/>
      <media:description>Full benchmark breakdown with power draw, thermals, and local LLM tokens per second.</media:description>
    </media:group>
  </entry>
</feed>`;

test('youtube: extractYoutubeChannelId prefers channel link/meta over sidebar IDs', () => {
  const html = `<html><head>
    <link rel="alternate" type="application/rss+xml" title="RSS" href="https://www.youtube.com/feeds/videos.xml?channel_id=${YT_ID}">
    <script>var ytInitialData = {"browseId":"${YT_OTHER}"};</script>
  </head></html>`;
  assert.equal(extractYoutubeChannelId(html), YT_ID);

  const canonicalOnly = `<html><head><link rel="canonical" href="https://www.youtube.com/channel/${YT_ID}"></head><body>"channelId":"${YT_OTHER}"</body></html>`;
  assert.equal(extractYoutubeChannelId(canonicalOnly), YT_ID);

  const metaOnly = `<html><head><meta itemprop="identifier" content="${YT_ID}"></head></html>`;
  assert.equal(extractYoutubeChannelId(metaOnly), YT_ID);

  const rendererOnly = `<html><body>{"channelMetadataRenderer":{"title":"Demo","externalId":"${YT_ID}"}}</body></html>`;
  assert.equal(extractYoutubeChannelId(rendererOnly), YT_ID);
});

test('youtube: resolveYoutubeChannel handles @handle, /channel/UC..., feed URL, and errors', async () => {
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${YT_ID}`;
  const { fetch, calls } = stubFetch({
    'https://www.youtube.com/@demo': `<html><head><title>Demo - YouTube</title><meta itemprop="identifier" content="${YT_ID}"></head></html>`,
    [feedUrl]: YT_ATOM,
  });

  const fromHandle = await resolveYoutubeChannel('https://www.youtube.com/@demo', fetch);
  assert.deepEqual(fromHandle, { channelId: YT_ID, url: feedUrl, title: 'Demo Tech Channel' });
  assert.equal(calls.length, 2, 'fetches page then verifies feed');

  const fromChannelId = await resolveYoutubeChannel(`https://www.youtube.com/channel/${YT_ID}`, fetch);
  assert.deepEqual(fromChannelId, { channelId: YT_ID, url: feedUrl, title: 'Demo Tech Channel' });
  assert.equal(calls.length, 3, 'direct channel ID skips HTML scraping');

  await assert.rejects(resolveYoutubeChannel('https://www.youtube.com/@missing', fetch), /not found/i);
});

test('youtube: fetch extracts media:description snippet and media:thumbnail image', async () => {
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${YT_ID}`;
  const { fetch } = stubFetch({ [feedUrl]: YT_ATOM });
  const items = await youtube.fetch({
    config: { id: 'yt-demo', cat: 'pcbuild', limit: 5, url: feedUrl },
    fetch, now: () => NOW,
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Hands-on benchmark of the new open-weight GPU');
  assert.match(items[0].snippet, /power draw, thermals/);
  assert.equal(items[0].image, 'https://i1.ytimg.com/vi/abc123xyz/hqdefault.jpg');
});

test('github-releases: handles tag-only versions, first/sole release substantial flag, and verification', async () => {
  const feed = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
    <entry><title>Autumn Launch</title><link rel="alternate" href="https://github.com/acme/tool/releases/tag/v1.0.0"/><published>2026-10-22T06:00:00Z</published><summary>Initial stable release</summary></entry>
  </feed>`;
  const url = 'https://github.com/acme/tool/releases.atom';
  const { fetch } = stubFetch({ [url]: feed });

  assert.equal(await verifyGithubReleases(url, fetch), true);
  await assert.rejects(verifyGithubReleases('https://github.com/acme/missing/releases.atom', fetch), /not found/i);

  const items = await githubReleases.fetch({
    config: { id: 'gh-tool', cat: 'ai', limit: 3, url, label: 'Acme Tool' },
    fetch, now: () => NOW,
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Acme Tool v1.0.0 released');
  assert.equal(items[0].meta.substantial, true, 'a repository first/sole release is substantial');
});

test('github-user: resolveGithubUser verifies via API and falls back to profile HTML on 403', async () => {
  const { fetch } = stubFetch({
    'https://api.github.com/users/simonw': JSON.stringify({ login: 'simonw', name: 'Simon Willison' }),
    'https://api.github.com/users/limited': { status: 403, body: Buffer.from('rate limit') },
    'https://github.com/limited': '<html><body>Profile</body></html>',
  });
  assert.deepEqual(await resolveGithubUser('simonw', fetch), { owner: 'simonw', url: 'https://github.com/simonw', title: 'Simon Willison' });
  assert.deepEqual(await resolveGithubUser('limited', fetch), { owner: 'limited', url: 'https://github.com/limited', title: 'limited' });
  await assert.rejects(resolveGithubUser('ghost-user-404', fetch), /not found/i);
});

test('github-user: fetches new repos and releases, uses ETag 304, and skips forks/unchanged repos', async () => {
  let etagChecks = 0;
  const repos = [
    {
      full_name: 'acme/fresh-cli', name: 'fresh-cli', html_url: 'https://github.com/acme/fresh-cli',
      description: 'Fast terminal tool for inspecting local models', topics: ['cli', 'llm'],
      stargazers_count: 42, language: 'Rust', license: { spdx_id: 'MIT' },
      created_at: new Date(NOW - 6 * 3_600_000).toISOString(),
      pushed_at: new Date(NOW - 2 * 3_600_000).toISOString(),
      fork: false, archived: false, disabled: false,
    },
    {
      full_name: 'acme/old-lib', name: 'old-lib', html_url: 'https://github.com/acme/old-lib',
      description: 'Established library', topics: [],
      stargazers_count: 500, language: 'TypeScript', license: { spdx_id: 'Apache-2.0' },
      created_at: new Date(NOW - 200 * 86_400_000).toISOString(),
      pushed_at: new Date(NOW - 3 * 3_600_000).toISOString(),
      fork: false, archived: false, disabled: false,
    },
    {
      full_name: 'acme/forked-thing', name: 'forked-thing', html_url: 'https://github.com/acme/forked-thing',
      description: 'Should be ignored', created_at: new Date(NOW - 3_600_000).toISOString(),
      pushed_at: new Date(NOW - 3_600_000).toISOString(), fork: true, archived: false,
    },
  ];
  const oldLibReleases = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
    <entry><title>v3.2.0</title><link rel="alternate" href="https://github.com/acme/old-lib/releases/tag/v3.2.0"/><published>${new Date(NOW - 3 * 3_600_000).toISOString()}</published><summary>Big update</summary></entry>
  </feed>`;
  const emptyReleases = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Releases</title></feed>';

  const { fetch, calls } = stubFetch((url, options) => {
    if (url.startsWith('https://api.github.com/users/acme/repos')) {
      assert.equal(options.headers.Authorization, 'Bearer gh-secret');
      if (options.headers['If-None-Match'] === '"etag-1"') {
        etagChecks += 1;
        return { status: 304, url, headers: {}, body: Buffer.from('') };
      }
      return { status: 200, url, headers: { etag: '"etag-1"' }, body: Buffer.from(JSON.stringify(repos)) };
    }
    if (url === 'https://github.com/acme/old-lib/releases.atom') return oldLibReleases;
    if (url === 'https://github.com/acme/fresh-cli/releases.atom') return emptyReleases;
    return { status: 404, url, headers: {}, body: Buffer.from('') };
  });

  const state = stateFor(`gh-user-test-${process.pid}`);
  const ctx = {
    config: { id: 'gh-user-test', cat: 'ai', limit: 10, owner: 'acme', url: 'https://github.com/acme' },
    fetch, state, secret: (k) => (k === 'token' ? 'gh-secret' : null), now: () => NOW, force: false,
  };

  const first = await githubUser.fetch(ctx);
  assert.equal(first.length, 2, 'one new repo + one stable release from old-lib');
  assert.ok(first.some((i) => i.url === 'https://github.com/acme/fresh-cli' && i.meta.gh?.repo === 'acme/fresh-cli'));
  assert.ok(first.some((i) => i.title === 'old-lib v3.2.0 released' && i.meta.release === true && i.meta.owner === 'acme'));
  assert.ok(!first.some((i) => i.url.includes('forked-thing')), 'forks are ignored');

  const second = await githubUser.fetch(ctx);
  assert.deepEqual(second, [], '304 Not Modified returns empty with no extra release fetches');
  assert.equal(etagChecks, 1);
  assert.equal(calls.length, 4, '3 calls on first run + 1 conditional 304 call on second run');
});

test('x-account: parses only watched handles, batches calls, respects cooldown and budget', async () => {
  assert.deepEqual(handlesOf({ handles: ['@Alice', 'alice', 'bob', 'bad handle!'] }), ['Alice', 'bob']);

  const parsed = parseAccountAnswer({
    answer: [
      '- @alice: Shipped a new open-source runtime with 2x throughput. https://x.com/alice/status/101',
      '- @stranger: Unrelated post from someone not watched. https://x.com/stranger/status/102',
      '- @bob: Released benchmarks for quantized local inference on laptop GPUs. https://x.com/bob/status/103',
    ].join('\n'),
  }, ['alice', 'bob'], { cat: 'ai', now: NOW });
  assert.equal(parsed.length, 2, 'posts from unwatched handles are dropped');
  assert.deepEqual(parsed.map((i) => i.meta.handle), ['alice', 'bob']);
  assert.ok(parsed.every((i) => i.meta.watched === true));

  const ledgerFile = path.join(dataDir, `x-account-budget-${process.pid}.json`);
  fs.rmSync(ledgerFile, { force: true });
  const budget = createBudget({ file: ledgerFile, timezone: 'UTC', now: () => NOW });
  const calls = [];
  const search = {
    label: 'fake-x',
    pricing: { perCallMicro: 50_000_000, currency: 'USD' },
    async search(req) {
      calls.push(req);
      return {
        answer: '- @alice: Shipped a new open-source runtime with 2x throughput. https://x.com/alice/status/101',
        citations: [],
        costMicro: 50_000_000,
      };
    },
  };

  const state = stateFor(`x-acct-test-${process.pid}`);
  state.set('x-account-runs', {});
  const makeCtx = (handles, now = NOW) => ({
    config: { id: 'x-acct-test', handles, dailyCap: 3, everyHours: 12, cat: 'ai' },
    state, budget,
    providers: { get: (cap) => (cap === 'socialSearch' ? search : null) },
    now: () => now, timezone: 'UTC', enabled: true, force: false,
  });

  // First call batches alice + bob into one call.
  const out1 = await xAccount.fetch(makeCtx(['alice', 'bob']));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].topic, '');
  assert.deepEqual(calls[0].filter.allowedHandles, ['alice', 'bob']);
  assert.equal(out1.length, 1);
  assert.equal(budget.spentToday(NOW).calls, 1);
  assert.equal(budget.spentToday(NOW).costMicro, 50_000_000);

  // Within 12 hours, nothing runs for alice or bob.
  const out2 = await xAccount.fetch(makeCtx(['alice', 'bob'], NOW + 2 * 3_600_000));
  assert.deepEqual(out2, []);
  assert.equal(calls.length, 1);

  // Adding a brand new handle 'carol' triggers a call ONLY for 'carol'.
  await xAccount.fetch(makeCtx(['alice', 'bob', 'carol'], NOW + 2 * 3_600_000));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].filter.allowedHandles, ['carol']);
});

test('x-account: refunds on 402 and blocks for six hours', async () => {
  const ledgerFile = path.join(dataDir, `x-account-402-${process.pid}.json`);
  fs.rmSync(ledgerFile, { force: true });
  const budget = createBudget({ file: ledgerFile, timezone: 'UTC', now: () => NOW });
  const failing = {
    pricing: { perCallMicro: 50_000_000 },
    async search() { const err = new Error('payment required'); err.status = 402; throw err; },
  };
  const state = stateFor(`x-acct-402-${process.pid}`);
  state.set('x-account-runs', {});
  const ctx = {
    config: { id: 'x-acct-402', handles: ['alice'], dailyCap: 3 },
    state, budget,
    providers: { get: () => failing },
    now: () => NOW, timezone: 'UTC', enabled: true,
  };
  await assert.rejects(xAccount.fetch(ctx), /payment required/);
  assert.equal(budget.spentToday(NOW).calls, 0, 'refused call is refunded');
  assert.ok(budget.read().blockedUntil > NOW, '402 blocks further calls');
});

test('x-api buildXQuery: empty topic watches accounts without requiring links', () => {
  assert.equal(buildXQuery({ topic: '', filter: { allowedHandles: ['karpathy', 'simonw'] } }), '-is:retweet -is:reply (from:karpathy OR from:simonw)');
  assert.equal(buildXQuery({ topic: '', filter: { allowedHandles: ['karpathy'] } }), '-is:retweet -is:reply from:karpathy');
});
