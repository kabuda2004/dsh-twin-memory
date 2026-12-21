/**
 * L0 本地检索（M2-1，零依赖）：FTS5 trigram 召回 + 中英文/短词兜底 + 轻量重排。
 *
 * 设计依据（docs/RESEARCH-NOTES.md §C）：
 *  - FTS5 trigram 对 ≥3 字的子串有效（中文「数字分身」「公众号」等）；
 *  - 2 字中文词（「火锅」）trigram 无命中 → 无 trigram 单元时走参数化 LIKE 兜底；
 *  - 不调用任何外部服务；索引是可重建派生层，原文在 l0_events / JSONL。
 *
 * 这不是"最终检索"：正式版会加可选向量/重排；当前先保证可解释、可测、不编造。
 */
import { expandLocalQuery } from './query-expansion.mjs';
const FTS_MIN_CHARS = 3;
const MAX_QUERY_UNITS = 64;
const SEP = /[\s,，。.!！?？;；:：、'"“”‘’()（）\[\]【】<>《》]+/u;
const STOP_SINGLE = new Set('的了是在和与及或吗呢吧啊就也都而很着过把被给让向对从'.split(''));
const CJK = /[\u3400-\u9fff]/u;

const QUESTION_STOP = /(分别是什么|分别是哪些|分别是哪|分别有哪些|分别是|什么是|是什么|是哪些|有哪些|是哪几个|是哪几个|是哪个|是哪里|哪几个|哪一个|哪个|哪些|哪里|哪儿|哪天|何时|为什么|怎么样|怎么办|怎么|如何|是多少|多少|是不是|能否|可否|请问)/gu;

/** 从自然问句里剥掉疑问词（只影响查询单元，不改原文/展示）。 */
export function stripQuestionWords(query) {
  const q = String(query ?? '');
  const stripped = q.replace(QUESTION_STOP, ' ').replace(/\s+/g, ' ').trim();
  return stripped || q.trim();
}

/** 供测试/工具复用的查询切分（不依赖词典；CJK 长块滑窗 trigram）。 */
export function buildQueryUnits(query) {
  const q = stripQuestionWords(query).toLowerCase();
  if (!q) return [];
  const raw = [];
  for (const chunk of q.split(SEP)) {
    if (!chunk) continue;
    const chars = [...chunk];
    if (CJK.test(chunk) && chars.length >= 4) {
      if (chars.length === 4) raw.push(chunk); // 保留完整四字词（原有查询单元契约），同时追加三字滑窗提高跨词召回
      for (let i = 0; i + FTS_MIN_CHARS <= chars.length; i += 1) raw.push(chars.slice(i, i + 3).join(''));
    } else {
      raw.push(chunk);
    }
  }
  const seen = new Set();
  const units = [];
  for (const u of raw) {
    if (!u) continue;
    if (u.length === 1 && (STOP_SINGLE.has(u) || u === ' ')) continue;
    if (seen.has(u)) continue;
    seen.add(u);
    units.push(u);
    if (units.length >= MAX_QUERY_UNITS) break;
  }
  return units;
}

function escapeLike(s) {
  return s.replace(/[\\%_]/g, '\\$&');
}

function quoteFts(s) {
  return '"' + s.replace(/"/g, '""') + '"';
}

/** 来源权威度（仅用于排序小加权；不改变命中条件）。核心根文档 > 主题文档 > 项目 KEY > 日记/流水。 */
function authority(meta, role) {
  if (meta && meta.origin === 'legacy-import') {
    const rel = String(meta.sourceRel || '');
    if (!rel.includes('/')) return 1.0;
    if (rel.startsWith('topics/')) return 0.85;
    if (rel.endsWith('/KEY.md')) return 0.75;
    if (rel.startsWith('projects/')) return 0.6;
    if (rel.startsWith('daily/')) return 0.55;
    return 0.55;
  }
  if (role === 'document') return 0.65;
  if (role === 'assistant') return 0.6;
  return 0.5;
}

function snippetAround(lowerText, original, units, maxLen = 320) {
  // 优先找最长的命中单元（更可能是实义词），而不是最早出现的碎片
  let pos = -1; let chosen = '';
  for (const u of units) {
    const i = lowerText.indexOf(u);
    if (i >= 0 && (pos < 0 || u.length > chosen.length || (u.length === chosen.length && i < pos))) { pos = i; chosen = u; }
  }
  if (pos < 0) pos = 0;
  const start = Math.max(0, pos - 40);
  const end = Math.min(original.length, start + maxLen);
  const s = original.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + s + (end < original.length ? '…' : '');
}

/** 系统提醒/技能说明/任务树等注入块不是知识记忆：命中时降权，避免长模板压过真正的知识条目。 */
const NOISE_TEXT_RE = /system-reminder|available_skills|skill_content|cron-task-create|"tree-2cb2|"unfinished":|"groups":\[/;

function noisePenalty(role, text) {
  let penalty = 0;
  if (NOISE_TEXT_RE.test(text)) penalty += 0.35;
  if ((role === 'user' || role === 'assistant') && text.length > 6000) penalty += 0.2;
  if (role === 'user' && text.length > 20000) penalty += 0.15;
  const t = text.trimStart();
  if (t.startsWith('{') || t.startsWith('[')) penalty += 0.1;
  return Math.min(0.55, penalty);
}

function mapRow(row, extra) {
  const meta = extra;
  return {
    eventId: row.event_id,
    event_id: row.event_id,
    sessionId: row.session_id,
    seq: row.seq,
    timeMs: row.time_ms,
    time: new Date(row.time_ms).toISOString(),
    type: row.type,
    role: row.role,
    snippet: extra.snippet,
    score: extra.score,
    matchedUnits: extra.matchedUnits,
    totalUnits: extra.totalUnits,
    exact: extra.exact,
    redacted: !!row.redacted,
    contentHash: row.content_hash,
    meta: extra.meta,
  };
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{query:string, limit?:number, sessionId?:string, role?:string, type?:string, sinceMs?:number, untilMs?:number, candidateLimit?:number}} opts
 */
export function searchL0(db, opts = {}) {
  const query = String(opts.query ?? '').trim();
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 10));
  const localExpansion = opts.expandLocal === false ? { added: [], expanded: query } : expandLocalQuery(query);
  const effectiveQuery = localExpansion.expanded || query;
  const units = buildQueryUnits(effectiveQuery);
  if (!query || units.length === 0) return { query, unitsCount: 0, expandedTerms: [], results: [] };

  const trigramUnits = units.filter((u) => [...u].length >= FTS_MIN_CHARS);
  const candidateLimit = Math.max(limit * 12, Math.min(Number(opts.candidateLimit) || (trigramUnits.length ? 160 : 320), 500));
  const where = [];
  const args = [];
  let from;
  let selectRank = '';
  if (trigramUnits.length > 0) {
    // FTS5 trigram 子串召回；单位用 OR 扩大候选，随后 JS 按覆盖度重排
    const ftsQuery = trigramUnits.map(quoteFts).join(' OR ');
    from = 'l0_fts JOIN l0_events e ON e.event_id = l0_fts.event_id';
    selectRank = ', bm25(l0_fts) AS rank';
    where.push('l0_fts MATCH ?');
    args.push(ftsQuery);
  } else {
    // 短词/2 字中文兜底：参数化 LIKE（OR 召回）
    from = 'l0_events e';
    const likes = units.map((u) => { args.push(`%${escapeLike(u)}%`); return "e.text LIKE ? ESCAPE '\\'"; });
    where.push('(' + likes.join(' OR ') + ')');
  }
  if (opts.sessionId) { where.push('e.session_id = ?'); args.push(String(opts.sessionId)); }
  if (opts.role) { where.push('e.role = ?'); args.push(String(opts.role)); }
  else if (!opts.includeToolRoles) {
    // 默认只检索「人对人可见」的记忆：用户消息、助手回复、导入文档。
    // 工具调用/工具结果常包含命令脚本与原始输出，噪声大；需要时显式传 role='tool'/'tool_call'。
    where.push("e.role IN ('user','assistant','document')");
  }
  if (opts.type) { where.push('e.type = ?'); args.push(String(opts.type)); }
  if (Number.isFinite(opts.sinceMs)) { where.push('e.time_ms >= ?'); args.push(opts.sinceMs); }
  if (Number.isFinite(opts.untilMs)) { where.push('e.time_ms <= ?'); args.push(opts.untilMs); }

  const sql = `SELECT e.event_id, e.session_id, e.seq, e.time_ms, e.type, e.role, e.text, e.meta_json, e.redacted, e.content_hash${selectRank}
    FROM ${from}
    WHERE ${where.join(' AND ')}
    ${trigramUnits.length ? 'ORDER BY bm25(l0_fts) ASC' : 'ORDER BY e.time_ms DESC'}
    LIMIT ?`;
  args.push(candidateLimit);
  const rows = db.prepare(sql).all(...args);
  if (rows.length === 0) return { query, expandedTerms: localExpansion.added || [], unitsCount: units.length, results: [] };

  let minT = Infinity, maxT = -Infinity;
  for (const r of rows) { if (r.time_ms < minT) minT = r.time_ms; if (r.time_ms > maxT) maxT = r.time_ms; }
  const qLower = query.toLowerCase();
  const qCleanLower = stripQuestionWords(query).toLowerCase();
  const scored = [];
  for (const row of rows) {
    const text = String(row.text ?? '');
    const lower = text.toLowerCase();
    let matched = 0;
    let freq = 0;
    for (const u of units) {
      if (!lower.includes(u)) continue;
      matched += 1;
      // 粗略词频：对较长单元计出现次数（有上限，避免长文灌水）
      let from = 0;
      for (let n = 0; n < 8; n += 1) {
        const at = lower.indexOf(u, from);
        if (at < 0) break;
        freq += 1; from = at + u.length;
      }
    }
    // 至少命中一个单元才算候选（FTS OR 可能因 tokenizer 边界带出弱候选）
    if (matched === 0) continue;
    const coverage = matched / units.length;
    const exact = lower.includes(qLower) || (qCleanLower.length >= 2 && lower.includes(qCleanLower));
    const recency = maxT > minT ? (row.time_ms - minT) / (maxT - minT) : 0.5;
    let meta = {};
    try { meta = JSON.parse(row.meta_json || '{}'); } catch { /* 坏 meta 不影响检索 */ }
    const freqScore = Math.min(1, Math.log1p(freq) / Math.log1p(12));
    const penalty = noisePenalty(row.role, text);
    const score = Math.max(0, Math.round((0.65 * coverage + 0.10 * (exact ? 1 : 0) + 0.10 * authority(meta, row.role) + 0.05 * recency + 0.10 * freqScore - penalty) * 1000) / 1000);
    scored.push({
      row, meta, matched, coverage, exact, score,
      noisy: penalty > 0,
      snippet: snippetAround(lower, text, units),
    });
  }
  // 去重：同一内容哈希/同一片段只保留最高分那条；降权后仍按分数排序，再截取 limit
  scored.sort((a, b) => (b.score - a.score) || (b.row.time_ms - a.row.time_ms));
  const dedup = [];
  const seen = new Set();
  for (const s of scored) {
    const key = s.row.content_hash || s.snippet.replace(/\s+/g, '').slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(s);
  }
  return {
    query,
    expandedTerms: localExpansion.added || [],
    unitsCount: units.length,
    results: dedup.slice(0, limit).map((s) => mapRow(s.row, {
      snippet: s.snippet, score: s.score, matchedUnits: s.matched, totalUnits: units.length,
      exact: s.exact, meta: s.meta, noisy: s.noisy,
    })),
  };
}
