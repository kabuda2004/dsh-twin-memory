#!/usr/bin/env node
/**
 * 金题库评测（M2-4）：对本机 L0 跑 twin_recall 同款 searchL0（可指定 topK），
 * 检查「TopK 命中的原件全文是否包含必须要点」以及可选的来源提示。
 * 结果输出 JSON；不调用模型、不写 L0。
 *
 * 用法：
 *   node eval/run-gold.mjs --data-dir <dir> [--k 5] [--json] [--out report.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TwinStore } from '../lib/store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function opt(name, fallback) { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; }
const dataDir = opt('--data-dir', path.join(process.env.DSH_HOME || 'C:/DS/dsh-home', 'twin-memory'));
const k = Math.max(1, Math.min(20, Number(opt('--k', '5')) || 5));
const outPath = opt('--out', null);
const role = opt('--role', 'document'); // 默认只评导入的历史文档；避免当前会话里的重复旧事实污染测试
const jsonOnly = args.includes('--json');
const qPath = opt('--questions', path.join(here, 'gold-questions.json'));
const questions = JSON.parse(fs.readFileSync(qPath, 'utf8'));
const items = Array.isArray(questions) ? questions : questions.questions;
const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase().normalize('NFC');

const store = new TwinStore({ dataDir }).open();
let hits = 0;
let sourceHits = 0;
const details = [];
try {
  for (const q of items) {
    const res = store.searchL0({ query: q.question, limit: k, ...(role && role !== 'all' ? { role } : {}) });
    const results = res.results.map((r) => {
      const ctx = store.getL0Context(r.eventId);
      return { eventId: r.eventId, sourceRel: r.meta?.sourceRel || null, role: r.role, time: r.time, score: r.score, snippet: r.snippet, text: ctx?.target?.text || '' };
    });
    const combined = norm(results.map((r) => r.text).join('\n'));
    const missing = (q.mustContain || []).filter((kw) => !combined.includes(norm(kw)));
    const hit = results.length > 0 && missing.length === 0;
    if (hit) hits += 1;
    let sourceHit = null;
    if (q.sourceHint) {
      const hints = Array.isArray(q.sourceHint) ? q.sourceHint : [q.sourceHint];
      sourceHit = results.some((r) => r.sourceRel && hints.some((h) => r.sourceRel.includes(h)));
      if (sourceHit) sourceHits += 1;
    }
    details.push({
      id: q.id, category: q.category, question: q.question, hit, missing,
      sourceHint: q.sourceHint || null, sourceHit,
      topK: results.map((r) => ({ source: r.sourceRel || r.eventId, role: r.role, score: r.score, time: r.time, snippet: r.snippet.slice(0, 180) })),
    });
  }
} finally { store.close(); }

const withSourceHint = items.filter((q) => q.sourceHint).length;
const report = {
  createdAt: new Date().toISOString(),
  dataDir, topK: k, roleFilter: role, total: items.length,
  hits, misses: items.length - hits,
  recallAtK: Number((hits / items.length).toFixed(4)),
  sourceHintCount: withSourceHint, sourceHits,
  sourceRecall: withSourceHint ? Number((sourceHits / withSourceHint).toFixed(4)) : null,
  questionsFile: qPath,
  details,
};
if (outPath) { fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8'); }
if (jsonOnly) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`金题库评测 · ${items.length} 题 · topK=${k}`);
  console.log(`  hit ${hits}/${items.length} = recall@${k} ${(report.recallAtK * 100).toFixed(1)}% · source ${sourceHits}/${withSourceHint}`);
  for (const d of details) {
    console.log(`${d.hit ? '✅' : '❌'} ${d.id} [${d.category}] ${d.question}` + (d.hit ? '' : `  missing=${JSON.stringify(d.missing)} top=${d.topK[0]?.source || '-'}`));
  }
}
process.exitCode = hits === items.length ? 0 : 1;
