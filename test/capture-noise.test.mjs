import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDshEvent, stripRuntimeNoise } from '../lib/capture.mjs';

test('capture noise: goal_round与纯system-reminder不进入L0 user', () => {
  const goal = normalizeDshEvent({ id: 's1' }, { type: 'user/message', seq: 1, time: 1, data: { source: { rpcId: 'r1' }, content: [{ type: 'text', text: '<goal_round> Objective: "x" Round: 1/10 </goal_round>' }] } }, { filterRuntimeNoise: true });
  assert.equal(goal, null);
  const rem = normalizeDshEvent({ id: 's1' }, { type: 'user/message', seq: 2, time: 2, data: { source: { rpcId: 'r2' }, content: [{ type: 'text', text: '<system-reminder>ctx</system-reminder>' }] } }, { filterRuntimeNoise: true });
  assert.equal(rem, null);
  assert.equal(stripRuntimeNoise('user', '<system-reminder>ctx</system-reminder>\n真实问题'), '真实问题');
  const human = normalizeDshEvent({ id: 's1' }, { type: 'user/message', seq: 3, time: 3, data: { source: { rpcId: 'r3' }, content: [{ type: 'text', text: '<system-reminder>ctx</system-reminder>\n真实问题' }] } }, { filterRuntimeNoise: true });
  assert.equal(human.text, '真实问题');
});

test('capture noise: assistant固定开场前缀被剥离，正常内容保留', () => {
  const r = normalizeDshEvent({ id: 's1' }, { type: 'assistant/message', seq: 4, time: 4, data: { message: { content: [{ type: 'text', text: 'You are a helpful assistant.  查明原因了。' }] } } }, { filterRuntimeNoise: true });
  assert.equal(r.text, '查明原因了。');
  assert.equal(stripRuntimeNoise('assistant', 'You are an AI agent running inside DeepSeek Harness.  正文'), '正文');
});
