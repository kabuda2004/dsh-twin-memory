import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';
import { exportBackup, verifyRestore } from '../scripts/export-backup.mjs';

test('export-backup: 导出 manifest + 恢复校验通过；篡改文件会被哈希校验发现', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-export-'));
  const store = new TwinStore({ dataDir: dir }).open();
  try {
    const rec = normalizeDshEvent({ id: 's1' }, { type: 'user/message', seq: 1, time: 1797487485000, data: { content: [{ type: 'text', text: '导出测试：记忆是本体' }] } });
    store.appendL0(rec);
  } finally { store.close(); }
  const out = path.join(dir, 'export-test');
  try {
    const m = exportBackup(dir, out);
    assert.equal(m.format, 'twin-memory-export-v1');
    assert.equal(m.counts.l0Events, 1);
    assert.ok(fs.existsSync(path.join(out, 'manifest.json')));
    const v = verifyRestore(out);
    assert.equal(v.ok, true); assert.equal(v.integrity, 'ok'); assert.equal(v.l0Events, 1); assert.equal(v.ftsCount, 1);
    // 负向：篡改导出的 SQLite 后校验必须失败（哈希不一致）
    fs.appendFileSync(path.join(out, 'twin.sqlite'), Buffer.from([0]));
    assert.throws(() => verifyRestore(out), /哈希不一致/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
