/**
 * 双身记忆体：常驻注入的「宪法卡 + 当前状态卡」（M2-3 原型）。
 *
 * 设计约束（DESIGN-CHARTER §1/§3）：
 *  - 常驻提示词目标 ≤ 4,000 字符（现状全量注入 ~6.6 万字符）；
 *  - 宪法卡（身份/关系/红线）与状态卡（画像摘要/当前关切）各 ≤ 2,000 字符；
 *  - 预算超限时 **fail closed（整体不注入）并告警**，绝不静默截断身份/规则；
 *  - 文件可缺失（返回空串，不影响宿主）；内容按原文注入（interpolate:false 防模板变量误解析）。
 *  - 仅渲染文本；是否注册 systemPrompt 由插件配置 injectCards 控制，默认 false。
 */
import fs from 'node:fs';
import path from 'node:path';

const TOTAL_DEFAULT = 4000;
const PER_CARD_DEFAULT = 2000;

function readCard(file) {
  try {
    if (!fs.existsSync(file)) return { exists: false, text: '' };
    let s = fs.readFileSync(file, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1); // 容忍 BOM
    s = s.replace(/\r\n/g, '\n').trim();
    return { exists: true, text: s };
  } catch (e) {
    return { exists: true, text: '', error: e.message };
  }
}

/**
 * @param {{dataDir?:string, constitutionPath?:string, statusPath?:string, maxCardsChars?:number, maxCardChars?:number}} opts
 * @returns {{ok:boolean, text:string, chars:number, parts:{constitutionChars:number,statusChars:number}, error?:string}}
 */
export function loadCards(opts = {}) {
  const dataDir = opts.dataDir;
  const cPath = opts.constitutionPath || (dataDir ? path.join(dataDir, 'cards', 'constitution.md') : null);
  const sPath = opts.statusPath || (dataDir ? path.join(dataDir, 'cards', 'status.md') : null);
  const totalMax = Math.max(200, Number(opts.maxCardsChars) || TOTAL_DEFAULT);
  const perMax = Math.max(100, Number(opts.maxCardChars) || PER_CARD_DEFAULT);
  const c = cPath ? readCard(cPath) : { exists: false, text: '' };
  const s = sPath ? readCard(sPath) : { exists: false, text: '' };
  if (c.error || s.error) return { ok: false, text: '', chars: 0, parts: { constitutionChars: c.text.length, statusChars: s.text.length }, error: c.error || s.error };

  const parts = [];
  if (c.text && s.text) {
    parts.push('【宪法卡 · 身份与边界（不可让渡；变更须 Owner 确认）】\n' + c.text);
    parts.push('【当前状态卡 · 画像摘要（描述性，有出处，非硬标签）】\n' + s.text);
  } else if (c.text) {
    parts.push('【宪法卡 · 身份与边界（不可让渡；变更须 Owner 确认）】\n' + c.text);
  } else if (s.text) {
    parts.push('【当前状态卡 · 画像摘要（描述性，有出处，非硬标签）】\n' + s.text);
  }
  const text = parts.join('\n\n');
  const chars = text.length;
  const out = { ok: true, text, chars, parts: { constitutionChars: c.text.length, statusChars: s.text.length } };

  if (!text) return out;
  if (c.text.length > perMax) return { ...out, ok: false, text: '', chars: 0, error: `宪法卡 ${c.text.length} 字符，超过单卡上限 ${perMax}` };
  if (s.text.length > perMax) return { ...out, ok: false, text: '', chars: 0, error: `状态卡 ${s.text.length} 字符，超过单卡上限 ${perMax}` };
  if (chars > totalMax) return { ...out, ok: false, text: '', chars: 0, error: `两卡合计 ${chars} 字符，超过常驻上限 ${totalMax}` };
  return out;
}
