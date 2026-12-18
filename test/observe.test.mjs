import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { buildTrialObservation, renderObservationMarkdown, shanghaiDate } from '../lib/observe.mjs';

function tmpStore() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-observe-test-')); return { dir, store: new TwinStore({ dataDir: dir }).open() }; }
test('observe: 空库只读报告不崩溃，窗口/缺日/门槛清楚', () => {
  const { dir, store } = tmpStore();
  try {
    const o = buildTrialObservation(store.db, { now: new Date('2026-12-18T02:00:00Z'), days: 3 });
    assert.equal(o.readOnly, true); assert.deepEqual(o.window, { from: '2026-12-16', to: '2026-12-18', days: 3 });
    assert.equal(o.nightly.runsInWindow, 0); assert.equal(o.evidenceReadiness.consecutiveActiveNights, 0);
    assert.deepEqual(o.selfReviews.missingDates, ['2026-12-16', '2026-12-17', '2026-12-18']);
    const md = renderObservationMarkdown(o); assert.match(md, /0\/3夜/); assert.match(md, /仅在采证/);
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
test('observe: 只统计窗口内有实质产出的连续夜，failed/partial入提醒，不自动判通过', () => {
  const { dir, store } = tmpStore();
  try {
    const ins = store.db.prepare("INSERT INTO night_runs(id,run_date,started_at,status,stats_json) VALUES(?,?,?,?,?)");
    ins.run('r16', '2026-12-16#r16', '2026-12-16T19:40:00Z', 'done', JSON.stringify({ candidates: 2, facts_candidates: 3, last_rowid: 110, extractor: 'mmx', reconcile: { inserted: 3, autoSuperseded: 1, duplicates: 2 } }));
    ins.run('r17', '2026-12-17#r17', '2026-12-17T19:40:00Z', 'done', JSON.stringify({ candidates: 0, facts_candidates: 0, last_rowid: 110 }));
    ins.run('r17b', '2026-12-17#r17b', '2026-12-17T20:00:00Z', 'partial', JSON.stringify({ candidates: 1, facts_candidates: 1, last_rowid: 111, reconcile: { inserted: 1 } }));
    ins.run('r18', '2026-12-18#r18', '2026-12-18T02:00:00Z', 'failed', JSON.stringify({ error: 'x' }));
    const o = buildTrialObservation(store.db, { now: new Date('2026-12-18T12:00:00Z'), days: 3 });
    assert.equal(o.window.to, '2026-12-18');
    assert.equal(o.nightly.runsInWindow, 4); assert.equal(o.nightly.statusCounts.partial, 1); assert.equal(o.nightly.statusCounts.failed, 1);
    assert.deepEqual(o.nightly.activeDates, ['2026-12-17', '2026-12-18']); // r17b 是 UTC20:00 = 北京12-18 04:00 → 应归12-18
    assert.equal(o.nightly.consecutiveActiveNightsEndingAtWindowEnd, 2);
    assert.equal(o.nightly.totals.inserted, 4); assert.equal(o.nightly.totals.autoSuperseded, 1); assert.equal(o.nightly.totals.duplicates, 2);
    assert.ok(o.nightly.failedOrPartialRunIds.includes('r17b')); assert.ok(o.notes.some((x) => /failed\/partial/.test(x)));
    assert.equal(o.evidenceReadiness.activeNightsInWindow, 2); // 北京12-17 r16, 北京12-18 r17b
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
test('observe: 自省区分自动/手写并检查三问与引用；多active与缺valid_to如实报债', () => {
  const { dir, store } = tmpStore();
  try {
    const sr = store.db.prepare("INSERT INTO self_reviews(id,date,kind,content_md,authored_by,created_at,source_refs) VALUES(?,?,?,?,?,?,?)");
    sr.run('s17', '2026-12-17', 'daily', '①一 ②二 ③三', 'infinite', '2026-12-17T19:50:00Z', JSON.stringify(['evidence:collectSelfReviewEvidence', 'night:r1']));
    sr.run('s18', '2026-12-18', 'daily', '只有一段', 'infinite', '2026-12-18T10:00:00Z', '[]');
    const f = store.db.prepare("INSERT INTO facts(id,subject,predicate,object,recorded_at,valid_to,status,updated_at) VALUES(?,?,?,?,?,?,?,?)");
    f.run('f1', '系统', '状态', 'A', '2026-12-17T00:00:00Z', null, 'active', '2026-12-18T01:00:00Z');
    f.run('f2', '系统', '状态', 'B', '2026-12-17T00:00:00Z', null, 'active', '2026-12-18T01:00:00Z');
    f.run('f3', '项目', '目标', '旧', '2026-12-17T00:00:00Z', null, 'superseded', '2026-12-18T01:00:00Z');
    const o = buildTrialObservation(store.db, { now: new Date('2026-12-18T02:00:00Z'), days: 3 });
    assert.equal(o.selfReviews.autoRunnerCount, 1); assert.deepEqual(o.selfReviews.recent.map((r) => r.hasThreeQuestions).sort(), [false, true]);
    assert.equal(o.selfReviews.recent.find((r) => r.id === 's17').origin, 'auto-runner');
    assert.equal(o.selfReviews.recent.find((r) => r.id === 's18').origin, 'handwritten-or-milestone');
    assert.equal(o.facts.debt.supersededMissingValidTo, 1); assert.equal(o.facts.debt.activeMultiGroups, 1); assert.equal(o.facts.debt.activeTimeVaryingMultiGroups, 1);
    assert.equal(o.facts.updatedByStatusInWindow.active, 2);
    const md = renderObservationMarkdown(o); assert.match(md, /三问齐=是/); assert.match(md, /三问齐=否/);
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
test('observe: 北京时间自然日边界正确', () => {
  assert.equal(shanghaiDate('2026-12-17T15:59:59Z'), '2026-12-17');
  assert.equal(shanghaiDate('2026-12-17T16:00:00Z'), '2026-12-18');
});
