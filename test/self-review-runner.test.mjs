import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { listSelfReviews, putSelfReview } from '../lib/ledgers.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';
import { generateAndStoreSelfReview, collectSelfReviewEvidence, localDateString } from '../scripts/cron-self-review.mjs';

const MD = '## ① 今天学到 / 改写了哪条认知？\n今天学到只读证据不等于结论，写反省前先核对来源与适用边界。\n## ② 哪里判断错了 / 老毛病有没有复发？\n检查是否又把自动检查通过误当成整体完成，把未验证的部分说成已验证。\n## ③ 明天唯一要改 / 验证的事？\n在宣布完成前换一个独立角度做反证检查，解释不了的地方如实标待核。' + '。'.repeat(40);
function fresh() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-self-review-runner-')); return { dir, store: new TwinStore({ dataDir: dir }).open(), close: () => fs.rmSync(dir, { recursive: true, force: true }) }; }

test('self-review runner: 合法模型输出→写入无限自省、带证据引用；同日重跑 already_done 不覆盖不二次调用', async () => {
  const { dir, store, close } = fresh(); let calls = 0; let seenPrompt = '';
  try {
    const chat = async (messages) => { calls += 1; seenPrompt = messages.map((m) => m.content).join('\n'); return JSON.stringify({ insufficient: false, content_md: MD }); };
    const r = await generateAndStoreSelfReview(store, { dataDir: dir, date: '2026-12-18', chat, now: new Date('2026-12-18T01:00:00Z') });
    assert.equal(r.status, 'done'); assert.equal(r.authored_by, 'infinite'); assert.equal(r.id, 'self-2026-12-18-daily'); assert.equal(calls, 1);
    assert.match(seenPrompt, /优先围绕证据包中 date 当天的新变化/);
    assert.match(seenPrompt, /"recentNights":/); assert.match(seenPrompt, /"factsRecordedToday":/);
    const rows = listSelfReviews(store, { kind: 'daily' });
    assert.equal(rows.length, 1); assert.equal(rows[0].authored_by, 'infinite'); assert.ok(rows[0].source_refs.some((x) => x.includes('evidence')));
    const again = await generateAndStoreSelfReview(store, { dataDir: dir, date: '2026-12-18', chat, now: new Date('2026-12-18T02:00:00Z') });
    assert.equal(again.status, 'already_done'); assert.equal(calls, 1); assert.equal(listSelfReviews(store, { kind: 'daily' }).length, 1);
  } finally { store.close(); close(); }
});

test('self-review runner: 已有手写自省时绝不覆盖', async () => {
  const { dir, store, close } = fresh();
  try {
    putSelfReview(store, { date: '2026-12-18', kind: 'daily', content_md: MD, authored_by: 'infinite', source_refs: ['hand:<test>'] });
    let called = false; const chat = async () => { called = true; return JSON.stringify({ insufficient: false, content_md: MD + '\n覆盖尝试' }); };
    const r = await generateAndStoreSelfReview(store, { dataDir: dir, date: '2026-12-18', chat });
    assert.equal(r.status, 'already_done'); assert.equal(called, false); assert.ok(!listSelfReviews(store, { kind: 'daily' })[0].content_md.includes('覆盖尝试'));
  } finally { store.close(); close(); }
});

test('self-review runner: 证据不足/模型失败/输出不合格都不写；不代写主人三问', async () => {
  const { dir, store, close } = fresh();
  try {
    const date = '2026-12-18';
    const r1 = await generateAndStoreSelfReview(store, { dataDir: dir, date, chat: async () => '{"insufficient":true,"content_md":""}' });
    assert.equal(r1.status, 'insufficient_evidence');
    const r2 = await generateAndStoreSelfReview(store, { dataDir: dir, date, chat: async () => { throw new Error('offline'); } });
    assert.equal(r2.status, 'failed'); assert.equal(listSelfReviews(store).length, 0);
    const r3 = await generateAndStoreSelfReview(store, { dataDir: dir, date, chat: async () => JSON.stringify({ insufficient: false, content_md: MD + '\n### Owner 的三问\n伪造本人回答' }) });
    assert.equal(r3.status, 'failed'); assert.equal(r3.stage, 'validate'); assert.equal(listSelfReviews(store).length, 0);
  } finally { store.close(); close(); }
});

test('self-review runner: 默认日期与证据窗口按北京时间自然日（凌晨夜班不归错日期）', () => {
  assert.equal(localDateString(new Date('2026-12-17T15:59:59Z')), '2026-12-17');
  assert.equal(localDateString(new Date('2026-12-17T19:40:00Z')), '2026-12-18');
  const { dir, store, close } = fresh();
  try {
    const append = (seq, timeMs, text) => store.appendL0(normalizeDshEvent({ id: 's-local' }, { type: 'user/message', seq, time: timeMs, data: { content: [{ type: 'text', text }] } }));
    append(1, Date.parse('2026-12-17T15:30:00Z'), '北京时间12-17深夜前'); // 北京 12-17 23:30
    append(2, Date.parse('2026-12-17T16:30:00Z'), '北京时间12-18凌晨'); // 北京 12-18 00:30
    const ev = collectSelfReviewEvidence(store, dir, '2026-12-18');
    assert.equal(ev.l0Today.user, 1);
    assert.ok(Array.isArray(ev.recentNights)); assert.ok(ev.factsRecordedToday && typeof ev.factsRecordedToday === 'object');
  } finally { store.close(); close(); }
});
