/** 周/月节律报告（p3-6）：只读账本汇总为草稿，不改画像/不写四本账；季度委托 quarterly.mjs。 */
import fs from 'node:fs';
import path from 'node:path';
import { writeQuarterlyReview } from './quarterly.mjs';

function rangeOf(kind, now) {
  if (kind === 'weekly') { const start = new Date(now.getTime() - 7 * 86400000); return { startIso: start.toISOString(), startDate: start.toISOString().slice(0, 10), label: `${now.getFullYear()}-W${String(Math.ceil((((now - new Date(now.getFullYear(), 0, 1)) / 86400000) + new Date(now.getFullYear(), 0, 1).getDay() + 1) / 7)).padStart(2, '0')}`, title: '周度回顾（draft）' }; }
  if (kind === 'monthly') { const start = new Date(now.getFullYear(), now.getMonth(), 1); return { startIso: start.toISOString(), startDate: start.toISOString().slice(0, 10), label: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`, title: '月度回顾与画像 diff（draft）' }; }
  throw new Error('kind 必须是 weekly / monthly / quarterly');
}

export function writePeriodicReport(store, dataDir, { kind = 'weekly', now = new Date() } = {}) {
  if (kind === 'quarterly') return writeQuarterlyReview(store, dataDir, { year: now.getFullYear(), quarter: Math.floor(now.getMonth() / 3) + 1, now });
  const r = rangeOf(kind, now); const db = store.db;
  const since = r.startIso;
  const count = (sql, ...a) => db.prepare(sql).get(...a).c;
  const l0 = count('SELECT COUNT(*) c FROM l0_events WHERE created_at >= ?', since);
  const factsNew = count('SELECT COUNT(*) c FROM facts WHERE recorded_at >= ?', since);
  const factsDisputed = count("SELECT COUNT(*) c FROM facts WHERE status='disputed'");
  const learning = db.prepare('SELECT new_view,verify_status FROM learning_cards WHERE created_at >= ? ORDER BY created_at').all(since);
  const judgments = db.prepare('SELECT question,status,score,resolved_at FROM judgments WHERE created_at >= ? OR resolved_at >= ?').all(since, since);
  const reviews = db.prepare('SELECT date,kind,content_md FROM self_reviews WHERE date >= ? ORDER BY date').all(r.startDate);
  const evo = db.prepare('SELECT layer,title,status,approved_by FROM evolution_log WHERE created_at >= ?').all(since);
  const nights = db.prepare('SELECT run_date,status,stats_json,cost_json FROM night_runs WHERE started_at >= ? ORDER BY started_at').all(since);
  const openReviews = count("SELECT COUNT(*) c FROM review_queue WHERE status='open'");
  const profiles = db.prepare('SELECT profile,version,status,diff_md,created_at FROM profile_versions ORDER BY profile, created_at').all();
  const L = [];
  L.push(`# ${r.title} · ${r.label}`); L.push('');
  L.push(`> 生成时间：${now.toISOString()}；统计窗口：${r.startIso} 起。机器从本地账本汇总的草稿，不自动生效为画像/自省定论。`); L.push('');
  L.push('## 本周期数据');
  L.push(`- L0 新入库事件：${l0}；夜班运行：${nights.length} 次（${nights.map((n) => `${n.run_date}:${n.status}`).join('、') || '无'}）`);
  L.push(`- L1 新事实：${factsNew}；disputed 积压：${factsDisputed}；待审队列 open：${openReviews}`);
  L.push(`- 学习卡新增：${learning.length}${learning.length ? '（' + learning.map((x) => x.new_view.slice(0, 40)).join('；') + '）' : ''}`);
  const resolved = judgments.filter((j) => j.status === 'resolved');
  L.push(`- 判断账新增/对账：新增 ${judgments.length} 条、已对账 ${resolved.length} 条${resolved.length ? '（Brier：' + resolved.map((j) => j.score).join(', ') + '）' : ''}`);
  L.push(`- 自省记录：${reviews.length} 条${reviews.length ? '（' + reviews.map((x) => `${x.date}/${x.kind}`).join('、') + '）' : '（本周期暂无）'}`);
  L.push(`- 进化账：${evo.length} 条${evo.length ? '（' + evo.map((x) => `L${x.layer} ${x.title}:${x.status}${x.approved_by ? '/' + x.approved_by : ''}`).join('；') + '）' : ''}`);
  L.push('');
  L.push('## 画像版本与 diff 草案');
  if (!profiles.length) L.push('- 暂无画像版本（不伪造画像内容）。');
  else {
    const by = new Map(); for (const p of profiles) { if (!by.has(p.profile)) by.set(p.profile, []); by.get(p.profile).push(p); }
    for (const [name, list] of by) {
      L.push(`### ${name}（共 ${list.length} 版，最新 ${list[list.length - 1].version}：${list[list.length - 1].status}）`);
      const recent = list.slice(kind === 'monthly' ? -2 : -1);
      for (const p of recent) { L.push(`- ${p.version} [${p.status}] diff：`); L.push(String(p.diff_md || '（无 diff）').split('\n').slice(0, 12).map((x) => '  ' + x).join('\n')); }
    }
  }
  L.push('');
  L.push('## 待办（供 Owner 审阅，不自动执行）');
  if (openReviews || factsDisputed) L.push('- 处理待审队列 / disputed 事实');
  if (kind === 'monthly') L.push('- 审阅画像 diff 草案；确认必须走 confirmProfileVersion（approvedBy=owner）');
  if (!reviews.length) L.push('- 本周期没有自省记录：需由无限自己补写，不代写 Owner');
  if (L[L.length - 1] === '## 待办（供 Owner 审阅，不自动执行）') L.push('- 暂无自动推导待办');
  L.push('');
  const md = L.join('\n'); const dir = path.join(dataDir, 'reports'); fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${kind}-${r.label}.md`); const tmp = out + '.tmp-' + process.pid; fs.writeFileSync(tmp, md, 'utf8'); fs.renameSync(tmp, out);
  return { path: out, markdown: md, kind, label: r.label };
}
