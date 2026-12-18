/** 事实质量门（p5-12）：在夜班抽取结果对账入库前强制校正 evidence_level。
 * 规则：模型标 verbatim 的 fact，只有 object 去空白后确实出现在其 source_refs 对应原文（或其子串）中才保留；
 * 否则说明是改写/概括 → 降级为 observed。模型自报不可信，标签由代码校验。
 */
const norm = (s) => String(s ?? '').replace(/\s+/g, '').trim();
/** 确定性后置门（只拦极明确的机器回执，不替代语义审阅）：自动任务执行结果/送达回执不是长期知识。 */
const EXECUTION_PREDICATE = /(?:执行结果|运行结果|运行回执|送达状态|发送结果|发送回执)/;
const EXECUTION_RECEIPT = /(?:[A-Z][A-Z0-9_]*_DONE\b|questions\s*=\s*\d+|reminder\s*=\s*(?:ok|PASS)|yesterday\s*=\s*answered|exit\s*=\s*0\b|HTTP\s*[:：]?\s*200\b|已送达[（(]?200)/i;
export function isExecutionLogNoise(f) {
  if (!f) return false;
  return EXECUTION_PREDICATE.test(String(f.predicate || '')) && EXECUTION_RECEIPT.test(String(f.object || ''));
}
export function enforceFactQuality(facts, events) {
  if (!Array.isArray(facts)) return { facts: [], downgraded: 0, timeFilled: 0, noiseDropped: 0 };
  const byId = new Map((events || []).map((e) => [e.eventId, e]));
  let downgraded = 0, timeFilled = 0, noiseDropped = 0;
  const out = [];
  for (const f of facts) {
    if (!f) { out.push(f); continue; }
    if (isExecutionLogNoise(f)) { noiseDropped += 1; continue; }
    let nf = f;
    if (nf.evidence_level === 'verbatim') {
      const refs = Array.isArray(nf.source_refs) ? nf.source_refs : [];
      const src = norm(refs.map((id) => byId.get(id)?.text || '').join('\n'));
      const obj = norm(nf.object);
      if (!(obj && src && src.includes(obj))) { downgraded += 1; nf = { ...nf, evidence_level: 'observed' }; }
    }
    // 质量门：模型未给 valid_from 时，用被引 L0 事件的最早发生时间作为“首次可考证时间”，不再留空；不伪造事件之外的时间。
    if (!nf.valid_from) {
      const refs = Array.isArray(nf.source_refs) ? nf.source_refs : [];
      const times = refs.map((id) => Number(byId.get(id)?.timeMs)).filter((t) => Number.isFinite(t) && t > 0);
      if (times.length) { nf = { ...nf, valid_from: new Date(Math.min(...times)).toISOString() }; timeFilled += 1; }
    }
    out.push(nf);
  }
  return { facts: out, downgraded, timeFilled, noiseDropped };
}
