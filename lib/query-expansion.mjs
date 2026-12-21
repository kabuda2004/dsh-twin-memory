/**
 * A3：本地同义词/主题扩展（纯本地、可审计、可回滚）。
 * 输入用户原问句，只返回需要追加的检索词；不调用模型、不生成答案、不修改原文。
 * 词典在 synonyms.mjs；公开包中该表故意为空，部署方可按自己的领域补充。
 */
import * as synonyms from './synonyms.mjs';

export function expandLocalQuery(query, groups = synonyms.LOCAL_QUERY_GROUPS || []) {
  const original = String(query ?? '').trim();
  const added = [];
  const matchedRules = [];
  if (!original) return { original, expanded: '', added: [], matchedRules };
  const lower = original.toLowerCase();
  for (const g of groups || []) {
    let hit = false;
    try { hit = g.re instanceof RegExp && g.re.test(original); } catch { hit = false; }
    if (!hit) continue;
    matchedRules.push(String(g.re));
    for (const raw of g.add || []) {
      const term = String(raw ?? '').trim();
      if (term.length < 2 || term.length > 32) continue;
      if (lower.includes(term.toLowerCase()) || added.some((x) => x.toLowerCase() === term.toLowerCase())) continue;
      added.push(term);
      if (added.length >= 12) break;
    }
    if (added.length >= 12) break;
  }
  return { original, expanded: added.length ? `${original} ${added.join(' ')}` : original, added, matchedRules };
}
