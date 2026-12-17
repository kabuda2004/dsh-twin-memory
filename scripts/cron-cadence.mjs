#!/usr/bin/env node
/** 周/月/季节律 cron 入口：只读账本汇总为草稿报告；不改画像/不写四本账；成功 exit 0，失败 exit 1。 */
import { TwinStore } from '../lib/store.mjs';
import { writePeriodicReport } from '../lib/cadence.mjs';

const args = process.argv.slice(2);
function opt(name, fb) { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fb; }
const kind = opt('--kind', 'weekly');
const dataDir = opt('--data-dir', process.env.TWIN_DATA_DIR || '<DATA_DIR>');
let store;
try {
  store = new TwinStore({ dataDir }).open();
  const r = writePeriodicReport(store, dataDir, { kind, now: new Date() });
  console.log(JSON.stringify({ ok: true, kind, label: r.label, path: r.path, bytes: Buffer.byteLength(r.markdown, 'utf8') }, null, 2));
} catch (e) { console.error(JSON.stringify({ ok: false, kind, error: e && e.message ? e.message : String(e) })); process.exitCode = 1; }
finally { try { store?.close(); } catch { /* ignore */ } }
