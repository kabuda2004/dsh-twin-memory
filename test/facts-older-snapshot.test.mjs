import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { reconcileFacts } from '../lib/facts.mjs';

function fresh() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-facts-older-')); const store = new TwinStore({ dataDir: dir }).open(); return { store, close: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } }; }

test('facts: 回溯旧日志时，已有更新的单值 active，则更早快照只入库为 superseded 历史，不抢当前值', () => {
  const { store, close } = fresh();
  try {
    const newer = reconcileFacts(store, [{ subject: 'shadow', predicate: '运行状态', object: '已正常退出', valid_from: '2026-12-04T07:24:02.623Z', evidence_level: 'observed', source_refs: ['e-new'] }]);
    assert.equal(newer.inserted, 1); assert.equal(newer.historicalSuperseded, 0);
    const older = reconcileFacts(store, [{ subject: 'shadow', predicate: '运行状态', object: '25 轮，S3 正常', valid_from: '2026-12-04T03:32:52.582Z', evidence_level: 'observed', source_refs: ['e-old'] }]);
    assert.equal(older.inserted, 0); assert.equal(older.historicalSuperseded, 1); assert.equal(older.conflicts, 0); assert.equal(older.reviewQueued, 0);
    const rows = store.db.prepare("SELECT object,status FROM facts WHERE subject='shadow' AND predicate='运行状态' ORDER BY valid_from").all();
    assert.deepEqual(rows.map((r) => ({ object: r.object, status: r.status })), [{ object: '25 轮，S3 正常', status: 'superseded' }, { object: '已正常退出', status: 'active' }]);
  } finally { close(); }
});

test('facts: 多值谓词的历史回补不受单值时序守卫影响', () => {
  const { store, close } = fresh();
  try {
    reconcileFacts(store, [{ subject: '巡检', predicate: '发现', object: '新发现', valid_from: '2026-12-04T08:00:00Z', evidence_level: 'observed', source_refs: ['e2'] }]);
    const r = reconcileFacts(store, [{ subject: '巡检', predicate: '发现', object: '旧发现', valid_from: '2026-12-04T07:00:00Z', evidence_level: 'observed', source_refs: ['e1'] }]);
    assert.equal(r.inserted, 1); assert.equal(r.historicalSuperseded, 0);
    assert.equal(store.db.prepare("SELECT COUNT(*) c FROM facts WHERE subject='巡检' AND predicate='发现' AND status='active'").get().c, 2);
  } finally { close(); }
});

test('facts: 更新的单值候选自动取代更旧 active，旧值保留并写 valid_to', () => {
  const { store, close } = fresh();
  try {
    const older = reconcileFacts(store, [{ subject: 'shadow', predicate: '运行状态', object: '仍在运行', valid_from: '2026-12-04T06:46:00Z', evidence_level: 'observed', source_refs: ['e1'] }]);
    assert.equal(older.inserted, 1); assert.equal(older.autoSuperseded, 0);
    const newer = reconcileFacts(store, [{ subject: 'shadow', predicate: '运行状态', object: '已正常退出', valid_from: '2026-12-04T07:24:02Z', evidence_level: 'observed', source_refs: ['e2'] }]);
    assert.equal(newer.inserted, 1); assert.equal(newer.autoSuperseded, 1); assert.equal(newer.conflicts, 0);
    const rows = store.db.prepare("SELECT object,status,valid_to FROM facts WHERE subject='shadow' AND predicate='运行状态' ORDER BY valid_from").all();
    assert.deepEqual(rows.map((r) => ({ object: r.object, status: r.status, valid_to: r.valid_to })), [
      { object: '仍在运行', status: 'superseded', valid_to: '2026-12-04T07:24:02Z' },
      { object: '已正常退出', status: 'active', valid_to: null },
    ]);
  } finally { close(); }
});

test('facts: 同一时间戳的不同对象仍判冲突，不自动覆盖', () => {
  const { store, close } = fresh();
  try {
    reconcileFacts(store, [{ subject: '示例配置', predicate: '阈值', object: 'A', valid_from: '2026-12-04T07:00:00Z', evidence_level: 'observed', source_refs: ['e1'] }]);
    const r = reconcileFacts(store, [{ subject: '示例配置', predicate: '阈值', object: 'B', valid_from: '2026-12-04T07:00:00Z', evidence_level: 'observed', source_refs: ['e2'] }]);
    assert.equal(r.conflicts, 1); assert.equal(r.autoSuperseded, 0); assert.equal(r.inserted, 0);
  } finally { close(); }
});
