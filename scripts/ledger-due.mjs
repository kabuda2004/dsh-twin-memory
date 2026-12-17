#!/usr/bin/env node
/** 判断账到期扫描（只读；供夜班/节律任务调用）。到期不自动对账，只输出聚合提醒素材。
 * 用法：node scripts/ledger-due.mjs [--data-dir <dir>] [--date YYYY-MM-DD] [--json]
 * 退出码：恒 0（除非脚本自身异常）；无到期输出 NO_DUE_JUDGMENTS。
 */
import path from 'node:path';
import os from 'node:os';
import { TwinStore } from '../lib/store.mjs';
import { listJudgments, calibrationSummary } from '../lib/ledgers.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const dataDir = path.resolve(opt('--data-dir', path.join(dshHome, 'twin-memory')));
const today = opt('--date', new Date().toISOString().slice(0, 10));
const store = new TwinStore({ dataDir }).open();
let open = [], cal;
try { open = listJudgments(store, { status: 'open', limit: 500 }); cal = calibrationSummary(store); } finally { store.close(); }
const norm = (s) => String(s ?? '').slice(0, 10);
const due = open.filter((j) => j.check_at && norm(j.check_at) <= today);
const overdue = due.filter((j) => norm(j.check_at) < today);
const result = { date: today, openCount: open.length, dueCount: due.length, overdueCount: overdue.length, calibration: cal, due: due.map((j) => ({ id: j.id, question: j.question, probability: j.probability, check_at: j.check_at, overdue: norm(j.check_at) < today })) };
if (args.includes('--json')) console.log(JSON.stringify(result, null, 2));
else if (due.length === 0) console.log('NO_DUE_JUDGMENTS · 判断账今日无到期/逾期条目（open=' + open.length + '，已校准 n=' + cal.n + '）');
else { console.log('⏰ 判断账到期提醒（' + today + '）：' + due.length + ' 条待对账（逾期 ' + overdue.length + '）'); for (const d of result.due) console.log('- [' + d.id + '] ' + d.question + '（当时概率 ' + d.probability + '，check_at ' + d.check_at + (d.overdue ? '，已逾期' : '') + '）'); console.log('请无限据证据复核：可客观验证的自行对账，涉及 Owner 决定的须本人确认 outcome。'); }
