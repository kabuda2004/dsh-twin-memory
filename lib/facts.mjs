/**
 * L1 事实对账（M3-3）：候选 → facts（去重/冲突挂审/不删）。
 * 规则：
 *  - 同 (subject,predicate,object) 已有任意状态记录 → duplicate，不重复插；
 *  - 同 (subject,predicate) 有 active 但 object 不同 → 新候选以 disputed 入库（保留），旧 active 不动，写 review_queue 待 Owner 裁决；
 *  - 无冲突 → active；全部证据 source_refs 必须存在（调用方已校验）。
 */
import { createHash } from 'node:crypto';
import { SYNONYM_GROUPS } from './synonyms.mjs';
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase().normalize('NFC');
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
export const factIdOf = (c) => 'fact-' + sha(`${norm(c.subject)}|${norm(c.predicate)}|${norm(c.object)}`).slice(0, 20);

export function reconcileFacts(store, candidates, { now = new Date(), runId = null } = {}) {
  const db = store.db;
  // 多值/可重复谓词：同 subject+predicate 不同 object 是不同发现，不构成互斥冲突（p5-12 质量修）
  const MULTI_VALUED_PREDICATES = new Set(['发现', '记录', '完成', '学习', '计划', '决定', '进展', '备注', '风险', '问题', '日志', '测试', '实验', '输出', '总结', '反馈', '要点', '禁止使用', '新增', '包含典型场景', '服务功能', '建设内容', 'has authorization result for m', '计划修改']);
  const MULTI_VALUE_RE = /(?:核心任务|任务清单|任务列表|要点|发现|记录|计划修改|假设|测算|情形|场景|纠正说明|删除内容|summary|impact|影响|规则|要求|定义|偏好|事故|指出|警告|可用工具|用途|备选|改动|判据|新增字段|未采用)/i;
  const stats = { candidates: 0, inserted: 0, duplicates: 0, historicalSuperseded: 0, autoSuperseded: 0, conflicts: 0, reviewQueued: 0, skippedInvalid: 0 };
  const nowIso = now.toISOString();
  const getExact = db.prepare('SELECT id FROM facts WHERE lower(subject)=? AND lower(predicate)=? AND lower(object)=? LIMIT 1');
  const getActives = db.prepare("SELECT id, subject, predicate, object, source_refs, valid_from FROM facts WHERE lower(subject)=? AND lower(predicate)=? AND status='active'");
  const dayOf = (iso) => { if (!iso) return null; const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null; };
  const insertFact = db.prepare(`INSERT INTO facts(id,subject,predicate,object,valid_from,valid_to,recorded_at,evidence_level,confidence,source_refs,status,tags,created_by,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertReview = db.prepare(`INSERT OR IGNORE INTO review_queue(id,created_at,kind,ref_id,summary,payload_json,status) VALUES (?,?,?,?,?,?, 'open')`);
  const supersedeOld = db.prepare("UPDATE facts SET status='superseded', valid_to=COALESCE(valid_to, ?), updated_at=? WHERE id=? AND status='active'");

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const c of candidates || []) {
      stats.candidates += 1;
      if (!c || !norm(c.subject) || !norm(c.predicate) || !norm(c.object) || !Array.isArray(c.source_refs) || c.source_refs.length === 0) { stats.skippedInvalid += 1; continue; }
      const s = String(c.subject).trim(), p = String(c.predicate).trim(), o = String(c.object).trim();
      if (getExact.get(norm(s), norm(p), norm(o))) { stats.duplicates += 1; continue; }
      const actives = getActives.all(norm(s), norm(p));
      // 近重复（标点/语气词/代词差异）视为重复，不再当冲突或新事实；保留最早 active
      const dupKey = (x) => norm(x).replace(/[\s，。；：、！？…,.!?;:'"“”‘’（）()【】\[\]《》<>—\-]/g, '').replace(/那个|这个|的|了|呢|吧|你|您/g, '');
      const dupActive = actives.find((f) => dupKey(f.object) === dupKey(o));
      if (dupActive) { stats.duplicates += 1; continue; }
      const cVf = c.valid_from ? String(c.valid_from) : null;
      const isMulti = MULTI_VALUED_PREDICATES.has(p) || MULTI_VALUE_RE.test(p) || c.cardinality === 'multi';
      // 回溯旧日志时，单值谓词可能晚到一条更早的历史快照：已有更晚的 active 时，只保留为 superseded 历史，不能再成为当前值。
      const cMs = cVf ? Date.parse(cVf) : NaN;
      const olderThanActive = !isMulti && actives.length > 0 && Number.isFinite(cMs) && actives.some((f) => { const aMs = f.valid_from ? Date.parse(f.valid_from) : NaN; return Number.isFinite(aMs) && aMs > cMs; });
      // 反向：单值谓词、新候选时间严格晚于所有现有 active 且每个 active 时间均可比较 → 旧 active 自动失效（保留历史并写 valid_to），新候选成为当前值。
      // 若有任一 active 时间缺失/不可解析，或新旧时间相同，不自动覆盖，走下面的冲突/挂审路径。
      let autoSupersede = [];
      if (!isMulti && actives.length > 0 && Number.isFinite(cMs) && !olderThanActive) {
        const timed = actives.map((f) => ({ id: f.id, ms: f.valid_from ? Date.parse(f.valid_from) : NaN }));
        if (timed.every((x) => Number.isFinite(x.ms) && x.ms < cMs)) autoSupersede = timed.map((x) => x.id);
      }
      // 仅当对象不同、谓词为单值、且两个状态同一 valid_from 时刻（或任一缺失时间）才判冲突；不同时间的同键状态是历史版本，插入时直接标为历史（superseded）
      const conflict = !olderThanActive && autoSupersede.length === 0 && actives.length > 0 && !isMulti && actives.some((f) => norm(f.object) !== norm(o) && (cVf === null || !f.valid_from || String(f.valid_from) === cVf));
      const id = factIdOf({ subject: s, predicate: p, object: o });
      const status = olderThanActive ? 'superseded' : conflict ? 'disputed' : 'active';
      const tags = Array.isArray(c.tags) ? [...new Set(c.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 12) : [];
      if (autoSupersede.length > 0) {
        for (const oldId of autoSupersede) stats.autoSuperseded += Number(supersedeOld.run(cVf, nowIso, oldId).changes || 0);
      }
      insertFact.run(id, s, p, o, c.valid_from || null, c.valid_to || null, c.recorded_at || nowIso, c.evidence_level || 'inferred', Number.isFinite(Number(c.confidence)) ? Number(c.confidence) : null, JSON.stringify(c.source_refs.map(String)), status, JSON.stringify(tags), runId ? `night:${runId}` : 'night-shift', nowIso);
      if (olderThanActive) {
        stats.historicalSuperseded += 1;
      } else if (conflict) {
        stats.conflicts += 1;
        const rid = 'review-' + sha(`${id}|${actives.map((a) => a.id).join(',')}`).slice(0, 16);
        const payload = { kind: 'fact_conflict', newFactId: id, conflictingActive: actives.map((a) => ({ id: a.id, object: a.object, source_refs: JSON.parse(a.source_refs || '[]') })), candidate: { subject: s, predicate: p, object: o, source_refs: c.source_refs, confidence: c.confidence ?? null } };
        const r = insertReview.run(rid, nowIso, 'fact_conflict', id, `事实冲突待裁决：${s} / ${p}（新：${o.slice(0, 80)}）`, JSON.stringify(payload));
        if (r.changes > 0) stats.reviewQueued += 1;
      } else stats.inserted += 1;
    }
    db.exec('COMMIT');
    store.__factsActiveCache = null;
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw e; }
  return stats;
}

/** L1 事实检索（p5-13 第一步）：按 subject/predicate/object/tags 关键词匹配 active facts，带出处回链。 */
export function searchFacts(store, query, { limit = 5, status = 'active', tag = '', subject = '' } = {}) {
  const q = String(query ?? '').trim(); if (!q) return [];
  const wantTag = String(tag ?? '').trim().toLowerCase(), wantSubject = String(subject ?? '').trim().toLowerCase();
  const ql = q.toLowerCase();
  // 轻量自然问句归一：去掉口语停用词，给常见问法补同义检索词（不依赖向量/外部模型）
  const cleaned = ql.replace(/我现在|我最近|我目前|我的|我在|在忙什么|忙什么|是什么|怎么样|怎么办|是多少|多少|什么|哪些|哪个|为什么|怎么|如何|请问|告诉我|一下|吗|呢|吧|啊|的|了/g, ' ').replace(/[\s,，。？?、;；:：！!]+/g, ' ').trim();
  const original = new Set([ql, ...ql.split(/[\s,，。？?、;；:：！!]+/), ...cleaned.split(/\s+/)] .map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 2));
  // 复测A：同义扩展只能补充召回，不能压过用户原词。直接命中权重1，扩展词0.5（且不覆盖已是原词的项）。
  const terms = [...original].map((t) => ({ t, kind: 'original' }));
  for (const g of SYNONYM_GROUPS) if (g.re.test(ql)) for (const x of g.add) { const t = x.trim().toLowerCase(); if (t.length >= 2 && !original.has(t)) terms.push({ t, kind: g.add.includes('当前持仓数量') ? 'strong' : 'expanded' }); }
  // P1性能：同一进程内短TTL缓存active全表，避免每次自然问句重复读38k行；事实写入事务提交后立即失效。
  const nowMs = Date.now();
  const cache = store.__factsActiveCache;
  let rows;
  if (cache && cache.status === status && nowMs - cache.at < 5000) rows = cache.rows;
  else { rows = store.db.prepare('SELECT * FROM facts WHERE status = ?').all(status); store.__factsActiveCache = { status, at: nowMs, rows }; }
  const scored = [];
  for (const f of rows) {
    const subj = String(f.subject ?? '').toLowerCase(), pred = String(f.predicate ?? '').toLowerCase(), obj = String(f.object ?? '').toLowerCase(); let tags = ''; try { tags = (JSON.parse(f.tags || '[]') || []).join(' ').toLowerCase(); } catch { /* ignore */ }
    if (wantSubject && !subj.includes(wantSubject)) continue;
    if (wantTag && !tags.split(/\s+/).includes(wantTag) && !tags.includes(wantTag)) continue;
    let score = 0;
    for (const { t, kind } of terms) {
      const exact = t === ql; const w = exact ? 1 : (kind === 'expanded' ? 0.5 : 0.75);
      // 2026-12-18 外部验收发现：主体命中权重过高会把“转岗AI产品顾问”等主体压过真正含答案的对象。
      // 降低主体权重、提高对象/谓词命中，让答案本身更关键；仍保持纯本地词面可解释。
      if (subj.includes(t)) score += (exact ? 6 : 2.5) * w;
      if (pred.includes(t)) score += (exact ? 5 : 2) * w;
      if (obj.includes(t)) score += (exact ? 6 : 3) * w;
      if (tags.includes(t)) score += (exact ? 3 : 1.5) * w;
    }
    if (score > 0) scored.push({ ...f, _score: score, source_refs: (() => { try { return JSON.parse(f.source_refs || '[]'); } catch { return []; } })(), tags: (() => { try { return JSON.parse(f.tags || '[]'); } catch { return []; } })() });
  }
  // 易变事实（当前/目前/现在/持仓/粉丝/进度/状态等）同分时优先较新快照；不删除旧值、不改status。
  const volatile = (f) => /当前|目前|现在|最新|持仓|粉丝|进度|状态/.test(`${f.predicate || ''} ${f.object || ''}`);
  scored.sort((a, b) => b._score - a._score || (Number(volatile(b)) - Number(volatile(a))) || String(b.valid_from || '').localeCompare(String(a.valid_from || '')) || String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  return scored.slice(0, Math.max(1, Math.min(20, Number(limit) || 5)));
}

export function listFacts(store, { status = null, limit = 50 } = {}) {
  const db = store.db;
  const rows = status ? db.prepare('SELECT * FROM facts WHERE status = ? ORDER BY recorded_at DESC, id LIMIT ?').all(status, limit) : db.prepare('SELECT * FROM facts ORDER BY recorded_at DESC, id LIMIT ?').all(limit);
  return rows.map((r) => ({ ...r, source_refs: JSON.parse(r.source_refs || '[]'), tags: JSON.parse(r.tags || '[]') }));
}
