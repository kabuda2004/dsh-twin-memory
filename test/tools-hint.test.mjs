import test from 'node:test';
import assert from 'node:assert/strict';
import { formatRecall } from '../lib/tools.mjs';

test('formatRecall: topScore<0.35 输出低置信度提示，高分不提示', () => {
  const low = formatRecall({ query: '主动与沉默', results: [{ time: 't', role: 'document', type: 'import/markdown', score: 0.244, eventId: 'e1', snippet: '弱相关' }] });
  assert.match(low, /低置信度提示/); assert.match(low, /0\.244/);
  const high = formatRecall({ query: '记忆是本体', results: [{ time: 't', role: 'assistant', type: 'assistant/message', score: 0.9, eventId: 'e2', snippet: '相关' }] });
  assert.doesNotMatch(high, /低置信度提示/);
});
