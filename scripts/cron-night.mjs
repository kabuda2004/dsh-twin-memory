#!/usr/bin/env node
/** 夜班 cron 入口：从环境变量或 DSH .credentials.yaml 读 DEEPSEEK_API_KEY（绝不打印）；跑一班真实云端抽取；成功 exit 0，失败 exit 1。 */
import fs from 'node:fs';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { runNight } from '../lib/night.mjs';
import { createCloudExtractor } from '../lib/distill-adapter.mjs';
import { listJudgments, calibrationSummary } from '../lib/ledgers.mjs';

const args = process.argv.slice(2);
function opt(name, fb) { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fb; }
function loadKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY.trim();
  const home = process.env.DSH_HOME || 'C:/DS/dsh-home';
  for (const p of [path.join(home, '.credentials.yaml'), path.join(home, 'profiles', 'web', '.credentials.yaml')]) {
    if (!fs.existsSync(p)) continue;
    const m = fs.readFileSync(p, 'utf8').match(/^\s*DEEPSEEK_API_KEY\s*:\s*['"]?([^'"\r\n#]+)['"]?/m);
    if (m && m[1].trim()) return m[1].trim();
  }
  return null;
}
const dataDir = opt('--data-dir', process.env.TWIN_DATA_DIR || '<DATA_DIR>');
const maxEvents = Math.max(1, Number(opt('--max-events', process.env.TWIN_NIGHT_MAX_EVENTS || '8')));
let store;
try {
  const apiKey = loadKey(); if (!apiKey) throw Object.assign(new Error('缺少 DEEPSEEK_API_KEY'), { code: 'NO_CREDENTIALS' });
  store = new TwinStore({ dataDir }).open();
  const extractor = createCloudExtractor({ apiKey, model: opt('--model', process.env.TWIN_NIGHT_MODEL || 'deepseek-chat'), baseUrl: opt('--base-url', process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'), timeoutMs: Number(opt('--timeout-ms', '90000')), maxInputChars: Number(opt('--max-input-chars', process.env.TWIN_NIGHT_MAX_INPUT_CHARS || '80000')), maxOutputTokens: Number(opt('--max-output-tokens', process.env.TWIN_NIGHT_MAX_OUTPUT_TOKENS || '4000')) });
  const r = await runNight({ store, dataDir, extractor, maxEvents });
  const ok = r.status === 'done' || r.status === 'already_done';
  // 判断账到期扫描（只读）：只把到期条目写进本次夜班输出，不自动对账、不编造 outcome。
  const today = new Date().toISOString().slice(0, 10);
  const openJ = listJudgments(store, { status: 'open', limit: 500 });
  const dueJ = openJ.filter((j) => j.check_at && String(j.check_at).slice(0, 10) <= today).map((j) => ({ id: j.id, question: j.question, probability: j.probability, check_at: j.check_at }));
  const judgmentDue = { date: today, openCount: openJ.length, dueCount: dueJ.length, due: dueJ, calibration: calibrationSummary(store) };
  console.log(JSON.stringify({ ok, status: r.status, runId: r.runId, stats: r.stats, cost: r.cost || null, reportPath: r.reportPath || null, stagingPath: r.stagingPath || null, judgmentDue }, null, 2));
  if (!ok) process.exitCode = 1;
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e), code: e && e.code || null }));
  process.exitCode = 1;
} finally { try { store?.close(); } catch { /* ignore */ } }
