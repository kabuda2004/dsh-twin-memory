import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { addLearningCard, addJudgment, resolveJudgment, putSelfReview, addEvolutionLog, transitionEvolution } from '../lib/ledgers.mjs';
import { createProfileDraft, confirmProfileVersion } from '../lib/profiles.mjs';
import { quarterRange, renderQuarterlyReview, writeQuarterlyReview } from '../lib/quarterly.mjs';

test('quarterly: 季度自述/守约体检从账本汇总，含逾期/待确认/校准，只写报告文件不改库', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-quarterly-'));
  const store = new TwinStore({ dataDir: dir }).open();
  try {
    const r = quarterRange(2026, 4); assert.equal(r.label, '2026-Q4');
    assert.throws(() => quarterRange(2026, 5), /quarter/);
    putSelfReview(store, { date: '2026-11-15', kind: 'weekly', content_md: '本周自省' });
    addLearningCard(store, { new_view: '小步快跑', verify_status: 'verified' }, { now: new Date(2026, 10, 10, 12, 0, 0) });
    const j1 = addJudgment(store, { question: '已对账的判断', probability: 0.8, check_at: '2026-12-31T00:00:00+08:00' }, { now: new Date(2026, 10, 12, 12, 0, 0) });
    resolveJudgment(store, j1.id, { outcome: '成立', outcomeScore: 1 }, { now: new Date(2026, 11, 1, 12, 0, 0) });
    addJudgment(store, { question: '逾期未对账', probability: 0.5, check_at: '2026-10-01T00:00:00+08:00' }, { now: new Date(2026, 9, 2, 12, 0, 0) });
    const e0 = addEvolutionLog(store, { layer: 0, title: '内核试用' });
    transitionEvolution(store, e0.id, { to: 'trial', approvedBy: 'Owner' });
    const d = createProfileDraft(store, { profile: 'self', version: '2026-12', snapshot_md: 'v1 草案' });
    confirmProfileVersion(store, d.id, { approvedBy: 'Owner' });
    createProfileDraft(store, { profile: 'self', version: '2027-01', snapshot_md: 'v2 草案' });
    const before = { lc: store.db.prepare('SELECT COUNT(*) c FROM learning_cards').get().c, pv: store.db.prepare('SELECT COUNT(*) c FROM profile_versions').get().c, sr: store.db.prepare('SELECT COUNT(*) c FROM self_reviews').get().c };
    const { markdown, stats } = renderQuarterlyReview(store, { year: 2026, quarter: 4, now: new Date(2026, 11, 17, 12, 0, 0) });
    assert.equal(stats.selfReviews.total, 1);
    assert.equal(stats.learning.count, 1); assert.equal(stats.learning.verified, 1);
    assert.equal(stats.judgments.opened, 2);
    assert.equal(stats.judgments.resolved, 1);
    assert.equal(stats.judgments.meanBrier, 0.04); assert.equal(stats.judgments.calibration, 0.96);
    assert.equal(stats.judgments.overdueOpen.length, 1);
    assert.equal(stats.evolution.unapprovedHighLayer.length, 0);
    assert.deepEqual(stats.profiles.active, ['self@2026-12']);
    assert.deepEqual(stats.profiles.pendingDrafts, ['self@2027-01']);
    assert.match(markdown, /季度自述与守约体检（draft）· 2026-Q4/);
    assert.match(markdown, /不是无限的自我评价定稿/);
    assert.match(markdown, /逾期未对账/);
    assert.match(markdown, /校准分 0.96/);
    assert.match(markdown, /待 Owner 确认的画像草案：self@2027-01/);
    const w = writeQuarterlyReview(store, dir, { year: 2026, quarter: 4, now: new Date(2026, 11, 17, 12, 0, 0) });
    assert.ok(fs.existsSync(w.path)); assert.match(w.path, /reports[\\/]quarterly-2026-Q4\.md$/);
    assert.deepEqual({ lc: store.db.prepare('SELECT COUNT(*) c FROM learning_cards').get().c, pv: store.db.prepare('SELECT COUNT(*) c FROM profile_versions').get().c, sr: store.db.prepare('SELECT COUNT(*) c FROM self_reviews').get().c }, before, 'report generation must not mutate ledgers');
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
