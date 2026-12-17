import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';
import { buildQueryUnits as buildSearchUnits } from '../lib/search.mjs';

function makeStore(events) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-search-test-'));
  const store = new TwinStore({ dataDir: dir }).open();
  const session = { id: 'session-search-test' };
  events.forEach((ev, i) => {
    ev.seq = ev.seq ?? i + 1;
    ev.time = ev.time ?? (1797487485000 + i * 1000);
    const rec = normalizeDshEvent(session, ev);
    assert.ok(rec, 'fixture event normalizes: ' + ev.type);
    store.appendL0(rec);
  });
  return { store, dir, cleanup: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const user = (text) => ({ type: 'user/message', data: { content: [{ type: 'text', text }] } });
const assistant = (text) => ({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '不要入库的推理' }, { type: 'text', text }] } } });

test('search: trigram 中文长词命中（「公众号」「暂停」）', () => {
  const { store, cleanup } = makeStore([
    user('Owner 今天说：公众号产线暂停后，精力要收回项目。'),
    assistant('判断：公众号 D1 继续，D2/D3 暂停。'),
    user('昨晚吃了火锅，微辣。'),
    assistant('记住：我不吃香菜。'),
  ]);
  try {
    const r = store.searchL0({ query: '公众号暂停', limit: 10 });
    assert.ok(r.results.length >= 1, 'should hit 公众号/暂停 items');
    for (const x of r.results) assert.ok(x.snippet.includes('公众号') || x.snippet.includes('暂停'));
    assert.ok(r.results.some((x) => x.snippet.includes('公众号产线暂停')));
    assert.ok(!r.results.some((x) => x.snippet.includes('火锅')), 'unrelated item must not match');
  } finally { cleanup(); }
});

test('search: 两字中文「火锅」走 LIKE 兜底（trigram 单测曾为 0 命中）', () => {
  const { store, cleanup } = makeStore([
    user('昨晚吃了火锅，微辣。'),
    user('今天研究了向量检索的分块策略。'),
  ]);
  try {
    const r = store.searchL0({ query: '火锅', limit: 10 });
    assert.equal(r.results.length, 1);
    assert.ok(r.results[0].snippet.includes('火锅'));
    assert.equal(r.results[0].role, 'user');
  } finally { cleanup(); }
});

test('search: 自然长问句 → trigram 滑窗召回并重排，无直接整句匹配也能找回来', () => {
  const { store, cleanup } = makeStore([
    user('Owner 今天说：公众号产线暂停后，精力要收回项目。'),
    assistant('判断：公众号 D1 继续，D2/D3 暂停。'),
    user('昨晚吃了火锅，微辣。'),
  ]);
  try {
    const units = buildSearchUnits('公众号为什么暂停');
    assert.ok(units.includes('公众号'));
    assert.ok(units.includes('暂停'));
    const r = store.searchL0({ query: '公众号为什么暂停', limit: 10 });
    assert.ok(r.results.length >= 1, 'long natural query must recall relevant events');
    assert.ok(r.results[0].snippet.includes('公众号'));
    assert.ok(r.results[0].matchedUnits >= 1);
    assert.ok(r.results[0].score > 0);
  } finally { cleanup(); }
});

test('search: role / time 过滤生效（负向：不满足过滤必须排除）', () => {
  const { store, cleanup } = makeStore([
    user('公众号选题会在上午开。'),
    assistant('公众号复盘写在下午。'),
    user('别的内容：中午吃饭。'),
  ]);
  try {
    const byUser = store.searchL0({ query: '公众号', role: 'user' });
    assert.ok(byUser.results.length >= 1);
    assert.ok(byUser.results.every((x) => x.role === 'user'));
    const all = store.searchL0({ query: '公众号', role: 'assistant' });
    assert.ok(all.results.length >= 1 && all.results.every((x) => x.role === 'assistant'));
    const narrow = store.searchL0({ query: '公众号', sinceMs: 1797487485900, untilMs: 1797487486100 });
    assert.equal(narrow.results.length, 1);
    assert.equal(narrow.results[0].role, 'assistant');
    assert.equal(narrow.results[0].timeMs, 1797487486000);
  } finally { cleanup(); }
});

test('search: 负向——不存在的主题返回空；空查询/标点注入不抛错', () => {
  const { store, cleanup } = makeStore([user('公众号产线暂停了。'), assistant('好的。')]);
  try {
    assert.deepEqual(store.searchL0({ query: '量子纠缠火箭' }).results, []);
    assert.deepEqual(store.searchL0({ query: '' }).results, []);
    assert.doesNotThrow(() => store.searchL0({ query: '" OR * --' }));
    assert.doesNotThrow(() => store.searchL0({ query: '%_\'"' }));
  } finally { cleanup(); }
});

test('search: 推理块（reasoning）不得被旧句检索泄漏；assistant 只索引 text', () => {
  const { store, cleanup } = makeStore([
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '隐藏推理：黑箱暗号' }, { type: 'text', text: '公开回复：没有暗号。' }] } } },
  ]);
  try {
    assert.equal(store.searchL0({ query: '黑箱暗号' }).results.length, 0);
    assert.equal(store.searchL0({ query: '公开回复' }).results.length, 1);
  } finally { cleanup(); }
});

test('context: twin_expand 取原文 + 同会话邻接窗口', () => {
  const { store, cleanup } = makeStore([
    user('第一句：开场。'),
    assistant('第二句：中间结论。'),
    user('第三句：结尾。'),
  ]);
  try {
    const any = store.searchL0({ query: '中间结论' }).results[0];
    assert.ok(any);
    const ctx = store.getL0Context(any.eventId, { neighbors: 1 });
    assert.equal(ctx.target.text, '第二句：中间结论。');
    const texts = [ctx.target, ...ctx.neighbors].map((x) => x.text);
    assert.ok(texts.includes('第一句：开场。'));
    assert.ok(texts.includes('第三句：结尾。'));
    assert.equal(store.getL0Context('nope'), null);
  } finally { cleanup(); }
});

test('search: 默认排除工具角色（降噪），显式 role 时可查；negative', () => {
  const { store, cleanup } = makeStore([
    user('公众号选题会讨论。'),
    { type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{"cmd":"grep 公众号 files"}' } },
    { type: 'tool/result', data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'grep 输出：公众号匹配 3 行' }] } } },
  ]);
  try {
    const def = store.searchL0({ query: '公众号' });
    assert.equal(def.results.length, 1);
    assert.equal(def.results[0].role, 'user');
    const withTools = store.searchL0({ query: '公众号', role: 'tool_call' });
    assert.equal(withTools.results.length, 1);
    assert.equal(withTools.results[0].role, 'tool_call');
    const incl = store.searchL0({ query: '公众号', includeToolRoles: true });
    assert.ok(incl.results.some((x) => x.role === 'tool_call') && incl.results.some((x) => x.role === 'tool'));
  } finally { cleanup(); }
});

test('buildQueryUnits: 长 CJK 块滑窗三字、短词保留、去重；疑问词剥离', () => {
  const u = buildSearchUnits('公众号为什么暂停');
  assert.ok(u.includes('公众号'));
  assert.ok(u.includes('暂停'));
  assert.equal(new Set(u).size, u.length);
  const q = buildSearchUnits('第零定律是什么？');
  assert.ok(q.includes('第零定律'));
  assert.ok(!q.includes('是什么'));
});
