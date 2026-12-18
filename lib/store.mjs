/**
 * TwinStore —— 双身长期记忆体的本地持久层（v0）。
 * 零第三方依赖：只用 Node 24 内置 node:sqlite（WAL）、node:fs、node:crypto。
 *
 * 真源策略（见 docs/DESIGN-CHARTER.md）：
 *   - l0/events/YYYY-MM-DD.jsonl ：追加式原件投影（只增不改）
 *   - twin.sqlite                 ：结构化查询/索引/各账本（WAL）
 *   - l0_fts                      ：可重建检索索引（trigram；中文 2 字靠 LIKE 兜底）
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { localDateStamp } from './capture.mjs';
import { searchL0 } from './search.mjs';

export const SCHEMA_VERSION = 1;

const DDL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS l0_events (
  event_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER,
  time_ms INTEGER NOT NULL,
  type TEXT NOT NULL,
  role TEXT,
  text TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  redacted INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_l0_session_seq ON l0_events(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_l0_time ON l0_events(time_ms);

CREATE VIRTUAL TABLE IF NOT EXISTS l0_fts USING fts5(
  content,
  event_id UNINDEXED,
  tokenize='trigram'
);

-- L1 时序事实卡片
CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  subject TEXT,
  predicate TEXT,
  object TEXT,
  valid_from TEXT,
  valid_to TEXT,
  recorded_at TEXT NOT NULL,
  evidence_level TEXT NOT NULL DEFAULT 'inferred'
    CHECK (evidence_level IN ('verbatim','observed','inferred','confirmed')),
  confidence REAL,
  source_refs TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','superseded','disputed','archived')),
  tags TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL DEFAULT 'night-shift',
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_facts_status ON facts(status);
CREATE INDEX IF NOT EXISTS idx_facts_subject ON facts(subject);

-- 学习账
CREATE TABLE IF NOT EXISTS learning_cards (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  old_view TEXT,
  new_evidence TEXT,
  new_view TEXT NOT NULL,
  confidence REAL,
  behavior_change TEXT,
  verify_method TEXT,
  verify_status TEXT NOT NULL DEFAULT 'pending',
  source_refs TEXT NOT NULL DEFAULT '[]',
  week TEXT,
  updated_at TEXT
);

-- 判断账
CREATE TABLE IF NOT EXISTS judgments (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  question TEXT NOT NULL,
  advice TEXT,
  alternatives TEXT,
  assumptions TEXT,
  probability REAL,
  disconfirmers TEXT,
  counter_argument TEXT,
  check_at TEXT,
  outcome TEXT,
  score REAL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','void')),
  lesson_id TEXT,
  source_refs TEXT NOT NULL DEFAULT '[]',
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_judgments_status ON judgments(status);

-- 自省账（无限三问 / 周 / 月 / 季回顾）
CREATE TABLE IF NOT EXISTS self_reviews (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('daily','weekly','monthly','quarterly')),
  content_md TEXT NOT NULL,
  authored_by TEXT NOT NULL DEFAULT 'infinite',
  created_at TEXT NOT NULL,
  source_refs TEXT NOT NULL DEFAULT '[]',
  UNIQUE(date, kind)
);

-- 进化账
CREATE TABLE IF NOT EXISTS evolution_log (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  layer INTEGER NOT NULL CHECK (layer IN (0,1,2)),
  title TEXT NOT NULL,
  observation TEXT,
  proposal TEXT,
  test_plan TEXT,
  result TEXT,
  status TEXT NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed','trial','adopted','rejected','rolled_back')),
  version TEXT,
  rollback_ref TEXT,
  approved_by TEXT,
  updated_at TEXT
);

-- 画像版本（Owner / self / core 等）
CREATE TABLE IF NOT EXISTS profile_versions (
  id TEXT PRIMARY KEY,
  profile TEXT NOT NULL,
  version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  snapshot_md TEXT NOT NULL,
  diff_md TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','superseded','rejected')),
  approved_by TEXT,
  source_refs TEXT NOT NULL DEFAULT '[]',
  UNIQUE(profile, version)
);

-- 夜班运行记录
CREATE TABLE IF NOT EXISTS night_runs (
  id TEXT PRIMARY KEY,
  run_date TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','partial','failed')),
  phases_json TEXT NOT NULL DEFAULT '{}',
  stats_json TEXT NOT NULL DEFAULT '{}',
  cost_json TEXT NOT NULL DEFAULT '{}',
  report_path TEXT,
  error TEXT,
  UNIQUE(run_date)
);

-- 待审/待确认队列（冲突、画像变更建议、低置信候选…）
CREATE TABLE IF NOT EXISTS review_queue (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_id TEXT,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved','rejected','deferred')),
  resolved_at TEXT,
  resolution TEXT
);
`;

export class TwinStore {
  /**
   * @param {{dataDir:string}} opts
   */
  constructor({ dataDir }) {
    if (!dataDir || typeof dataDir !== 'string') throw new Error('TwinStore: dataDir is required');
    this.dataDir = path.resolve(dataDir);
    this.dbPath = path.join(this.dataDir, 'twin.sqlite');
    this.l0Dir = path.join(this.dataDir, 'l0', 'events');
    this.db = null;
  }

  open() {
    fs.mkdirSync(this.l0Dir, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    try {
      this.#migrate();
    } catch (error) {
      // 版本闸门等失败时必须释放句柄（Windows 下不释放会锁住文件）
      try { this.db.close(); } catch { /* noop */ }
      this.db = null;
      throw error;
    }
    return this;
  }

  close() {
    if (this.db) { try { this.db.close(); } catch { /* noop */ } this.db = null; }
  }

  #migrate() {
    this.db.exec(DDL);
    const cur = this.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get();
    if (!cur) {
      this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
      this.db.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES ('created_at', ?)").run(new Date().toISOString());
    } else if (Number(cur.value) > SCHEMA_VERSION) {
      throw new Error(`TwinStore: data schema ${cur.value} is newer than this code (${SCHEMA_VERSION})`);
    }
  }

  #requireDb() {
    if (!this.db) throw new Error('TwinStore: call open() first');
    return this.db;
  }

  /**
   * 追加一条 L0 记录（幂等：event_id 重复则忽略）。
   * @returns {{inserted:boolean}}
   */
  appendL0(rec) {
    const db = this.#requireDb();
    const res = db.prepare(`INSERT OR IGNORE INTO l0_events
      (event_id,session_id,seq,time_ms,type,role,text,meta_json,redacted,content_hash,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      rec.eventId, rec.sessionId, rec.seq ?? null, rec.timeMs, rec.type, rec.role ?? null,
      rec.text, JSON.stringify(rec.meta ?? {}), rec.redacted ? 1 : 0, rec.contentHash, rec.createdAt,
    );
    const inserted = Number(res.changes) > 0;
    if (inserted) {
      db.prepare('INSERT INTO l0_fts(event_id, content) VALUES (?, ?)').run(rec.eventId, rec.text);
      // JSONL 追加投影（只增不改）；失败不阻塞 SQLite 主栈，但写进 stderr 便于巡检
      try {
        const date = rec.localDate || localDateStamp(rec.timeMs);
        const line = JSON.stringify({
          event_id: rec.eventId, session_id: rec.sessionId, seq: rec.seq ?? null,
          time_ms: rec.timeMs, type: rec.type, role: rec.role ?? null, text: rec.text,
          meta: rec.meta ?? {}, redacted: !!rec.redacted, content_hash: rec.contentHash,
          created_at: rec.createdAt,
        });
        fs.appendFileSync(path.join(this.l0Dir, `${date}.jsonl`), line + '\n', 'utf8');
      } catch (e) {
        console.error('[twin-memory] append JSONL failed:', e.message);
      }
    }
    return { inserted };
  }

  countL0() {
    return this.#requireDb().prepare('SELECT count(*) AS c FROM l0_events').get().c;
  }

  getL0(eventId) {
    return this.#requireDb().prepare('SELECT * FROM l0_events WHERE event_id = ?').get(eventId) || null;
  }

  /** L0 本地检索（M2-1）：FTS5 trigram + 短词 LIKE 兜底 + 轻量重排。 */
  searchL0(opts = {}) {
    return searchL0(this.#requireDb(), opts);
  }

  /**
   * 展开一条 L0 原文 + 同会话邻接窗口（用于 twin_expand 溯源）。
   * @returns {null | {target: object, neighbors: object[]}}
   */
  getL0Context(eventId, { neighbors = 0 } = {}) {
    const db = this.#requireDb();
    const target = this.getL0(eventId);
    if (!target) return null;
    let rows = [target];
    const n = Math.max(0, Math.min(5, Number(neighbors) || 0));
    if (n > 0 && target.seq !== null && target.seq !== undefined) {
      rows = db.prepare(`SELECT * FROM l0_events WHERE session_id = ? AND seq BETWEEN ? AND ? ORDER BY seq ASC, time_ms ASC`)
        .all(target.session_id, target.seq - n, target.seq + n);
    }
    const parse = (r) => {
      let meta = {};
      try { meta = JSON.parse(r.meta_json || '{}'); } catch { /* ignore */ }
      return {
        eventId: r.event_id, sessionId: r.session_id, seq: r.seq, timeMs: r.time_ms,
        time: new Date(r.time_ms).toISOString(), type: r.type, role: r.role, text: r.text,
        meta, redacted: !!r.redacted, contentHash: r.content_hash,
      };
    };
    return { target: parse(target), neighbors: rows.filter((r) => r.event_id !== target.event_id).map(parse) };
  }

  listL0({ sessionId, sinceMs, untilMs, limit = 100 } = {}) {
    const db = this.#requireDb();
    const where = [];
    const args = [];
    if (sessionId) { where.push('session_id = ?'); args.push(sessionId); }
    if (Number.isFinite(sinceMs)) { where.push('time_ms >= ?'); args.push(sinceMs); }
    if (Number.isFinite(untilMs)) { where.push('time_ms <= ?'); args.push(untilMs); }
    const sql = `SELECT event_id, session_id, seq, time_ms, type, role, substr(text,1,200) AS preview, redacted, created_at
      FROM l0_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY time_ms ASC LIMIT ?`;
    args.push(Math.max(1, Math.min(1000, limit)));
    return db.prepare(sql).all(...args);
  }

  getMeta(key) {
    const r = this.#requireDb().prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return r ? r.value : null;
  }

  setMeta(key, value) {
    this.#requireDb().prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?, ?)').run(key, String(value));
  }

  stats() {
    const db = this.#requireDb();
    const count = (t) => db.prepare(`SELECT count(*) AS c FROM ${t}`).get().c;
    return {
      schemaVersion: Number(this.getMeta('schema_version') || 0),
      dbPath: this.dbPath,
      l0Events: count('l0_events'),
      facts: count('facts'),
      learningCards: count('learning_cards'),
      judgments: count('judgments'),
      selfReviews: count('self_reviews'),
      evolutionLog: count('evolution_log'),
      profileVersions: count('profile_versions'),
      nightRuns: count('night_runs'),
      reviewQueue: count('review_queue'),
      dbBytes: fs.existsSync(this.dbPath) ? fs.statSync(this.dbPath).size : 0,
    };
  }
}

export function sha256Hex(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}
