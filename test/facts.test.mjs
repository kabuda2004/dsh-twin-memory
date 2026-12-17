import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { reconcileFacts, listFacts } from '../lib/facts.mjs';
import { runNight } from '../lib/night.mjs';

function fresh() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-facts-test-')); const store = new TwinStore({ dataDir: dir }).open(); return { dir, store, close: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } }; }

test('facts: 新增去重；同主谓不同宾记 disputed + review_queue，旧 active 不动；重跑幂等', () => {
  const { dir, store, close } = fresh();
  try {
    const now = new Date(2026, 11, 17, 23, 40, 0);
    const a = reconcileFacts(store, [{ subject: 'Owner', predicate: '复盘日', object: '周五晚上', evidence_level: 'observed', confidence: 0.8, source_refs: ['e1'], tags: ['习惯'] }], { now, runId: 'night-a' });
    assert.equal(a.inserted, 1); assert.equal(a.conflicts, 0);
    const b = reconcileFacts(store, [{ subject: 'owner', predicate: '复盘日', object: '周日下午', evidence_level: 'observed', confidence: 0.7, source_refs: ['e2'] }], { now, runId: 'night-b' });
    assert.equal(b.duplicates, 0); assert.equal(b.conflicts, 1); assert.equal(b.reviewQueued, 1);
    const all = listFacts(store, { limit: 10 });
    assert.equal(all.length, 2);
    const old = all.find((f) => f.object === '周五晚上'); const neu = all.find((f) => f.object === '周日下午');
    assert.equal(old.status, 'active'); assert.equal(neu.status, 'disputed'); assert.equal(old.created_by, 'night:night-a');
    assert.equal(neu.created_by, 'night:night-b');
    const rq = store.db.prepare("SELECT * FROM review_queue WHERE kind='fact_conflict' AND status='open'").all();
    assert.equal(rq.length, 1);
    assert.equal(JSON.parse(rq[0].payload_json).newFactId, neu.id);
    // 重跑同一候选不重复、不重复挂审
    const again = reconcileFacts(store, [{ subject: 'Owner', predicate: '复盘日', object: '周日下午', source_refs: ['e2'] }], { now, runId: 'night-c' });
    assert.equal(again.duplicates, 1); assert.equal(again.inserted, 0); assert.equal(again.conflicts, 0);
    assert.equal(store.db.prepare('SELECT COUNT(*) c FROM review_queue').get().c, 1);
    // 重复相同活跃事实 → duplicate；空壳/无引用 → skippedInvalid
    const d = reconcileFacts(store, [{ subject: 'Owner', predicate: '复盘日', object: '周五晚上', source_refs: ['e1'] }, { subject: '', predicate: 'x', object: 'y', source_refs: ['e1'] }, { subject: 'a', predicate: 'b', object: 'c', source_refs: [] }], { now });
    assert.equal(d.duplicates, 1); assert.equal(d.skippedInvalid, 2);
  } finally { close(); }
});

test('night 集成：抽取事实写 facts 与 cost_json（mock usage），staging 仍在', async () => {
  const { dir, store, close } = fresh();
  try {
    store.db.prepare(`INSERT INTO l0_events(event_id,session_id,seq,time_ms,type,role,text,meta_json,redacted,content_hash,created_at) VALUES ('e1','s1',1,?,'user/message','user','周五复盘','{}',0,'h','2026-01-01T00:00:00Z')`).run(Date.now());
    const ex = { name: 'fake-cloud', async extract() { return { facts: [{ subject: 'Owner', predicate: '复盘日', object: '周五晚上', evidence_level: 'observed', confidence: 0.8, source_refs: ['e1'], tags: ['习惯'] }], dropped: 0, redactions: 1, usage: { prompt_tokens: 10, completion_tokens: 5 }, model: 'fake-model' }; } };
    const r = await runNight({ store, dataDir: dir, extractor: ex, now: new Date(2026, 11, 17, 23, 40, 0) });
    assert.equal(r.status, 'done');
    assert.equal(r.stats.reconcile.inserted, 1);
    assert.equal(r.cost.usage.prompt_tokens, 10);
    assert.equal(listFacts(store, { limit: 5 }).length, 1);
    const row = store.db.prepare('SELECT cost_json FROM night_runs WHERE id=?').get(r.runId);
    assert.equal(JSON.parse(row.cost_json).model, 'fake-model');
    assert.ok(fs.existsSync(r.stagingPath));
  } finally { close(); }
});
