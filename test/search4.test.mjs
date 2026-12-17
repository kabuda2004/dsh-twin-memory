import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';

test('search: 4 字中文查询保留原词并追加三字滑窗（跨词/部分连续可召回）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-search4-'));
  const store = new TwinStore({ dataDir: dir }).open();
  try {
    const rec = normalizeDshEvent({ id: 's4' }, { type: 'user/message', seq: 1, time: 1797487485000, data: { content: [{ type: 'text', text: '复盘时记下时间，周日整理。' }] } });
    store.appendL0(rec);
    const r = store.searchL0({ query: '复盘时间', limit: 5 });
    assert.ok(r.results.length >= 1, '4 字查询应借助三字滑窗命中含「复盘时」的记录');
    assert.equal(r.results[0].exact, false);
    assert.ok(r.unitsCount >= 3);
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
