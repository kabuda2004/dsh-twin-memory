/**
 * L1 事实对账（M3-3）：候选 → facts（去重/冲突挂审/不删）。
 * 规则：
 *  - 同 (subject,predicate,object) 已有任意状态记录 → duplicate，不重复插；
 *  - 同 (subject,predicate) 有 active 但 object 不同 → 新候选以 disputed 入库（保留），旧 active 不动，写 review_queue 待 Owner 裁决；
 *  - 无冲突 → active；全部证据 source_refs 必须存在（调用方已校验）。
 */
import { createHash } from 'node:crypto';
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase().normalize('NFC');
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
export const factIdOf = (c) => 'fact-' + sha(`${norm(c.subject)}|${norm(c.predicate)}|${norm(c.object)}`).slice(0, 20);

export function reconcileFacts(store, candidates, { now = new Date(), runId = null } = {}) {
  const db = store.db;
  const stats = { candidates: 0, inserted: 0, duplicates: 0, conflicts: 0, reviewQueued: 0, skippedInvalid: 0 };
  const nowIso = now.toISOString();
  const getExact = db.prepare('SELECT id FROM facts WHERE lower(subject)=? AND lower(predicate)=? AND lower(object)=? LIMIT 1');
  const getActives = db.prepare("SELECT id, subject, predicate, object, source_refs FROM facts WHERE lower(subject)=? AND lower(predicate)=? AND status='active'");
  const insertFact = db.prepare(`INSERT INTO facts(id,subject,predicate,object,valid_from,valid_to,recorded_at,evidence_level,confidence,source_refs,status,tags,created_by,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertReview = db.prepare(`INSERT OR IGNORE INTO review_queue(id,created_at,kind,ref_id,summary,payload_json,status) VALUES (?,?,?,?,?,?, 'open')`);

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const c of candidates || []) {
      stats.candidates += 1;
      if (!c || !norm(c.subject) || !norm(c.predicate) || !norm(c.object) || !Array.isArray(c.source_refs) || c.source_refs.length === 0) { stats.skippedInvalid += 1; continue; }
      const s = String(c.subject).trim(), p = String(c.predicate).trim(), o = String(c.object).trim();
      if (getExact.get(norm(s), norm(p), norm(o))) { stats.duplicates += 1; continue; }
      const actives = getActives.all(norm(s), norm(p));
      const conflict = actives.length > 0 && actives.some((f) => norm(f.object) !== norm(o));
      const id = factIdOf({ subject: s, predicate: p, object: o });
      const status = conflict ? 'disputed' : 'active';
      const tags = Array.isArray(c.tags) ? [...new Set(c.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 12) : [];
      insertFact.run(id, s, p, o, c.valid_from || null, c.valid_to || null, c.recorded_at || nowIso, c.evidence_level || 'inferred', Number.isFinite(Number(c.confidence)) ? Number(c.confidence) : null, JSON.stringify(c.source_refs.map(String)), status, JSON.stringify(tags), runId ? `night:${runId}` : 'night-shift', nowIso);
      if (conflict) {
        stats.conflicts += 1;
        const rid = 'review-' + sha(`${id}|${actives.map((a) => a.id).join(',')}`).slice(0, 16);
        const payload = { kind: 'fact_conflict', newFactId: id, conflictingActive: actives.map((a) => ({ id: a.id, object: a.object, source_refs: JSON.parse(a.source_refs || '[]') })), candidate: { subject: s, predicate: p, object: o, source_refs: c.source_refs, confidence: c.confidence ?? null } };
        const r = insertReview.run(rid, nowIso, 'fact_conflict', id, `事实冲突待裁决：${s} / ${p}（新：${o.slice(0, 80)}）`, JSON.stringify(payload));
        if (r.changes > 0) stats.reviewQueued += 1;
      } else stats.inserted += 1;
    }
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw e; }
  return stats;
}

export function listFacts(store, { status = null, limit = 50 } = {}) {
  const db = store.db;
  const rows = status ? db.prepare('SELECT * FROM facts WHERE status = ? ORDER BY recorded_at DESC, id LIMIT ?').all(status, limit) : db.prepare('SELECT * FROM facts ORDER BY recorded_at DESC, id LIMIT ?').all(limit);
  return rows.map((r) => ({ ...r, source_refs: JSON.parse(r.source_refs || '[]'), tags: JSON.parse(r.tags || '[]') }));
}
