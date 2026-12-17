/** p5-1 连续对比与异常监测（第一版）：评估单次 recall 质量、追加试验记录、汇总并给出回滚建议。不自动改配置、不删数据。 */
import fs from 'node:fs';
import path from 'node:path';

const NOISE_RE = /system-reminder|<system-reminder>|cron-task-create|工具输出|skill_content|<available_skills>/i;

export function assessRecall(query, results = [], { minTopScore = 0.35, maxDuplicates = 2 } = {}) {
  const reasons = [];
  const q = String(query ?? '').trim();
  if (!q) return { severity: 'invalid', reasons: ['EMPTY_QUERY'], ok: false };
  if (!Array.isArray(results) || results.length === 0) return { severity: 'severe', reasons: ['NO_HIT'], ok: false };
  const top = results[0] || {};
  const topScore = Number(top.score) || 0;
  if (topScore < minTopScore) reasons.push('LOW_TOP_SCORE');
  const topText = String(top.snippet || top.text || '');
  if (top.role === 'user' && NOISE_RE.test(topText)) reasons.push('PROMPT_NOISE_TOP');
  // 重复的片段/正文视为噪声重复命中
  const keys = new Map();
  for (const r of results) { const k = String(r.event_id || r.eventId || r.snippet || r.text || ''); keys.set(k, (keys.get(k) || 0) + 1); }
  const maxCount = Math.max(...keys.values());
  if (maxCount > maxDuplicates) reasons.push('DUPLICATE_TOP');
  // 截断片段很短或全是 JSON 结构时提示可读性差
  if (topText.length > 0 && topText.trim().startsWith('{')) reasons.push('JSON_SNIPPET_TOP');
  const severe = reasons.some((r) => r === 'NO_HIT' || r === 'LOW_TOP_SCORE' || r === 'PROMPT_NOISE_TOP');
  const warn = reasons.length > 0 && !severe;
  return { severity: severe ? 'severe' : warn ? 'warn' : 'ok', reasons, ok: severe || warn ? false : true, topScore, hitCount: results.length };
}

export function appendTrial(dataDir, record) {
  const dir = path.join(dataDir, 'state'); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'trials.jsonl');
  const line = JSON.stringify({ ts: new Date().toISOString(), ...record }) + '\n';
  fs.appendFileSync(file, line, 'utf8');
  return file;
}

export function readTrials(dataDir, { limit = 200 } = {}) {
  const file = path.join(dataDir, 'state', 'trials.jsonl');
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const out = [];
  for (const l of lines.slice(-limit)) { try { out.push(JSON.parse(l)); } catch { /* skip bad line */ } }
  return out;
}

export function summarizeTrials(dataDir, { limit = 200, rollbackThreshold = 3 } = {}) {
  const items = readTrials(dataDir, { limit });
  const counts = { total: items.length, ok: 0, warn: 0, severe: 0, invalid: 0 };
  const reasons = {};
  for (const it of items) { counts[it.severity] = (counts[it.severity] || 0) + 1; for (const r of it.reasons || []) reasons[r] = (reasons[r] || 0) + 1; }
  return { ...counts, reasons, severeRecent: items.slice(-rollbackThreshold).filter((x) => x.severity === 'severe').length, rollbackRecommended: items.length >= rollbackThreshold && items.slice(-rollbackThreshold).every((x) => x.severity === 'severe') };
}
