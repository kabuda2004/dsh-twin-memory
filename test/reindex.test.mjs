import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';
import { rebuildIndexes, indexStatus } from '../lib/reindex.mjs';

test('reindex: 删掉/损坏 FTS 后可完整重建，原文不动、检索恢复、幂等并记 meta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-reindex-'));
  const store = new TwinStore({ dataDir: dir }).open();
  try {
    const session = { id: 's-r' };
    store.appendL0(normalizeDshEvent(session, { type: 'user/message', seq: 1, time: 1000, data: { content: [{ type: 'text', text: '公众号产线今天保持暂停状态。' }] } }));
    store.appendL0(normalizeDshEvent(session, { type: 'user/message', seq: 2, time: 2000, data: { content: [{ type: 'text', text: 'Owner 说下周复查记忆插件。' }] } }));
    assert.equal(indexStatus(store).inSync, true);
    assert.equal(store.searchL0({ query: '暂停状态' }).results.length, 1);
    // 破坏派生索引：删掉一条 FTS 行
    store.db.exec('DELETE FROM l0_fts');
    assert.equal(indexStatus(store).inSync, false);
    assert.equal(store.searchL0({ query: '公众号产线' }).results.length, 0, 'broken index loses hits');
    const l0Before = store.db.prepare('SELECT event_id,text FROM l0_events ORDER BY event_id').all();
    const r = rebuildIndexes(store, { now: new Date(2026, 11, 17, 12, 0, 0) });
    assert.equal(r.ok, true);
    assert.equal(r.l0Events, 2);
    assert.equal(r.indexed, 2);
    assert.equal(indexStatus(store).inSync, true);
    assert.equal(store.getMeta('l3.last_rebuild_at'), new Date(2026, 11, 17, 12, 0, 0).toISOString());
    assert.equal(store.searchL0({ query: '公众号产线' }).results.length, 1);
    assert.equal(store.searchL0({ query: '复查记忆插件' }).results.length, 1);
    assert.deepEqual(store.db.prepare('SELECT event_id,text FROM l0_events ORDER BY event_id').all(), l0Before, 'L0 untouched');
    const r2 = rebuildIndexes(store);
    assert.equal(r2.indexed, 2);
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
