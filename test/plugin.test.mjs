import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, DEFAULTS } from '../lib/index.js';

function fakeCtx() {
  const c = {
    handlers: [], toolDefs: {}, disposer: null,
    effect(fn) { this.disposer = fn(); },
    on(name, handler, opts) {
      const h = { name, handler, opts };
      c.handlers.push(h);
      return () => { c.handlers = c.handlers.filter((x) => x !== h); };
    },
    tools: { register(def) { c.toolDefs[def.name] = def; } },
    sectionDefs: [],
    systemPrompt: { section(def) { c.sectionDefs.push(def); return () => { c.sectionDefs = c.sectionDefs.filter((x) => x !== def); }; } },
  };
  return c;
}

test('plugin: 默认 enabled:false → 不注册任何监听/工具，不碰磁盘', () => {
  assert.equal(DEFAULTS.enabled, false);
  const ctx = fakeCtx();
  apply(ctx, { dataDir: path.join(os.tmpdir(), 'should-not-be-created-twin-memory') });
  assert.equal(ctx.handlers.length, 0);
  assert.deepEqual(Object.keys(ctx.toolDefs), []);
  assert.equal(fs.existsSync(path.join(os.tmpdir(), 'should-not-be-created-twin-memory')), false);
});

test('plugin: enabled 影子模式 → 收 session/event 写 L0 + twin_memory_status 可读', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-plugin-test-'));
  const ctx = fakeCtx();
  apply(ctx, { enabled: true, dataDir: dir });
  assert.equal(ctx.handlers.length, 1);
  assert.equal(ctx.handlers[0].name, 'session/event');
  assert.deepEqual(ctx.handlers[0].opts, { global: true });
  const handler = ctx.handlers[0].handler;
  const session = { id: 'session-plugin-test' };
  handler(session, { type: 'user/message', seq: 1, time: 1797487485102, data: { content: [{ type: 'text', text: '收进原件库' }] } });
  handler(session, { type: 'step/start', seq: 2, time: 1797487485200, data: {} });
  handler(session, { type: 'user/message', seq: 1, time: 1797487485102, data: { content: [{ type: 'text', text: '收进原件库' }] } }); // 重复
  assert.ok(ctx.toolDefs.twin_memory_status, 'status tool registered');
  assert.ok(ctx.toolDefs.twin_recall, 'recall tool registered');
  assert.ok(ctx.toolDefs.twin_expand, 'expand tool registered');
  const out = await ctx.toolDefs.twin_memory_status.execute();
  assert.match(out, /L0 原件 1 条/);
  assert.match(out, /本次进程新增 1 条 \/ 忽略 1 条/);
  const recalled = await ctx.toolDefs.twin_recall.execute({ query: '收进原件库' });
  assert.match(recalled, /命中 1 条/);
  assert.match(recalled, /session-plugin-test:1:user\/message/);
  assert.match(recalled, /收进原件库/);
  const expanded = await ctx.toolDefs.twin_expand.execute({ eventId: 'session-plugin-test:1:user/message', neighbors: 0 });
  assert.match(expanded, /收进原件库/);
  assert.match(expanded, /已入库文本/);
  assert.match(await ctx.toolDefs.twin_recall.execute({ query: '完全不存在主题' }), /没有检索到匹配的 L0 原件/);
  assert.match(await ctx.toolDefs.twin_recall.execute({ query: 'x', since: '不是日期' }), /不是可解析的 ISO 时间/);
  assert.match(await ctx.toolDefs.twin_expand.execute({ eventId: 'missing:1:user/message' }), /未找到 event_id/);
  ctx.disposer();
  fs.rmSync(dir, { recursive: true, force: true });
});
