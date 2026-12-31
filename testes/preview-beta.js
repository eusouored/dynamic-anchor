'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.ANCHOR_TEST_ROOT || path.join(__dirname, '../plugin');
const { capture } = require(path.resolve(root, 'preview-host.js'));

function tick(seconds) {
  return { seconds, subtract: other => tick(seconds - other.seconds), divide: divisor => tick(seconds / divisor),
    add: other => tick(seconds + other.seconds) };
}

(async () => {
  const files = new Map(), pending = [], paths = [], deleted = [];
  const png = Uint8Array.from([137, 80, 78, 71, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
  function write(name) {
    files.set(name, { name, getMetadata: async () => ({ size: png.length }), read: async () => png.buffer,
      delete: async () => { deleted.push(name); files.delete(name); } });
  }
  write('anchor-prototype-1.png');
  write('other-plugin-file.png');
  const folder = { nativePath: 'C:/fake', getEntries: async () => [...files.values()], getEntry: async name => {
    if (!files.has(name)) throw Error('arquivo pendente');
    return files.get(name);
  } };
  const uxp = { storage: { formats: { binary: 'binary' }, localFileSystem: {
    getTemporaryFolder: async () => folder, getFsUrl: file => 'file:///' + file.name,
  } } };
  const ppro = { TickTime: { createWithTicks: () => tick(1 / 120) }, Exporter: {
    exportSequenceFrame: (_, __, pathname) => new Promise(resolve => {
      const name = path.basename(pathname);
      paths.push(name);
      pending.push(() => { write(name); resolve(true); });
    }),
  } };
  const expected = { key: 'take', sequence: {}, frameTicks: 8467200000, format: { ratio: 16 / 9 },
    startTime: tick(10), endTime: tick(11) };
  const untilPending = async count => {
    for (let i = 0; i < 10 && pending.length < count; i++) await new Promise(setImmediate);
    assert.equal(pending.length, count);
  };

  let current = true;
  const realNow = Date.now;
  try {
    Date.now = () => 123456;
    const stale = assert.rejects(capture(ppro, uxp, expected, () => current));
    await untilPending(1);
    current = false;
    const latest = capture(ppro, uxp, { ...expected, key: 'outro take' }, () => true);
    await untilPending(2);
    pending[1]();
    const displayed = await latest;
    pending[0]();
    await stale;
    assert.notEqual(paths[0], paths[1], 'capturas iniciadas no mesmo milissegundo colidiram');
    assert.ok(files.has(displayed.file.name), 'resposta antiga apagou a prévia atual');
    assert.equal(files.has(paths[0]), false, 'arquivo da captura obsoleta ficou órfão');
    assert.ok(deleted.includes('anchor-prototype-1.png'));
    assert.ok(files.has('other-plugin-file.png'));
  } finally {
    Date.now = realNow;
  }
  console.log('Prévia concorrente, descarte obsoleto e limpeza seletiva passaram.');
})().catch(error => { console.error(error); process.exitCode = 1; });
