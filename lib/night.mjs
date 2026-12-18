/**
 * 夜班 worker 核心（M3-1）：单实例文件锁 + 日运行记录 + rowid 断点 + 可注入抽取器。
 * 范围声明：本模块只负责「安全地跑一班、断点续跑、留下抽取候选」；
 * 真实云端抽取适配器（M3-2）与事实对账（M3-3）尚未接入——没有 extractor 时只记 partial，不推进断点、不伪造事实。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { localDateStamp } from './capture.mjs';
import { reconcileFacts } from './facts.mjs';
import { writeNightReport } from './night-report.mjs';

const LOCK_TTL_MS = 6 * 3600 * 1000;
const ELIGIBLE_SQL = `SELECT rowid AS rid, event_id, session_id, seq, time_ms, type, role, text, meta_json
  FROM l0_events WHERE rowid > ? AND type IN ('user/message','assistant/message','import/markdown')
  AND role IN ('user','assistant','document')
  AND session_id NOT IN ('session-c361f9ec-e78f-4a36-8432-6a3ee6bba129','session-e70193a6-428b-4bca-bc7c-543ef479ccc2') ORDER BY rowid ASC LIMIT ?`;

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

export function acquireNightLock(dataDir, { now = new Date(), ttlMs = LOCK_TTL_MS } = {}) {
  const stateDir = path.join(dataDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const lockPath = path.join(stateDir, 'night.lock');
  const token = randomUUID();
  const payload = JSON.stringify({ token, pid: process.pid, startedAt: now.toISOString() });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try { fs.writeFileSync(fd, payload, 'utf8'); } finally { fs.closeSync(fd); }
      return {
        lockPath, token, acquired: true,
        release() {
          try {
            const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
            if (cur.token === token) fs.unlinkSync(lockPath);
          } catch { /* 已被清理或损坏：不再动 */ }
        },
      };
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      let cur = null;
      try { cur = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { cur = null; }
      const ageMs = cur && cur.startedAt ? now.getTime() - Date.parse(cur.startedAt) : Infinity;
      const alive = cur ? pidAlive(cur.pid) : false;
      const stale = !cur || !alive || ageMs > ttlMs;
      if (!stale) { const err = new Error('夜班已在运行（night.lock 被活进程持有）'); err.code = 'NIGHT_LOCKED'; err.lockPath = lockPath; throw err; }
      try { fs.unlinkSync(lockPath); } catch { /* 竞争清理即可 */ }
    }
  }
  const err = new Error('无法取得夜班锁（并发竞争）'); err.code = 'NIGHT_LOCKED'; throw err;
}

export function previewNight(store, { limit = 500 } = {}) {
  const last = Number(store.getMeta('night.last_rowid') || 0);
  const rows = store.db.prepare('SELECT rowid AS rid FROM l0_events WHERE rowid > ? AND type IN (\'user/message\',\'assistant/message\',\'import/markdown\') AND role IN (\'user\',\'assistant\',\'document\') ORDER BY rowid ASC LIMIT ?').all(last, limit);
  return { lastRowid: last, pendingInWindow: rows.length, maxRowid: rows.length ? rows[rows.length - 1].rid : last, limited: rows.length === limit };
}

function upsertRun(store, run, fields) {
  const db = store.db;
  const cur = db.prepare('SELECT * FROM night_runs WHERE id = ?').get(run.id);
  const bm = /-b(\d+)$/.exec(run.id || '');
  const storedRunDate = bm ? `${run.runDate}#b${bm[1]}` : run.runDate; // 兼容历史 UNIQUE(run_date)：补批行用带批次后缀的日期键
  if (!cur) {
    db.prepare(`INSERT INTO night_runs(id,run_date,started_at,finished_at,status,phases_json,stats_json,cost_json,report_path,error)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(run.id, storedRunDate, fields.started_at, fields.finished_at ?? null, fields.status, fields.phases_json, fields.stats_json, fields.cost_json ?? '{}', fields.report_path ?? null, fields.error ?? null);
  } else {
    db.prepare(`UPDATE night_runs SET started_at=?, finished_at=?, status=?, phases_json=?, stats_json=?, cost_json=?, report_path=?, error=? WHERE id=?`)
      .run(fields.started_at, fields.finished_at ?? null, fields.status, fields.phases_json, fields.stats_json, fields.cost_json ?? cur.cost_json ?? '{}', fields.report_path ?? cur.report_path ?? null, fields.error ?? null, run.id);
  }
}

/**
 * 跑一晚（幂等：同一本地日期只成功一次；失败可重试；断点只在抽取成功后推进）。
 * @param {{store:any, dataDir:string, now?:Date, extractor?:{name:string, extract:Function}, maxEvents?:number}} opts
 */
export async function runNight(opts) {
  const { store, dataDir } = opts;
  const now = opts.now || new Date();
  const runDate = localDateStamp(now.getTime());
  const batch = Math.max(0, Number(opts.batch) || 0);
  const runId = batch > 0 ? `night-${runDate}-b${batch}` : `night-${runDate}`;
  const maxEvents = Math.max(1, Math.min(2000, Number(opts.maxEvents) || 200));
  const existing = batch > 0 ? store.db.prepare('SELECT * FROM night_runs WHERE id = ?').get(runId) : store.db.prepare('SELECT * FROM night_runs WHERE run_date = ?').get(runDate);
  if (existing && existing.status === 'done') return { status: 'already_done', runDate, runId, stats: JSON.parse(existing.stats_json || '{}') };

  const lock = acquireNightLock(dataDir, { now });
  const startedAt = now.toISOString();
  const phases = { extract: 'running' };
  try {
    upsertRun(store, { id: runId, runDate }, { started_at: startedAt, status: 'running', phases_json: JSON.stringify(phases), stats_json: '{}' });
    const last = Number(store.getMeta('night.last_rowid') || 0);
    const events = store.db.prepare(ELIGIBLE_SQL).all(last, maxEvents);
    if (events.length === 0) {
      const stats = { last_rowid: last, candidates: 0, facts_candidates: 0, extractor: opts.extractor?.name || null };
      upsertRun(store, { id: runId, runDate }, { started_at: startedAt, finished_at: new Date().toISOString(), status: 'done', phases_json: JSON.stringify({ extract: 'empty' }), stats_json: JSON.stringify(stats) });
      return { status: 'done', runDate, runId, stats, empty: true };
    }
    if (!opts.extractor || typeof opts.extractor.extract !== 'function') {
      const stats = { last_rowid: last, candidates: events.length, facts_candidates: 0, extractor: null, awaiting: 'M3-2 cloud extractor adapter' };
      upsertRun(store, { id: runId, runDate }, { started_at: startedAt, finished_at: new Date().toISOString(), status: 'partial', phases_json: JSON.stringify({ extract: 'pending_adapter' }), stats_json: JSON.stringify(stats) });
      return { status: 'partial', runDate, runId, stats };
    }
    const result = await opts.extractor.extract({ events: events.map((e) => ({ rowid: e.rid, eventId: e.event_id, sessionId: e.session_id, timeMs: e.time_ms, type: e.type, role: e.role, text: e.text, meta: (() => { try { return JSON.parse(e.meta_json || '{}'); } catch { return {}; } })() })), runDate, now });
    if (!result || !Array.isArray(result.facts)) throw new Error('extractor 返回格式非法：缺少 facts 数组');
    // 原始抽取候选先原子落盘（派生区），再推进断点——崩溃在两者之间时重跑可幂等覆盖同一文件
    const runDir = path.join(dataDir, 'night', 'staging');
    fs.mkdirSync(runDir, { recursive: true });
    const stagePath = path.join(runDir, `${runId}.json`);
    const tmp = stagePath + '.tmp-' + process.pid;
    const payload = { runDate, runId, createdAt: new Date().toISOString(), extractor: opts.extractor.name || 'unnamed', fromRowid: last, toRowid: events[events.length - 1].rid, eventIds: events.map((e) => e.event_id), facts: result.facts };
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, stagePath);
    // L1 对账：候选事实入库（重复跳过、冲突记 disputed + review_queue、不删旧）
    const recon = reconcileFacts(store, result.facts, { now, runId });
    const stats = { from_rowid: last, last_rowid: payload.toRowid, candidates: events.length, facts_candidates: result.facts.length, extractor: payload.extractor, staging_path: stagePath, reconcile: recon };
    const cost = { usage: result.usage || null, model: result.model || payload.extractor, redactions: Number.isFinite(result.redactions) ? result.redactions : null, dropped: Number.isFinite(result.dropped) ? result.dropped : null };
    store.setMeta('night.last_rowid', String(payload.toRowid));
    upsertRun(store, { id: runId, runDate }, { started_at: startedAt, finished_at: new Date().toISOString(), status: 'done', phases_json: JSON.stringify({ extract: 'staged', reconcile: 'done' }), stats_json: JSON.stringify(stats), cost_json: JSON.stringify(cost), report_path: stagePath });
    let reportPath = null;
    try { reportPath = writeNightReport(store, dataDir, runId).path; } catch { /* 报告失败不影响已成功的事实入库 */ }
    return { status: 'done', runDate, runId, stats, stagingPath: stagePath, reportPath, cost };
  } catch (e) {
    try {
      upsertRun(store, { id: runId, runDate }, { started_at: startedAt, finished_at: new Date().toISOString(), status: 'failed', phases_json: JSON.stringify({ extract: 'failed' }), stats_json: JSON.stringify({ last_rowid: Number(store.getMeta('night.last_rowid') || 0), extractor: opts.extractor?.name || null }), error: String(e && e.message ? e.message : e) });
      try { writeNightReport(store, dataDir, runId); } catch { /* 报告失败不掩盖原始错误 */ }
    } catch { /* 保留原始错误 */ }
    throw e;
  } finally {
    lock.release();
  }
}
