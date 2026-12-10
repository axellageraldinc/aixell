import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aixell-artifacts-test-'));
process.env.HERMES_WEB_DATA_DIR = tmpDir;

const {
  saveArtifact,
  listArtifacts,
  sessionArtifactCounts,
  getArtifact,
  renameArtifact,
  deleteArtifact,
  normalizeArtifactHtml,
  parseGeneratedArtifact,
  generateArtifact,
  startArtifactJob,
  listArtifactJobs,
  serveSavedArtifact,
  setArtifactModelCaller,
  artifactSecretValue,
  artifactKeyFor,
  chatOfArtifactKey,
  authorizeArtifactToken,
  callArtifactTool,
} = await import('../../src/chat-artifacts.js');
const { pdfFilename, renderArtifactPdf, setPdfRendererForTests } = await import('../../src/artifact-pdf.js');

test.after(() => {
  setArtifactModelCaller(null);
  setPdfRendererForTests(null);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('save, list, count, rename, and delete artifacts', () => {
  const first = saveArtifact({
    agent: 'default',
    sessionId: 'sess-alpha',
    title: 'Architecture Brief',
    format: 'summary',
    html: '<h1>Architecture</h1><p>Concise overview.</p>',
  });
  assert.match(first.id, /^[a-f0-9]{24}$/);
  assert.equal(first.title, 'Architecture Brief');
  assert.equal(first.format, 'summary');
  assert.match(first.html, /<!doctype html>/i);
  assert.match(first.html, /data-aixell-viewer/);

  const second = saveArtifact({
    agent: 'default',
    sessionId: 'sess-alpha',
    title: 'Q3 Roadmap Deck',
    format: 'deck',
    html: '<!doctype html><html><head><title>Deck</title></head><body><section class="slide">Slide 1</section></body></html>',
  });

  const all = listArtifacts({ agent: 'default' });
  assert.equal(all.length, 2);
  assert.deepEqual(sessionArtifactCounts('default'), { 'sess-alpha': 2 });

  const fetched = getArtifact(first.id);
  assert.equal(fetched.title, 'Architecture Brief');
  assert.match(fetched.html, /Concise overview/);

  const renamed = renameArtifact(first.id, 'Updated Architecture Brief');
  assert.equal(renamed.title, 'Updated Architecture Brief');
  assert.equal(getArtifact(first.id).title, 'Updated Architecture Brief');

  deleteArtifact(second.id);
  assert.deepEqual(sessionArtifactCounts('default'), { 'sess-alpha': 1 });
  assert.throws(() => getArtifact(second.id), { status: 404 });
});

test('normalizeArtifactHtml rejects empty or oversized input', () => {
  assert.throws(() => normalizeArtifactHtml('   '), { status: 400 });
  assert.throws(() => normalizeArtifactHtml('a'.repeat(600 * 1024)), { status: 413 });
});

test('parseGeneratedArtifact handles JSON, fenced HTML, and raw HTML', () => {
  const fromJson = parseGeneratedArtifact('{"title": "My Diagram", "html": "<!doctype html><html><body><svg></svg></body></html>"}', 'Fallback');
  assert.equal(fromJson.title, 'My Diagram');
  assert.match(fromJson.html, /<svg>/);

  const fromFence = parseGeneratedArtifact('```html\n<!doctype html><html><head><title>Deck</title></head><body><div>Hi</div></body></html>\n```', 'Fallback');
  assert.equal(fromFence.title, 'Deck');
  assert.match(fromFence.html, /<div>Hi<\/div>/);

  assert.throws(() => parseGeneratedArtifact('just plain text with no markup', 'Fallback'));
});

test('generateArtifact persists generated HTML via model caller', async () => {
  setArtifactModelCaller(async () => JSON.stringify({
    title: 'Database Trade-offs',
    html: '<!doctype html><html><head><title>DB</title></head><body><main><h1>SQLite vs Postgres</h1></main></body></html>',
  }));

  const { artifact } = await generateArtifact(
    { name: 'default' },
    {
      sessionId: 'sess-db',
      title: 'DB chat',
      format: 'table',
      instruction: 'Focus on operational simplicity',
      turns: [{ prompt: 'Should we use SQLite or Postgres?', reply: 'SQLite for single-node simplicity, Postgres for multi-writer scale.' }],
    },
  );
  assert.equal(artifact.title, 'Database Trade-offs');
  assert.equal(artifact.format, 'table');
  assert.equal(sessionArtifactCounts('default')['sess-db'], 1);
});

test('serveSavedArtifact sets strict sandbox CSP and optional print trigger', () => {
  const item = saveArtifact({
    agent: 'default',
    sessionId: 'sess-csp',
    title: 'CSP Test',
    format: 'diagram',
    html: '<!doctype html><html><body><svg><rect width="10" height="10"/></svg></body></html>',
  });
  let head = null;
  let body = null;
  const fakeRes = {
    writeHead(status, headers) { head = { status, headers }; },
    end(buf) { body = buf.toString('utf8'); },
  };
  serveSavedArtifact(fakeRes, item.id, { print: true });
  assert.equal(head.status, 200);
  assert.match(head.headers['Content-Security-Policy'], /default-src 'none'/);
  assert.match(head.headers['Content-Security-Policy'], /sandbox allow-scripts/);
  assert.match(body, /window\.print\(\)/);
});

test('pdfFilename and renderArtifactPdf work cleanly', async () => {
  assert.equal(pdfFilename('Architecture & Trade-offs!'), 'architecture-trade-offs.pdf');
  assert.equal(pdfFilename(''), 'artifact.pdf');
  setPdfRendererForTests(async () => Buffer.from('%PDF-1.4\n'));
  const pdf = await renderArtifactPdf('<html><body>Hi</body></html>');
  assert.equal(pdf.toString('utf8'), '%PDF-1.4\n');
});

test('artifact MCP key, token authorization, and save/list tool calls', () => {
  const token = artifactSecretValue();
  assert.ok(token.length >= 32);
  assert.equal(authorizeArtifactToken(`Bearer ${token}`), true);
  assert.equal(authorizeArtifactToken('Bearer wrong'), false);

  const key = artifactKeyFor('default', 'sess-mcp');
  assert.deepEqual(chatOfArtifactKey(key), { agent: 'default', sessionId: 'sess-mcp' });
  assert.equal(chatOfArtifactKey(`${key}x`), null);

  const saved = callArtifactTool('save_artifact', {
    title: 'Agent Deck',
    format: 'deck',
    html: '<!doctype html><html><body><section class="slide"><h1>Hello</h1></section></body></html>',
  }, key);
  assert.equal(saved.ok, true);
  assert.match(saved.url, /^\/artifact\/saved\/[a-f0-9]{24}$/);
  assert.match(saved.pdfUrl, /^\/api\/artifacts\/[a-f0-9]{24}\/pdf$/);

  const listed = callArtifactTool('list_artifacts', {}, key);
  assert.equal(listed.ok, true);
  assert.equal(listed.artifacts.length, 1);
  assert.equal(listed.artifacts[0].id, saved.id);
  assert.throws(() => callArtifactTool('list_artifacts', {}, 'bad-key'), { status: 403 });
});

test('startArtifactJob returns pending immediately and completes in background', async () => {
  setArtifactModelCaller(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    return JSON.stringify({
      title: 'Background Summary',
      html: '<!doctype html><html><body><h1>Async Ready</h1></body></html>',
    });
  });

  const job = startArtifactJob(
    { name: 'default' },
    {
      sessionId: 'sess-bg',
      title: 'BG Chat',
      format: 'summary',
      turns: [{ prompt: 'Summarize', reply: 'Done.' }],
    },
  );
  assert.equal(job.status, 'pending');
  assert.equal(listArtifactJobs({ agent: 'default', sessionId: 'sess-bg' })[0].status, 'pending');

  for (let i = 0; i < 40; i += 1) {
    const current = listArtifactJobs({ agent: 'default', sessionId: 'sess-bg' }).find((j) => j.id === job.id);
    if (current?.status === 'done') {
      assert.equal(current.title, 'Background Summary');
      assert.match(current.artifactId, /^[a-f0-9]{24}$/);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail('background artifact job did not complete in time');
});
