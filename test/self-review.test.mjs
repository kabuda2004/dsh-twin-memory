import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSelfReviewPrompt, parseSelfReviewOutput } from '../lib/self-review.mjs';

const MD = '## ① 今天学到 / 改写了哪条认知？\n今天学到证据必须先于结论。\n## ② 哪里判断错了 / 老毛病有没有复发？\n检查是否有把未验证当已验证的倾向。\n## ③ 明天唯一要改 / 验证的事？\n先跑基准再改检索。' + '。'.repeat(60);

test('self-review: prompt 明确只写无限自己的三问，解析合法 JSON', () => {
  const p = buildSelfReviewPrompt({ date: '2026-12-17' }, '2026-12-17');
  assert.match(p, /不是 Owner 的三问/); assert.match(p, /insufficient/);
  const r = parseSelfReviewOutput(JSON.stringify({ insufficient: false, content_md: MD }));
  assert.equal(r.insufficient, false); assert.match(r.content_md, /①/);
});

test('self-review: insufficient=true 跳过；过短/缺问/Owner 小节被拒', () => {
  assert.deepEqual(parseSelfReviewOutput('{"insufficient":true,"content_md":""}'), { insufficient: true, content_md: '' });
  assert.throws(() => parseSelfReviewOutput(JSON.stringify({ content_md: '太短' })), /过短|缺少/);
  assert.throws(() => parseSelfReviewOutput(JSON.stringify({ content_md: MD + '\n### Owner 的三问\n假的' })), /Owner/);
});
