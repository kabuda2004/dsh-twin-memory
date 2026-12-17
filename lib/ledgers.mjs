/**
 * M4 四本账（本地 SQLite）：
 *  - 学习账 learning_cards：旧认知→新证据→新认识+置信度+行为改变；
 *  - 判断账 judgments：建议/假设/概率/反方/什么会改变想法/到期对账 + Brier 校准分；
 * 自省账 / 进化账见后续模块。所有写操作只追加/更新本表，不触碰 L0 原件。
 */
import { randomUUID } from 'node:crypto';

function num01(v, name) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error(`${name} 必须是 0–1 的数字`);
  return n;
}
const j = (v, fb = []) => JSON.stringify(v ?? fb);
const parse = (s, fb) => { try { return JSON.parse(s ?? ''); } catch { return fb; } };

export function addLearningCard(store, input = {}, { now = new Date() } = {}) {
  const newView = String(input.new_view ?? '').trim();
  if (!newView) throw new Error('learning_card.new_view 必填');
  const id = input.id || `learn-${randomUUID()}`;
  const at = now.toISOString();
  store.db.prepare(`INSERT INTO learning_cards(id,created_at,old_view,new_evidence,new_view,confidence,behavior_change,verify_method,verify_status,source_refs,week,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, at, input.old_view ?? null, input.new_evidence ?? null, newView, num01(input.confidence, 'confidence'), input.behavior_change ?? null, input.verify_method ?? null, input.verify_status || 'pending', j(input.source_refs), input.week ?? null, at);
  return getLearningCard(store, id);
}
export function getLearningCard(store, id) {
  const r = store.db.prepare('SELECT * FROM learning_cards WHERE id=?').get(id); if (!r) return null;
  return { ...r, source_refs: parse(r.source_refs, []) };
}
export function updateLearningCard(store, id, patch = {}, { now = new Date() } = {}) {
  const cur = getLearningCard(store, id); if (!cur) throw new Error('learning_card 不存在');
  const conf = patch.confidence !== undefined ? num01(patch.confidence, 'confidence') : cur.confidence;
  store.db.prepare(`UPDATE learning_cards SET old_view=?, new_evidence=?, new_view=?, confidence=?, behavior_change=?, verify_method=?, verify_status=?, source_refs=?, week=?, updated_at=? WHERE id=?`).run(
    patch.old_view ?? cur.old_view, patch.new_evidence ?? cur.new_evidence, patch.new_view ?? cur.new_view, conf, patch.behavior_change ?? cur.behavior_change, patch.verify_method ?? cur.verify_method, patch.verify_status ?? cur.verify_status, j(patch.source_refs ?? cur.source_refs), patch.week ?? cur.week, now.toISOString(), id);
  return getLearningCard(store, id);
}
export function listLearningCards(store, { limit = 50, week = null } = {}) {
  const rows = week ? store.db.prepare('SELECT * FROM learning_cards WHERE week=? ORDER BY created_at DESC, id LIMIT ?').all(week, limit) : store.db.prepare('SELECT * FROM learning_cards ORDER BY created_at DESC, id LIMIT ?').all(limit);
  return rows.map((r) => ({ ...r, source_refs: parse(r.source_refs, []) }));
}

export function addJudgment(store, input = {}, { now = new Date() } = {}) {
  const question = String(input.question ?? '').trim(); if (!question) throw new Error('judgment.question 必填');
  const id = input.id || `judge-${randomUUID()}`; const at = now.toISOString();
  const prob = num01(input.probability, 'probability');
  store.db.prepare(`INSERT INTO judgments(id,created_at,question,advice,alternatives,assumptions,probability,disconfirmers,counter_argument,check_at,outcome,score,status,lesson_id,source_refs,resolved_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, at, question, input.advice ?? null, input.alternatives ?? null, input.assumptions ?? null, prob, input.disconfirmers ?? null, input.counter_argument ?? null, input.check_at ?? null, null, null, 'open', input.lesson_id ?? null, j(input.source_refs), null);
  return getJudgment(store, id);
}
export function getJudgment(store, id) {
  const r = store.db.prepare('SELECT * FROM judgments WHERE id=?').get(id); if (!r) return null;
  return { ...r, source_refs: parse(r.source_refs, []) };
}
/**
 * 对账：outcomeScore 0–1 表示「建议/判断被证实/做对」的实际程度（1=完全成立，0=完全落空）。
 * score 存 Brier 分量 (probability - outcomeScore)^2（越低越好）。
 */
export function resolveJudgment(store, id, { outcome, outcomeScore, now = new Date() } = {}) {
  const cur = getJudgment(store, id); if (!cur) throw new Error('judgment 不存在');
  const actual = num01(outcomeScore, 'outcomeScore'); if (actual === null) throw new Error('resolveJudgment 需要 outcomeScore（0–1）');
  if (cur.probability === null || cur.probability === undefined) throw new Error('该判断没有记录概率，无法计算校准分');
  const brier = Math.round(Math.pow(cur.probability - actual, 2) * 10000) / 10000;
  store.db.prepare("UPDATE judgments SET outcome=?, score=?, status='resolved', resolved_at=? WHERE id=?").run(outcome ?? null, brier, now.toISOString(), id);
  return getJudgment(store, id);
}
export function listJudgments(store, { status = null, limit = 50 } = {}) {
  const rows = status ? store.db.prepare('SELECT * FROM judgments WHERE status=? ORDER BY created_at DESC, id LIMIT ?').all(status, limit) : store.db.prepare('SELECT * FROM judgments ORDER BY created_at DESC, id LIMIT ?').all(limit);
  return rows.map((r) => ({ ...r, source_refs: parse(r.source_refs, []) }));
}
/** 校准汇总：resolved 且有概率+score 的记录；calibration = 1 - meanBrier（越接近1越好，0.75 = 平均 Brier 0.25）。 */
export function calibrationSummary(store) {
  const rows = store.db.prepare("SELECT probability, score FROM judgments WHERE status='resolved' AND probability IS NOT NULL AND score IS NOT NULL").all();
  if (!rows.length) return { n: 0, meanBrier: null, calibration: null };
  const meanBrier = rows.reduce((s, r) => s + r.score, 0) / rows.length;
  return { n: rows.length, meanBrier: Math.round(meanBrier * 10000) / 10000, calibration: Math.round((1 - meanBrier) * 10000) / 10000 };
}

// ── 自省账 self_reviews（每日/周/月/季；只写无限自己的反省，不代 Owner 回答）──
const REVIEW_KINDS = new Set(['daily', 'weekly', 'monthly', 'quarterly']);
export function putSelfReview(store, input = {}, { now = new Date() } = {}) {
  const date = String(input.date ?? '').trim(); const kind = input.kind || 'daily'; const content = String(input.content_md ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('self_review.date 必须是 YYYY-MM-DD');
  if (!REVIEW_KINDS.has(kind)) throw new Error('self_review.kind 非法');
  if (!content) throw new Error('self_review.content_md 必填');
  const id = `self-${date}-${kind}`; const at = now.toISOString();
  store.db.prepare(`INSERT INTO self_reviews(id,date,kind,content_md,authored_by,created_at,source_refs) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(date,kind) DO UPDATE SET content_md=excluded.content_md, authored_by=excluded.authored_by, source_refs=excluded.source_refs`).run(id, date, kind, content, input.authored_by || 'infinite', at, j(input.source_refs));
  return getSelfReview(store, id);
}
export function getSelfReview(store, id) {
  const r = store.db.prepare('SELECT * FROM self_reviews WHERE id=?').get(id); if (!r) return null;
  return { ...r, source_refs: parse(r.source_refs, []) };
}
export function listSelfReviews(store, { kind = null, limit = 50 } = {}) {
  const rows = kind ? store.db.prepare('SELECT * FROM self_reviews WHERE kind=? ORDER BY date DESC, id LIMIT ?').all(kind, limit) : store.db.prepare('SELECT * FROM self_reviews ORDER BY date DESC, id LIMIT ?').all(limit);
  return rows.map((r) => ({ ...r, source_refs: parse(r.source_refs, []) }));
}

// ── 进化账 evolution_log（layer 0/1 = 身份内核/价值观铁律，只有 Owner 能批准 trial/adopted）──
const EVO_STATUS = new Set(['proposed', 'trial', 'adopted', 'rejected', 'rolled_back']);
function isOwner(v, ownerName = 'Owner') { return typeof v === 'string' && v.trim().toLowerCase() === String(ownerName || 'Owner').trim().toLowerCase(); }
export function addEvolutionLog(store, input = {}, { now = new Date(), approvedBy = null, ownerName = 'Owner' } = {}) {
  const layer = Number(input.layer); const title = String(input.title ?? '').trim();
  if (![0, 1, 2].includes(layer)) throw new Error('evolution.layer 必须是 0/1/2');
  if (!title) throw new Error('evolution.title 必填');
  const status = input.status || 'proposed';
  if (!EVO_STATUS.has(status)) throw new Error('evolution.status 非法');
  if (layer <= 1 && (status === 'trial' || status === 'adopted') && !isOwner(approvedBy || input.approved_by, ownerName)) { const e = new Error('layer 0/1 的身份/价值观变更只能由 owner 批准后才能进入 trial/adopted'); e.code = 'AUTH_REQUIRED'; throw e; }
  const id = input.id || `evo-${randomUUID()}`; const at = now.toISOString();
  store.db.prepare(`INSERT INTO evolution_log(id,created_at,layer,title,observation,proposal,test_plan,result,status,version,rollback_ref,approved_by,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, at, layer, title, input.observation ?? null, input.proposal ?? null, input.test_plan ?? null, input.result ?? null, status, input.version ?? null, input.rollback_ref ?? null, isOwner(approvedBy || input.approved_by, ownerName) ? ownerName : null, at);
  return getEvolutionLog(store, id);
}
export function getEvolutionLog(store, id) { const r = store.db.prepare('SELECT * FROM evolution_log WHERE id=?').get(id); return r || null; }
export function transitionEvolution(store, id, { to, approvedBy = null, result = null, version = null, rollbackRef = null, now = new Date(), ownerName = 'Owner' } = {}) {
  const cur = getEvolutionLog(store, id); if (!cur) throw new Error('evolution_log 不存在');
  if (!EVO_STATUS.has(to)) throw new Error('evolution.status 非法');
  if (cur.layer <= 1 && (to === 'trial' || to === 'adopted') && !isOwner(approvedBy, ownerName)) { const e = new Error('layer 0/1 的身份/价值观变更只能由 owner 批准后才能进入 trial/adopted'); e.code = 'AUTH_REQUIRED'; throw e; }
  store.db.prepare('UPDATE evolution_log SET status=?, result=COALESCE(?,result), version=COALESCE(?,version), rollback_ref=COALESCE(?,rollback_ref), approved_by=COALESCE(?,approved_by), updated_at=? WHERE id=?').run(to, result, version, rollbackRef, isOwner(approvedBy, ownerName) ? ownerName : null, now.toISOString(), id);
  return getEvolutionLog(store, id);
}
export function listEvolutionLog(store, { layer = null, status = null, limit = 50 } = {}) {
  const cond = []; const args = [];
  if (layer !== null) { cond.push('layer=?'); args.push(layer); }
  if (status) { cond.push('status=?'); args.push(status); }
  const sql = `SELECT * FROM evolution_log ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY created_at DESC, id LIMIT ?`;
  return store.db.prepare(sql).all(...args, limit);
}
