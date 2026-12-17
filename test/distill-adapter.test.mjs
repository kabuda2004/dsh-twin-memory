import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudExtractor } from '../lib/distill-adapter.mjs';

const events = [
  { eventId: 'e1', role: 'assistant', timeMs: 1797487485000, text: '今天决定把记忆体做成本地优先的插件。密钥 password=supersecretvalue123 不要外传。' },
  { eventId: 'e2', role: 'user', timeMs: 1797487495000, text: '以后周五晚上复盘。' },
];

test('cloud adapter: 无 API key 直接报 NO_CREDENTIALS，不发请求', () => {
  let called = 0;
  assert.throws(() => createCloudExtractor({ apiKey: '', fetchImpl: async () => { called += 1; } }), (e) => e.code === 'NO_CREDENTIALS');
  assert.equal(called, 0);
});

test('cloud adapter: 送云前再脱敏、只保留可溯源的候选、usage 透出', async () => {
  let body = null;
  const fetchImpl = async (url, init) => {
    assert.match(url, /\/chat\/completions$/);
    assert.equal(init.method, 'POST');
    assert.match(init.headers.authorization, /^Bearer test-key$/);
    body = JSON.parse(init.body);
    const content = JSON.stringify({ facts: [
      { subject: '无限', predicate: '决定', object: '记忆体本地优先', evidence_level: 'verbatim', confidence: 0.9, source_refs: ['e1'], tags: ['memory'] },
      { subject: 'Owner', predicate: '习惯', object: '周五晚上复盘', evidence_level: 'observed', confidence: 2, source_refs: ['e2'] },
      { subject: '幽灵', predicate: '编造', object: '引用了不存在的事件', evidence_level: 'verbatim', source_refs: ['NOT_IN_BATCH'] },
      { subject: '', predicate: '', object: '空壳', source_refs: ['e1'] },
    ] });
    return { ok: true, status: 200, json: async () => ({ model: 'deepseek-chat', choices: [{ message: { content: '```json\n' + content + '\n```' } }], usage: { prompt_tokens: 123, completion_tokens: 45 } }) };
  };
  const ex = createCloudExtractor({ apiKey: 'test-key', fetchImpl, baseUrl: 'https://mock.local/v1', model: 'deepseek-chat' });
  const r = await ex.extract({ events });
  assert.equal(r.facts.length, 2);
  assert.equal(r.dropped, 2);
  assert.equal(r.redactions, 1);
  assert.deepEqual(r.usage, { prompt_tokens: 123, completion_tokens: 45 });
  assert.equal(r.facts[0].source_refs[0], 'e1');
  assert.equal(r.facts[1].confidence, 1);
  // 出站内容不含原始密钥值
  assert.ok(!JSON.stringify(body).includes('supersecretvalue123'));
  assert.ok(JSON.stringify(body).includes('[REDACTED_SECRET]'));
  assert.ok(body.messages[1].content.includes('"id":"e1"'));
  assert.ok(!body.messages[1].content.includes('NOT_IN_BATCH'));
});

test('cloud adapter: HTTP 错误/超限/坏形状均明确抛错（不返回假事实）', async () => {
  const ex = createCloudExtractor({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 429, text: async () => 'rate limited' }) });
  await assert.rejects(() => ex.extract({ events }), (e) => e.code === 'HTTP_ERROR' && e.status === 429);
  const ex2 = createCloudExtractor({ apiKey: 'k', maxInputChars: 500, fetchImpl: async () => { throw new Error('should not fetch'); } });
  await assert.rejects(() => ex2.extract({ events: [{ eventId: 'big', role: 'user', text: '甲'.repeat(900) }] }), (e) => e.code === 'INPUT_TOO_LARGE');
  const ex3 = createCloudExtractor({ apiKey: 'k', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"no_facts":true}' } }] }) }) });
  await assert.rejects(() => ex3.extract({ events }), (e) => e.code === 'BAD_SHAPE');
});
