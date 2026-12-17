import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';
import { assessRecall, appendTrial, summarizeTrials } from '../lib/watch.mjs';

test('search: 系统提醒长噪声降权 + 重复内容去重；watch 评估可识别', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-noise-'));
  const store = new TwinStore({ dataDir: dir }).open();
  try {
    const sess = { id: 'noise-test' };
    const noise = normalizeDshEvent(sess, { type: 'user/message', seq: 1, time: 1797487485000, data: { content: [{ type: 'text', text: '<system-reminder>' + '夜班 云端 抽取 ' + 'x'.repeat(9000) + '</system-reminder>' }] } });
    const clean = normalizeDshEvent(sess, { type: 'assistant/message', seq: 2, time: 1797487486000, data: { message: { content: [{ type: 'text', text: '夜班云端抽取：先把本地事件脱敏，再用临时算力抽取事实。' }] } } });
    store.appendL0(noise); store.appendL0(clean);
    const r = store.searchL0({ query: '夜班 云端 抽取', limit: 5 });
    assert.ok(r.results.length >= 1);
    assert.equal(r.results[0].role, 'assistant', '干净的助手说明应排在系统提醒噪声前面');
    const w = assessRecall('夜班 云端 抽取', r.results);
    assert.equal(w.severity, 'ok');
    const bad = assessRecall('夜班 云端 抽取', [{ role: 'user', score: 0.2, snippet: '<system-reminder>…', event_id: 'x' }]);
    assert.equal(bad.severity, 'severe');
    assert.ok(bad.reasons.includes('PROMPT_NOISE_TOP') && bad.reasons.includes('LOW_TOP_SCORE'));
    appendTrial(dir, { query: 'q1', severity: 'severe', reasons: ['PROMPT_NOISE_TOP'] });
    appendTrial(dir, { query: 'q2', severity: 'severe', reasons: ['NO_HIT'] });
    appendTrial(dir, { query: 'q3', severity: 'severe', reasons: ['LOW_TOP_SCORE'] });
    const s = summarizeTrials(dir);
    assert.equal(s.severe, 3); assert.equal(s.rollbackRecommended, true);
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
