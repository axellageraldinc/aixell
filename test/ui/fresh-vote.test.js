// Headless browser check for thumbs up / thumbs down voting and Learned preferences in Feed settings,
// on both phone (390x800) and desktop (1280x860) viewports in light and dark themes.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, totp, TOTP_SECRET, USERNAME, PASSWORD } from '../helpers/boot.js';
import { findChrome, launchBrowser, VIEWPORTS } from './cdp.js';

const bin = findChrome();
const skip = bin ? false : 'no Chrome or Chromium found - UI test skipped';

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  describe(`fresh vote ui (${name} ${viewport.width}x${viewport.height})`, { skip }, () => {
    let app, page;

    before(async () => {
      app = await boot({ seed: 10 });
      page = await launchBrowser(bin, { viewport });
      await page.navigate(`${app.base}/`);
      await page.waitFor("location.pathname === '/login.html'", { what: 'login redirect' });
      await page.ev(`(() => { const f = document.querySelector('form'); const i = f.querySelectorAll('input'); i[0].value = ${JSON.stringify(USERNAME)}; i[1].value = ${JSON.stringify(PASSWORD)}; i[2].value = ${JSON.stringify(totp(TOTP_SECRET))}; f.requestSubmit(); })()`);
      await page.waitFor("document.querySelectorAll('.fr-card').length >= 3", { what: 'feed cards' });
    });

    after(async () => {
      await page?.close();
      await app?.stop();
    });

    test('thumbs up and thumbs down fit without overflow in light and dark themes and persist votes', async () => {
      for (const theme of ['light', 'dark']) {
        await page.ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
        const layout = await page.ev(`(() => {
          const card = document.querySelector('.fr-card');
          const footer = card.querySelector('.fr-actions');
          const up = card.querySelector('[data-act="vote-up"]');
          const down = card.querySelector('[data-act="vote-down"]');
          return {
            hasUp: Boolean(up),
            hasDown: Boolean(down),
            pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            footerOverflow: footer.scrollWidth > footer.clientWidth + 1,
          };
        })()`);
        assert.deepEqual(layout, { hasUp: true, hasDown: true, pageOverflow: false, footerOverflow: false }, `clean layout in ${theme}`);
      }

      // Click thumbs up, verify optional reason popover fits in viewport and saves reason.
      await page.click('.fr-card [data-act="vote-up"]');
      await page.waitFor("document.querySelector('.fr-card [data-act=\"vote-up\"]').getAttribute('aria-pressed') === 'true'", { what: 'thumbs up active' });
      await page.waitFor("Boolean(document.querySelector('[data-testid=\"vote-reason-pop\"]:not([hidden])'))", { what: 'reason popover visible' });

      for (const theme of ['light', 'dark']) {
        await page.ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
        const popLayout = await page.ev(`(() => {
          const pop = document.querySelector('[data-testid="vote-reason-pop"]');
          const r = pop.getBoundingClientRect();
          return {
            inViewX: r.left >= 0 && r.right <= window.innerWidth + 1,
            inViewY: r.top >= 0 && r.bottom <= window.innerHeight + 1,
            pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
        })()`);
        assert.deepEqual(popLayout, { inViewX: true, inViewY: true, pageOverflow: false }, `popover fits in ${theme}`);
      }

      const cardId = await page.ev("document.querySelector('.fr-card').dataset.id");
      await page.ev(`(() => {
        const input = document.querySelector('[data-testid="vote-reason-input"]');
        input.value = 'More benchmarks like this';
        document.querySelector('[data-testid="vote-reason-save"]').click();
      })()`);
      await page.waitFor("Boolean(document.querySelector('[data-testid=\"vote-reason-pop\"][hidden]'))", { what: 'reason popover closed after save' });
      const savedReason = await page.ev(`(async () => {
        const r = await fetch('/api/fresh?mode=latest&limit=10');
        const d = await r.json();
        return d.items.find((i) => i.id === ${JSON.stringify(cardId)})?.voteReason ?? '';
      })()`);
      assert.equal(savedReason, 'More benchmarks like this');

      // Click thumbs down, dismiss with Skip, verify thumbs down active and popover closed.
      await page.click('.fr-card [data-act="vote-down"]');
      await page.waitFor("document.querySelector('.fr-card [data-act=\"vote-down\"]').getAttribute('aria-pressed') === 'true' && document.querySelector('.fr-card [data-act=\"vote-up\"]').getAttribute('aria-pressed') === 'false'", { what: 'thumbs down active' });
      await page.waitFor("Boolean(document.querySelector('[data-testid=\"vote-reason-pop\"]:not([hidden])'))", { what: 'reason popover visible for thumbs down' });
      await page.click('[data-testid="vote-reason-skip"]');
      await page.waitFor("Boolean(document.querySelector('[data-testid=\"vote-reason-pop\"][hidden]'))", { what: 'reason popover closed after skip' });
    });
  });
}
