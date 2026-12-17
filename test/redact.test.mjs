import test from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets } from '../lib/redact.mjs';

test('redact: API key / Bearer / password 被替换', () => {
  const raw = 'key=sk-abcdefghijklmnopqrstuvwxyz0123456789 and Authorization: Bearer abcdefghijklmnopqrstuvwxyz.123456 and password=hunter2';
  const r = redactSecrets(raw);
  assert.ok(r.count >= 3, 'expected at least 3 redactions, got ' + r.count);
  assert.ok(!r.text.includes('sk-abcdefghijklmnopqrstuvwxyz0123456789'));
  assert.ok(!r.text.includes('hunter2'));
  assert.ok(r.text.includes('[REDACTED_API_KEY]'));
  assert.ok(r.text.includes('[REDACTED_TOKEN]'));
  assert.ok(r.text.includes('[REDACTED_SECRET]'));
});

test('redact: 普通中文/技术讨论不误伤（负向）', () => {
  const raw = '今天讨论了 token 用量、模型 deepseek-v4.1-flash，以及 2026-12-17 14:10:00 的计划；数字 1797487485102 是时间戳。';
  const r = redactSecrets(raw);
  assert.equal(r.count, 0, 'plain text must not be redacted: ' + JSON.stringify(r));
  assert.equal(r.text, raw);
});

test('redact: 16 位连续数字被当作长号码替换，13 位时间戳保留', () => {
  const r = redactSecrets('卡号 6222021234567890123 到期；时间戳 1797487485102 与 1797487485102 不应被替换');
  assert.ok(r.text.includes('[REDACTED_NUMBER]'));
  assert.ok(r.text.includes('1797487485102'));
});
