// Daily continuous taste learning: votes, evolving taste-learned.md, live PROFILE reload,
// embedding preference centroids, source biases, and timeline scoreRow integration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dataDir } from '../helpers/env.js';
const store = await import('../../src/fresh/store.js');
const taste = await import('../../src/fresh/taste.js');
const profile = await import('../../src/fresh/profile.js');
const learn = await import('../../src/fresh/learn.js');
const timeline = await import('../../src/fresh/timeline.js');
const { idOf } = await import('../../src/fresh/rank.js');

const NOW = Date.now();
const unit = (arr) => {
  const n = Math.sqrt(arr.reduce((s, x) => s + x * x, 0)) || 1;
  return Float32Array.from(arr.map((x) => x / n));
};

function addStory(n, { source = 'src-a', cat = 'tech', title = `Story ${n}`, summary = `Summary ${n}`, topics = ['topic'], rel = 0.5, vec = null } = {}) {
  const id = idOf(`https://example.com/learn/${n}`);
  store.insertCandidate({ id, url: `https://example.com/learn/${n}`, title, source, cat, published: NOW - n * 60_000, first_seen: NOW - n * 60_000, score: 3, outlets: 1, also: '[]', meta: '{}', sig: `l${n}`, status: 'new' });
  store.markReady({ id, title_local: title, summary, why: '', topics: JSON.stringify(topics), image: 0, llm: 1 });
  store.setRel(id, rel);
  if (vec) store.vectorPut(id, 'test-emb', unit(vec));
  return id;
}

test('votes persist on items and appear in votedSince and voteStats', () => {
  const a = addStory(1, { source: 'good-src', title: 'Local LLM benchmark' });
  const b = addStory(2, { source: 'bad-src', title: 'Celebrity gadget gossip' });
  assert.equal(store.setVote(a, 1, NOW + 100), 1);
  assert.equal(store.setVote(b, -1, NOW + 200), -1);
  assert.equal(store.getItem(a).vote, 1);
  assert.equal(store.getItem(b).vote, -1);
  assert.deepEqual(store.voteStats(), { up: 1, down: 1 });
  const recent = store.votedSince(NOW);
  assert.deepEqual(recent.map((r) => [r.id, r.vote]), [[a, 1], [b, -1]]);

  // Clearing a vote removes it from stats and clears its reason.
  store.setVote(b, -1, NOW + 250, '  Too much   celebrity gossip  ');
  assert.equal(store.getItem(b).vote_reason, 'Too much celebrity gossip');
  assert.equal(store.setVote(b, 0, NOW + 300), 0);
  assert.equal(store.getItem(b).vote_reason, null);
  assert.deepEqual(store.voteStats(), { up: 1, down: 0 });
  // Restore downvote with a reason for subsequent learning tests.
  store.setVote(b, -1, NOW + 400, 'Celebrity gossip is noise');
  assert.equal(store.votedSince(NOW).find((r) => r.id === b)?.vote_reason, 'Celebrity gossip is noise');
});

test('parseLearnJson handles plain JSON and fenced responses, rejects malformed input', () => {
  assert.deepEqual(learn.parseLearnJson('{"learned":"More of:\\n- benchmarks","note":"added benchmarks"}'), {
    learned: 'More of:\n- benchmarks',
    note: 'added benchmarks',
  });
  assert.deepEqual(learn.parseLearnJson('Here you go:\n```json\n{"learned":"Less of:\\n- hype","note":"ok"}\n```'), {
    learned: 'Less of:\n- hype',
    note: 'ok',
  });
  assert.throws(() => learn.parseLearnJson('not json'));
  assert.throws(() => learn.parseLearnJson('{"note":"missing learned"}'));
});

test('learnTaste runs continuously, updates taste-learned.md and PROFILE live, and skips when no new votes', async () => {
  const calls = [];
  const fakeChat = async (_agent, opts, parse) => {
    const payload = JSON.parse(opts.user);
    calls.push(payload);
    const out = calls.length === 1
      ? '{"learned":"More of:\\n- local LLM benchmarks\\nLess of:\\n- gadget gossip","note":"Initial taste learned."}'
      : '{"learned":"More of:\\n- local LLM benchmarks\\n- Rust compilers\\nLess of:\\n- gadget gossip","note":"Added Rust compilers."}';
    return parse(out);
  };

  // First run learns from the two votes created above.
  const r1 = await learn.learnTaste(null, { now: NOW + 1000, dataDir, chat: fakeChat });
  assert.equal(r1.ok, true);
  assert.equal(r1.skipped, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].currentLearned, '');
  assert.equal(calls[0].liked.length, 1);
  assert.equal(calls[0].disliked.length, 1);
  assert.equal(calls[0].liked[0].reason, undefined);
  assert.equal(calls[0].disliked[0].reason, 'Celebrity gossip is noise');
  assert.match(taste.loadLearnedTaste({ dataDir }), /local LLM benchmarks/);
  assert.match(profile.PROFILE, /local LLM benchmarks/, 'PROFILE live binding updated in memory');
  assert.ok(fs.existsSync(taste.learnedTastePath(dataDir)));

  // Running again with no new votes skips without calling the LLM.
  const rSkip = await learn.learnTaste(null, { now: NOW + 2000, dataDir, chat: fakeChat });
  assert.equal(rSkip.skipped, true);
  assert.equal(calls.length, 1);

  // New vote on day 2 feeds previous currentLearned and explicit reason into the LLM (continuous learning).
  const c = addStory(3, { source: 'good-src', title: 'Rust compiler optimization deep dive' });
  store.setVote(c, 1, NOW + 3000, 'Love deep compiler internals');
  const r2 = await learn.learnTaste(null, { now: NOW + 4000, dataDir, chat: fakeChat });
  assert.equal(r2.ok, true);
  assert.equal(r2.skipped, false);
  assert.equal(calls.length, 2);
  assert.match(calls[1].currentLearned, /local LLM benchmarks/);
  assert.equal(calls[1].liked[0].reason, 'Love deep compiler internals');
  assert.match(profile.PROFILE, /Rust compilers/);
});

test('preferenceAdjustment and timeline.scoreRow boost liked topics/sources and sink disliked ones', () => {
  const likedVec = unit([1, 0, 0, 0]);
  const dislikedVec = unit([0, 1, 0, 0]);
  const prefs = {
    model: 'test-emb',
    posVec: likedVec,
    negVec: dislikedVec,
    posWeight: 4,
    negWeight: 4,
    sources: { 'good-src': 0.25, 'bad-src': -0.25 },
  };
  const baseRow = { cat: 'tech', source: 'neutral', published: NOW, rel: 0.5, outlets: 1, vote: 0 };
  const sLiked = timeline.scoreRow({ ...baseRow, source: 'good-src' }, { now: NOW, vec: likedVec, prefs });
  const sNeutral = timeline.scoreRow(baseRow, { now: NOW, vec: unit([0, 0, 1, 0]), prefs });
  const sDisliked = timeline.scoreRow({ ...baseRow, source: 'bad-src' }, { now: NOW, vec: dislikedVec, prefs });
  const sDownvoted = timeline.scoreRow({ ...baseRow, vote: -1 }, { now: NOW, vec: unit([0, 0, 1, 0]), prefs });

  assert.ok(sLiked > sNeutral, 'liked topic + source should rank above neutral');
  assert.ok(sNeutral > sDisliked, 'disliked topic + source should rank below neutral');
  assert.ok(sDownvoted < sNeutral, 'directly downvoted card should sink below neutral');
});

test('resetLearnedTaste clears taste-learned.md, numeric prefs, and restores base PROFILE', () => {
  learn.resetLearnedTaste({ dataDir, now: NOW + 5000 });
  assert.equal(taste.loadLearnedTaste({ dataDir }), '');
  assert.equal(learn.loadPrefs(), null);
  assert.doesNotMatch(profile.PROFILE, /Rust compilers/);
});
