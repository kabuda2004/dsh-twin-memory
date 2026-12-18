import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { apply } from '../lib/index.js';

function fakeCtx() { const c = { toolDefs: {}, disposer: null, effect(fn) { this.disposer = fn(); }, on() { return () => {}; }, tools: { register(def) { c.toolDefs[def.name] = def; } }, systemPrompt: { section() { return () => {}; } } }; return c; }
function seed(dir) {
  const s = new TwinStore({ dataDir: dir }).open();
  const add = (id, iso, role, type, text) => s.appendL0({ eventId: id, sessionId: 's-timeline', seq: Number(id.split('-')[1]), timeMs: Date.parse(iso), type, role, text, meta: {}, redacted: false, contentHash: 'h-' + id, createdAt: iso });
  add('t-1', '2026-12-17T00:10:00+08:00', 'user', 'user/message', '清早第一条：先复盘昨天');
  add('t-2', '2026-12-17T12:00:00+08:00', 'document', 'import/markdown', '中午日程：产品评审会');
  add('t-3', '2026-12-17T23:30:00+08:00', 'user', 'user/message', '夜里灵感：把检索做得更可解释');
  add('t-4', '2026-12-18T00:05:00+08:00', 'assistant', 'assistant/message', '跨日之后才回复：已收到灵感');
  add('t-5', '2026-12-17T13:00:00+08:00', 'tool', 'tool/result', '工具原始输出不应默认出现在时间线');
  s.close();
}

test('twin_recall 时间线模式：北京时间自然日边界、默认角色、升序与排除工具日志', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-timeline-test-'));
  try {
    seed(dir);
    const ctx = fakeCtx(); apply(ctx, { enabled: true, capture: false, dataDir: dir });
    try {
      const out = await ctx.toolDefs.twin_recall.execute({ date: '2026-12-17', limit: 10 });
      assert.match(out, /twin_recall·时间线/); assert.match(out, /共 3 条/);
      assert.ok(out.indexOf('t-1') < out.indexOf('t-2') && out.indexOf('t-2') < out.indexOf('t-3'));
      assert.doesNotMatch(out, /event_id=t-4/); assert.doesNotMatch(out, /event_id=t-5/);
    } finally { if (typeof ctx.disposer === 'function') ctx.disposer(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('twin_recall 时间线：角色、关键词、分页、倒序与空结果不编造', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-timeline-test-'));
  try {
    seed(dir);
    const ctx = fakeCtx(); apply(ctx, { enabled: true, capture: false, dataDir: dir });
    try {
      const page = await ctx.toolDefs.twin_recall.execute({ date: '2026-12-17', roles: 'user', limit: 1, offset: 1 });
      assert.match(page, /共 2 条/); assert.match(page, /显示 2–2 条/); assert.match(page, /event_id=t-3/); assert.doesNotMatch(page, /event_id=t-1/);
      const kw = await ctx.toolDefs.twin_recall.execute({ from: '2026-12-17', to: '2026-12-17', keyword: '日程' });
      assert.match(kw, /共 1 条/); assert.match(kw, /event_id=t-2/);
      const desc = await ctx.toolDefs.twin_recall.execute({ date: '2026-12-17', limit: 10, sort: 'desc' });
      assert.ok(desc.indexOf('event_id=t-3') < desc.indexOf('event_id=t-1'));
      const missing = await ctx.toolDefs.twin_recall.execute({ date: '2026-12-19' });
      assert.match(missing, /没有匹配的 L0 原件/); assert.match(missing, /不要编造/);
      const noArgs = await ctx.toolDefs.twin_recall.execute({});
      assert.match(noArgs, /至少给一种线索/);
    } finally { if (typeof ctx.disposer === 'function') ctx.disposer(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
