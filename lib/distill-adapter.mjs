/**
 * 夜班云端抽取适配器（M3-2）：云端只作算力；记忆本体、原文与产出都留本机。
 * 安全边界：只发送再次脱敏 + 截断后的文本；不发送整个 L0 库；只接受能溯源到本批 eventId 的候选事实；
 * 无凭据/超限/超时/格式错都不重试风暴、不写假事实，由 night worker 记 failed 并保持断点不动。
 */
import { redactSecrets } from './redact.mjs';

const LEVELS = new Set(['verbatim', 'observed', 'inferred', 'confirmed']);

function extractJson(text) {
  let s = String(text || '').trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1].trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error('云端返回不是合法 JSON');
}

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * @param {{baseUrl?:string, apiKey:string, model?:string, fetchImpl?:Function, timeoutMs?:number, maxInputChars?:number, maxOutputTokens?:number, temperature?:number}} opts
 */
export function createCloudExtractor(opts = {}) {
  const apiKey = opts.apiKey;
  const baseUrl = String(opts.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const model = opts.model || process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 60000);
  const maxInputChars = Math.max(500, Number(opts.maxInputChars) || 24000);
  const maxOutputTokens = Math.max(100, Number(opts.maxOutputTokens) || 1600);
  if (!apiKey) { const e = new Error('云端抽取缺少 API key（未配置凭据，不会发请求）'); e.code = 'NO_CREDENTIALS'; throw e; }
  if (typeof fetchImpl !== 'function') throw new Error('云抽取需要 fetch 实现');

  return {
    name: `cloud:${model}`,
    async extract({ events }) {
      let redactions = 0;
      const payloadEvents = [];
      for (const e of events || []) {
        const rr = redactSecrets(String(e.text ?? ''));
        redactions += rr.count || 0;
        const text = rr.text.replace(/\r\n/g, '\n').trim().slice(0, 1500);
        if (!text) continue;
        payloadEvents.push({ id: e.eventId, role: e.role, time: Number.isFinite(e.timeMs) ? new Date(e.timeMs).toISOString() : undefined, text });
      }
      const userContent = JSON.stringify({ events: payloadEvents });
      if (userContent.length > maxInputChars) {
        const e = new Error(`本批送云文本 ${userContent.length} 字符超过上限 ${maxInputChars}；请减小 maxEvents 重试`); e.code = 'INPUT_TOO_LARGE'; throw e;
      }
      const system = '你是长期记忆助理。只根据给定事件抽取值得长期记住的候选事实，不推断未写明的信息。只输出 JSON 对象：{"facts":[{"subject":"...","predicate":"...","object":"...","evidence_level":"verbatim|observed|inferred","confidence":0.0,"source_refs":["eventId"],"tags":["..."],"valid_from":"可选 YYYY-MM-DD 或 ISO 时间","cardinality":"single|multi"}]}。evidence_level 严格区分：verbatim 仅当 object 基本逐字摘自原文；任何概括、改写、压缩一律用 observed 或 inferred。若事实是临时状态/某版本行为/某日事件，valid_from 填对应时间且不要写成永久规律。confidence 要保守（有改写或时间不确定时 ≤0.8）。每条事实必须加 cardinality：同一 subject+predicate 在同一时刻只允许一个值的属性/状态填 single；可并列多项的清单/场景/功能/发现/要点填 multi。实体名写规范名：Owner（别名 布鲁斯/用户）统一写 Owner；无限是数字侧角色，单独写 无限，不与 Owner 合并。每条事实必须给至少一个来自输入的 source_refs；没有可记事实就输出 {"facts":[]}。不要复述密钥或凭据。';
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res;
      try {
        res = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST', signal: controller.signal,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, temperature: opts.temperature ?? 0.1, max_tokens: maxOutputTokens, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: userContent }] }),
        });
      } catch (err) {
        const e = new Error(controller.signal.aborted ? `云端抽取超时（${timeoutMs}ms）` : `云端请求失败：${err.message}`); e.code = controller.signal.aborted ? 'TIMEOUT' : 'NETWORK'; throw e;
      } finally { clearTimeout(timer); }
      if (!res || !res.ok) {
        let detail = ''; try { detail = (await res.text()).slice(0, 300); } catch { /* ignore */ }
        const e = new Error(`云端返回 HTTP ${res?.status ?? '?'} ${detail}`); e.code = 'HTTP_ERROR'; e.status = res?.status; throw e;
      }
      let data; try { data = await res.json(); } catch { const e = new Error('云端响应不是 JSON'); e.code = 'BAD_RESPONSE'; throw e; }
      const content = data?.choices?.[0]?.message?.content;
      const parsed = extractJson(content);
      if (!parsed || !Array.isArray(parsed.facts)) { const e = new Error('云端 JSON 缺少 facts 数组'); e.code = 'BAD_SHAPE'; throw e; }
      const ids = new Set(payloadEvents.map((p) => p.id));
      const facts = []; let dropped = 0;
      for (const raw of parsed.facts) {
        if (!raw || typeof raw !== 'object') { dropped++; continue; }
        const subject = clean(raw.subject, 120), predicate = clean(raw.predicate, 100), object = clean(raw.object, 1200);
        const refs = Array.isArray(raw.source_refs) ? raw.source_refs.map(String).filter((id) => ids.has(id)) : [];
        if (!subject || !predicate || !object || refs.length === 0) { dropped++; continue; }
        const level = LEVELS.has(raw.evidence_level) ? raw.evidence_level : 'inferred';
        let conf = Number(raw.confidence); if (!Number.isFinite(conf)) conf = null; else conf = Math.max(0, Math.min(1, conf));
        facts.push({ subject, predicate, object, evidence_level: level, confidence: conf, source_refs: [...new Set(refs)], tags: Array.isArray(raw.tags) ? raw.tags.map((t) => clean(t, 40)).filter(Boolean).slice(0, 8) : [], extractor: `cloud:${model}` });
        if (facts.length >= 100) break;
      }
      return { facts, dropped, redactions, usage: data.usage || null, model: data.model || model };
    },
  };
}
