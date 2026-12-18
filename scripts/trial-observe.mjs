#!/usr/bin/env node
/** A2 多夜观察/trial审计（只读）。用法：node scripts/trial-observe.mjs [--date YYYY-MM-DD] [--days 7] [--data-dir <dir>] [--out <json>] [--md <md>] */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildTrialObservation, renderObservationMarkdown, shanghaiDate } from '../lib/observe.mjs';

const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const dataDir = path.resolve(opt('--data-dir', path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'twin-memory')));
const now = new Date();
const dayArg = opt('--date', shanghaiDate(now));
if (!/^\d{4}-\d{2}-\d{2}$/.test(dayArg)) { console.error('--date 必须是 YYYY-MM-DD'); process.exit(2); }
const days = Number(opt('--days', '7'));
const db = new DatabaseSync(path.join(dataDir, 'twin.sqlite'), { readOnly: true });
try {
  const nowForReport = dayArg === shanghaiDate(now) ? now : new Date(dayArg + 'T23:59:59+08:00');
  const obs = buildTrialObservation(db, { now: nowForReport, days });
  const out = opt('--out', null), mdPath = opt('--md', null);
  if (out) { const p = path.resolve(out); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obs, null, 2) + '\n', 'utf8'); }
  const md = renderObservationMarkdown(obs);
  if (mdPath) { const p = path.resolve(mdPath); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, md, 'utf8'); }
  if (!out && !mdPath) process.stdout.write(md); else console.log(JSON.stringify({ ok: true, generatedAt: obs.generatedAt, window: obs.window, activeNights: obs.nightly.activeNights, autoSelfReviews: obs.selfReviews.autoRunnerCount, json: out ? path.resolve(out) : null, md: mdPath ? path.resolve(mdPath) : null }, null, 2));
} finally { db.close(); }
