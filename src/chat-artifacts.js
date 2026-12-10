import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { HttpError, SECURITY_HEADERS } from './http.js';
import { chatChain } from './fresh/llm.js';

// Persistent, first-class visual artifacts attached to chats. Unlike the ephemeral code-block preview in
// src/artifacts.js, these live on disk under data/artifacts/, belong to a sessionId, and can be listed,
// previewed, renamed, deleted, or exported to PDF independently of the chat transcript.
export const VALID_FORMATS = new Set(['summary', 'deck', 'diagram', 'table']);
const ID_RE = /^[a-f0-9]{24}$/;
const SESSION_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_TURNS = 30;
const MAX_TURN_CHARS = 3_500;
const MAX_INSTRUCTION_CHARS = 400;
const MAX_TITLE_CHARS = 160;

const artifactsDir = () => path.join(config.dataDir, 'artifacts');
const indexFile = () => path.join(artifactsDir(), 'index.json');
const htmlFile = (id) => path.join(artifactsDir(), `${id}.html`);
const secretFile = () => path.join(config.dataDir, 'artifacts-secret');

const sameConstant = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

let cachedSecret = null;
export function artifactSecretValue() {
  if (cachedSecret) return cachedSecret;
  try { cachedSecret = fs.readFileSync(secretFile(), 'utf8').trim(); } catch { cachedSecret = null; }
  if (!cachedSecret || cachedSecret.length < 32) {
    cachedSecret = crypto.randomBytes(32).toString('base64url');
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(secretFile(), cachedSecret, { mode: 0o600 });
  }
  return cachedSecret;
}

const signPayload = (payload) => crypto.createHmac('sha256', artifactSecretValue()).update(payload).digest('base64url');

export function artifactKeyFor(agent, sessionId) {
  const payload = Buffer.from(`${agent}\n${sessionId}`).toString('base64url');
  return `aixa_${payload}.${signPayload(payload)}`;
}

export function chatOfArtifactKey(key) {
  const match = /^aixa_([A-Za-z0-9_-]{1,200})\.([A-Za-z0-9_-]{20,})$/.exec(String(key ?? ''));
  if (!match || !sameConstant(match[2], signPayload(match[1]))) return null;
  const [agent, sessionId] = Buffer.from(match[1], 'base64url').toString().split('\n');
  return agent && sessionId ? { agent, sessionId } : null;
}

export function authorizeArtifactToken(header) {
  const value = String(header ?? '');
  return value.startsWith('Bearer ') && sameConstant(value.slice(7), artifactSecretValue());
}

export function callArtifactTool(tool, args, key) {
  const chat = chatOfArtifactKey(key);
  if (!chat) throw new HttpError(403, 'Invalid chat key.', 'bad_key');
  if (tool === 'list_artifacts') {
    const items = listArtifacts({ agent: chat.agent, sessionId: chat.sessionId }).map((a) => ({
      id: a.id,
      title: a.title,
      format: a.format,
      url: `/artifact/saved/${a.id}`,
      pdfUrl: `/api/artifacts/${a.id}/pdf`,
      createdAt: a.createdAt,
    }));
    return { ok: true, artifacts: items };
  }
  if (tool === 'save_artifact') {
    const saved = saveArtifact({
      agent: chat.agent,
      sessionId: chat.sessionId,
      title: args?.title,
      format: args?.format,
      html: args?.html,
    });
    return {
      ok: true,
      id: saved.id,
      title: saved.title,
      format: saved.format,
      url: `/artifact/saved/${saved.id}`,
      pdfUrl: `/api/artifacts/${saved.id}/pdf`,
    };
  }
  throw new HttpError(400, 'Unknown tool.', 'unknown_tool');
}

function ensureDir() {
  fs.mkdirSync(artifactsDir(), { recursive: true, mode: 0o700 });
}

function readIndex() {
  try {
    const parsed = JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
    return Array.isArray(parsed.artifacts) ? parsed.artifacts : [];
  } catch {
    return [];
  }
}

function writeIndex(artifacts) {
  ensureDir();
  const target = indexFile();
  const tmp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ artifacts }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
}

const VIEWER_SAFETY_CSS = `<style data-aixell-viewer>
html { box-sizing: border-box; }
*, *::before, *::after { box-sizing: inherit; }
html, body { max-width: 100%; overflow-x: clip; -webkit-user-select: text; user-select: text; -webkit-touch-callout: default; }
body > *, main, section, article, div { min-width: 0; }
.card, .rec-section, section, article { max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
svg, img, canvas, video { max-width: 100% !important; height: auto !important; }
th, td { overflow-wrap: break-word; }
pre, code { max-width: 100%; overflow-x: auto; }
@media print {
  html, body { overflow: visible !important; background: #fff !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .card, .rec-section, section, article { overflow: visible !important; }
  .slide, section, article, .card { break-inside: avoid; page-break-inside: avoid; }
}
@page { margin: 12mm; }
</style>`;

const PRINT_TRIGGER = `<script>window.addEventListener('load', () => setTimeout(() => window.print(), 250));</script>`;

function injectStyle(html, styleTag, marker) {
  if (html.includes(marker)) return html;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${styleTag}</head>`);
  return `${styleTag}${html}`;
}

export function normalizeArtifactHtml(raw, title = 'Artifact') {
  const code = String(raw ?? '').trim();
  if (!code) throw new HttpError(400, 'The artifact content is empty.', 'bad_artifact');
  if (Buffer.byteLength(code) > MAX_HTML_BYTES) throw new HttpError(413, 'The artifact is too large.', 'too_large');
  const safeTitle = String(title || 'Artifact').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
  if (/<html[\s>]|<!doctype/i.test(code)) {
    return injectStyle(code, VIEWER_SAFETY_CSS, 'data-aixell-viewer');
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; padding: 32px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1a1d23; background: #ffffff; line-height: 1.55; }
</style>
${VIEWER_SAFETY_CSS}
</head>
<body>
${code}
</body>
</html>`;
}

export function listArtifacts({ agent, sessionId } = {}) {
  let rows = readIndex();
  if (agent) rows = rows.filter((a) => a.agent === agent);
  if (sessionId) rows = rows.filter((a) => a.sessionId === sessionId);
  return rows.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

export function sessionArtifactCounts(agent) {
  const counts = {};
  for (const item of readIndex()) {
    if (agent && item.agent !== agent) continue;
    if (!item.sessionId) continue;
    counts[item.sessionId] = (counts[item.sessionId] ?? 0) + 1;
  }
  return counts;
}

export function getArtifact(id) {
  if (!ID_RE.test(String(id ?? ''))) throw new HttpError(400, 'Invalid artifact id.', 'bad_id');
  const meta = readIndex().find((a) => a.id === id);
  if (!meta) throw new HttpError(404, 'Artifact not found.', 'not_found');
  let html;
  try {
    html = fs.readFileSync(htmlFile(id), 'utf8');
  } catch {
    throw new HttpError(404, 'Artifact file not found.', 'not_found');
  }
  return { ...meta, html };
}

export function saveArtifact({ agent, sessionId, title, format = 'summary', html }) {
  if (!SESSION_ID_RE.test(String(sessionId ?? ''))) throw new HttpError(400, 'Invalid chat id.', 'bad_session');
  const cleanFormat = VALID_FORMATS.has(format) ? format : 'summary';
  const cleanTitle = String(title ?? '').trim().slice(0, MAX_TITLE_CHARS) || 'Visual Artifact';
  const normalized = normalizeArtifactHtml(html, cleanTitle);
  const size = Buffer.byteLength(normalized, 'utf8');
  if (size > MAX_HTML_BYTES) throw new HttpError(413, 'The artifact is too large.', 'too_large');

  ensureDir();
  const id = crypto.randomBytes(12).toString('hex');
  const now = Date.now();
  const file = htmlFile(id);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, normalized, { mode: 0o600 });
  fs.renameSync(tmp, file);

  const meta = { id, agent: String(agent || ''), sessionId: String(sessionId), title: cleanTitle, format: cleanFormat, createdAt: now, updatedAt: now, size };
  const all = readIndex();
  all.unshift(meta);
  writeIndex(all);
  return { ...meta, html: normalized };
}

export function renameArtifact(id, title) {
  if (!ID_RE.test(String(id ?? ''))) throw new HttpError(400, 'Invalid artifact id.', 'bad_id');
  const clean = String(title ?? '').trim().slice(0, MAX_TITLE_CHARS);
  if (!clean) throw new HttpError(400, 'Title cannot be empty.', 'bad_title');
  const all = readIndex();
  const item = all.find((a) => a.id === id);
  if (!item) throw new HttpError(404, 'Artifact not found.', 'not_found');
  item.title = clean;
  item.updatedAt = Date.now();
  writeIndex(all);
  return item;
}

export function deleteArtifact(id) {
  if (!ID_RE.test(String(id ?? ''))) throw new HttpError(400, 'Invalid artifact id.', 'bad_id');
  const all = readIndex();
  const next = all.filter((a) => a.id !== id);
  if (next.length === all.length) throw new HttpError(404, 'Artifact not found.', 'not_found');
  writeIndex(next);
  try { fs.unlinkSync(htmlFile(id)); } catch { /* already gone */ }
  return { ok: true };
}

export function serveSavedArtifact(res, id, { print = false } = {}) {
  const item = getArtifact(id);
  let html = injectStyle(item.html, VIEWER_SAFETY_CSS, 'data-aixell-viewer');
  if (print) {
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${PRINT_TRIGGER}</body>`) : `${html}${PRINT_TRIGGER}`;
  }
  const body = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; sandbox allow-scripts allow-forms allow-modals; frame-ancestors 'self'",
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
  });
  res.end(body);
}

// ---------- LLM generation ----------

const FORMAT_GUIDANCE = {
  summary: `Build a concise, scannable **Visual One-Pager** (executive brief):
- Clean header with title, 1-line subtitle/takeaway, and 2-4 key metric/status chips if relevant.
- Structured grid of compact cards (2-column on wide screens, 1-column on narrow screens) grouping the core ideas, decisions, or takeaways.
- Include at least one visual element (a clean inline SVG diagram/flow, bar chart, timeline, or comparison table) so the reader grasps the structure at a glance.
- Keep prose tight: short bullet points and bold lead-ins, never walls of text.`,

  deck: `Build a crisp **Visual Slide Deck** (4 to 7 slides):
- Each slide is a \`<section class="slide">\` styled like a clean 16:9 presentation card (max-width 960px, centered, generous padding, subtle border, flat surface, clear slide number in the corner).
- Slide 1: Title slide with clear headline, 1-line thesis, and 3 key themes.
- Middle slides: 1 core idea per slide with visual layout (2-column split, step flow, inline SVG diagram/chart, or comparison grid).
- Final slide: Key takeaways / next steps.
- Add \`@media print { .slide { page-break-after: always; break-after: page; margin: 0; border: none; box-shadow: none; } .slide:last-child { page-break-after: auto; break-after: auto; } }\` so each slide prints cleanly to its own PDF page.`,

  diagram: `Build a **Visual Diagram & Concept Map**:
- Centerpiece: a crisp, well-proportioned, readable **inline SVG** diagram (architecture, flowchart, sequence, mind map, or decision tree) with clear boxes, arrows, labels, generous spacing, and \`viewBox\` so it scales cleanly on desktop, phone, and PDF.
- Ensure no overlapping text in SVG: use explicit padding, clean font sizes (12-14px), and generous box widths.
- Below the SVG, include a compact legend or 3-5 concise bullet annotations explaining the key relationships or trade-offs.`,

  table: `Build a **Structured Comparison & Decision Matrix**:
- Clean header summarizing what is being compared and the bottom-line recommendation in a flat callout box.
- A well-designed comparison table with sticky/clear headers, crisp alignment, flat status pills/badges (e.g. Strong / Trade-off / Risk), and concise cell text.
- Follow with a compact "When to choose what" or "Key trade-offs" 2-column card section.`,
};

function buildSystemPrompt(format) {
  return `You transform a chat conversation into a standalone, visual, concise HTML artifact so the reader can understand the topic at a glance.

${FORMAT_GUIDANCE[format] || FORMAT_GUIDANCE.summary}

Strict technical and design rules:
- Output ONLY valid JSON: {"title": "Short clear title", "html": "<!doctype html>..."}. No markdown fences around the JSON, no commentary before or after.
- Keep the exact language of the conversation (unless the user instruction asks for a different language).
- Self-contained HTML5 only: ALL CSS must be in a \`<style>\` tag, ALL graphics must be inline \`<svg>\` or CSS. NEVER reference external URLs, Google Fonts, CDNs, or external images (they are blocked by CSP).
- Design taste: flat, editorial, high-contrast, modern typography (\`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif\`), generous whitespace, crisp 1px borders, muted flat surfaces (#ffffff background, #f6f7f9 subtle cards, #181b20 ink, #5c6470 muted ink, one restrained accent color like #2b5ce6). No neon gradients, no glow effects, no clutter.
- Responsive: looks great on both desktop (960px) and phone (360px) viewports. Always style \`svg { max-width: 100%; height: auto; }\` and use \`viewBox\` so diagrams scale cleanly without overflowing.
- Print-ready: include \`@media print\` rules so exporting to PDF looks clean and never clips content.
- Be faithful to the conversation: do not invent facts, numbers, or decisions that were not discussed.`;
}

function cleanTurnText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TURN_CHARS);
}

export function parseGeneratedArtifact(raw, fallbackTitle) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('empty model response');

  // Primary path: JSON {"title": "...", "html": "..."}
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const obj = JSON.parse(text.slice(firstBrace, lastBrace + 1));
      if (typeof obj?.html === 'string' && obj.html.trim()) {
        return {
          title: String(obj.title ?? '').trim() || fallbackTitle,
          html: obj.html.trim(),
        };
      }
    } catch { /* fall through to HTML extraction */ }
  }

  // Fallback path: model returned raw HTML (optionally wrapped in ```html ... ```)
  const fenced = /```(?:html|htm)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1].trim() : text;
  if (/<(?:!doctype|html|body|section|div|main|article|svg)\b/i.test(candidate)) {
    const titleMatch = /<title>([^<]{1,160})<\/title>/i.exec(candidate);
    return {
      title: (titleMatch?.[1] ?? '').trim() || fallbackTitle,
      html: candidate,
    };
  }

  throw new Error('model output did not contain valid artifact HTML');
}

let modelCaller = (agent, opts) => chatChain(agent, opts, (text) => text);
// Tests can swap out the LLM call cleanly without network access.
export const setArtifactModelCaller = (fn) => { modelCaller = fn; };

export async function generateArtifact(agent, { sessionId, title, format = 'summary', instruction = '', turns } = {}) {
  if (!SESSION_ID_RE.test(String(sessionId ?? ''))) throw new HttpError(400, 'Invalid chat id.', 'bad_session');
  if (!Array.isArray(turns) || !turns.length) throw new HttpError(400, 'This chat has no messages to visualize yet.', 'artifact_empty');
  const cleanFormat = VALID_FORMATS.has(format) ? format : 'summary';
  const cleanInstruction = String(instruction ?? '').trim().slice(0, MAX_INSTRUCTION_CHARS);

  const flat = turns
    .slice(-MAX_TURNS)
    .map((turn) => ({ prompt: cleanTurnText(turn?.prompt), reply: cleanTurnText(turn?.reply) }))
    .filter((turn) => turn.prompt || turn.reply);
  if (!flat.length) throw new HttpError(400, 'This chat has no text to visualize yet.', 'artifact_empty');

  const fallbackTitle = String(title ?? '').trim().slice(0, MAX_TITLE_CHARS) || 'Visual Summary';
  const userPayload = JSON.stringify({
    chatTitle: fallbackTitle,
    format: cleanFormat,
    ...(cleanInstruction ? { instruction: cleanInstruction } : {}),
    turns: flat,
  });

  const opts = {
    system: buildSystemPrompt(cleanFormat),
    user: userPayload,
    maxTokens: 6_000,
    timeoutMs: 120_000,
  };

  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const raw = await modelCaller(agent, opts);
      const parsed = parseGeneratedArtifact(raw, fallbackTitle);
      const saved = saveArtifact({
        agent: agent?.name ?? String(agent ?? ''),
        sessionId,
        title: parsed.title,
        format: cleanFormat,
        html: parsed.html,
      });
      return { artifact: saved };
    } catch (err) {
      lastErr = err;
      console.warn(`[artifacts] generate failed (try ${attempt}): ${err.message}`);
    }
  }
  throw new HttpError(502, `Could not generate the artifact right now (${lastErr?.message ?? 'model error'}). Try again in a moment.`, 'artifact_generate_failed');
}

// ---------- Non-blocking background generation jobs ----------
const JOB_TTL_MS = 30 * 60 * 1000;
const jobs = new Map();

function pruneJobs() {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [id, job] of jobs) {
    if (job.status !== 'pending' && (job.finishedAt ?? job.startedAt) < cutoff) jobs.delete(id);
  }
}

export function listArtifactJobs({ agent, sessionId } = {}) {
  pruneJobs();
  let list = [...jobs.values()];
  if (agent) list = list.filter((j) => j.agent === agent);
  if (sessionId) list = list.filter((j) => j.sessionId === sessionId);
  return list.sort((a, b) => b.startedAt - a.startedAt);
}

export function startArtifactJob(agent, { sessionId, title, format = 'summary', instruction = '', turns } = {}) {
  if (!SESSION_ID_RE.test(String(sessionId ?? ''))) throw new HttpError(400, 'Invalid chat id.', 'bad_session');
  if (!Array.isArray(turns) || !turns.length) throw new HttpError(400, 'This chat has no messages to visualize yet.', 'artifact_empty');
  const flat = turns
    .slice(-MAX_TURNS)
    .map((turn) => ({ prompt: cleanTurnText(turn?.prompt), reply: cleanTurnText(turn?.reply) }))
    .filter((turn) => turn.prompt || turn.reply);
  if (!flat.length) throw new HttpError(400, 'This chat has no text to visualize yet.', 'artifact_empty');

  pruneJobs();
  const cleanFormat = VALID_FORMATS.has(format) ? format : 'summary';
  const cleanTitle = String(title ?? '').trim().slice(0, MAX_TITLE_CHARS) || 'Visual Summary';
  const id = crypto.randomBytes(8).toString('hex');
  const job = {
    id,
    agent: agent?.name ?? String(agent ?? ''),
    sessionId: String(sessionId),
    title: cleanTitle,
    format: cleanFormat,
    status: 'pending',
    startedAt: Date.now(),
    finishedAt: null,
    artifactId: null,
    error: null,
  };
  jobs.set(id, job);

  // Run generation asynchronously so HTTP returns 202 immediately without blocking or timing out.
  generateArtifact(agent, { sessionId, title: cleanTitle, format: cleanFormat, instruction, turns: flat })
    .then(({ artifact }) => {
      job.status = 'done';
      job.artifactId = artifact.id;
      job.title = artifact.title;
      job.finishedAt = Date.now();
    })
    .catch((err) => {
      job.status = 'error';
      job.error = err?.message || 'Could not generate the artifact.';
      job.finishedAt = Date.now();
    });

  return { ...job };
}
