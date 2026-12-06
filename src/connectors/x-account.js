// Watched X accounts connector: checks one or more manually watched X handles through the
// configured `socialSearch` provider, respecting the shared daily budget, kill switch, and a
// per-handle cooldown (default 12 hours, i.e. twice a day).
//
// Multiple watched accounts are batched into a single `socialSearch` call (up to MAX_BATCH handles
// per call) so watching several accounts does not multiply API spend.
import { dayOf } from './budget.js';

export const DEFAULT_EVERY_HOURS = 12;
export const DEFAULT_DAILY_CAP = 7;
export const MAX_BATCH = 10;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const ESTIMATED_COST_MICRO = 100_000_000;
const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
const URL_RE = /https?:\/\/[^\s)\]>"']+/g;
const BULLET_RE = /^\s{0,3}(?:[-*\u2022]|\d{1,2}[.)])\s+/;
const HANDLE_START_RE = /^\s{0,3}@\w{1,15}\b/;
const TABLE_ROW_RE = /^\s*\|.*https?:\/\//;
const LABEL_RE = /\b(?:post link|link|source|post|tweet)\s*:\s*/gi;

const isXUrl = (url) => /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(url);
const statusId = (url) => String(url ?? '').match(/\/status(?:es)?\/(\d+)/)?.[1] ?? '';
const stripMd = (text) => String(text ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(URL_RE, ' ').replace(LABEL_RE, ' ').replace(/\*\*|__|`/g, '').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').trim();
const firstSentence = (text) => text.split(/(?<=[.!?])\s+(?=[A-Z@(])/)[0].replace(/[\s.;:,]+$/, '');
const clip = (text, n) => (text.length <= n ? text : `${text.slice(0, n).replace(/\s+\S*$/, '')}…`);
const zone = (ctx) => ctx?.timezone || 'UTC';
const offline = () => process.env.HERMES_WEB_FRESH_OFFLINE === '1';

export function handlesOf(config = {}) {
  const raw = [];
  if (Array.isArray(config.handles)) raw.push(...config.handles);
  if (typeof config.handle === 'string') raw.push(config.handle);
  if (!raw.length && typeof config.url === 'string') {
    const m = config.url.match(/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:\/|$|\?)/i);
    if (m) raw.push(m[1]);
  }
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const clean = String(entry ?? '').trim().replace(/^@/, '');
    if (!HANDLE_RE.test(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function buildAccountQuery(handles) {
  const names = handles.map((h) => `@${h}`).join(', ');
  return `Recent notable posts, announcements, releases, and write-ups from ${names} in the last day. List up to 20 DISTINCT items, one per line, in this form: "- @handle: one-sentence summary. POST_URL". Each item must be a different post with exactly ONE link: the URL of the X post itself (https://x.com/handle/status/ID). Never invent a URL and never link to anything other than the X post. Ignore replies, retweets, ads, giveaways, and short reactions.`;
}

function itemBlocks(answer) {
  const blocks = [];
  let current = null;
  for (const raw of String(answer ?? '').split('\n')) {
    if (!raw.trim()) { current = null; continue; }
    if (BULLET_RE.test(raw)) { current = [raw.replace(BULLET_RE, '')]; blocks.push(current); }
    else if (HANDLE_START_RE.test(raw)) { current = [raw.trim()]; blocks.push(current); }
    else if (TABLE_ROW_RE.test(raw) && !/^\s*\|[\s:|-]+\|?\s*$/.test(raw)) { current = null; blocks.push([raw.replace(/\|/g, ' ').trim()]); }
    else if (current) current.push(raw.trim());
  }
  if (!blocks.length) for (const raw of String(answer ?? '').split('\n')) if (/https?:\/\//.test(raw)) blocks.push([raw.trim()]);
  return blocks;
}

export function parseAccountAnswer(data, allowedHandles, { cat = 'ai', now = Date.now() } = {}) {
  const allowed = new Map(allowedHandles.map((h) => [h.toLowerCase(), h]));
  const seen = new Set();
  const out = [];

  for (const rawLines of itemBlocks(data?.answer)) {
    const full = rawLines.join(' ');
    const urls = (full.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:]+$/, ''));
    const post = urls.find((u) => isXUrl(u) && statusId(u)) ?? '';
    if (!post) continue;
    const id = statusId(post);
    if (seen.has(id)) continue;

    const pathHandle = post.match(/(?:x|twitter)\.com\/(\w{1,15})\/status/i)?.[1] ?? '';
    const mentionHandle = full.match(/@(\w{1,15})/)?.[1] ?? '';
    const candidate = (pathHandle && pathHandle.toLowerCase() !== 'i' ? pathHandle : '') || mentionHandle;
    const canonical = allowed.get(candidate.toLowerCase());
    if (!canonical) continue; // Only keep posts from watched handles in this batch.

    const first = rawLines[0].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
    const bold = first.match(/^\s*(?:\*\*|__)(.+?)(?:\*\*|__)(\s*\([^)]*\))?\s*[:\u2013\u2014-]?\s*/);
    let title;
    let snippet;
    if (bold) {
      const name = stripMd(bold[1] + (bold[2] ?? ''));
      const rest = stripMd(first.slice(bold[0].length)) || stripMd(rawLines.slice(1).join(' '));
      snippet = rest;
      const short = firstSentence(rest);
      title = short ? `${name}: ${clip(short, 100)}` : name;
    } else {
      snippet = stripMd(first) || stripMd(full);
      title = snippet.replace(/^@\w+:?\s*/, '');
    }
    snippet = snippet.replace(/^@\w+:?\s*/, '');
    if (stripMd(full).length < 15 || title.length < 8) continue;

    seen.add(id);
    out.push({
      title: clip(title, 160),
      url: post,
      snippet: snippet.slice(0, 400),
      ts: now,
      cat,
      meta: { via: 'x', handle: canonical, post, watched: true },
    });
  }
  return out;
}

const estimateMicro = (search) => {
  const price = Number(search?.pricing?.perCallMicro);
  return Number.isFinite(price) && price >= 0 ? price : ESTIMATED_COST_MICRO;
};

export function statusOf(ctx) {
  const handles = handlesOf(ctx?.config);
  const search = ctx?.providers?.get?.('socialSearch') ?? null;
  const unavailable = !handles.length ? 'no handle configured' : !search ? 'needs a socialSearch provider' : ctx?.enabled === false ? 'X is switched off' : undefined;
  return {
    enabled: ctx ? ctx.enabled !== false : true,
    handles,
    provider: search?.label ?? '',
    ...(unavailable ? { unavailable } : {}),
  };
}

export async function fetch(ctx) {
  if (ctx.enabled === false) return [];
  const search = ctx.providers?.get?.('socialSearch') ?? null;
  if (!search) return [];
  const handles = handlesOf(ctx.config);
  if (!handles.length) return [];

  const now = ctx.now ? ctx.now() : Date.now();
  const tz = zone(ctx);
  const everyHours = Number.isFinite(ctx.config?.everyHours) && ctx.config.everyHours > 0 ? ctx.config.everyHours : DEFAULT_EVERY_HOURS;
  const everyMs = everyHours * HOUR_MS;
  const cap = Number.isFinite(ctx.config?.dailyCap) && ctx.config.dailyCap >= 0 ? ctx.config.dailyCap : DEFAULT_DAILY_CAP;

  const runs = ctx.state?.get?.('x-account-runs', {}) ?? {};
  const todayKey = dayOf(now, tz);
  const due = handles.filter((h) => {
    if (ctx.force) return true;
    const prev = runs[h.toLowerCase()];
    if (!prev) return true;
    if (offline()) return dayOf(prev, tz) !== todayKey;
    return now - prev >= everyMs;
  });
  if (!due.length) return [];

  const budget = ctx.budget;
  if (budget) {
    const ledger = budget.read();
    if ((ledger.blockedUntil ?? 0) > now) return [];
  }

  const out = [];
  const updatedRuns = { ...runs };
  const from = dayOf(now - DAY_MS, tz);
  const costMicro = estimateMicro(search);

  try {
    for (let i = 0; i < due.length; i += MAX_BATCH) {
      const batch = due.slice(i, i + MAX_BATCH);
      if (budget) {
        const ledger = budget.read();
        if ((ledger.blockedUntil ?? 0) > now) break;
        const reserved = budget.reserve(costMicro, { cap, at: now });
        if (!reserved) break;
      }
      try {
        const data = await search.search({
          query: buildAccountQuery(batch),
          topic: '',
          filter: { from, allowedHandles: batch },
          timeoutMs: 120_000,
        });
        const cost = Number(data?.costMicro) || costMicro;
        if (budget) budget.settle(cost, { at: now });
        for (const h of batch) updatedRuns[h.toLowerCase()] = now;
        out.push(...parseAccountAnswer(data, batch, { cat: ctx.config?.cat ?? 'ai', now }));
      } catch (err) {
        if (budget) {
          const status = err?.status;
          if (err?.kind === 'nokey' || status) {
            budget.refund(0, { at: now });
            if (status === 402) budget.update((cur) => { cur.blockedUntil = now + 6 * HOUR_MS; });
          }
        }
        throw err;
      }
    }
  } finally {
    ctx.state?.set?.('x-account-runs', updatedRuns);
  }
  return out;
}

export const xAccount = {
  type: 'x-account',
  title: 'X account',
  configSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', format: 'uri', description: 'Account URL, e.g. https://x.com/handle' },
      handle: { type: 'string', description: 'Single X handle without @' },
      handles: { type: 'array', items: { type: 'string' }, description: 'Multiple X handles batched in one call' },
      everyHours: { type: 'number', description: 'Hours between checks (default 12)' },
      dailyCap: { type: 'number', description: 'Shared daily X call cap' },
    },
  },
  credentials: [],
  defaultSchedule: { every: '12h' },
  cost: { kind: 'metered', requires: ['socialSearch'] },
  fetch,
  status: statusOf,
};

export default xAccount;
