'use strict';

const assert = require('node:assert/strict');
const { launch, open } = require('./harness');

(async () => {
  const browser = await launch(), measurements = [];
  const auditOnly = process.env.ANCHOR_UI_MEASURE_ONLY === '1';
  try {
    for (const theme of ['dark', 'light']) {
      const { page, errors } = await open(browser, { width: 280, height: 300, theme, selection: 'none', status: 'ready' });
      const source = page.locator('#bSourceBox .b-dd-btn');
      const measured = await page.evaluate(async () => {
        let changes = 0;
        const observed = new MutationObserver(records => { changes += records.length; });
        for (const selector of ['.b-dd-btn', '.b-dd-text', '.b-dd-option']) {
          for (const el of document.querySelectorAll(selector)) observed.observe(el, { attributes: true });
        }
        await new Promise(resolve => setTimeout(resolve, 2000));
        observed.disconnect();
        const first = document.getElementById('bFirstMessage');
        const luma = color => {
          const rgb = color.match(/\d+(?:\.\d+)?/g).slice(0, 3).map(s => Number(s) / 255);
          const [r, g, b] = rgb.map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
          return 0.2126*r + 0.7152*g + 0.0722*b;
        };
        const contrast = (text, bg) => {
          const a = luma(getComputedStyle(text).color), b = luma(getComputedStyle(bg).backgroundColor);
          return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
        };
        return { dropdownAttributeMutations: changes,
          previewPlaceholderPx: document.getElementById('bFirstFrame').offsetHeight,
          previewContrast: contrast(first, first.parentElement),
          captionContrast: contrast(document.querySelector('.take-card > .b-caption'), document.getElementById('takeCard')) };
      });
      measurements.push({ theme, ...measured });
      if (!auditOnly) {
        assert.equal(measured.dropdownAttributeMutations, 0);
        assert.ok(measured.previewPlaceholderPx <= 62);
        assert.ok(measured.previewContrast >= 4.5 && measured.captionContrast >= 4.5);
        await source.focus();
        await page.keyboard.press('ArrowDown');
        assert.equal(await source.getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator(':focus').getAttribute('role'), 'option');
        await page.keyboard.press('Escape');
        assert.equal(await source.getAttribute('aria-expanded'), 'false');
        assert.equal(await source.evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Tab');
        assert.equal(await source.getAttribute('aria-expanded'), 'false');
        assert.equal(await page.locator(':focus').getAttribute('role'), 'radio');
        await page.locator('#bSpeed [aria-checked=true]').focus();
        await page.keyboard.press('End');
        assert.equal(await page.locator(':focus').getAttribute('aria-disabled'), 'false');
        assert.deepEqual(errors, []);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify({ mode: auditOnly ? 'medição' : 'regressão', measurements }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
