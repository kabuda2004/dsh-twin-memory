#!/usr/bin/env node
/**
 * twin-memory CLI（M1 最小版）。后续 M2/M3 会加 recall / night / review 等子命令。
 * 用法：
 *   twin-memory status [--data-dir <dir>] [--json]
 */
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { importLegacy } from '../lib/legacy-import.mjs';
import { runNight, previewNight } from '../lib/night.mjs';
import { createCloudExtractor } from '../lib/distill-adapter.mjs';
import { writeNightReport } from '../lib/night-report.mjs';
import { rebuildIndexes, indexStatus } from '../lib/reindex.mjs';
import { writeQuarterlyReview } from '../lib/quarterly.mjs';
import { readTrials, summarizeTrials } from '../lib/watch.mjs';

const args = process.argv.slice(2);
const cmd = args[0] || 'status';
function option(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const dataDir = option('--data-dir', path.join(dshHome, 'twin-memory'));

if (cmd === 'status') {
  const store = new TwinStore({ dataDir }).open();
  try {
    const s = store.stats();
    if (args.includes('--json')) console.log(JSON.stringify(s, null, 2));
    else {
      console.log('dsh-twin-memory 状态');
      console.log('  dataDir  :', dataDir);
      console.log('  schema   : v' + s.schemaVersion);
      console.log('  L0 事件  :', s.l0Events);
      console.log('  facts    :', s.facts, '| learning_cards:', s.learningCards, '| judgments:', s.judgments);
      console.log('  self_reviews:', s.selfReviews, '| evolution_log:', s.evolutionLog, '| profile_versions:', s.profileVersions);
      console.log('  dbBytes  :', s.dbBytes);
    }
  } finally {
    store.close();
  }
} else if (cmd === 'import-legacy') {
  const memoriesDir = option('--memories', path.resolve(dshHome, '..', 'memories'));
  const evolveDir = option('--evolve', path.join(dshHome, 'memories-evolve'));
  const dryRun = args.includes('--dry-run');
  const maxChunkChars = Number(option('--max-chunk-chars', '3000'));
  const stats = importLegacy({ dataDir, memoriesDir, evolveDir, dryRun, maxChunkChars }, () => new TwinStore({ dataDir }));
  if (args.includes('--json')) console.log(JSON.stringify(stats, null, 2));
  else {
    console.log(`dsh-twin-memory import-legacy（${dryRun ? 'DRY-RUN 不落盘' : '只读导入追加'}）`);
    console.log(`  memories: ${memoriesDir}`);
    console.log(`  evolve  : ${evolveDir}`);
    console.log(`  files=${stats.files} read=${stats.filesRead} chunks=${stats.chunks} inserted=${stats.inserted} dup=${stats.skippedDuplicates} redactedFiles=${stats.redactedFiles} redactions=${stats.redactions} errors=${stats.errors.length}`);
    for (const e of stats.errors.slice(0, 10)) console.log('  ERR ' + e);
  }
  if (stats.errors.length) process.exitCode = 1;
} else if (cmd === 'night') {
  const dryRun = args.includes('--dry-run');
  const maxEvents = Number(option('--max-events', '200'));
  const store = new TwinStore({ dataDir }).open();
  try {
    if (dryRun) {
      const p = previewNight(store, { limit: maxEvents });
      if (args.includes('--json')) console.log(JSON.stringify({ mode: 'dry-run', ...p }, null, 2));
      else console.log(`dsh-twin-memory night --dry-run（只看不写）\n  checkpoint rowid=${p.lastRowid} · 窗口内待处理 ${p.pendingInWindow} 条 · 窗口最大 rowid=${p.maxRowid}${p.limited ? '（已截断）' : ''}`);
      if (p.limited) process.exitCode = 0; // 截断是正常状态
    } else {
      // M3-1：默认无 extractor（只记 partial）；--cloud 时用现有云端 API 只作临时算力（需 DEEPSEEK_API_KEY，本机读 key 不落盘）
      let extractor;
      if (args.includes('--cloud')) {
        extractor = createCloudExtractor({ apiKey: process.env.DEEPSEEK_API_KEY, model: option('--model', undefined), baseUrl: option('--base-url', undefined), timeoutMs: Number(option('--timeout-ms', '60000')) });
      }
      const r = await runNight({ store, dataDir, maxEvents, extractor });
      if (args.includes('--json')) console.log(JSON.stringify(r, null, 2));
      else console.log(`dsh-twin-memory night → status=${r.status} run=${r.runId} stats=${JSON.stringify(r.stats)}\n（M3-2 云端抽取适配器未接入；不会伪造事实或推进断点）`);
    }
  } catch (e) {
    console.error('[twin-memory] night failed:', e && e.message ? e.message : String(e));
    process.exitCode = 1;
  } finally { store.close(); }
} else if (cmd === 'night-report') {
  const store = new TwinStore({ dataDir }).open();
  try {
    const r = writeNightReport(store, dataDir, option('--run-id', null));
    if (args.includes('--json')) console.log(JSON.stringify({ runId: r.runId, path: r.path }, null, 2));
    else { console.log(`夜班报告已生成：${r.path}\n`); console.log(r.markdown); }
  } catch (e) {
    console.error('[twin-memory] night-report failed:', e && e.message ? e.message : String(e));
    process.exitCode = 1;
  } finally { store.close(); }
} else if (cmd === 'reindex') {
  const store = new TwinStore({ dataDir }).open();
  try {
    const r = rebuildIndexes(store);
    if (args.includes('--json')) console.log(JSON.stringify(r, null, 2));
    else console.log(`L3 索引已重建：L0=${r.l0Events} → FTS=${r.indexed}（${r.rebuiltAt}）`);
  } catch (e) {
    console.error('[twin-memory] reindex failed:', e && e.message ? e.message : String(e));
    process.exitCode = 1;
  } finally { store.close(); }
} else if (cmd === 'quarterly-review') {
  const now = new Date(); const year = Number(option('--year', String(now.getFullYear()))); const quarter = Number(option('--quarter', String(Math.floor(now.getMonth() / 3) + 1)));
  const store = new TwinStore({ dataDir }).open();
  try {
    const r = writeQuarterlyReview(store, dataDir, { year, quarter, now });
    if (args.includes('--json')) console.log(JSON.stringify({ path: r.path, stats: r.stats }, null, 2));
    else { console.log(`季度报告（draft）已生成：${r.path}\n`); console.log(r.markdown); }
  } catch (e) {
    console.error('[twin-memory] quarterly-review failed:', e && e.message ? e.message : String(e));
    process.exitCode = 1;
  } finally { store.close(); }
} else if (cmd === 'trials') {
  // p5-1 连续对比观测：读 dataDir/state/trials.jsonl（twin_recall 自动记录；旧进程未接入时文件可能不存在）
  try {
    const limit = Math.max(1, Math.min(2000, Number(option('--limit', '200')) || 200));
    const summary = summarizeTrials(dataDir, { limit });
    if (args.includes('--json')) console.log(JSON.stringify({ dataDir, summary, recent: readTrials(dataDir, { limit }).slice(-10) }, null, 2));
    else {
      console.log(`召回质检汇总（最近 ${summary.total} 次）：ok ${summary.ok} / warn ${summary.warn} / severe ${summary.severe} / invalid ${summary.invalid}`);
      console.log('原因计数：' + (Object.keys(summary.reasons).length ? Object.entries(summary.reasons).map(([k, v]) => `${k}=${v}`).join('，') : '无'));
      console.log(`回滚建议：${summary.rollbackRecommended ? '是（最近连续 3 次 severe）' : '否'}`);
      for (const t of readTrials(dataDir, { limit }).slice(-5)) console.log(`- ${t.ts || ''} [${t.severity}] score=${t.topScore ?? '-'} hits=${t.hitCount ?? '-'} query=${t.query}${t.reasons?.length ? ' reasons=' + t.reasons.join(',') : ''}`);
    }
  } catch (e) { console.error('[twin-memory] trials failed:', e && e.message ? e.message : String(e)); process.exitCode = 1; }
} else {
  console.error('unknown command: ' + cmd + '（支持 status / import-legacy / night / night-report / reindex / quarterly-review / trials）');
  process.exit(2);
}
