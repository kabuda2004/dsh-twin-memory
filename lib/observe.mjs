/**
 * 多夜观察/trial审计：只读本地账本，产出结构化事实与可读摘要。
 * 不调用模型、不改数据库、不替Owner判定trial升级；只把证据摆出来。
 */
const TIMEISH = /(状态|当前|进度|结果|数量|版本|通过|失败|轮数|重启|最近|最新|运行|总数|总量|阶段)/;
const SH_OFFSET = 8 * 3600000;

export function shanghaiDate(iso) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  if (!Number.isFinite(t)) throw new Error(`无效时间: ${iso}`);
  return new Date(t + SH_OFFSET).toISOString().slice(0, 10);
}

function parseJson(s, fallback) {
  try { return JSON.parse(s); } catch { return fallback; }
}

function shiftDate(date, deltaDays) {
  return new Date(Date.parse(date + 'T00:00:00Z') + deltaDays * 86400000).toISOString().slice(0, 10);
}

function norm(s) { return String(s ?? '').trim().toLowerCase(); }

/** @param {import('node:sqlite').DatabaseSync} db */
export function buildTrialObservation(db, { now = new Date(), days = 7 } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('无效 now');
  const windowDays = Math.max(1, Math.min(90, Number(days) || 7));
  const endDate = shanghaiDate(nowMs);
  const startDate = shiftDate(endDate, -(windowDays - 1));
  const startMs = Date.parse(startDate + 'T00:00:00+08:00');
  const endExclusiveMs = Date.parse(endDate + 'T00:00:00+08:00') + 86400000;

  const runsAll = db.prepare('SELECT id,run_date,started_at,finished_at,status,stats_json,error FROM night_runs ORDER BY started_at DESC, id DESC').all();
  const runs = runsAll.filter((r) => { const t = Date.parse(r.started_at); return Number.isFinite(t) && t >= startMs && t < endExclusiveMs; });
  const statusCounts = {};
  const totals = { candidates: 0, factsCandidates: 0, inserted: 0, duplicates: 0, historicalSuperseded: 0, autoSuperseded: 0, conflicts: 0, reviewQueued: 0, skippedInvalid: 0 };
  const extractors = new Set();
  const activeDates = new Set();
  const runSummaries = [];
  let lastRowid = null;
  for (const r of runs) {
    statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
    const s = parseJson(r.stats_json, {});
    const rec = s.reconcile || {};
    const candidates = Number(s.candidates || 0), factsCandidates = Number(s.facts_candidates || 0);
    const active = candidates > 0 || factsCandidates > 0;
    if (active) activeDates.add(shanghaiDate(r.started_at));
    if (Number.isFinite(Number(s.last_rowid))) lastRowid = lastRowid === null ? Number(s.last_rowid) : Math.max(lastRowid, Number(s.last_rowid));
    if (s.extractor) extractors.add(String(s.extractor));
    totals.candidates += candidates; totals.factsCandidates += factsCandidates;
    for (const k of ['inserted', 'duplicates', 'historicalSuperseded', 'autoSuperseded', 'conflicts', 'reviewQueued', 'skippedInvalid']) totals[k] += Number(rec[k] || 0);
    runSummaries.push({ id: r.id, date: shanghaiDate(r.started_at), startedAt: r.started_at, status: r.status, active, candidates, factsCandidates, inserted: Number(rec.inserted || 0), autoSuperseded: Number(rec.autoSuperseded || 0), duplicates: Number(rec.duplicates || 0), conflicts: Number(rec.conflicts || 0), lastRowid: s.last_rowid ?? null, extractor: s.extractor || null, error: r.error || null });
  }
  const activeNightsSorted = [...activeDates].sort();
  let consecutiveActiveNights = 0;
  for (let d = endDate; activeDates.has(d); d = shiftDate(d, -1)) consecutiveActiveNights++;
  const failedRuns = runSummaries.filter((r) => r.status === 'failed' || r.status === 'partial');

  const factRows = db.prepare('SELECT id,subject,predicate,object,status,valid_to,updated_at FROM facts').all();
  const byStatus = {};
  const updatedByStatusInWindow = {};
  let supersededMissingValidTo = 0;
  const groups = new Map();
  for (const f of factRows) {
    byStatus[f.status] = (byStatus[f.status] || 0) + 1;
    const ut = Date.parse(f.updated_at || '');
    if (Number.isFinite(ut) && ut >= startMs && ut < endExclusiveMs) updatedByStatusInWindow[f.status] = (updatedByStatusInWindow[f.status] || 0) + 1;
    if (f.status === 'superseded' && !String(f.valid_to || '').trim()) supersededMissingValidTo++;
    if (f.status === 'active') {
      const key = norm(f.subject) + '\u0000' + norm(f.predicate);
      if (!groups.has(key)) groups.set(key, { subject: f.subject, predicate: f.predicate, objects: new Map(), count: 0 });
      const g = groups.get(key); g.count++; g.objects.set(String(f.object ?? '').trim(), 1);
    }
  }
  const multi = [...groups.values()].filter((g) => g.count >= 2 && g.objects.size >= 2);
  const activeTimeVarying = multi.filter((g) => TIMEISH.test(g.predicate || ''));
  const debt = { supersededMissingValidTo, activeFacts: byStatus.active || 0, activeMultiGroups: multi.length, activeTimeVaryingMultiGroups: activeTimeVarying.length };

  const selfRows = db.prepare('SELECT id,date,kind,content_md,authored_by,created_at,source_refs FROM self_reviews ORDER BY date DESC, created_at DESC').all();
  const selfInWindow = selfRows.filter((r) => r.date >= startDate && r.date <= endDate && r.kind === 'daily');
  const reviews = selfInWindow.map((r) => {
    const refs = parseJson(r.source_refs, []);
    const text = String(r.content_md || '');
    return { id: r.id, date: r.date, authoredBy: r.authored_by, chars: [...text].length, hasThreeQuestions: ['①', '②', '③'].every((x) => text.includes(x)), hasEvidenceRefs: Array.isArray(refs) && refs.length > 0, origin: Array.isArray(refs) && refs.some((x) => String(x).startsWith('evidence:')) ? 'auto-runner' : 'handwritten-or-milestone', refsCount: Array.isArray(refs) ? refs.length : 0 };
  });
  const reviewDates = new Set(selfInWindow.map((r) => r.date));
  const missingReviewDates = [];
  for (let d = startDate; d <= endDate; d = shiftDate(d, 1)) if (!reviewDates.has(d)) missingReviewDates.push(d);
  const evo = db.prepare('SELECT id,status,layer,title FROM evolution_log ORDER BY created_at').all();

  const notes = [];
  if (failedRuns.length) notes.push(`窗口内有${failedRuns.length}个failed/partial夜班run，请查看明细`);
  if (consecutiveActiveNights < 3) notes.push(`截至${endDate}，连续有实质产出的夜班仅${consecutiveActiveNights}夜（门槛≥3夜，尚在采集中）`);
  if (!reviews.some((r) => r.origin === 'auto-runner')) notes.push('窗口内自省均为手写/里程碑，尚未观察自动自省产出');
  if (debt.activeMultiGroups > 0 || debt.supersededMissingValidTo > 0) notes.push('存量质量债仍存在（多active组/缺valid_to），不能把active数量当质量完成');
  if (runSummaries.some((r) => r.inserted > 0)) notes.push('窗口内有新增facts；噪声/正确性需结合原始事件逐批人工抽检');

  return {
    schema: 'twin-trial-observation/v1', generatedAt: new Date(nowMs).toISOString(), readOnly: true, timezone: 'Asia/Shanghai',
    window: { from: startDate, to: endDate, days: windowDays },
    nightly: { totalRunsInDB: runsAll.length, runsInWindow: runs.length, statusCounts, failedOrPartialRunIds: failedRuns.map((r) => r.id), activeNights: activeNightsSorted.length, activeDates: activeNightsSorted, consecutiveActiveNightsEndingAtWindowEnd: consecutiveActiveNights, totals, extractors: [...extractors], lastRowid, recentRuns: runSummaries.slice(0, 12) },
    facts: { total: factRows.length, byStatus, updatedByStatusInWindow, debt },
    selfReviews: { dailyInWindow: reviews.length, autoRunnerCount: reviews.filter((r) => r.origin === 'auto-runner').length, coveredDates: [...reviewDates].sort(), missingDates: missingReviewDates, recent: reviews },
    evolutionLogs: { total: evo.length, byStatus: evo.reduce((a, r) => { a[r.status] = (a[r.status] || 0) + 1; return a; }, {}), items: evo },
    evidenceReadiness: { requiredActiveNights: 3, activeNightsInWindow: activeNightsSorted.length, consecutiveActiveNights, automaticSelfReviewsInWindow: reviews.filter((r) => r.origin === 'auto-runner').length },
    notes,
  };
}

export function renderObservationMarkdown(o) {
  const L = [];
  L.push(`# 双身记忆体 · 多夜观察报告（${o.window.from} ~ ${o.window.to}，北京时间）`, '');
  L.push(`> 只读本地审计 · 生成于 ${o.generatedAt} · 不调用模型、不改数据库、不自动判定trial升级`, '');
  L.push('## 速览', '');
  L.push(`- 连续有实质产出的夜班：**${o.evidenceReadiness.consecutiveActiveNights}/${o.evidenceReadiness.requiredActiveNights}夜**（目标≥3夜；仅在采证，不等于已验收）`);
  L.push(`- 自省：窗口内 **${o.selfReviews.dailyInWindow}** 条，其中自动生成 **${o.selfReviews.autoRunnerCount}** 条；覆盖日期 ${o.selfReviews.coveredDates.join('、') || '无'}；缺日 ${o.selfReviews.missingDates.join('、') || '无'}`);
  const n = o.nightly;
  L.push(`- 夜班run：窗口 **${n.runsInWindow}** 个（done ${n.statusCounts.done || 0} / partial ${n.statusCounts.partial || 0} / failed ${n.statusCounts.failed || 0}）；有实质产出run / 夜：${n.recentRuns.filter((r) => r.active).length} / ${n.activeNights}`);
  L.push(`- 窗口累计：candidates ${n.totals.candidates} → facts候选 ${n.totals.factsCandidates}；inserted ${n.totals.inserted}、duplicates ${n.totals.duplicates}、autoSuperseded ${n.totals.autoSuperseded}、historicalSuperseded ${n.totals.historicalSuperseded}、conflicts ${n.totals.conflicts}、reviewQueued ${n.totals.reviewQueued}`);
  L.push(`- facts现状：${Object.entries(o.facts.byStatus).map(([k, v]) => `${k} ${v}`).join('、')}`);
  L.push(`- 存量质量债：superseded缺valid_to **${o.facts.debt.supersededMissingValidTo}**；同键多active组 **${o.facts.debt.activeMultiGroups}**（时变谓词组 ${o.facts.debt.activeTimeVaryingMultiGroups}）`);
  L.push(`- 进化账：${Object.entries(o.evolutionLogs.byStatus).map(([k, v]) => `${k} ${v}`).join('、')}`, '');
  L.push('## 最近夜班run（最多12条）', '', '| id | 北京时间 | 状态 | candidates | facts候选 | inserted | autoSuperseded |', '|---|---|---|---:|---:|---:|---:|');
  for (const r of n.recentRuns) L.push(`| ${r.id} | ${r.date} | ${r.status}${r.active ? '' : '（空/未产出）'} | ${r.candidates} | ${r.factsCandidates} | ${r.inserted} | ${r.autoSuperseded} |`);
  L.push('', '## 自省逐条检查', '');
  if (!o.selfReviews.recent.length) L.push('- 窗口内无自省记录。');
  for (const r of o.selfReviews.recent) L.push(`- ${r.date} · ${r.id} · ${r.authoredBy} · ${r.origin} · ${r.chars}字符 · 三问齐=${r.hasThreeQuestions ? '是' : '否'} · 有引用=${r.hasEvidenceRefs ? '是' : '否'}（${r.refsCount}条）`);
  L.push('', '## 提醒/需人工看的地方', '');
  for (const x of o.notes) L.push(`- ${x}`);
  if (!o.notes.length) L.push('- 本窗口无自动告警；仍须人工语义抽检，工具只作事实汇总。');
  return L.join('\n') + '\n';
}
