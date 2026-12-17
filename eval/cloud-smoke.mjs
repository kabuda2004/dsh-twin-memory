#!/usr/bin/env node
/**
 * 真实云端抽取 smoke（需显式 --live，会消耗少量 token 费用）。
 * 只用通用合成事件，不发送任何生产 L0 数据；凭据从环境变量 DEEPSEEK_API_KEY 或本机 DSH .credentials.yaml 读取，绝不打印。
 * 用法：node eval/cloud-smoke.mjs --live [--model deepseek-chat] [--base-url https://api.deepseek.com]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { normalizeDshEvent } from '../lib/capture.mjs';
import { runNight } from '../lib/night.mjs';
import { createCloudExtractor } from '../lib/distill-adapter.mjs';

const args = process.argv.slice(2);
if (!args.includes('--live')) { console.error('拒绝运行：真实调用会消耗 token，必须显式传 --live'); process.exit(2); }
function opt(name, fb) { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fb; }
function loadKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY.trim();
  for (const p of [path.join(process.env.DSH_HOME || 'C:/DS/dsh-home', '.credentials.yaml'), path.join(process.env.DSH_HOME || 'C:/DS/dsh-home', 'profiles', 'web', '.credentials.yaml')]) {
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, 'utf8');
    const m = text.match(/^\s*DEEPSEEK_API_KEY\s*:\s*['"]?([^'"\r\n#]+)['"]?/m);
    if (m && m[1].trim()) return m[1].trim();
  }
  return null;
}
const apiKey = loadKey();
if (!apiKey) { console.error('未找到 DEEPSEEK_API_KEY（环境变量或 DSH .credentials.yaml）'); process.exit(2); }
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-cloud-smoke-'));
let store;
try {
  store = new TwinStore({ dataDir }).open();
  const sess = { id: 'cloud-smoke-synthetic' };
  const nowMs = Date.now();
  const e1 = normalizeDshEvent(sess, { type: 'user/message', seq: 1, time: nowMs - 2000, data: { content: [{ type: 'text', text: '示例约定：每周五晚上做本周复盘，结论写进学习账。' }] } });
  const e2 = normalizeDshEvent(sess, { type: 'assistant/message', seq: 2, time: nowMs - 1000, data: { message: { content: [{ type: 'text', text: '记下了：复盘时间固定在周五晚上。' }] } } });
  store.appendL0(e1); store.appendL0(e2);
  const extractor = createCloudExtractor({ apiKey, model: opt('--model', 'deepseek-chat'), baseUrl: opt('--base-url', 'https://api.deepseek.com'), timeoutMs: 60000, maxInputChars: 4000 });
  const t0 = Date.now();
  const r = await runNight({ store, dataDir, extractor, now: new Date(), maxEvents: 10 });
  const out = { ok: r.status === 'done', status: r.status, elapsedMs: Date.now() - t0, stats: r.stats, cost: r.cost, stagingPath: r.stagingPath ? path.basename(r.stagingPath) : null, report: r.reportPath ? fs.readFileSync(r.reportPath, 'utf8') : null };
  console.log(JSON.stringify(out, null, 2));
  if (r.status !== 'done') process.exitCode = 1;
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e), code: e && e.code || null }, null, 2));
  process.exitCode = 1;
} finally {
  try { store?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
