// Pure input parsing for manually watched sources: YouTube channels, X accounts, GitHub users/repos, Bluesky, RSS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceInputOf } from '../../src/fresh/source-input.js';

const YT_ID = 'UCBJycsmduvYEL83R_U4JriQ';

test('sourceInputOf: YouTube channel URLs, IDs, tabs, and video rejections', () => {
  assert.deepEqual(sourceInputOf('https://www.youtube.com/@mkbhd'), {
    kind: 'youtube', url: 'https://www.youtube.com/@mkbhd', name: '', resolve: true,
  });
  assert.deepEqual(sourceInputOf('youtube.com/@mkbhd/videos'), {
    kind: 'youtube', url: 'https://www.youtube.com/@mkbhd', name: '', resolve: true,
  });
  assert.deepEqual(sourceInputOf(`https://m.youtube.com/channel/${YT_ID}/streams`), {
    kind: 'youtube', channelId: YT_ID, url: `https://www.youtube.com/feeds/videos.xml?channel_id=${YT_ID}`, name: '', resolve: false,
  });
  assert.deepEqual(sourceInputOf(`https://www.youtube.com/feeds/videos.xml?channel_id=${YT_ID}`), {
    kind: 'youtube', channelId: YT_ID, url: `https://www.youtube.com/feeds/videos.xml?channel_id=${YT_ID}`, name: '', resolve: false,
  });
  assert.deepEqual(sourceInputOf('https://www.youtube.com/c/SomeChannel'), {
    kind: 'youtube', url: 'https://www.youtube.com/c/SomeChannel', name: '', resolve: true,
  });
  assert.deepEqual(sourceInputOf('@veritasium', 'youtube'), {
    kind: 'youtube', url: 'https://www.youtube.com/@veritasium', name: '', resolve: true,
  });
  assert.deepEqual(sourceInputOf(YT_ID, 'youtube'), {
    kind: 'youtube', channelId: YT_ID, url: `https://www.youtube.com/feeds/videos.xml?channel_id=${YT_ID}`, name: '', resolve: false,
  });
  assert.ok(sourceInputOf('https://youtu.be/dQw4w9WgXcQ').error);
  assert.ok(sourceInputOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ').error);
  assert.ok(sourceInputOf('https://www.youtube.com/shorts/abc123').error);
  assert.ok(sourceInputOf('https://www.youtube.com/feeds/videos.xml').error);
});

test('sourceInputOf: X accounts (URLs, bare @handle, hintKind) and post/reserved rejections', () => {
  assert.deepEqual(sourceInputOf('https://x.com/karpathy'), {
    kind: 'x-account', handle: 'karpathy', url: 'https://x.com/karpathy', name: '@karpathy',
  });
  assert.deepEqual(sourceInputOf('twitter.com/simonw?s=21'), {
    kind: 'x-account', handle: 'simonw', url: 'https://x.com/simonw', name: '@simonw',
  });
  assert.deepEqual(sourceInputOf('@karpathy'), {
    kind: 'x-account', handle: 'karpathy', url: 'https://x.com/karpathy', name: '@karpathy',
  });
  assert.deepEqual(sourceInputOf('karpathy', 'x-account'), {
    kind: 'x-account', handle: 'karpathy', url: 'https://x.com/karpathy', name: '@karpathy',
  });
  assert.ok(sourceInputOf('https://x.com/karpathy/status/1234567890').error);
  assert.ok(sourceInputOf('https://x.com/home').error);
  assert.ok(sourceInputOf('https://x.com/explore').error);
  assert.ok(sourceInputOf('https://x.com/i/lists/123').error);
  assert.ok(sourceInputOf('https://github.com/karpathy', 'x-account').error);
});

test('sourceInputOf: GitHub users, orgs, and repos (and invalid subpages)', () => {
  assert.deepEqual(sourceInputOf('https://github.com/simonw'), {
    kind: 'github-user', owner: 'simonw', url: 'https://github.com/simonw', name: 'simonw',
  });
  assert.deepEqual(sourceInputOf('github.com/orgs/anthropics/repositories'), {
    kind: 'github-user', owner: 'anthropics', url: 'https://github.com/anthropics', name: 'anthropics',
  });
  assert.deepEqual(sourceInputOf('simonw', 'github-user'), {
    kind: 'github-user', owner: 'simonw', url: 'https://github.com/simonw', name: 'simonw',
  });
  assert.deepEqual(sourceInputOf('https://github.com/ollama/ollama'), {
    kind: 'github-releases', owner: 'ollama', repo: 'ollama', url: 'https://github.com/ollama/ollama/releases.atom', name: 'ollama/ollama', label: 'ollama',
  });
  assert.deepEqual(sourceInputOf('github.com/ollama/ollama.git'), {
    kind: 'github-releases', owner: 'ollama', repo: 'ollama', url: 'https://github.com/ollama/ollama/releases.atom', name: 'ollama/ollama', label: 'ollama',
  });
  assert.deepEqual(sourceInputOf('https://github.com/ollama/ollama/releases'), {
    kind: 'github-releases', owner: 'ollama', repo: 'ollama', url: 'https://github.com/ollama/ollama/releases.atom', name: 'ollama/ollama', label: 'ollama',
  });
  assert.deepEqual(sourceInputOf('anthropics/claude-code', 'github-releases'), {
    kind: 'github-releases', owner: 'anthropics', repo: 'claude-code', url: 'https://github.com/anthropics/claude-code/releases.atom', name: 'anthropics/claude-code', label: 'claude-code',
  });
  assert.ok(sourceInputOf('https://github.com/ollama/ollama/issues').error);
  assert.ok(sourceInputOf('https://github.com/ollama/ollama/pull/42').error);
  assert.ok(sourceInputOf('https://github.com/settings').error);
  assert.ok(sourceInputOf('https://github.com/trending').error);
  assert.ok(sourceInputOf('https://github.com/ollama/ollama', 'github-user').error);
  assert.ok(sourceInputOf('https://github.com/ollama', 'github-releases').error);
});

test('sourceInputOf: Bluesky handles and generic RSS/website URLs', () => {
  assert.deepEqual(sourceInputOf('@alice.bsky.social'), {
    kind: 'bluesky', url: 'alice.bsky.social', name: '@alice.bsky.social',
  });
  assert.deepEqual(sourceInputOf('https://bsky.app/profile/Alice.bsky.social'), {
    kind: 'bluesky', url: 'alice.bsky.social', name: '@alice.bsky.social',
  });
  assert.deepEqual(sourceInputOf('https://simonwillison.net/atom/everything/'), {
    kind: 'rss', url: 'https://simonwillison.net/atom/everything/',
  });
  assert.ok(sourceInputOf('ftp://example.com/feed.xml').error);
  assert.ok(sourceInputOf('x').error);
});
