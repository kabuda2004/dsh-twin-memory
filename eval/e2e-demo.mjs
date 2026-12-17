#!/usr/bin/env node
/**
 * 示例数据端到端冒烟（p6-3）：全程在临时目录运行，不接触真实生产数据、不发任何网络请求。
 * 链路：示例卡片加载 → L0 捕获 → 本地检索 → 夜班 mock 抽取 → L1 对账 → 报告 → 索引重建 → 四本账/画像 → 季度报告。
 * 退出码 0=全部通过；非 0=有断言失败（便于 CI 拦）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TwinStore } from '../lib/store.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';
import { loadCards } from '../lib/cards.mjs';
import { runNight } from '../lib/night.mjs';
import { listFacts } from '../lib/facts.mjs';
import { rebuildIndexes, indexStatus } from '../lib/reindex.mjs';
import { addLearningCard, addJudgment, resolveJudgment, putSelfReview, addEvolutionLog, transitionEvolution, calibrationSummary } from '../lib/ledgers.mjs';
import { createProfileDraft, confirmProfileVersion, getActiveProfile } from '../lib/profiles.mjs';
import { writeQuarterlyReview } from '../lib/quarterly.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-e2e-'));
const steps = [];
const step = (name, fn) => { const r = fn(); steps.push({ name, ok: true }); return r; };
try {
  // 1) 去个人化示例卡片（只读 examples/，不复制生产 cards）
  const cards = step('examples cards load', () => loadCards({ dataDir: path.join(root, 'examples', 'cards'), constitutionPath: path.join(root, 'examples', 'cards', 'constitution.md'), statusPath: path.join(root, 'examples', 'cards', 'status.md') }));
  assert.equal(cards.ok, true); assert.ok(cards.text.length > 100);

  // 2) L0 捕获（通用示例内容，不含真实个人数据）
  const store = new TwinStore({ dataDir }).open();
  const sess = { id: 'e2e-demo-session' };
  const e1 = normalizeDshEvent(sess, { type: 'user/message', seq: 1, time: Date.now(), data: { content: [{ type: 'text', text: '每周五晚上做一次本周复盘，把结论写进学习账。' }] } });
  const e2 = normalizeDshEvent(sess, { type: 'assistant/message', seq: 2, time: Date.now() + 1000, data: { message: { content: [{ type: 'text', text: '好的，复盘时间定在周五晚上。' }] } } });
  step('L0 append', () => { store.appendL0(e1); store.appendL0(e2); assert.equal(store.stats().l0Events, 2); });

  // 3) 本地检索
  const hit = step('local recall', () => { const r = store.searchL0({ query: '复盘时间', limit: 5 }); assert.ok(r.results.length >= 1); return r.results[0]; });
  assert.match(hit.snippet + hit.text, /复盘/);

  // 4) 夜班 mock 抽取 + 对账 + 报告（不联网）
  const extractor = { name: 'e2e-mock', async extract({ events }) { assert.equal(events.length, 2); return { facts: [{ subject: '用户', predicate: '复盘时间', object: '周五晚上', evidence_level: 'observed', confidence: 0.9, source_refs: [events[0].eventId], tags: ['习惯'] }], dropped: 0, redactions: 0, usage: { prompt_tokens: 12, completion_tokens: 8 }, model: 'mock' }; } };
  const night = await runNight({ store, dataDir, extractor, now: new Date(2026, 11, 17, 23, 40, 0) });
  assert.equal(night.status, 'done'); assert.ok(fs.existsSync(night.reportPath)); assert.match(fs.readFileSync(night.reportPath, 'utf8'), /入 active：1/);
  const facts = listFacts(store, { limit: 10 }); assert.equal(facts.length, 1); assert.equal(facts[0].status, 'active');
  steps.push({ name: 'night mock + reconcile + report', ok: true });

  // 5) 索引重建
  const idx = step('reindex', () => rebuildIndexes(store));
  assert.equal(idx.indexed, 2); assert.equal(indexStatus(store).inSync, true);

  // 6) 四本账 + 画像确认流
  const now = new Date(2026, 11, 17, 12, 0, 0);
  const lc = addLearningCard(store, { old_view: '记在脑子里', new_evidence: '会忘', new_view: '每周五复盘并写进学习账', confidence: 0.8, behavior_change: '周五设提醒', source_refs: [e1.eventId] }, { now });
  assert.equal(lc.verify_status, 'pending');
  const j = addJudgment(store, { question: '示例判断：周五复盘能坚持一个月？', probability: 0.7, check_at: '2027-01-15T00:00:00+08:00', source_refs: [e1.eventId] }, { now });
  const rj = resolveJudgment(store, j.id, { outcome: '示例：已坚持', outcomeScore: 1 }, { now });
  assert.equal(rj.score, 0.09); assert.equal(calibrationSummary(store).n, 1);
  const sr = putSelfReview(store, { date: '2026-12-17', kind: 'weekly', content_md: '示例自省：先跑通最小闭环，再谈扩展。' }, { now });
  assert.equal(sr.authored_by, 'infinite');
  const evo = addEvolutionLog(store, { layer: 2, title: '示例：检索疑问词剥离', proposal: '剥离疑问词', test_plan: '金题库' }, { now });
  assert.equal(transitionEvolution(store, evo.id, { to: 'trial' }).status, 'trial');
  const d1 = createProfileDraft(store, { profile: 'demo', version: '2026-12', snapshot_md: '示例画像 v1\n- 习惯：周五复盘' }, { now });
  assert.equal(d1.status, 'draft'); assert.equal(getActiveProfile(store, 'demo'), null);
  assert.throws(() => confirmProfileVersion(store, d1.id, { approvedBy: 'assistant' }), (e) => e.code === 'AUTH_REQUIRED');
  const c1 = confirmProfileVersion(store, d1.id, { approvedBy: 'Owner', now }); assert.equal(c1.status, 'confirmed');
  steps.push({ name: 'four ledgers + profile guard', ok: true });

  // 7) 季度报告（只读汇总）
  const q = writeQuarterlyReview(store, dataDir, { year: 2026, quarter: 4, now });
  assert.ok(fs.existsSync(q.path)); assert.match(q.markdown, /校准分 0\.91/);
  steps.push({ name: 'quarterly draft report', ok: true });

  store.close();
  console.log(JSON.stringify({ ok: true, steps: steps.map((s) => s.name), dataDir, note: '临时目录 e2e，未联网，未触碰生产数据' }, null, 2));
} catch (e) {
  console.error('E2E FAILED:', e && e.stack ? e.stack : e);
  process.exitCode = 1;
} finally {
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
