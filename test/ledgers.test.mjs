import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { addLearningCard, updateLearningCard, listLearningCards, addJudgment, resolveJudgment, listJudgments, calibrationSummary, putSelfReview, listSelfReviews, addEvolutionLog, transitionEvolution, getEvolutionLog, listEvolutionLog } from '../lib/ledgers.mjs';

function fresh() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-ledgers-')); const store = new TwinStore({ dataDir: dir }).open(); return { store, close: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } }; }

test('学习账：新增→更新验证状态→按周筛选；必填/置信度越界负向', () => {
  const { store, close } = fresh();
  try {
    const c = addLearningCard(store, { old_view: '先写完再发', new_evidence: '小步快跑更稳', new_view: '先跑通最小闭环再扩展', confidence: 0.8, behavior_change: '每次改动先写测试', verify_method: '下次改动前先跑 node --test', source_refs: ['e1'], week: '2026-W51' }, { now: new Date(2026, 11, 17, 12, 0, 0) });
    assert.match(c.id, /^learn-/);
    assert.equal(c.confidence, 0.8); assert.equal(c.verify_status, 'pending'); assert.deepEqual(c.source_refs, ['e1']);
    const u = updateLearningCard(store, c.id, { verify_status: 'verified', confidence: 0.9 });
    assert.equal(u.verify_status, 'verified'); assert.equal(u.confidence, 0.9); assert.equal(u.week, '2026-W51');
    assert.equal(listLearningCards(store, { week: '2026-W51' }).length, 1);
    assert.equal(listLearningCards(store, { week: '2026-W01' }).length, 0);
    assert.throws(() => addLearningCard(store, { new_view: '' }), /new_view 必填/);
    assert.throws(() => addLearningCard(store, { new_view: 'x', confidence: 1.5 }), /0–1/);
  } finally { close(); }
});

test('判断账：概率+对账→Brier score；校准分只在已对账上算；负向和空账', () => {
  const { store, close } = fresh();
  try {
    assert.deepEqual(calibrationSummary(store), { n: 0, meanBrier: null, calibration: null });
    const a = addJudgment(store, { question: '新检索下月上线？', advice: '先本地验证', probability: 0.8, disconfirmers: '召回率不升', counter_argument: '数据量太小', check_at: '2027-01-15T00:00:00+08:00', source_refs: ['e2'] });
    assert.equal(a.status, 'open'); assert.equal(a.probability, 0.8);
    const b = addJudgment(store, { question: '旧 KEY 本月退役？', probability: 0.3 });
    // 未对账不进入校准
    assert.equal(calibrationSummary(store).n, 0);
    const ra = resolveJudgment(store, a.id, { outcome: '按期上线', outcomeScore: 1 });
    assert.equal(ra.status, 'resolved'); assert.equal(ra.score, 0.04);
    const rb = resolveJudgment(store, b.id, { outcome: '未退役', outcomeScore: 0 });
    assert.equal(rb.score, 0.09);
    const cal = calibrationSummary(store);
    assert.equal(cal.n, 2); assert.equal(cal.meanBrier, 0.065); assert.equal(cal.calibration, 0.935);
    assert.equal(listJudgments(store, { status: 'resolved' }).length, 2);
    assert.equal(listJudgments(store, { status: 'open' }).length, 0);
    assert.throws(() => addJudgment(store, { question: '' }), /question 必填/);
    assert.throws(() => resolveJudgment(store, a.id, { outcome: 'x' }), /outcomeScore/);
    const c = addJudgment(store, { question: '无概率', probability: null });
    assert.throws(() => resolveJudgment(store, c.id, { outcome: 'x', outcomeScore: 1 }), /没有记录概率/);
  } finally { close(); }
});

test('自省账：同日同 kind 覆盖更新不重复、按 kind 列表；非法日期/kind/空正文拒绝', () => {
  const { store, close } = fresh();
  try {
    const a = putSelfReview(store, { date: '2026-12-17', kind: 'daily', content_md: '今天做成了：把账本库函数写出来。\n卡点：还没接 CLI。', source_refs: ['e1'] }, { now: new Date(2026, 11, 17, 23, 0, 0) });
    assert.equal(a.authored_by, 'infinite'); assert.equal(a.content_md.includes('卡点'), true);
    const b = putSelfReview(store, { date: '2026-12-17', kind: 'daily', content_md: '修订后的自省正文' });
    assert.equal(b.id, a.id);
    assert.equal(listSelfReviews(store, { kind: 'daily' }).length, 1);
    assert.equal(listSelfReviews(store, { kind: 'daily' })[0].content_md, '修订后的自省正文');
    putSelfReview(store, { date: '2026-12-17', kind: 'weekly', content_md: '周回顾' });
    assert.equal(listSelfReviews(store, { kind: 'weekly' }).length, 1);
    assert.throws(() => putSelfReview(store, { date: '2026/12/17', content_md: 'x' }), /YYYY-MM-DD/);
    assert.throws(() => putSelfReview(store, { date: '2026-12-17', kind: 'yearly', content_md: 'x' }), /kind 非法/);
    assert.throws(() => putSelfReview(store, { date: '2026-12-17', content_md: '  ' }), /content_md 必填/);
  } finally { close(); }
});

test('进化账授权护栏：layer 2 低风险可自动 trial/adopted；layer 0/1 必须有 Owner 批准才能 trial/adopted，否则 AUTH_REQUIRED 且状态不变', () => {
  const { store, close } = fresh();
  try {
    const l2 = addEvolutionLog(store, { layer: 2, title: '检索查询剥疑问词', proposal: 'query 前剥离疑问词', test_plan: '跑金题库', rollback_ref: 'git revert 342f48c' });
    assert.equal(l2.status, 'proposed'); assert.equal(l2.approved_by, null);
    const adopted = transitionEvolution(store, l2.id, { to: 'trial', version: 'v0.1' });
    assert.equal(adopted.status, 'trial'); assert.equal(adopted.approved_by, null);
    const done = transitionEvolution(store, l2.id, { to: 'adopted', result: 'recall@5 32/32', version: 'v0.1' });
    assert.equal(done.status, 'adopted'); assert.equal(done.result, 'recall@5 32/32');

    const l0 = addEvolutionLog(store, { layer: 0, title: '修改身份内核表述', proposal: '改为数字分身优先' });
    assert.throws(() => transitionEvolution(store, l0.id, { to: 'trial' }), (e) => e.code === 'AUTH_REQUIRED');
    assert.equal(getEvolutionLog(store, l0.id).status, 'proposed', '被拒后状态不变');
    assert.throws(() => transitionEvolution(store, l0.id, { to: 'adopted', approvedBy: '无限' }), (e) => e.code === 'AUTH_REQUIRED');
    const approved = transitionEvolution(store, l0.id, { to: 'trial', approvedBy: 'Owner', result: '先小范围试用' });
    assert.equal(approved.status, 'trial'); assert.equal(approved.approved_by, 'Owner');
    // 创建时直接跳 adopted：layer1 无 Owner 批准必须拒
    assert.throws(() => addEvolutionLog(store, { layer: 1, title: '改铁律', status: 'adopted' }), (e) => e.code === 'AUTH_REQUIRED');
    const l1 = addEvolutionLog(store, { layer: 1, title: '改铁律', status: 'trial', approved_by: 'Owner' });
    assert.equal(l1.approved_by, 'Owner');
    assert.throws(() => addEvolutionLog(store, { layer: 3, title: 'x' }), /0\/1\/2/);
    assert.throws(() => addEvolutionLog(store, { layer: 2, title: '' }), /title 必填/);
    assert.equal(listEvolutionLog(store, { layer: 2 }).length, 1);
    assert.equal(listEvolutionLog(store, { status: 'adopted' }).length, 1);
    // 去个人化：ownerName 可配置（默认 Owner 保持兼容）
    const custom = addEvolutionLog(store, { layer: 1, title: '示例：改铁律', proposal: 'x' });
    assert.throws(() => transitionEvolution(store, custom.id, { to: 'trial', approvedBy: 'Owner', ownerName: 'CustomOwner' }), (e) => e.code === 'AUTH_REQUIRED');
    const ok = transitionEvolution(store, custom.id, { to: 'trial', approvedBy: 'customowner', ownerName: 'CustomOwner' });
    assert.equal(ok.status, 'trial'); assert.equal(ok.approved_by, 'CustomOwner');
  } finally { close(); }
});
