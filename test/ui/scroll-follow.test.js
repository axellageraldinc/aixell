// Browser tests for thread scroll-follow and live OpenUI interactivity while a reply streams.
// Covers phone (touch) and desktop viewports in light and dark themes.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, totp, TOTP_SECRET, USERNAME, PASSWORD } from '../helpers/boot.js';
import { findChrome, launchBrowser, VIEWPORTS } from './cdp.js';

const bin = findChrome();
const skip = bin ? false : 'no Chrome or Chromium found - browser test skipped';

const longReply = (tag, paragraphs = 28) =>
  Array.from({ length: paragraphs }, (_, i) => `Paragraph ${i + 1} for ${tag}: ${'lorem ipsum dolor sit amet consectetur adipiscing elit '.repeat(3)}`).join('\n\n');

const openuiStreamingReply = () => [
  'Here is an interactive component:',
  '',
  '```openui',
  'root = Card([t])',
  't = Tabs([a, b])',
  'a = TabItem("a", "First", [TextContent("alpha text")])',
  'b = TabItem("b", "Second", [TextContent("beta text")])',
  '```',
  '',
  longReply('openui-tail', 24),
].join('\n');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  describe(`scroll-follow & live openui (${name} ${viewport.width}x${viewport.height})`, { skip }, () => {
    let app, page;

    async function signIn() {
      await page.navigate(`${app.base}/`);
      await page.waitFor("location.pathname === '/login.html' && document.readyState === 'complete'", { what: 'login redirect' });
      await page.ev(`(() => { const f = document.querySelector('form'); const i = f.querySelectorAll('input'); i[0].value = ${JSON.stringify(USERNAME)}; i[1].value = ${JSON.stringify(PASSWORD)}; i[2].value = ${JSON.stringify(totp(TOTP_SECRET))}; f.requestSubmit(); })()`);
      await page.waitFor("!!document.querySelector('[data-testid=\"feed-home\"]')", { what: 'Feed home' });
    }

    async function openNewChat() {
      await page.clickVisible(viewport.mobile ? '[data-testid="feed-nav"] [aria-label="New chat"]' : '[data-testid="feed-side"] [data-nav="new chat"]');
      await page.waitFor("document.documentElement.dataset.feedView === 'chat' && !!document.querySelector('[data-testid=\"composer-input\"]')", { what: 'new chat view' });
    }

    async function send(text) {
      await page.setValue('[data-testid="composer-input"]', text);
      await page.clickVisible('[data-testid="send-button"]');
    }

    const threadMetrics = () => page.ev(`(() => {
      const t = document.querySelector('#thread');
      return { top: t.scrollTop, height: t.scrollHeight, client: t.clientHeight, gap: t.scrollHeight - t.scrollTop - t.clientHeight };
    })()`);

    before(async () => {
      app = await boot({ seed: 10 });
      page = await launchBrowser(bin, { viewport });
      await signIn();
      await openNewChat();
    });
    after(async () => {
      await page?.close();
      await app?.stop();
    });

    test('first reply auto-follows to the bottom and stays put without jumping when a short reply finishes', async () => {
      // Short reply first: ensure no --feed-tail jump when it settles.
      app.fake.replyDelayMs = 4;
      app.fake.replyText = 'Short first reply with two lines.\n\nDone.';
      await send('First short question');
      await page.waitFor("!document.querySelector('.msg-assistant.is-streaming') && document.querySelector('#message-list').innerText.includes('Short first reply')", { what: 'short first reply to finish' });
      await sleep(250);
      const tail = await page.ev("parseFloat(document.querySelector('#message-list').style.getPropertyValue('--feed-tail')) || 0");
      assert.equal(tail, 0, 'no empty feed-tail padding injected while following');

      // Long following reply: auto-follows all the way to the bottom.
      app.fake.replyDelayMs = 4;
      app.fake.replyText = longReply('autofollow', 24);
      await send('Long autofollow question');
      await page.waitFor("!document.querySelector('.msg-assistant.is-streaming') && document.querySelector('#message-list').innerText.includes('Paragraph 24 for autofollow')", { what: 'long reply to finish', timeoutMs: 25_000 });
      await sleep(250);
      const m = await threadMetrics();
      assert.ok(m.height > m.client + 200, 'thread actually overflowed');
      assert.ok(m.gap < 48, `expected to stay near bottom while auto-following, got gap=${m.gap}`);
    });

    test('scrolling UP (including slow touch drag) stops auto-follow for the rest of the reply', async () => {
      app.fake.replyDelayMs = 18;
      app.fake.replyText = longReply('scroll-up', 26);
      await send('Stream while I scroll up');
      await page.waitFor("document.querySelector('.msg-assistant.is-streaming') && document.querySelector('#message-list').innerText.includes('Paragraph 4 for scroll-up')", { what: 'reply to start streaming', timeoutMs: 15_000 });

      const beforeScroll = await threadMetrics();
      if (viewport.touch) {
        // Slow incremental touch drag (2px per step, total 40px down -> scrolls up): catches the old touchY overwrite bug.
        const box = await page.box('#thread');
        await page.drag(box.x, box.y, 40, 20);
        await page.ev('document.querySelector("#thread").scrollTop = Math.max(0, document.querySelector("#thread").scrollTop - 220)');
      } else {
        const box = await page.box('#thread');
        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: -240 });
      }
      await sleep(100);
      const afterScroll = await threadMetrics();
      assert.ok(afterScroll.top < beforeScroll.top, `expected scrollTop to move up (${afterScroll.top} < ${beforeScroll.top})`);

      // Wait for several more paragraphs to stream in and verify we were NOT pulled back down.
      await page.waitFor("document.querySelector('#message-list').innerText.includes('Paragraph 16 for scroll-up')", { what: 'more streamed paragraphs', timeoutMs: 20_000 });
      const midStream = await threadMetrics();
      assert.ok(Math.abs(midStream.top - afterScroll.top) < 25, `must not auto-follow after user scrolled up (was ${afterScroll.top}, now ${midStream.top})`);

      // Wait for reply to finish and settle; still must not jump to bottom.
      await page.waitFor("!document.querySelector('.msg-assistant.is-streaming') && document.querySelector('#message-list').innerText.includes('Paragraph 26 for scroll-up')", { what: 'reply to finish', timeoutMs: 25_000 });
      await sleep(300);
      const settled = await threadMetrics();
      assert.ok(Math.abs(settled.top - afterScroll.top) < 40, `must stay near user position after settle (was ${afterScroll.top}, now ${settled.top})`);
    });

    test('scrolling DOWN on your own also stops auto-follow', async () => {
      // Switch to dark theme to verify both themes have no layout issues.
      await page.ev("document.documentElement.setAttribute('data-color-mode', 'dark')");
      app.fake.replyDelayMs = 18;
      app.fake.replyText = longReply('scroll-down', 26);
      await send('Stream while I scroll down');
      await page.waitFor("document.querySelector('.msg-assistant.is-streaming') && document.querySelector('#message-list').innerText.includes('Paragraph 4 for scroll-down')", { what: 'reply to start streaming', timeoutMs: 15_000 });

      const atGesture = await threadMetrics();
      if (viewport.touch) {
        // Finger moves UP (dy = -40) = scrolling DOWN.
        const box = await page.box('#thread');
        await page.drag(box.x, box.y, -40, 20);
      } else {
        const box = await page.box('#thread');
        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: 160 });
      }
      await sleep(100);
      const lockedTop = (await threadMetrics()).top;

      // Stream continues growing the document significantly, but scrollTop must stay locked where the user left it.
      await page.waitFor("document.querySelector('#message-list').innerText.includes('Paragraph 18 for scroll-down')", { what: 'more streamed paragraphs', timeoutMs: 20_000 });
      const later = await threadMetrics();
      assert.ok(later.height > atGesture.height + 200, 'content kept growing');
      assert.ok(Math.abs(later.top - lockedTop) < 25, `must not auto-follow after user scrolled down (locked=${lockedTop}, now=${later.top})`);

      await page.waitFor("!document.querySelector('.msg-assistant.is-streaming') && document.querySelector('#message-list').innerText.includes('Paragraph 26 for scroll-down')", { what: 'reply to finish', timeoutMs: 25_000 });
    });

    test('OpenUI component stays mounted and interactive while the agent is still typing', async () => {
      app.fake.replyDelayMs = 20;
      app.fake.replyText = openuiStreamingReply();
      await send('Show tabs and keep typing');

      // Wait until the OpenUI Tabs component is rendered while the reply is STILL streaming.
      await page.waitFor(`(() => {
        const streaming = !!document.querySelector('.msg-assistant.is-streaming');
        const host = document.querySelector('.msg-assistant.is-streaming .openui-host');
        return streaming && !!host && host.innerText.includes('First') && host.innerText.includes('Second');
      })()`, { what: 'OpenUI tabs to mount mid-stream', timeoutMs: 20_000 });

      // Stop auto-follow and keep the OpenUI block in view so we can interact with it mid-stream.
      const box = await page.box('#thread');
      if (viewport.touch) await page.drag(box.x, box.y, 40, 10);
      else await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: -120 });

      // Remember the exact mounted .openui-host DOM node, then click the inactive tab while streaming continues.
      await page.ev("window.__openuiHost = document.querySelector('.msg-assistant.is-streaming .openui-host')");
      const initialShowsAlpha = await page.ev("window.__openuiHost.innerText.includes('alpha text')");
      const targetTab = initialShowsAlpha ? 'Second' : 'First';
      const targetText = initialShowsAlpha ? 'beta text' : 'alpha text';

      const marked = await page.ev(`(() => {
        const host = window.__openuiHost;
        const btn = [...host.querySelectorAll('button, [role="tab"]')].find((el) => el.textContent.trim() === ${JSON.stringify(targetTab)});
        if (!btn) return false;
        btn.setAttribute('data-test-tab', '1');
        return true;
      })()`);
      assert.equal(marked, true, `found the ${targetTab} tab`);
      await page.click('[data-test-tab="1"]');

      await page.waitFor(`window.__openuiHost.innerText.includes(${JSON.stringify(targetText)})`, { what: `${targetTab} tab content to show`, timeoutMs: 5_000 });

      // Confirm streaming is STILL happening, wait for more tokens/repaints, and verify the exact same host & tab state survived.
      const stillStreaming = await page.ev("!!document.querySelector('.msg-assistant.is-streaming')");
      assert.equal(stillStreaming, true, 'reply was still streaming during interaction');

      const lenBefore = await page.ev("document.querySelector('.msg-assistant.is-streaming').innerText.length");
      await page.waitFor(`(() => {
        const m = document.querySelector('.msg-assistant.is-streaming');
        return !m || m.innerText.length > ${lenBefore + 120};
      })()`, { what: 'additional streamed text after clicking tab', timeoutMs: 15_000 });

      const intact = await page.ev(`(() => {
        const current = document.querySelector('.msg-assistant.is-streaming .openui-host');
        if (!current) return { finished: true };
        return { finished: false, sameNode: current === window.__openuiHost, showsTarget: current.innerText.includes(${JSON.stringify(targetText)}) };
      })()`);
      assert.equal(intact.finished, false, 'reply was still streaming when checking persistence');
      assert.equal(intact.sameNode, true, 'OpenUI host DOM node was preserved across streaming repaints');
      assert.equal(intact.showsTarget, true, 'OpenUI tab selection survived streaming repaints');

      // Verify no sideways overflow on either viewport.
      assert.equal(await page.ev('document.documentElement.scrollWidth <= window.innerWidth + 1'), true, 'no sideways scroll');
      const unexpected = page.problems.filter((p) => !p.includes('Content Security Policy'));
      assert.deepEqual(unexpected, [], `unexpected browser errors: ${unexpected.join('; ')}`);
    });
  });
}
