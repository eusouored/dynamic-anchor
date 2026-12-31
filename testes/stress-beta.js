'use strict';

// node --expose-gc testes/stress-beta.js <pasta plugin 1.7.12> [pasta plugin beta]
const assert = require('node:assert/strict');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const baseline = require(path.resolve(process.argv[2], 'core.js'));
const beta = require(path.resolve(process.argv[3] || path.join(__dirname, '../plugin'), 'core.js'));

const round = value => Number(value.toFixed(2));
const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const mib = value => value / 2 ** 20;
function rows(length) {
  return Array.from({ length }, (_, frame) => ({
    frame, x: 1920 + 220 * Math.sin(frame / 71) + 13 * Math.cos(frame * 0.9),
    y: 1080 + 130 * Math.cos(frame / 53), angle: 70 * Math.sin(frame / 115),
  }));
}
function measure(core, input, win) {
  global.gc?.();
  const heap = process.memoryUsage().heapUsed;
  const cpu = process.cpuUsage();
  const start = performance.now();
  const output = core.smooth(input, win);
  const elapsed = performance.now() - start;
  const usage = process.cpuUsage(cpu);
  return { output, elapsed, cpu: (usage.user + usage.system) / 1000,
    heapDelta: mib(process.memoryUsage().heapUsed - heap) };
}
function maxDifference(before, after, fields) {
  assert.equal(after.length, before.length);
  let max = 0;
  for (let i = 0; i < after.length; i++) {
    for (const field of fields) {
      const a = before[i][field], b = after[i][field];
      if (!Object.is(a, b)) max = Math.max(max, Math.abs(a - b));
    }
  }
  assert.ok(max <= 1e-7, `desvio máximo ${max}`);
  return max;
}

const edgeCases = [
  [[], 63], [rows(1), 33], [rows(2), 1001], [rows(30), 6], [rows(121), 0],
  [rows(321).map((row, i) => i === 150 ? { ...row, angle: undefined } : row), 13],
];
for (const [input, win] of edgeCases) maxDifference(baseline.smooth(input, win), beta.smooth(input, win), ['x', 'y', 'angle']);
const framingCases = [{ scaleMode: 'none' }, { scaleMode: 'fixed' }, { scaleMode: 'auto' },
  { scaleMode: 'auto', zoomProtection: true }];
for (const settings of framingCases) {
  const input = rows(1200).map((row, i) => ({ ...row, held: i >= 343 && i < 412 }));
  const opt = { anchor: { x: 1920, y: 1080 }, frame: { w: 3840, h: 2160 },
    smoothWin: 121, rotation: true, ...settings };
  const before = baseline.anchorFraming(input, 0, opt), after = beta.anchorFraming(input, 0, opt);
  assert.ok(before.every(key => [key.px, key.py, key.rotation, key.scale].every(Number.isFinite)));
  maxDifference(before, after, ['px', 'py', 'rotation', 'scale']);
}

for (const core of [baseline, beta]) core.smooth(rows(10000), 121);
const results = [];
for (const [count, fps] of [[1800, 30], [18000, 60], [108000, 120], [216000, 60]]) {
  const input = rows(count), win = baseline.smoothWindow(100, fps), before = [], after = [];
  let difference = 0;
  for (let i = 0; i < 3; i++) {
    const first = i % 2 ? measure(beta, input, win) : measure(baseline, input, win);
    const second = i % 2 ? measure(baseline, input, win) : measure(beta, input, win);
    const [a, b] = i % 2 ? [second, first] : [first, second];
    difference = Math.max(difference, maxDifference(a.output, b.output, ['x', 'y', 'angle']));
    const { elapsed: aMs, cpu: aCpu, heapDelta: aHeap } = a;
    const { elapsed: bMs, cpu: bCpu, heapDelta: bHeap } = b;
    before.push({ ms: aMs, cpu: aCpu, heap: aHeap });
    after.push({ ms: bMs, cpu: bCpu, heap: bHeap });
  }
  const stats = runs => ({ medianMs: round(median(runs.map(r => r.ms))),
    medianCpuMs: round(median(runs.map(r => r.cpu))), medianHeapDeltaMiB: round(median(runs.map(r => r.heap))) });
  results.push({ count, fps, win, baseline: stats(before), beta: stats(after), maxDifference: difference });
}
console.log(JSON.stringify({ process: process.version, edgeCases: edgeCases.length, framingCases: framingCases.length, runsPerVersion: 3,
  processMaxRssMiB: round(process.resourceUsage().maxRSS / 1024), results }, null, 2));
