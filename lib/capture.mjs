/**
 * 把 DSH 的 session/event 归一成 L0 原件记录（只保留有记忆价值的事件类型）。
 *
 * 已核实载荷（2026-12-17，见 docs/RESEARCH-NOTES.md §G）：
 *   user/message:      data.content[] {type:'text',text}; data.source.{kind,rpcId}
 *   assistant/message: data.message.content[] {type:'reasoning'|'tool-call'|'text', ...}
 *                       data.message.source.{provider,model}; data.usage
 *   tool/call:         data.{callId,name,arguments}
 *   tool/result:       data.message.content[] {type:'text'}; data.message.isError
 * 非上述类型返回 null（step/start 等噪声不进 L0；原始全量仍在 DSH session 日志里）。
 */
import { createHash } from 'node:crypto';
import { redactSecrets } from './redact.mjs';

const DEFAULT_MAX_TOOL_RESULT_CHARS = 8000;
const DEFAULT_MAX_TOOL_ARGS_CHARS = 2000;

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

function joinTextBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b) => b && (b.type === 'text' || b.type === 'input_text' || b.type === 'output_text') && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

function clip(s, max) {
  const str = String(s ?? '');
  if (!max || str.length <= max) return { text: str, truncated: false };
  return { text: str.slice(0, max), truncated: true };
}

/** 去除运行时包装噪声；只影响新采集，不改已入库原件。 */
export function stripRuntimeNoise(role, raw) {
  let s = String(raw ?? '');
  if (role === 'user') {
    s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (/^<goal_round>[\s\S]*<\/goal_round>$/.test(s)) return '';
  } else if (role === 'assistant') {
    s = s.replace(/^You are a helpful assistant\.\s*/i, '').replace(/^You are an AI agent running inside DeepSeek Harness\.\s*/i, '').trim();
  }
  return s;
}

function localDateStamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * @param {object} session - DSH session object（至少含 id；可含 header.cwd）
 * @param {object} event - session/event 的 event
 * @param {{maxToolResultChars?:number,maxToolArgsChars?:number,now?:number}} [opts]
 * @returns {null | {eventId,sessionId,seq,timeMs,type,role,text,meta,redacted,redactionCount,contentHash,createdAt,localDate}}
 */
export function normalizeDshEvent(session, event, opts = {}) {
  if (!event || typeof event.type !== 'string') return null;
  const sessionId = session?.id || session?.sessionId || event.sessionId || 'unknown-session';
  const seq = Number.isInteger(event.seq) ? event.seq : null;
  const timeMs = Number.isFinite(event.time) ? Number(event.time) : (opts.now ?? Date.now());
  const data = event.data || {};
  let role = null;
  let text = '';
  const meta = {};
  let truncated = false;

  switch (event.type) {
    case 'user/message': {
      role = 'user';
      text = joinTextBlocks(data.content);
      if (opts.filterRuntimeNoise === true) text = stripRuntimeNoise('user', text);
      if (data.source && typeof data.source === 'object') {
        if (data.source.kind) meta.sourceKind = String(data.source.kind);
        if (data.source.rpcId) meta.rpcId = String(data.source.rpcId);
      }
      break;
    }
    case 'assistant/message': {
      role = 'assistant';
      // 只取最终回复的 text 块；丢弃 reasoning 思考流与 tool-call（tool-call 由 tool/call 单独入库）
      text = joinTextBlocks(data.message?.content);
      if (opts.filterRuntimeNoise === true) text = stripRuntimeNoise('assistant', text);
      const src = data.message?.source;
      if (src && typeof src === 'object') {
        if (src.provider) meta.provider = String(src.provider);
        if (src.model) meta.model = String(src.model);
      }
      if (data.usage && typeof data.usage === 'object') meta.usage = data.usage;
      break;
    }
    case 'tool/call': {
      role = 'tool_call';
      const name = String(data.name || 'unknown');
      const args = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? '');
      const c = clip(args, opts.maxToolArgsChars ?? DEFAULT_MAX_TOOL_ARGS_CHARS);
      truncated = c.truncated;
      text = `${name} ${c.text}`;
      meta.toolName = name;
      if (data.callId) meta.callId = String(data.callId);
      break;
    }
    case 'tool/result': {
      role = 'tool';
      const msg = data.message || {};
      const raw = joinTextBlocks(msg.content) || (typeof msg.content === 'string' ? msg.content : '');
      const c = clip(raw, opts.maxToolResultChars ?? DEFAULT_MAX_TOOL_RESULT_CHARS);
      truncated = c.truncated;
      text = c.text;
      if (msg.isError === true) meta.isError = true;
      if (msg.toolCallId) meta.callId = String(msg.toolCallId);
      break;
    }
    default:
      return null;
  }

  if (!text || !text.trim()) return null;

  const red = redactSecrets(text);
  if (truncated) meta.truncated = true;
  if (red.count > 0) {
    meta.redacted = red.count;
    meta.redactionKinds = red.kinds;
  }
  const contentHash = sha256(red.text);
  const eventId = seq !== null
    ? `${sessionId}:${seq}:${event.type}`
    : `${sessionId}:${event.type}:${contentHash.slice(0, 16)}`;

  return {
    eventId,
    sessionId,
    seq,
    timeMs,
    type: event.type,
    role,
    text: red.text,
    meta,
    redacted: red.count > 0 ? 1 : 0,
    redactionCount: red.count,
    contentHash,
    createdAt: new Date(timeMs).toISOString(),
    localDate: localDateStamp(timeMs),
  };
}

export { localDateStamp, sha256, joinTextBlocks };
