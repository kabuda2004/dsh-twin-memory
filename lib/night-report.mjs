/** 夜班报告（M3-4）：把 night_runs + staging 摘要渲染为人类可读 Markdown，并从磁盘读回，便于交接与审计。 */
import fs from 'node:fs';
import path from 'node:path';

function parseJson(s, fb) { try { return JSON.parse(s || ''); } catch { return fb; } }

export function renderNightReport(row, staging = null) {
  const stats = parseJson(row.stats_json, {});
  const cost = parseJson(row.cost_json, {});
  const phases = parseJson(row.phases_json, {});
  const lines = [];
  lines.push(`# 夜班报告 · ${row.run_date || row.id}`);
  lines.push('');
  lines.push(`- 运行 ID：\`${row.id}\``);
  lines.push(`- 状态：**${row.status}**`);
  lines.push(`- 开始：${row.started_at || '-'}　结束：${row.finished_at || '-'}`);
  lines.push(`- 抽取器：${stats.extractor || '（无 / 未配置）'}`);
  lines.push(`- 阶段：${JSON.stringify(phases)}`);
  if (row.error) lines.push(`- 错误：${row.error}`);
  lines.push('');
  lines.push('## 本班处理');
  lines.push(`- 候选事件：${stats.candidates ?? 0}`);
  if (Number.isFinite(stats.from_rowid) || Number.isFinite(stats.last_rowid)) lines.push(`- rowid 范围：${stats.from_rowid ?? '-'} → ${stats.last_rowid ?? '-'}`);
  lines.push(`- 抽取候选事实：${stats.facts_candidates ?? 0}`);
  if (stats.awaiting) lines.push(`- 待办：${stats.awaiting}`);
  const rec = stats.reconcile;
  if (rec) {
    lines.push('');
    lines.push('## L1 事实对账');
    lines.push(`- 入 active：${rec.inserted ?? 0}　重复跳过：${rec.duplicates ?? 0}　冲突（记 disputed 并挂审）：${rec.conflicts ?? 0}　新增待审：${rec.reviewQueued ?? 0}　非法跳过：${rec.skippedInvalid ?? 0}`);
  }
  lines.push('');
  lines.push('## 云端算力与脱敏（仅记录，不代表费用结算）');
  lines.push(`- 模型：${cost.model || '-'}　费用字段：${cost.usage ? JSON.stringify(cost.usage) : '无（未调用云端）'}`);
  lines.push(`- 送云前脱敏处数：${cost.redactions ?? '-'}　上游丢弃候选：${cost.dropped ?? '-'}`);
  if (staging && Array.isArray(staging.facts)) {
    lines.push('');
    lines.push(`## 抽取候选（前 ${Math.min(staging.facts.length, 20)} 条 / 共 ${staging.facts.length} 条）`);
    staging.facts.slice(0, 20).forEach((f, i) => {
      lines.push(`${i + 1}. **${f.subject}** / ${f.predicate} → ${String(f.object).slice(0, 180)}　[${f.evidence_level || 'inferred'}；来源：${(f.source_refs || []).join(', ')}]`);
    });
    if (staging.facts.length > 20) lines.push(`……其余 ${staging.facts.length - 20} 条见 staging 原件。`);
  }
  lines.push('');
  lines.push('> 说明：候选事实由云端模型按输入事件抽取，仅作派生候选；正式状态见 facts / review_queue，冲突不自动覆盖。');
  lines.push('');
  return lines.join('\n');
}

/** 写报告文件并把 report_path 回写到 night_runs（不改变 status）。runId 省略时取最近一班。 */
export function writeNightReport(store, dataDir, runId = null) {
  const row = runId ? store.db.prepare('SELECT * FROM night_runs WHERE id = ?').get(runId) : store.db.prepare('SELECT * FROM night_runs ORDER BY started_at DESC LIMIT 1').get();
  if (!row) { const e = new Error('没有找到夜班运行记录'); e.code = 'NO_RUN'; throw e; }
  let staging = null;
  const stats = parseJson(row.stats_json, {});
  const sp = stats.staging_path || row.report_path;
  if (sp && fs.existsSync(sp) && sp.endsWith('.json')) { try { staging = JSON.parse(fs.readFileSync(sp, 'utf8')); } catch { /* 报告仍可写 */ } }
  const md = renderNightReport(row, staging);
  const dir = path.join(dataDir, 'night', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${row.id}.md`);
  const tmp = out + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, md, 'utf8');
  fs.renameSync(tmp, out);
  store.db.prepare('UPDATE night_runs SET report_path = ? WHERE id = ?').run(out, row.id);
  return { runId: row.id, path: out, markdown: md };
}
