/**
 * L2 版本化画像（M4-5）：自动蒸馏/月度整理只能产出 draft 并算 diff；Owner 确认才 confirmed；
 * 新版本确认时旧 confirmed 标 superseded（保留旧版，不删）。身份/价值观内核同样只能由 Owner 批准。
 */
import { randomUUID } from 'node:crypto';
const parse = (s, fb) => { try { return JSON.parse(s ?? ''); } catch { return fb; } };
export function diffLines(prev, next) {
  const a = String(prev ?? '').split(/\r?\n/).map((l) => l.trimEnd());
  const b = String(next ?? '').split(/\r?\n/).map((l) => l.trimEnd());
  const sa = new Set(a); const sb = new Set(b);
  const removed = a.filter((l) => l && !sb.has(l)).map((l) => '- ' + l);
  const added = b.filter((l) => l && !sa.has(l)).map((l) => '+ ' + l);
  if (!removed.length && !added.length) return '（无行级变化）';
  return [...removed, ...added].join('\n');
}
export function createProfileDraft(store, input = {}, { now = new Date() } = {}) {
  const profile = String(input.profile ?? '').trim(); const version = String(input.version ?? '').trim(); const snapshot = String(input.snapshot_md ?? '').trim();
  if (!profile) throw new Error('profile 必填'); if (!version) throw new Error('version 必填'); if (!snapshot) throw new Error('snapshot_md 必填');
  const db = store.db;
  if (db.prepare('SELECT 1 FROM profile_versions WHERE profile=? AND version=?').get(profile, version)) throw new Error('该画像版本已存在（版本号不可覆盖）');
  const prev = db.prepare("SELECT snapshot_md, version FROM profile_versions WHERE profile=? AND status IN ('confirmed','superseded') ORDER BY created_at DESC, rowid DESC LIMIT 1").get(profile) || db.prepare('SELECT snapshot_md, version FROM profile_versions WHERE profile=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(profile);
  const diff = prev ? diffLines(prev.snapshot_md, snapshot) : '（首版，无前一版本可比）';
  const id = input.id || `profile-${randomUUID()}`; const at = now.toISOString();
  db.prepare(`INSERT INTO profile_versions(id,profile,version,created_at,snapshot_md,diff_md,status,approved_by,source_refs) VALUES (?,?,?,?,?,?, 'draft', NULL, ?)`).run(id, profile, version, at, snapshot, diff, JSON.stringify(input.source_refs ?? []));
  return getProfileVersion(store, id);
}
export function getProfileVersion(store, id) {
  const r = store.db.prepare('SELECT * FROM profile_versions WHERE id=?').get(id); if (!r) return null;
  return { ...r, source_refs: parse(r.source_refs, []) };
}
export function confirmProfileVersion(store, id, { approvedBy = null, now = new Date(), ownerName = 'Owner' } = {}) {
  if (!(typeof approvedBy === 'string' && approvedBy.trim().toLowerCase() === String(ownerName || 'Owner').trim().toLowerCase())) { const e = new Error(`画像版本只能由 ${ownerName} 确认（approvedBy=${ownerName}）`); e.code = 'AUTH_REQUIRED'; throw e; }
  const cur = getProfileVersion(store, id); if (!cur) throw new Error('画像版本不存在');
  if (cur.status !== 'draft') throw new Error(`只有 draft 可以确认（当前 ${cur.status}）`);
  const at = now.toISOString(); const db = store.db;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("UPDATE profile_versions SET status='superseded', approved_by=? WHERE profile=? AND status='confirmed'").run(ownerName, cur.profile);
    db.prepare("UPDATE profile_versions SET status='confirmed', approved_by=? WHERE id=?").run(ownerName, id);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw e; }
  return getProfileVersion(store, id);
}
export function rejectProfileDraft(store, id) {
  const r = store.db.prepare("UPDATE profile_versions SET status='rejected' WHERE id=? AND status='draft'").run(id);
  if (r.changes === 0) throw new Error('只有 draft 可拒绝');
  return getProfileVersion(store, id);
}
export function listProfileVersions(store, { profile = null, status = null, limit = 50 } = {}) {
  const cond = []; const args = [];
  if (profile) { cond.push('profile=?'); args.push(profile); }
  if (status) { cond.push('status=?'); args.push(status); }
  const sql = `SELECT * FROM profile_versions ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
  return store.db.prepare(sql).all(...args, limit).map((r) => ({ ...r, source_refs: parse(r.source_refs, []) }));
}
export function getActiveProfile(store, profile) {
  const r = store.db.prepare("SELECT * FROM profile_versions WHERE profile=? AND status='confirmed' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(profile);
  return r ? { ...r, source_refs: parse(r.source_refs, []) } : null;
}

/** 一键回滚：把曾经 confirmed 的旧版本重新设为 confirmed（当前 confirmed 降为 superseded）；旧版本快照本身不可改，必须 owner 批准。 */
export function rollbackProfileVersion(store, profile, toVersionId, { approvedBy = null, now = new Date(), ownerName = 'Owner' } = {}) {
  if (!(typeof approvedBy === 'string' && approvedBy.trim().toLowerCase() === String(ownerName || 'Owner').trim().toLowerCase())) { const e = new Error(`画像回滚只能由 ${ownerName} 批准（approvedBy=${ownerName}）`); e.code = 'AUTH_REQUIRED'; throw e; }
  const target = getProfileVersion(store, toVersionId);
  if (!target || target.profile !== profile) throw new Error('目标画像版本不存在或不属于该画像');
  if (!['confirmed', 'superseded'].includes(target.status)) throw new Error(`只能回滚到曾经确认过的版本（当前 ${target.status}）`);
  const at = now.toISOString(); const db = store.db;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("UPDATE profile_versions SET status='superseded' WHERE profile=? AND status='confirmed' AND id<>?").run(profile, toVersionId);
    db.prepare("UPDATE profile_versions SET status='confirmed', approved_by=? WHERE id=?").run(ownerName, toVersionId);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw e; }
  return getProfileVersion(store, toVersionId);
}
