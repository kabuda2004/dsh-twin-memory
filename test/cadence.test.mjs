import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { writePeriodicReport } from '../lib/cadence.mjs';
import { addLearningCard, addJudgment, putSelfReview, listEvolutionLog } from '../lib/ledgers.mjs';
import { listProfileVersions } from '../lib/profiles.mjs';

test('cadence: weekly/monthly/quarterly 只读生成草稿报告，不改四本账与画像', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-cadence-'));
  const store = new TwinStore({ dataDir }).open();
  try {
    const now = new Date(2026, 11, 17, 12, 0, 0);
    addLearningCard(store, { old_view: '旧认知', new_evidence: '新证据', new_view: '新认知', confidence: 0.7, behavior_change: '改做法' }, { now });
    const j = addJudgment(store, { question: '示例判断？', probability: 0.7, check_at: '2027-01-15T00:00:00+08:00' }, { now });
    putSelfReview(store, { date: '2026-12-17', kind: 'weekly', content_md: '示例自省：先跑通闭环。' }, { now });
    const before = { lc: store.db.prepare('SELECT COUNT(1) c FROM learning_cards').get().c, evo: listEvolutionLog(store).length, prof: listProfileVersions(store, 'demo').length };
    const w = writePeriodicReport(store, dataDir, { kind: 'weekly', now });
    assert.ok(fs.existsSync(w.path)); assert.match(w.markdown, /周度回顾（draft）/); assert.match(w.markdown, /学习卡新增：1/); assert.match(w.markdown, /暂无画像版本（不伪造画像内容）/);
    const m = writePeriodicReport(store, dataDir, { kind: 'monthly', now });
    assert.ok(fs.existsSync(m.path)); assert.match(m.markdown, /月度回顾与画像 diff（draft）/); assert.match(m.markdown, /审批|确认|审阅/);
    const q = writePeriodicReport(store, dataDir, { kind: 'quarterly', now });
    assert.ok(fs.existsSync(q.path)); assert.match(q.markdown, /2026-Q4|Q4/);
    const after = { lc: store.db.prepare('SELECT COUNT(1) c FROM learning_cards').get().c, evo: listEvolutionLog(store).length, prof: listProfileVersions(store, 'demo').length };
    assert.deepEqual(after, before, '报告生成不得改四本账/画像');
    assert.equal(j.status, 'open');
  } finally { store.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
