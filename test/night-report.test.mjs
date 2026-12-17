import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { runNight } from '../lib/night.mjs';
import { writeNightReport, renderNightReport } from '../lib/night-report.mjs';

test('night-report: 成功班生成 Markdown 报告（事实/对账/费用字数），report_path 指向 md；可按最新班重写', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-night-report-'));
  const store = new TwinStore({ dataDir: dir }).open();
  try {
    store.db.prepare(`INSERT INTO l0_events(event_id,session_id,seq,time_ms,type,role,text,meta_json,redacted,content_hash,created_at) VALUES ('e1','s1',1,?,'user/message','user','周五复盘','{}',0,'h','2026-01-01T00:00:00Z')`).run(Date.now());
    const ex = { name: 'fake-cloud', async extract() { return { facts: [{ subject: 'Owner', predicate: '复盘日', object: '周五晚上', evidence_level: 'observed', confidence: 0.8, source_refs: ['e1'], tags: ['习惯'] }], dropped: 2, redactions: 3, usage: { prompt_tokens: 111, completion_tokens: 22 }, model: 'fake-model' }; } };
    const r = await runNight({ store, dataDir: dir, extractor: ex, now: new Date(2026, 11, 17, 23, 40, 0) });
    assert.equal(r.status, 'done');
    assert.ok(r.reportPath && fs.existsSync(r.reportPath));
    const md = fs.readFileSync(r.reportPath, 'utf8');
    assert.match(md, /状态：\*\*done\*\*/);
    assert.match(md, /候选事件：1/);
    assert.match(md, /入 active：1/);
    assert.match(md, /prompt_tokens":111/);
    assert.match(md, /fake-model/);
    assert.match(md, /Owner\*\* \/ 复盘日 → 周五晚上/);
    const row = store.db.prepare('SELECT report_path FROM night_runs WHERE id=?').get(r.runId);
    assert.equal(row.report_path, r.reportPath);
    // 再写一次（runId 省略 → 最新班）
    const again = writeNightReport(store, dir);
    assert.equal(again.runId, r.runId);
    assert.match(again.markdown, /夜班报告/);
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('night-report: 失败班也有报告并含错误与未推进说明；无运行记录报 NO_RUN', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-night-report-f-'));
  const store = new TwinStore({ dataDir: dir }).open();
  try {
    store.db.prepare(`INSERT INTO l0_events(event_id,session_id,seq,time_ms,type,role,text,meta_json,redacted,content_hash,created_at) VALUES ('e1','s1',1,?,'user/message','user','x','{}',0,'h','2026-01-01T00:00:00Z')`).run(Date.now());
    await assert.rejects(() => runNight({ store, dataDir: dir, extractor: { name: 'bad', async extract() { throw new Error('upstream down'); } }, now: new Date(2026, 11, 17, 23, 40, 0) }), /upstream down/);
    const row = store.db.prepare("SELECT * FROM night_runs WHERE run_date='2026-12-17'").get();
    assert.equal(row.status, 'failed');
    assert.ok(row.report_path.endsWith('.md') && fs.existsSync(row.report_path));
    const md = fs.readFileSync(row.report_path, 'utf8');
    assert.match(md, /状态：\*\*failed\*\*/);
    assert.match(md, /upstream down/);
    assert.match(renderNightReport(row, null), /错误：upstream down/);
    assert.throws(() => writeNightReport(store, dir, 'night-nope'), (e) => e.code === 'NO_RUN');
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
