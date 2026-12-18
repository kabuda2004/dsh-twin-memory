import test from 'node:test';
import assert from 'node:assert/strict';
import { enforceFactQuality, isExecutionLogNoise } from '../lib/fact-quality.mjs';

test('quality gate: 明确自动任务执行回执/送达200被确定性拦截；正常知识不误伤', () => {
  const noisy = [
    { subject: '每日复盘自动化', predicate: '执行结果', object: 'MORNING_DONE 2026-12-18；questions=3；reminder=ok；yesterday=answered', evidence_level: 'observed', source_refs: ['e1'] },
    { subject: '每日复盘企微提醒', predicate: '送达状态', object: '唯一一条企微提醒已送达（200）', evidence_level: 'verbatim', source_refs: ['e1'] },
  ];
  const good = [
    { subject: '项目规则', predicate: '要求', object: '每次变更前先备份，失败不推进断点', evidence_level: 'observed', source_refs: ['e1'] },
    { subject: '服务健康', predicate: '运行状态', object: '正常，心跳稳定', evidence_level: 'observed', source_refs: ['e1'] },
  ];
  assert.equal(isExecutionLogNoise(noisy[0]), true); assert.equal(isExecutionLogNoise(noisy[1]), true);
  for (const f of good) assert.equal(isExecutionLogNoise(f), false);
  const r = enforceFactQuality([...noisy, ...good], [{ eventId: 'e1', text: '任意原文用于时间补全', timeMs: 1797487485000 }]);
  assert.equal(r.noiseDropped, 2); assert.equal(r.facts.length, 2);
  assert.deepEqual(r.facts.map((f) => f.subject), ['项目规则', '服务健康']);
  assert.equal(r.downgraded, 0);
});
