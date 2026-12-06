// Browser UI test for manually adding and removing watched sources in Feed settings,
// checked on phone (390x800) and desktop viewports in light and dark themes.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, totp, TOTP_SECRET, USERNAME, PASSWORD } from '../helpers/boot.js';
import { findChrome, launchBrowser, VIEWPORTS } from './cdp.js';

const bin = findChrome();
const skip = bin ? false : 'no Chrome or Chromium found - UI test skipped';

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  describe(`watch-sources ui (${name} ${viewport.width}x${viewport.height})`, { skip }, () => {
    let app, page;

    before(async () => {
      app = await boot({ seed: 12 });
      page = await launchBrowser(bin, { viewport });
      await page.navigate(`${app.base}/`);
      await page.waitFor("location.pathname === '/login.html' && document.readyState === 'complete' && document.querySelectorAll('form input').length >= 3", { what: 'login form ready' });
      await page.ev(`(() => { const f = document.querySelector('form'); const i = f.querySelectorAll('input'); i[0].value = ${JSON.stringify(USERNAME)}; i[1].value = ${JSON.stringify(PASSWORD)}; i[2].value = ${JSON.stringify(totp(TOTP_SECRET))}; f.requestSubmit(); })()`);
      await page.waitFor("!!document.querySelector('[data-testid=\"fresh-sources\"]')", { what: 'Feed settings button', timeoutMs: 20_000 });
    });

    after(async () => {
      await page?.close();
      await app?.stop();
    });

    test('Feed settings add-source form works cleanly in light and dark themes without overflow', async () => {
      await page.clickVisible('[data-testid="fresh-sources"]');
      await page.waitFor("!!document.querySelector('[data-testid=\"fresh-add-kind\"]')", { what: 'Add source controls' });

      for (const theme of ['light', 'dark']) {
        await page.ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
        const overflow = await page.ev(`(() => {
          const box = document.querySelector('[data-testid="fresh-sources-dialog"]');
          const pageOver = document.documentElement.scrollWidth > window.innerWidth + 1;
          const boxOver = box.scrollWidth > box.clientWidth + 1;
          return { pageOver, boxOver };
        })()`);
        assert.deepEqual(overflow, { pageOver: false, boxOver: false }, `${name}/${theme} must not overflow horizontally`);
      }

      // Changing the source type updates the input placeholder.
      await page.ev(`(() => { const s = document.querySelector('[data-testid="fresh-add-kind"]'); s.value = 'github-releases'; s.dispatchEvent(new Event('change')); })()`);
      assert.match(await page.ev(`document.querySelector('[data-testid="fresh-add-url"]').placeholder`), /owner\/repo/);

      await page.ev(`(() => { const s = document.querySelector('[data-testid="fresh-add-kind"]'); s.value = 'x-account'; s.dispatchEvent(new Event('change')); })()`);
      assert.match(await page.ev(`document.querySelector('[data-testid="fresh-add-url"]').placeholder`), /@handle/);

      // Add a watched X account, verify it renders and shows in X summary, then remove it.
      await page.setValue('[data-testid="fresh-add-url"]', 'karpathy');
      await page.clickVisible('[data-testid="fresh-add"]');
      await page.waitFor("!!document.querySelector('.fr-s-src[data-type=\"x-account\"]')", { what: 'watched X account row' });

      const rowText = await page.ev("document.querySelector('.fr-s-src[data-type=\"x-account\"]').innerText");
      assert.match(rowText, /@karpathy/);
      assert.match(rowText, /X account/);
      assert.match(await page.ev("document.querySelector('[data-testid=\"fresh-x-watched\"]')?.innerText ?? ''"), /Watching 1 X account/);

      // Remove the watched account.
      await page.clickVisible('.fr-s-src[data-type="x-account"] button[aria-label*="Remove"]');
      await page.waitFor("!document.querySelector('.fr-s-src[data-type=\"x-account\"]')", { what: 'row removed' });
      assert.deepEqual(page.problems, []);
    });
  });
}
