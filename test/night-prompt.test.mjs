import test from 'node:test';
import assert from 'node:assert/strict';
import { NIGHT_SYSTEM_PROMPT } from '../lib/thcli-adapter.mjs';

test('night prompt: explicitly excludes execution receipts, transient page snapshots and one-off operation logs', () => {
  assert.match(NIGHT_SYSTEM_PROMPT, /过程噪声排除·硬约束/);
  assert.match(NIGHT_SYSTEM_PROMPT, /MORNING_DONE、reminder=ok、exit=0、HTTP 200、消息已送达/);
  assert.match(NIGHT_SYSTEM_PROMPT, /建页\/迁页\/补列\/修工具等即时操作日志/);
  assert.match(NIGHT_SYSTEM_PROMPT, /某一天的页面快照内容.*天气、日程、空白/);
  assert.match(NIGHT_SYSTEM_PROMPT, /宁可不抽，facts返回空数组/);
});
