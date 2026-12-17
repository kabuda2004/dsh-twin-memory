import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { runNight, previewNight, acquireNightLock } from '../lib/night.mjs';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-night-test-'));
  const store = new TwinStore({ dataDir: dir }).open();
  const add = (id, text, role = 'assistant', type = 'assistant/message') => store.db.prepare(`INSERT INTO l0_events(event_id,session_id,seq,time_ms,type,role,text,meta_json,redacted,content_hash,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, 's1', 1, Date.now(), type, role, text, '{}', 0, 'h-' + id, new Date().toISOString());
  add('e1', '今天决定：记忆体先跑起来。', 'assistant');
  add('e2', 'Owner 说：先调研再定方案。', 'user', 'user/message');
  add('e3', 'tool output', 'tool', 'tool/result');
  add('e4', '导入旧文档含事实', 'document', 'import/markdown');
  return { dir, store, add, close: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('night: 无 extractor → partial、不推进断点、不写 staging；preview 计数正确', async () => {
  const { dir, store, close } = setup();
  try {
    const prev = previewNight(store, { limit: 10 });
    assert.equal(prev.lastRowid, 0);
    assert.equal(prev.pendingInWindow, 3, '排除 tool 事件');
    const r = await runNight({ store, dataDir: dir, now: new Date(2026, 11, 17, 19, 40, 0) });
    assert.equal(r.status, 'partial');
    assert.equal(store.getMeta('night.last_rowid'), null);
    assert.equal(fs.existsSync(path.join(dir, 'night', 'staging')), false);
    const row = store.db.prepare('SELECT * FROM night_runs WHERE id=?').get(r.runId);
    assert.equal(row.status, 'partial');
    assert.equal(JSON.parse(row.stats_json).candidates, 3);
    assert.equal(fs.existsSync(path.join(dir, 'state', 'night.lock')), false, 'lock released');
  } finally { close(); }
});

test('night: 正常抽取 → staging 原子落盘、推进断点、第二次 already_done 不重复调用', async () => {
  const { dir, store, close } = setup();
  let calls = 0;
  const extractor = { name: 'fake-v1', async extract({ events }) { calls += 1; assert.equal(events.length, 3); assert.deepEqual(events.map((e) => e.eventId), ['e1', 'e2', 'e4']); return { facts: [{ subject: 'OWNER', predicate: 'said', object: '先调研再定方案', evidence_level: 'verbatim', source_refs: ['e2'] }] }; } };
  try {
    const r = await runNight({ store, dataDir: dir, extractor, now: new Date(2026, 11, 17, 19, 40, 0) });
    assert.equal(r.status, 'done');
    assert.equal(r.stats.candidates, 3);
    assert.equal(r.stats.facts_candidates, 1);
    assert.equal(store.getMeta('night.last_rowid'), String(Number(r.stats.last_rowid)));
    assert.ok(fs.existsSync(r.stagingPath));
    const staged = JSON.parse(fs.readFileSync(r.stagingPath, 'utf8'));
    assert.equal(staged.facts.length, 1);
    assert.equal(staged.eventIds.length, 3);
    assert.equal(calls, 1);
    const r2 = await runNight({ store, dataDir: dir, extractor, now: new Date(2026, 11, 17, 20, 0, 0) });
    assert.equal(r2.status, 'already_done');
    assert.equal(calls, 1, 'idempotent: extractor not called twice for same run_date');
    // 新增一条事件 → 下一班只取新事件
    store.db.prepare(`INSERT INTO l0_events(event_id,session_id,seq,time_ms,type,role,text,meta_json,redacted,content_hash,created_at) VALUES ('e5','s1',1,?, 'user/message','user','新事件','{}',0,'h-e5',?)`).run(Date.now(), new Date().toISOString());
    const r3 = await runNight({ store, dataDir: dir, extractor: { name: 'fake-v1', async extract({ events }) { assert.deepEqual(events.map((e) => e.eventId), ['e5']); return { facts: [] }; } }, now: new Date(2026, 11, 18, 19, 40, 0) });
    assert.equal(r3.status, 'done');
    assert.equal(r3.stats.candidates, 1);
  } finally { close(); }
});

test('night: 锁被活进程持有时拒绝并发；陈旧锁可自动回收；错误抽取不推进断点可重试', async () => {
  const { dir, store, close } = setup();
  try {
    const lock = acquireNightLock(dir, { now: new Date() });
    const heldPath = lock.lockPath;
    await assert.rejects(() => runNight({ store, dataDir: dir, extractor: { name: 'x', async extract() { return { facts: [] }; } } }), (e) => e.code === 'NIGHT_LOCKED');
    lock.release();
    assert.equal(fs.existsSync(heldPath), false);
    // 写一个陈旧锁（不存在的 pid）
    fs.writeFileSync(heldPath, JSON.stringify({ token: 'dead', pid: 999999, startedAt: '2020-01-01T00:00:00Z' }), 'utf8');
    const failExtractor = { name: 'bad', async extract() { throw new Error('boom'); } };
    await assert.rejects(() => runNight({ store, dataDir: dir, extractor: failExtractor, now: new Date(2026, 11, 17, 19, 40, 0) }), /boom/);
    assert.equal(store.getMeta('night.last_rowid'), null, 'failed run must not advance checkpoint');
    assert.equal(fs.existsSync(heldPath), false, 'lock released after failure');
    const row = store.db.prepare('SELECT * FROM night_runs WHERE id=?').get('night-2026-12-17');
    assert.equal(row.status, 'failed');
    assert.match(row.error, /boom/);
    // 重试同一 run_date 成功
    const r = await runNight({ store, dataDir: dir, extractor: { name: 'good', async extract() { return { facts: [] }; } }, now: new Date(2026, 11, 17, 21, 0, 0) });
    assert.equal(r.status, 'done');
    assert.equal(store.db.prepare('SELECT status FROM night_runs WHERE id=?').get('night-2026-12-17').status, 'done');
  } finally { close(); }
});
