'use strict';

const assert = require('node:assert/strict');
const { launch, open } = require('./harness');

async function configuration(page, percent, enabled) {
  return page.evaluate(({ percent, enabled }) => {
    const smooth = document.getElementById('smoothWin');
    const tremor = document.getElementById('tremorFilter');
    if (tremor.checked !== enabled) tremor.click();
    smooth.value = String(percent);
    smooth.dispatchEvent(new Event('input', { bubbles: true }));
    smooth.dispatchEvent(new Event('change', { bubbles: true }));

    const core = require('./core.js');
    const mask = __test.data();
    mask.rows.forEach((row, i) => { row.x += 5 * (i % 2 ? 1 : -1); });
    const reference = { method: require('./adaptive-reference.js').METHOD };
    const face = { ...mask, type: 'external-face', trackingReference: reference };
    const read = trajectory => {
      const { opt } = AnchorIntegration.settingsForTest(trajectory);
      const keys = core.anchorFraming(trajectory.rows, 0, opt);
      return { smoothWin: opt.smoothWin, tremor: !!opt.tremor, keys: keys.map(key => [key.px, key.py]) };
    };
    return { actual: smooth.value, checked: tremor.getAttribute('aria-checked'), disabled: tremor.disabled,
      window: core.smoothWindow(percent, mask.fps), summary: document.getElementById('movementSummary').textContent,
      mask: read(mask), face: read(face) };
  }, { percent, enabled });
}

function maxShift(before, after) {
  return Math.max(...before.map(([x, y], i) => Math.hypot(after[i][0] - x, after[i][1] - y)));
}

(async () => {
  const browser = await launch();
  try {
    const { page, errors } = await open(browser, { width: 390, height: 900,
      selection: 'single', status: 'ready', trajectory: true, dataType: 'mask' });
    await page.locator('#bAdvancedToggle').evaluate(button => button.click());
    assert.equal(await page.getByRole('checkbox', { name: 'Reduzir tremor', exact: true }).getAttribute('aria-checked'), 'false');
    const shifts = [];
    const smoothAlone = new Map();
    for (const percent of [0, 10, 25, 100]) smoothAlone.set(percent, await configuration(page, percent, false));
    for (const percent of [0, 10, 25, 100, 0]) {
      const without = smoothAlone.get(percent), withTremor = await configuration(page, percent, true);
      assert.equal(withTremor.actual, String(percent));
      assert.equal(withTremor.checked, 'true');
      assert.equal(withTremor.disabled, false);
      assert.match(withTremor.summary, /redução de tremor/);
      if (percent) assert.ok(withTremor.summary.includes('suavização geral ' + percent + '%'));
      for (const type of ['mask', 'face']) {
        assert.equal(without[type].smoothWin, without.window, `${type} ${percent}% sem tremor`);
        assert.equal(withTremor[type].smoothWin, withTremor.window, `${type} ${percent}% com tremor`);
        assert.equal(withTremor[type].tremor, true);
        const shift = maxShift(without[type].keys, withTremor[type].keys);
        assert.ok(shift > 0.001, `${type} ${percent}%: o filtro não alterou os keyframes`);
        shifts.push({ type, percent, shift: Number(shift.toFixed(4)) });
      }
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify(shifts, null, 2));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
