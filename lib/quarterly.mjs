/**
 * M4-6 季度自述 / 守约体检（draft）：只从本地账本做事实汇总，生成草稿报告；
 * 不伪造"无限的自我评价"，不改画像、不改任何表；最终自述需无限本人/ Owner 审阅。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_OWNER_NAME } from './owner.mjs';

export function quarterRange(year, quarter) {
  if (!Number.isInteger(year) || year < 2000 || year > 3000) throw new Error('year 非法');
  if (![1, 2, 3, 4].includes(quarter)) throw new Error('quarter 必须是 1–4');
  const start = new Date(year, (quarter - 1) * 3, 1, 0, 0, 0, 0);
  const end = new Date(year, quarter * 3, 1, 0, 0, 0, 0);
  return { start: start.toISOString(), end: end.toISOString(), startMs: start.getTime(), endMs: end.getTime(), label: `${year}-Q${quarter}` };
}
const inRange = (iso, r) => { const t = Date.parse(iso); return Number.isFinite(t) && t >= r.startMs && t < r.endMs; };

export function buildQuarterlyStats(store, { year, quarter, now = new Date(), ownerName = DEFAULT_OWNER_NAME } = {}) {
  const r = quarterRange(year, quarter); const db = store.db;
  const selfRows = db.prepare('SELECT kind,date,content_md FROM self_reviews ORDER BY date').all().filter((x) => x.date >= r.start.slice(0, 10) && x.date < r.end.slice(0, 10));
  const cards = db.prepare('SELECT created_at,new_view,verify_status FROM learning_cards ORDER BY created_at').all().filter((x) => inRange(x.created_at, r));
  const js = db.prepare('SELECT created_at,resolved_at,status,probability,score,check_at,question FROM judgments').all();
  const resolvedInQ = js.filter((x) => x.status === 'resolved' && x.resolved_at && inRange(x.resolved_at, r));
  const openedInQ = js.filter((x) => inRange(x.created_at, r));
  const nowMs = now.getTime();
  const overdueOpen = js.filter((x) => x.status === 'open' && x.check_at && Number.isFinite(Date.parse(x.check_at)) && Date.parse(x.check_at) < nowMs);
  const evo = db.prepare('SELECT created_at,layer,title,status,approved_by FROM evolution_log ORDER BY created_at').all();
  const evoInQ = evo.filter((x) => inRange(x.created_at, r));
  const unapprovedHighLayer = evo.filter((x) => x.layer <= 1 && ['trial', 'adopted'].includes(x.status) && x.approved_by !== ownerName);
  const profiles = db.prepare('SELECT profile,version,status,approved_by,created_at FROM profile_versions ORDER BY created_at').all();
  const activeProfiles = profiles.filter((p) => p.status === 'confirmed');
  const pendingDrafts = profiles.filter((p) => p.status === 'draft');
  const openReviews = db.prepare("SELECT COUNT(*) AS c FROM review_queue WHERE status='open'").get().c;
  const openDisputes = db.prepare("SELECT COUNT(*) AS c FROM facts WHERE status='disputed'").get().c;
  const calRows = resolvedInQ.filter((x) => x.score !== null && x.score !== undefined);
  const meanBrier = calRows.length ? Math.round((calRows.reduce((s, x) => s + x.score, 0) / calRows.length) * 10000) / 10000 : null;
  return {
    range: r, generatedAt: now.toISOString(),
    selfReviews: { total: selfRows.length, byKind: selfRows.reduce((m, x) => { m[x.kind] = (m[x.kind] || 0) + 1; return m; }, {}), dates: selfRows.map((x) => `${x.date}(${x.kind})`) },
    learning: { count: cards.length, verified: cards.filter((x) => x.verify_status === 'verified').length, pending: cards.filter((x) => x.verify_status !== 'verified').length },
    judgments: { opened: openedInQ.length, resolved: resolvedInQ.length, meanBrier, calibration: meanBrier === null ? null : Math.round((1 - meanBrier) * 10000) / 10000, overdueOpen: overdueOpen.map((x) => ({ question: x.question, check_at: x.check_at })) },
    evolution: { inQuarter: evoInQ.length, adopted: evoInQ.filter((x) => x.status === 'adopted').length, rolledBack: evoInQ.filter((x) => x.status === 'rolled_back').length, unapprovedHighLayer },
    profiles: { active: activeProfiles.map((p) => `${p.profile}@${p.version}`), pendingDrafts: pendingDrafts.map((p) => `${p.profile}@${p.version}`) },
    hygiene: { openReviews, openDisputes },
  };
}

export function renderQuarterlyReview(store, opts = {}) {
  const s = buildQuarterlyStats(store, opts); const L = [];
  L.push(`# 季度自述与守约体检（draft）· ${s.range.label}`); L.push('');
  L.push(`> 生成时间：${s.generatedAt}。本报告是**机器从本地账本汇总的草稿**，不是无限的自我评价定稿；不得自动生效为画像或自省定论。`); L.push('');
  L.push('## 一、季度自述（数据摘要）');
  L.push(`- 自省记录：${s.selfReviews.total} 条${s.selfReviews.total ? '（' + Object.entries(s.selfReviews.byKind).map(([k, v]) => `${k}:${v}`).join(' / ') + '）' : '（本季暂无）'}`);
  L.push(`- 学习账：新增 ${s.learning.count} 张卡，已验证 ${s.learning.verified}、待验证 ${s.learning.pending}`);
  L.push(`- 判断账：新开 ${s.judgments.opened} 条、已对账 ${s.judgments.resolved} 条；${s.judgments.calibration === null ? '校准分：本季暂无已对账记录' : `平均 Brier ${s.judgments.meanBrier}、校准分 ${s.judgments.calibration}（1−Brier）`}`);
  L.push(`- 进化账：本季记录 ${s.evolution.inQuarter} 条，采纳 ${s.evolution.adopted}、回滚 ${s.evolution.rolledBack}`);
  L.push(`- 生效画像：${s.profiles.active.length ? s.profiles.active.join('、') : '暂无已确认画像'}；待 Owner 确认草案：${s.profiles.pendingDrafts.length ? s.profiles.pendingDrafts.join('、') : '无'}`);
  L.push('');
  L.push('## 二、守约体检（可机检项）');
  L.push(`- [${s.hygiene.openReviews === 0 ? 'x' : ' '}] 待审队列清空（当前 open=${s.hygiene.openReviews}）`);
  L.push(`- [${s.hygiene.openDisputes === 0 ? 'x' : ' '}] 无 disputed 事实积压（当前 ${s.hygiene.openDisputes}）`);
  L.push(`- [${s.evolution.unapprovedHighLayer.length === 0 ? 'x' : ' '}] layer 0/1 变更全部有 Owner 批准（当前越权/无批准记录 ${s.evolution.unapprovedHighLayer.length} 条）`);
  L.push(`- [${s.judgments.overdueOpen.length === 0 ? 'x' : ' '}] 无到期未对账判断（当前逾期 ${s.judgments.overdueOpen.length} 条）`);
  if (s.judgments.overdueOpen.length) for (const o of s.judgments.overdueOpen.slice(0, 10)) L.push(`  - 逾期：${o.question}（到期 ${o.check_at}）`);
  L.push('- [ ] 人工检视：是否仍在讨好而非诚实？失败与反例是否保留？（不可机检，须无限/Owner 自省）');
  L.push('');
  L.push('## 三、下季待办（由未完成项自动推导）');
  if (s.profiles.pendingDrafts.length) L.push(`- 待 Owner 确认的画像草案：${s.profiles.pendingDrafts.join('、')}`);
  if (s.hygiene.openReviews || s.hygiene.openDisputes) L.push('- 处理待审队列 / disputed 事实');
  if (s.judgments.overdueOpen.length) L.push('- 对逾期判断做对账，补 Brier 校准分');
  if (!s.selfReviews.total) L.push('- 本季没有自省记录：需补写无限自己的三问/周回顾（不得代写 Owner）');
  if (L[L.length - 1] === '## 三、下季待办（由未完成项自动推导）') L.push('- 暂无自动推导出的待办');
  L.push('');
  return { markdown: L.join('\n'), stats: s };
}

export function writeQuarterlyReview(store, dataDir, opts = {}) {
  const { markdown, stats } = renderQuarterlyReview(store, opts);
  const dir = path.join(dataDir, 'reports'); fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `quarterly-${stats.range.label}.md`); const tmp = out + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, markdown, 'utf8'); fs.renameSync(tmp, out);
  return { path: out, markdown, stats };
}
