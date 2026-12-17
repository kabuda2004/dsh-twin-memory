import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDshEvent, localDateStamp } from '../lib/capture.mjs';

const session = { id: 'session-test-1' };

test('user/message → role user，保留 source.kind/rpcId', () => {
  const ev = { type: 'user/message', seq: 8, time: 1797487485102, data: { role: 'user', id: 'm1', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: '你好，今天推进了什么？' }] } };
  const r = normalizeDshEvent(session, ev);
  assert.equal(r.role, 'user');
  assert.equal(r.eventId, 'session-test-1:8:user/message');
  assert.equal(r.text, '你好，今天推进了什么？');
  assert.equal(r.meta.sourceKind, 'user');
  assert.equal(r.meta.rpcId, 'rpc-1');
  assert.equal(r.localDate, localDateStamp(1797487485102));
});

test('assistant/message → 只取 text，剥离 reasoning 与 tool-call', () => {
  const ev = { type: 'assistant/message', seq: 16, time: 1797487490595, data: { turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 2 }, message: { role: 'assistant', source: { kind: 'model', provider: 'p', model: 'm' }, content: [{ type: 'reasoning', text: 'secret chain of thought' }, { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }, { type: 'text', text: '最终答复' }] } } };
  const r = normalizeDshEvent(session, ev);
  assert.equal(r.role, 'assistant');
  assert.equal(r.text, '最终答复');
  assert.ok(!r.text.includes('chain of thought'));
  assert.equal(r.meta.provider, 'p');
  assert.equal(r.meta.model, 'm');
});

test('assistant/message 只有 reasoning/tool-call → 不入库（null）', () => {
  const ev = { type: 'assistant/message', seq: 17, time: 1, data: { message: { content: [{ type: 'reasoning', text: 'x' }, { type: 'tool-call', name: 'a', arguments: '{}' }] } } };
  assert.equal(normalizeDshEvent(session, ev), null);
});

test('tool/call 与 tool/result 截断 + 超限标记', () => {
  const call = normalizeDshEvent(session, { type: 'tool/call', seq: 17, time: 1797487490597, data: { callId: 'call_1', name: 'read_file', arguments: '{"path":"C:\\\\a.txt","extra":"' + 'x'.repeat(3000) + '"}' } }, { maxToolArgsChars: 100 });
  assert.equal(call.role, 'tool_call');
  assert.equal(call.meta.toolName, 'read_file');
  assert.equal(call.meta.truncated, true);
  assert.ok(call.text.length <= 100 + 12);
  const res = normalizeDshEvent(session, { type: 'tool/result', seq: 18, time: 1797487490608, data: { message: { role: 'tool', isError: true, toolCallId: 'call_1', content: [{ type: 'text', text: 'y'.repeat(9000) }] } } }, { maxToolResultChars: 200 });
  assert.equal(res.role, 'tool');
  assert.equal(res.text.length, 200);
  assert.equal(res.meta.truncated, true);
  assert.equal(res.meta.isError, true);
});

test('噪声事件（step/start 等）返回 null', () => {
  assert.equal(normalizeDshEvent(session, { type: 'step/start', seq: 5, time: 1, data: {} }), null);
  assert.equal(normalizeDshEvent(session, null), null);
});

test('无 seq 的事件用内容哈希生成稳定 eventId', () => {
  const ev = { type: 'user/message', time: 1, data: { content: [{ type: 'text', text: 'hello' }] } };
  const a = normalizeDshEvent(session, ev);
  const b = normalizeDshEvent(session, ev);
  assert.equal(a.eventId, b.eventId);
  assert.ok(a.eventId.startsWith('session-test-1:user/message:'));
});

test('user/message 含密钥 → 入库前脱敏且标记 redacted', () => {
  const ev = { type: 'user/message', seq: 9, time: 1, data: { content: [{ type: 'text', text: '我的 api key 是 sk-abcdefghijklmnopqrstuvwxyz0123456789 别外传' }] } };
  const r = normalizeDshEvent(session, ev);
  assert.equal(r.redacted, 1);
  assert.ok(!r.text.includes('sk-abcdefghijklmnopqrstuvwxyz0123456789'));
  assert.ok(r.text.includes('[REDACTED_API_KEY]'));
  assert.equal(r.meta.redacted, 1);
});
