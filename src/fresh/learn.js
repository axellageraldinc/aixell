// Continuous daily preference learning from thumbs up / thumbs down votes.
// Two complementary layers run together (scheduled daily at 01:00 in the deployment timezone):
//   1. LLM taste update: refines <dataDir>/taste-learned.md incrementally and reloads PROFILE in memory
//      so future classifier triage and card writing reflect the reader's evolving preferences.
//   2. Numeric preference model: maintains decayed positive/negative embedding centroids and bounded
//      source biases in fresh.db (kv "taste:prefs") so timeline.js re-ranks stories immediately.
import { config } from '../config.js';
import { reloadTaste } from './profile.js';
import { loadLearnedTaste, saveLearnedTaste, tasteSource } from './taste.js';
import { render } from './prompts.js';
import { chatChain } from './llm.js';
import * as store from './store.js';
import * as vectors from './vectors.js';

const STATE_KEY = 'taste:learn';
const PREFS_KEY = 'taste:prefs';
const MAX_LEARNED_CHARS = 1200;
const DECAY = 0.95; // gentle per-active-run decay so shifting tastes adapt over ~2-3 weeks
const BASELINE_SIM = 0.42; // bge-m3 baseline similarity for unrelated stories (~0.35); count only signal above this
const MAX_SOURCE_BIAS = 0.35;
const MAX_DELTA = 0.55;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const unitArray = (arr) => {
  if (!arr?.length) return null;
  let norm = 0;
  for (let i = 0; i < arr.length; i += 1) norm += arr[i] * arr[i];
  if (!(norm > 0)) return null;
  const inv = 1 / Math.sqrt(norm);
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i += 1) out[i] = arr[i] * inv;
  return out;
};

const dot = (a, b) => {
  if (!a || !b || a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
  return s;
};

let prefsCache = null;
let prefsLoaded = false;

function hydratePrefs(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    model: raw.model ?? null,
    posVec: raw.posSum?.length ? unitArray(raw.posSum) : null,
    negVec: raw.negSum?.length ? unitArray(raw.negSum) : null,
    posWeight: Number(raw.posWeight) || 0,
    negWeight: Number(raw.negWeight) || 0,
    sources: raw.sources && typeof raw.sources === 'object' ? raw.sources : {},
    updatedAt: raw.updatedAt ?? 0,
  };
}

export function loadPrefs() {
  if (!prefsLoaded) {
    prefsCache = hydratePrefs(store.kvGet(PREFS_KEY, null));
    prefsLoaded = true;
  }
  return prefsCache;
}

export function clearPrefsCache() {
  prefsCache = null;
  prefsLoaded = false;
}

// Pure ranking adjustment used by timeline.js scoreRow().
// Returns a bounded delta applied to relevance (plus a strong sink when the reader directly downvoted this item).
export function preferenceAdjustment(row, vec = null, prefs = loadPrefs()) {
  let delta = 0;
  if (prefs) {
    if (vec && (prefs.posVec || prefs.negVec)) {
      if (prefs.posVec && vec.length === prefs.posVec.length && prefs.posWeight > 0) {
        const conf = Math.min(1, prefs.posWeight / 3);
        delta += Math.max(0, dot(vec, prefs.posVec) - BASELINE_SIM) * 1.1 * conf;
      }
      if (prefs.negVec && vec.length === prefs.negVec.length && prefs.negWeight > 0) {
        const conf = Math.min(1, prefs.negWeight / 3);
        delta -= Math.max(0, dot(vec, prefs.negVec) - BASELINE_SIM) * 1.3 * conf;
      }
    }
    const sourceBias = prefs.sources?.[row.source];
    if (typeof sourceBias === 'number') delta += sourceBias;
    delta = clamp(delta, -MAX_DELTA, MAX_DELTA);
  }
  if ((row.vote ?? 0) < 0) delta -= 0.8;
  return delta;
}

function summarizeItem(row) {
  let topics = [];
  try { topics = JSON.parse(row.topics ?? '[]'); } catch { topics = []; }
  const out = {
    title: row.title_local || row.title,
    summary: (row.summary ?? '').slice(0, 200),
    topics: Array.isArray(topics) ? topics.slice(0, 6) : [],
    cat: row.cat,
    source: row.source,
  };
  if (row.vote_reason) out.reason = String(row.vote_reason).slice(0, 240);
  return out;
}

export function parseLearnJson(raw) {
  const text = String(raw ?? '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('learn response is not JSON');
  const parsed = JSON.parse(text.slice(start, end + 1));
  if (typeof parsed.learned !== 'string') throw new Error('learn response missing learned text');
  return {
    learned: parsed.learned.trim().slice(0, MAX_LEARNED_CHARS),
    note: typeof parsed.note === 'string' ? parsed.note.trim().slice(0, 200) : '',
  };
}

// Updates the rolling embedding centroids and source biases from newly voted items.
export function updateNumericPrefs(votes, { agent = null, now = Date.now() } = {}) {
  const raw = store.kvGet(PREFS_KEY, null) ?? {};
  const emb = agent ? vectors.embedder(agent) : null;
  const model = emb?.model ?? raw.model ?? null;
  const sameModel = Boolean(model && raw.model === model);

  let posSum = sameModel && Array.isArray(raw.posSum) ? raw.posSum.map((x) => x * DECAY) : null;
  let negSum = sameModel && Array.isArray(raw.negSum) ? raw.negSum.map((x) => x * DECAY) : null;
  let posWeight = sameModel ? (Number(raw.posWeight) || 0) * DECAY : 0;
  let negWeight = sameModel ? (Number(raw.negWeight) || 0) * DECAY : 0;

  // Source vote tallies with gentle decay.
  const tallies = {};
  for (const [src, entry] of Object.entries(raw.sourceTallies ?? {})) {
    const up = (Number(entry?.up) || 0) * DECAY;
    const down = (Number(entry?.down) || 0) * DECAY;
    if (up + down >= 0.05) tallies[src] = { up, down };
  }

  let vecUsed = 0;
  for (const row of votes) {
    const dir = row.vote > 0 ? 1 : row.vote < 0 ? -1 : 0;
    if (!dir) continue;
    const t = tallies[row.source] ?? { up: 0, down: 0 };
    if (dir > 0) t.up += 1; else t.down += 1;
    tallies[row.source] = t;

    if (model) {
      const v = store.vectorGet(row.id, model);
      if (v) {
        vecUsed += 1;
        if (dir > 0) {
          if (!posSum || posSum.length !== v.length) posSum = new Array(v.length).fill(0);
          for (let i = 0; i < v.length; i += 1) posSum[i] += v[i];
          posWeight += 1;
        } else {
          if (!negSum || negSum.length !== v.length) negSum = new Array(v.length).fill(0);
          for (let i = 0; i < v.length; i += 1) negSum[i] += v[i];
          negWeight += 1;
        }
      }
    }
  }

  const sources = {};
  for (const [src, { up, down }] of Object.entries(tallies)) {
    const bias = clamp(((up - down) / (up + down + 3)) * MAX_SOURCE_BIAS, -MAX_SOURCE_BIAS, MAX_SOURCE_BIAS);
    if (Math.abs(bias) >= 0.01) sources[src] = Math.round(bias * 1000) / 1000;
  }

  const next = {
    model,
    posSum: posSum ? posSum.map((x) => Math.round(x * 1e6) / 1e6) : null,
    negSum: negSum ? negSum.map((x) => Math.round(x * 1e6) / 1e6) : null,
    posWeight: Math.round(posWeight * 1000) / 1000,
    negWeight: Math.round(negWeight * 1000) / 1000,
    sourceTallies: tallies,
    sources,
    updatedAt: now,
  };
  store.kvSet(PREFS_KEY, next);
  prefsCache = hydratePrefs(next);
  prefsLoaded = true;
  return { vecUsed, sourcesCount: Object.keys(sources).length };
}

export function learnState() {
  return store.kvGet(STATE_KEY, {
    lastRun: 0,
    lastLlmVotedAt: 0,
    lastVecVotedAt: 0,
    runs: 0,
    note: '',
    lastError: null,
  });
}

// Main daily learning entry point. Safe to call manually ("Learn now") or from the 01:00 scheduler job.
export async function learnTaste(agent, { now = Date.now(), force = false, dataDir = config.dataDir, chat = chatChain } = {}) {
  const prev = learnState();
  const vecVotes = store.votedSince(force ? 0 : (prev.lastVecVotedAt ?? 0), 100);
  const llmVotes = store.votedSince(force ? 0 : (prev.lastLlmVotedAt ?? 0), 80);

  if (!vecVotes.length && !llmVotes.length) {
    const state = { ...prev, lastRun: now, lastError: null };
    store.kvSet(STATE_KEY, state);
    return { ok: true, skipped: true, reason: 'no_new_votes', state };
  }

  let lastVecVotedAt = prev.lastVecVotedAt ?? 0;
  let numeric = { vecUsed: 0, sourcesCount: 0 };
  if (vecVotes.length) {
    numeric = updateNumericPrefs(vecVotes, { agent, now });
    lastVecVotedAt = Math.max(lastVecVotedAt, ...vecVotes.map((v) => v.voted_at ?? 0));
  }

  let lastLlmVotedAt = prev.lastLlmVotedAt ?? 0;
  let note = prev.note ?? '';
  let lastError = null;
  let learned = loadLearnedTaste({ dataDir });

  if (llmVotes.length) {
    const liked = llmVotes.filter((v) => v.vote > 0).map(summarizeItem);
    const disliked = llmVotes.filter((v) => v.vote < 0).map(summarizeItem);
    const payload = {
      baseTaste: tasteSource({ dataDir }).text,
      currentLearned: learned,
      liked,
      disliked,
    };
    try {
      const out = await chat(agent, {
        system: render('learn', { maxChars: MAX_LEARNED_CHARS }),
        user: JSON.stringify(payload),
        maxTokens: 700,
        timeoutMs: 45_000,
      }, parseLearnJson);
      learned = saveLearnedTaste(out.learned, { dataDir, note: out.note, now });
      reloadTaste({ dataDir });
      note = out.note || `Updated from ${liked.length} liked and ${disliked.length} disliked stories.`;
      lastLlmVotedAt = Math.max(lastLlmVotedAt, ...llmVotes.map((v) => v.voted_at ?? 0));
    } catch (err) {
      lastError = String(err?.message ?? err);
      console.warn(`[fresh] taste learning LLM step failed: ${lastError}`);
    }
  }

  const state = {
    lastRun: now,
    lastLlmVotedAt,
    lastVecVotedAt,
    runs: (prev.runs ?? 0) + 1,
    note,
    lastError,
  };
  store.kvSet(STATE_KEY, state);
  return {
    ok: !lastError,
    skipped: false,
    processed: { llm: llmVotes.length, numeric: vecVotes.length, vecUsed: numeric.vecUsed },
    learned,
    state,
  };
}

export function updateLearnedTaste(text, { dataDir = config.dataDir, now = Date.now() } = {}) {
  const learned = saveLearnedTaste(String(text ?? '').slice(0, MAX_LEARNED_CHARS), { dataDir, note: 'manual edit', now });
  reloadTaste({ dataDir });
  return learned;
}

export function resetLearnedTaste({ dataDir = config.dataDir, now = Date.now() } = {}) {
  saveLearnedTaste('', { dataDir, note: 'reset', now });
  reloadTaste({ dataDir });
  store.kvSet(PREFS_KEY, null);
  clearPrefsCache();
  store.kvSet(STATE_KEY, { lastRun: 0, lastLlmVotedAt: now, lastVecVotedAt: now, runs: 0, note: 'Reset learned preferences.', lastError: null });
  return { ok: true };
}

export function tasteView({ dataDir = config.dataDir, nextRun = null } = {}) {
  const base = tasteSource({ dataDir });
  const prefs = loadPrefs();
  return {
    learned: loadLearnedTaste({ dataDir }),
    baseFrom: base.from,
    stats: store.voteStats(),
    state: learnState(),
    nextRun,
    hasVectors: Boolean(prefs?.posVec || prefs?.negVec),
    sourceBiasCount: Object.keys(prefs?.sources ?? {}).length,
  };
}
