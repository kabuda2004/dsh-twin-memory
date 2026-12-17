import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TwinStore } from '../lib/store.mjs';
import { addJudgment } from '../lib/ledgers.mjs';

test('ledger-due: 到期 open 判断被扫出，已对账/未到期不计入，无到期输出 NO_DUE', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-due-'));
  const script = path.resolve('scripts/ledger-due.mjs');
  try {
    const store = new TwinStore({ dataDir: dir }).open();
    try {
      addJudgment(store, { id: 'judge-due', question: '到期判断？', probability: 0.5, check_at: '2026-12-17' });
      addJudgment(store, { id: 'judge-future', question: '未到期？', probability: 0.5, check_at: '2026-12-25' });
    } finally { store.close(); }
    const out = JSON.parse(execFileSync(process.execPath, [script, '--data-dir', dir, '--date', '2026-12-17', '--json'], { encoding: 'utf8' }));
    assert.equal(out.dueCount, 1); assert.equal(out.overdueCount, 0); assert.equal(out.due[0].id, 'judge-due');
    const noDue = execFileSync(process.execPath, [script, '--data-dir', dir, '--date', '2026-12-01'], { encoding: 'utf8' });
    assert.match(noDue, /NO_DUE_JUDGMENTS/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
