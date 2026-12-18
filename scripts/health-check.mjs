#!/usr/bin/env node
/** 只读健康巡检：不修改任何数据；exit 0=健康（允许 inSync=false 时给出警告？不——inSync=false 视为需重建，exit 1）。 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = process.argv.includes('--data-dir') ? process.argv[process.argv.indexOf('--data-dir') + 1] : (process.env.TWIN_DATA_DIR || 'C:/DS/dsh-home/twin-memory');
const dbPath = path.join(dataDir, 'twin.sqlite');
const out = { ok: false, dataDir, checkedAt: new Date().toISOString(), warnings: [] };
let db;
try {
  if (!fs.existsSync(dbPath)) throw new Error('twin.sqlite 不存在');
  db = new DatabaseSync(dbPath, { readOnly: true });
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const integrity = one('PRAGMA integrity_check').integrity_check;
  const l0 = one('SELECT COUNT(1) c FROM l0_events').c;
  let fts = null; try { fts = one('SELECT COUNT(1) c FROM l0_fts').c; } catch { out.warnings.push('l0_fts 表不可读'); }
  out.integrity = integrity; out.l0 = l0; out.fts = fts; out.inSync = fts === l0;
  const lastNight = one('SELECT id,status,stats_json,cost_json,error,started_at,finished_at FROM night_runs ORDER BY started_at DESC LIMIT 1');
  if (lastNight) { let cost = null; try { cost = JSON.parse(lastNight.cost_json || 'null'); } catch { /* ignore */ } out.lastNight = { id: lastNight.id, status: lastNight.status, error: lastNight.error, startedAt: lastNight.started_at, finishedAt: lastNight.finished_at, usage: cost?.usage || null, model: cost?.model || null }; }
  out.facts = { total: one('SELECT COUNT(1) c FROM facts').c, active: one("SELECT COUNT(1) c FROM facts WHERE status='active'").c, disputed: one("SELECT COUNT(1) c FROM facts WHERE status='disputed'").c };
  out.reviewOpen = one("SELECT COUNT(1) c FROM review_queue WHERE status='open'").c;
  out.ledgers = { learningCards: one('SELECT COUNT(1) c FROM learning_cards').c, judgments: one('SELECT COUNT(1) c FROM judgments').c, selfReviews: one('SELECT COUNT(1) c FROM self_reviews').c, evolutionLogs: one('SELECT COUNT(1) c FROM evolution_log').c, profileVersions: one('SELECT COUNT(1) c FROM profile_versions').c };
  if (integrity !== 'ok') out.warnings.push('sqlite integrity_check 未通过');
  if (!out.inSync) out.warnings.push(`L0=${l0} 与 FTS=${fts} 不一致，需重建索引（CLI reindex）`);
  if (lastNight && lastNight.status === 'failed') out.warnings.push(`最近夜班失败：${lastNight.error || '未知错误'}`);
  out.ok = integrity === 'ok' && out.inSync === true;
  console.log(JSON.stringify(out, null, 2));
  if (!out.ok) process.exitCode = 1;
} catch (e) {
  out.error = e && e.message ? e.message : String(e); console.error(JSON.stringify(out, null, 2)); process.exitCode = 1;
} finally { try { db?.close(); } catch { /* ignore */ } }
