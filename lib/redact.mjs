/**
 * 敏感凭据脱敏（L0 入库前的最小防线）。
 * 原则：宁可少替换，不要误伤普通对话；对常见密钥形态做高置信替换。
 * 返回 {text, count, kinds}，count>0 表示发生了替换（原文不落进本库）。
 */
const RULES = [
  {
    kind: 'private_key_block',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    to: '[REDACTED_PRIVATE_KEY]',
  },
  {
    kind: 'jwt',
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    to: '[REDACTED_JWT]',
  },
  {
    kind: 'api_key',
    re: /\b(?:sk-[A-Za-z0-9_-]{20,}|sk-proj-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[bp]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
    to: '[REDACTED_API_KEY]',
  },
  {
    kind: 'bearer',
    re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g,
    to: '$1[REDACTED_TOKEN]',
  },
  {
    kind: 'secret_assignment',
    re: /\b((?:password|passwd|pwd|secret|client_secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token)\s*[:=：]\s*)(?!\[REDACTED)[^\s,，;；'"]{4,}/gi,
    to: '$1[REDACTED_SECRET]',
  },
  {
    kind: 'long_number',
    // 16–19 位连续数字（银行卡/长 ID 形态）；不碰 13 位毫秒时间戳
    re: /(?<![0-9A-Za-z])\d{16,19}(?![0-9A-Za-z])/g,
    to: '[REDACTED_NUMBER]',
  },
];

export function redactSecrets(input) {
  let text = String(input ?? '');
  let count = 0;
  const kinds = {};
  for (const rule of RULES) {
    let n = 0;
    text = text.replace(rule.re, (...args) => {
      n++;
      if (typeof rule.to === 'function') return rule.to(...args);
      if (rule.to.includes('$1')) return rule.to.replace('$1', args[1]);
      return rule.to;
    });
    if (n > 0) {
      count += n;
      kinds[rule.kind] = (kinds[rule.kind] || 0) + n;
    }
  }
  return { text, count, kinds };
}
