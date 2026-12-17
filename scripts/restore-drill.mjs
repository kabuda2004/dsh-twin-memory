#!/usr/bin/env node
/** p5-4 / 验收 #6 恢复演练：把 export-backup 产出的导出目录复制到全新临时 dataDir，
 * 用 TwinStore 重新打开（模拟换机/重装后的恢复），核对 stats、运行一次本地检索，再清理临时目录。
 * 用法：node scripts/restore-drill.mjs --from <exportDir> [--query "记忆是本体"] [--keep]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { rebuildIndexes } from '../lib/reindex.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const from = opt('--from', null);
if (!from) { console.error('用法: node scripts/restore-drill.mjs --from <exportDir> [--query ...] [--keep]'); process.exit(2); }
const src = path.resolve(from);
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-restore-drill-'));
let ok = false;
try {
  fs.cpSync(src, tmp, { recursive: true });
  // 恢复演练只读取 twin.sqlite / l0/events / cards；manifest 不参与插件打开
  const store = new TwinStore({ dataDir: tmp }).open();
  let stats; let search = null; let reindex = null;
  try {
    if (args.includes('--drop-index')) {
      // 模拟派生索引损坏：清空 FTS 后只靠 L0 原文重建（可重建索引验收）
      store.db.exec('DELETE FROM l0_fts');
      reindex = rebuildIndexes(store);
      if (!reindex.ok || reindex.indexed !== reindex.l0Events) throw new Error('重建索引后 L0/FTS 不一致');
    }
    stats = store.stats();
    const q = opt('--query', '记忆是本体');
    const r = store.searchL0({ query: q, limit: 3 });
    search = { query: q, hits: r.results.length, topEventId: r.results[0]?.eventId ?? null, topScore: r.results[0]?.score ?? null };
  } finally { store.close(); }
  const countsOk = stats.l0Events === manifest.counts.l0Events && stats.facts === manifest.counts.facts;
  ok = countsOk && search.hits > 0;
  console.log(JSON.stringify({ ok, restoredTo: args.includes('--keep') ? tmp : '(temp, will be removed)', manifestCounts: manifest.counts, restoredStats: { l0Events: stats.l0Events, facts: stats.facts, profileVersions: stats.profileVersions, dbBytes: stats.dbBytes }, reindex, search, note: '仅本地临时目录恢复演练；未触碰生产数据' }, null, 2));
} catch (e) { console.error('[twin-memory] restore drill failed:', e && e.message ? e.message : String(e)); process.exitCode = 1; }
finally { if (!args.includes('--keep')) fs.rmSync(tmp, { recursive: true, force: true }); }
if (!ok) process.exitCode = 1;
