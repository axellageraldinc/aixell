// End-to-end offline tests for adding, viewing, batch-fetching, and removing watched sources
// (YouTube channel, GitHub repo, GitHub user, X account) through src/fresh/index.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../helpers/env.js';

process.env.HERMES_WEB_FRESH_OFFLINE = '0';

const fresh = await import('../../src/fresh/index.js');
const store = await import('../../src/fresh/store.js');
const compat = await import('../../src/providers/compat.js');

const YT_ID = 'UC_DEMO_WATCH_CHANNEL_1234';
const YT_FEED = `https://www.youtube.com/feeds/videos.xml?channel_id=${YT_ID}`;
const YT_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <title>Watched YT Channel</title>
  <entry>
    <title>New video on local AI</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=vid1"/>
    <published>${new Date().toISOString()}</published>
    <media:group><media:description>Detailed walkthrough.</media:description></media:group>
  </entry>
</feed>`;
const GH_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes</title>
  <entry>
    <title>v1.0.0</title>
    <link rel="alternate" href="https://github.com/acme/demo/releases/tag/v1.0.0"/>
    <published>${new Date().toISOString()}</published>
    <summary>First release</summary>
  </entry>
</feed>`;

const fakeFetch = async (url) => {
  const u = String(url);
  if (u === 'https://www.youtube.com/@watched') {
    return { status: 200, url: u, headers: {}, body: Buffer.from(`<html><head><link rel="canonical" href="https://www.youtube.com/channel/${YT_ID}"></head></html>`) };
  }
  if (u === YT_FEED) return { status: 200, url: u, headers: {}, body: Buffer.from(YT_ATOM) };
  if (u.toLowerCase() === 'https://github.com/acme/demo/releases.atom') return { status: 200, url: u, headers: {}, body: Buffer.from(GH_ATOM) };
  if (u === 'https://api.github.com/users/acme') {
    return { status: 200, url: u, headers: {}, body: Buffer.from(JSON.stringify({ login: 'acme', name: 'Acme Labs' })) };
  }
  return { status: 404, url: u, headers: {}, body: Buffer.from('not found') };
};

test('addSource: adds YouTube channel, GitHub repo, GitHub user, and X account; rejects duplicates', async () => {
  const yt = await fresh.addSource({ url: 'https://www.youtube.com/@watched', cat: 'ai' }, { fetch: fakeFetch });
  assert.equal(yt.kind, 'youtube');
  assert.equal(yt.url, YT_FEED);
  assert.equal(yt.name, 'Watched YT Channel');

  const repo = await fresh.addSource({ url: 'https://github.com/acme/demo', cat: 'ai' }, { fetch: fakeFetch });
  assert.equal(repo.kind, 'github-releases');
  assert.equal(repo.url, 'https://github.com/acme/demo/releases.atom');
  assert.equal(repo.name, 'acme/demo');
  assert.equal(repo.label, 'demo');

  const user = await fresh.addSource({ url: 'https://github.com/acme', cat: 'ai' }, { fetch: fakeFetch });
  assert.equal(user.kind, 'github-user');
  assert.equal(user.url, 'https://github.com/acme');
  assert.equal(user.owner, 'acme');
  assert.equal(user.name, 'Acme Labs');

  const x1 = await fresh.addSource({ url: 'https://x.com/AliceDev', cat: 'ai' }, { fetch: fakeFetch });
  assert.equal(x1.kind, 'x-account');
  assert.equal(x1.handle, 'AliceDev');
  assert.equal(x1.name, '@AliceDev');

  const x2 = await fresh.addSource({ url: '@BobSec', cat: 'security' }, { fetch: fakeFetch });
  assert.equal(x2.kind, 'x-account');
  assert.equal(x2.handle, 'BobSec');
  assert.equal(x2.cat, 'security');

  // Case-insensitive duplicate X account and GitHub repo are refused.
  await assert.rejects(fresh.addSource({ url: 'x.com/alicedev', cat: 'ai' }, { fetch: fakeFetch }), /already added/i);
  await assert.rejects(fresh.addSource({ url: 'github.com/ACME/DEMO', cat: 'ai' }, { fetch: fakeFetch }), /already added/i);

  const view = fresh.sourcesView();
  const byId = new Map(view.map((s) => [s.id, s]));
  assert.equal(byId.get(yt.id).type, 'youtube');
  assert.equal(byId.get(repo.id).type, 'github-releases');
  assert.equal(byId.get(user.id).type, 'github-user');
  assert.equal(byId.get(x1.id).type, 'x-account');
  assert.equal(byId.get(x1.id).virtual, false);
  assert.equal(byId.get(x1.id).custom, true);
  assert.equal(byId.get(x1.id).note, 'needs a socialSearch provider');

  // Batch-fetching watched X accounts through a fake socialSearch provider attributes posts to each source.
  const searchCalls = [];
  compat.registerProviderType('fake-watch-search', () => ({
    id: 'fake-watch-search',
    type: 'fake-watch-search',
    search: {
      label: 'fake-watch-search',
      pricing: { perCallMicro: 10_000, currency: 'USD' },
      async search(req) {
        searchCalls.push(req);
        return {
          answer: [
            '- @AliceDev: Shipped a brand new local inference engine with 3x speedup. https://x.com/AliceDev/status/5551',
            '- @BobSec: Critical supply-chain advisory for a popular build plugin. https://x.com/BobSec/status/5552',
          ].join('\n'),
          citations: [],
          costMicro: 10_000,
        };
      },
    },
  }));
  compat.setProviderConfig({
    providers: { sx: { type: 'fake-watch-search' } },
    capabilities: { socialSearch: { provider: 'sx' } },
  });
  fresh._setAgent({ name: 'test-agent', home: '/nonexistent' });
  try {
    const viewWithProvider = fresh.sourcesView();
    assert.equal(viewWithProvider.find((s) => s.id === x1.id).note, undefined);
    assert.equal(fresh.getFreshSettings().x.watchedCount, 2);

    const tick = await fresh._xAccountsTick({ force: true });
    assert.equal(searchCalls.length, 1, 'both watched X accounts batched into one paid call');
    assert.deepEqual(searchCalls[0].filter.allowedHandles, ['AliceDev', 'BobSec']);
    assert.equal(tick.items.length, 2);
    const aliceItem = tick.items.find((i) => i.source === x1.id);
    const bobItem = tick.items.find((i) => i.source === x2.id);
    assert.ok(aliceItem && aliceItem.cat === 'ai' && aliceItem.name === 'X · @AliceDev');
    assert.ok(bobItem && bobItem.cat === 'security' && bobItem.name === 'X · @BobSec');

    const health = new Map(store.healthAll().map((h) => [h.source, h]));
    assert.equal(Boolean(health.get(x1.id)?.ok), true);
    assert.equal(health.get(x1.id)?.count, 1);
    assert.equal(Boolean(health.get(x2.id)?.ok), true);
    assert.equal(health.get(x2.id)?.count, 1);
  } finally {
    compat.setProviderConfig(null);
    fresh._setAgent(null);
  }

  // Cleanup: removing custom sources works.
  for (const s of [yt, repo, user, x1, x2]) assert.equal(fresh.removeSource(s.id), true);
  assert.equal(fresh.sourcesView().some((s) => s.custom), false);
});

test('addSource: allows more than 40 custom sources and enforces MAX_CUSTOM_SOURCES', async () => {
  assert.ok(fresh.MAX_CUSTOM_SOURCES > 40);
  const added = [];
  try {
    for (let i = 0; i < fresh.MAX_CUSTOM_SOURCES; i += 1) {
      added.push(await fresh.addSource({ url: `@user_${i}`, cat: 'ai' }, { fetch: fakeFetch }));
    }
    await assert.rejects(
      fresh.addSource({ url: '@one_too_many', cat: 'ai' }, { fetch: fakeFetch }),
      new RegExp(`too many sources \\(${fresh.MAX_CUSTOM_SOURCES} at most\\)`),
    );
  } finally {
    for (const s of added) fresh.removeSource(s.id);
  }
});
