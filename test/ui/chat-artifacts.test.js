// End-to-end UI test for first-class chat artifacts: create from a chat, badge on session row & topbar,
// preview in side panel, browse in Artifacts library, and export to PDF on desktop and phone viewports.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, totp, TOTP_SECRET, USERNAME, PASSWORD } from '../helpers/boot.js';
import { findChrome, launchBrowser, VIEWPORTS } from './cdp.js';

const bin = findChrome();
const skip = bin ? false : 'no Chrome or Chromium found';

describe('chat artifacts UI', { skip }, () => {
  let app;
  before(async () => {
    app = await boot({ inProcess: true, fake: { sessions: 2 } });
    const { setArtifactModelCaller } = await import('../../src/chat-artifacts.js');
    const { setPdfRendererForTests } = await import('../../src/artifact-pdf.js');
    setArtifactModelCaller(async () => JSON.stringify({
      title: 'Visual Summary',
      html: '<!doctype html><html><head><title>Visual Summary</title><style>body{font-family:sans-serif;padding:24px}</style></head><body><h1>Visual Summary</h1><p>Key points at a glance.</p></body></html>',
    }));
    setPdfRendererForTests(async () => Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF'));
  });
  after(async () => {
    const { setArtifactModelCaller } = await import('../../src/chat-artifacts.js');
    const { setPdfRendererForTests } = await import('../../src/artifact-pdf.js');
    setArtifactModelCaller(null);
    setPdfRendererForTests(null);
    await app?.stop();
  });

  for (const [name, viewport] of Object.entries(VIEWPORTS)) {
    test(`create, badge, preview, library, and dark theme (${name} ${viewport.width}x${viewport.height})`, async () => {
      const page = await launchBrowser(bin, { viewport });
      try {
        await page.navigate(`${app.base}/`);
        await page.waitFor("location.pathname === '/login.html' && document.readyState === 'complete'", { what: 'login page' });
        await new Promise((resolve) => setTimeout(resolve, 250));
        await page.ev(`(() => { const f = document.querySelector('form'); const i = f.querySelectorAll('input');
          i[0].value = ${JSON.stringify(USERNAME)}; i[1].value = ${JSON.stringify(PASSWORD)}; i[2].value = ${JSON.stringify(totp(TOTP_SECRET))};
          f.requestSubmit(); })()`);
        await page.waitFor("location.pathname !== '/login.html'", { what: 'signed in' });
        await page.waitFor("document.querySelector('#model-chip')", { what: 'app ready' });

        assert.equal(await page.ev("document.querySelector('#topbar-artifact').hidden"), true, 'hidden on blank chat');

        await page.waitFor("document.querySelector('.session-row')", { what: 'session row' });
        await page.ev("document.querySelector('.session-row').click()");
        await page.waitFor("!document.querySelector('#topbar-artifact').hidden", { what: 'topbar artifact button' });

        // Open create dialog (or preview if previous viewport already created one)
        const alreadyHas = await page.ev("document.querySelector('#topbar-artifact').classList.contains('has-artifacts')");
        await page.ev("document.querySelector('#topbar-artifact').click()");
        if (!alreadyHas) {
          await page.waitFor("document.querySelector('[data-testid=artifact-create-dialog]')", { what: 'create dialog' });
          assert.equal(await page.ev('document.documentElement.scrollWidth <= window.innerWidth'), true, 'no sideways scroll on create dialog');
          await page.ev("document.querySelector('[data-testid=artifact-fmt-deck]').click()");
          await page.ev("document.querySelector('[data-testid=artifact-generate]').click()");
          // Dialog closes immediately (non-blocking) while artifact builds in the background
          await page.waitFor("!document.querySelector('[data-testid=artifact-create-dialog]')", { what: 'create dialog closes immediately' });
          await page.waitFor("document.querySelector('#topbar-artifact-count')?.textContent === '1'", { what: 'background artifact ready badge' });
          await page.ev("document.querySelector('#topbar-artifact').click()");
        }

        // Preview panel opens with sandboxed iframe and PDF button visible
        await page.waitFor("document.querySelector('[data-testid=artifact]:not([hidden])')", { what: 'artifact preview panel' });
        await page.waitFor("document.querySelector('[data-testid=artifact-frame]')?.src.includes('/artifact/saved/')", { what: 'saved artifact iframe' });
        assert.equal(await page.ev("document.querySelector('[data-testid=artifact-pdf]').hidden"), false, 'PDF export button visible');
        assert.equal(await page.ev('document.documentElement.scrollWidth <= window.innerWidth'), true, 'no sideways scroll with preview open');

        // Verify dark mode renders cleanly without overflow
        await page.ev("document.documentElement.setAttribute('data-color-mode', 'dark')");
        assert.equal(await page.ev('document.documentElement.scrollWidth <= window.innerWidth'), true, 'no sideways scroll in dark mode');

        // Close preview and check badges on topbar & session list
        await page.ev("document.querySelector('[data-testid=artifact-close]').click()");
        await page.waitFor("document.querySelector('#topbar-artifact-count')?.textContent === '1'", { what: 'topbar artifact count badge' });
        await page.waitFor("document.querySelector('[data-testid=session-artifact-badge]')?.textContent.includes('1')", { what: 'session row artifact badge' });

        // Open Artifacts library from sidebar
        await page.ev("document.querySelector('[data-testid=artifacts-open]').click()");
        await page.waitFor("document.querySelector('[data-testid=artifact-library-dialog]')", { what: 'artifacts library dialog' });
        await page.waitFor("document.querySelector('[data-testid=artifact-lib-row]')", { what: 'artifact row in library' });
        assert.equal(await page.ev('document.documentElement.scrollWidth <= window.innerWidth'), true, 'no sideways scroll on library dialog');

        // Verify PDF endpoint returns PDF bytes
        const pdfOk = await page.ev(`(async () => {
          const list = await fetch('/api/agents/test-agent/artifacts').then((r) => r.json());
          const id = list.artifacts[0].id;
          const res = await fetch('/api/artifacts/' + id + '/pdf');
          const text = await res.text();
          return res.status === 200 && res.headers.get('content-type')?.includes('application/pdf') && text.startsWith('%PDF-');
        })()`);
        assert.equal(pdfOk, true, 'PDF endpoint streams valid PDF');
      } finally {
        await page.close();
      }
    });
  }
});
