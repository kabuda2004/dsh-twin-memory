/**
 * L3 派生索引重建（M3-4 余项）：L0 原文是唯一真相；FTS 索引可整表重建。
 * 重建在事务内完成，失败回滚（旧索引保持）；不改 l0_events / l0 JSONL。
 */
export function rebuildIndexes(store, { now = new Date() } = {}) {
  const db = store.db;
  const l0Events = db.prepare('SELECT COUNT(*) AS c FROM l0_events').get().c;
  const at = now.toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM l0_fts');
    db.prepare('INSERT INTO l0_fts(event_id, content) SELECT event_id, text FROM l0_events').run();
    try { db.exec("INSERT INTO l0_fts(l0_fts) VALUES('optimize')"); } catch { /* optimize 失败不影响索引内容 */ }
    const indexed = db.prepare('SELECT COUNT(*) AS c FROM l0_fts').get().c;
    db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('l3.last_rebuild_at', ?)").run(at);
    db.exec('COMMIT');
    return { ok: true, l0Events, indexed, rebuiltAt: at };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}

export function indexStatus(store) {
  const db = store.db;
  const l0Events = db.prepare('SELECT COUNT(*) AS c FROM l0_events').get().c;
  const indexed = db.prepare('SELECT COUNT(*) AS c FROM l0_fts').get().c;
  return { l0Events, indexed, inSync: l0Events === indexed, lastRebuildAt: store.getMeta('l3.last_rebuild_at') };
}
