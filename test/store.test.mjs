import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore, SCHEMA_VERSION } from '../lib/store.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'twin-memory-test-')); }
const session = { id: 'session-test-1' };
const ev = { type: 'user/message', seq: 1, time: 1797487485102, data: { content: [{ type: 'text', text: '第一条原件：记忆是本体。' }] } };

test('store: 建表/统计/追加/幂等/JSONL 投影/重开持久', () => {
  const dir = tmpDir();
  const store = new TwinStore({ dataDir: dir }).open();
  const r1 = normalizeDshEvent(session, ev);
  assert.deepEqual(store.appendL0(r1), { inserted: true });
  assert.deepEqual(store.appendL0(r1), { inserted: false }); // 重复事件幂等
  assert.equal(store.countL0(), 1);
  const s = store.stats();
  assert.equal(s.schemaVersion, SCHEMA_VERSION);
  assert.equal(s.l0Events, 1);
  for (const k of ['facts', 'learningCards', 'judgments', 'selfReviews', 'evolutionLog', 'profileVersions', 'nightRuns', 'reviewQueue']) assert.ok(k in s);
  const jsonl = path.join(dir, 'l0', 'events', `${r1.localDate}.jsonl`);
  assert.ok(fs.existsSync(jsonl));
  const lines = fs.readFileSync(jsonl, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).event_id, r1.eventId);
  store.close();
  const again = new TwinStore({ dataDir: dir }).open();
  assert.equal(again.countL0(), 1);
  const got = again.getL0(r1.eventId);
  assert.equal(got.text, r1.text);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store 负向：未来 schema 版本必须拒绝打开（防旧代码写坏新库）', () => {
  const dir = tmpDir();
  const a = new TwinStore({ dataDir: dir }).open();
  a.setMeta('schema_version', '999');
  a.close();
  assert.throws(() => new TwinStore({ dataDir: dir }).open(), /newer than this code/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store 负向：未 open 就调用必须抛错', () => {
  const s = new TwinStore({ dataDir: tmpDir() });
  assert.throws(() => s.countL0(), /open\(\) first/);
});
