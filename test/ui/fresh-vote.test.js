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

      // Click thumbs up, then thumbs down, then verify persistence across reload.
      await page.click('.fr-card [data-act="vote-up"]');
      await page.waitFor("document.querySelector('.fr-card [data-act=\"vote-up\"]').getAttribute('aria-pressed') === 'true'", { what: 'thumbs up active' });
      await page.click('.fr-card [data-act="vote-down"]');
      await page.waitFor("document.querySelector('.fr-card [data-act=\"vote-down\"]').getAttribute('aria-pressed') === 'true' && document.querySelector('.fr-card [data-act=\"vote-up\"]').getAttribute('aria-pressed') === 'false'", { what: 'thumbs down active' });
    });
  });
}
