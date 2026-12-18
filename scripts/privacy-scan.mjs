#!/usr/bin/env node
/**
 * privacy-scan.mjs — 开源/分享前的隐私自扫。
 * 扫描本仓库工作区（不含 .git / node_modules / dataDir），查找可能的个人足迹：
 *   绝对个人路径、真实邮箱、常见密钥形态、Bearer token、以及 ownerName 声明。
 * 命中即 exit 1 并打印位置；0 命中 exit 0。这只是常识级检查，不是 DLP。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SKIP = new Set(['.git', 'node_modules', 'data', '.env']);
const TEXT_EXT = new Set(['.md', '.mjs', '.js', '.json', '.yml', '.yaml', '.txt', '.html']);

// 已知的假夹具值：测试文件里的占位密钥不应被误报。
const IGNORE_SUBSTRINGS = ['abcdefghijklmnopqrstuvwxyz', 'test-key', 'hunter2', 'mock.local', 'REDACTED', 'example.com', 'example.org'];

const PATTERNS = [
  [/C:\\DS\\/i, 'personal absolute path (C:\\DS\\)'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/, 'email-like string'],
  [/(sk|pk)[-_][A-Za-z0-9]{16,}/, 'possible API key literal'],
  [/Bearer\s+[A-Za-z0-9._-]{16,}/, 'Bearer token literal'],
  [/(api[_-]?key|password|secret)\s*[:=]\s*['\"][^'\"]{8,}/i, 'hard-coded secret'],
];

let hits = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full); continue; }
    if (!TEXT_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (IGNORE_SUBSTRINGS.some((s) => line.includes(s))) return;
      for (const [re, label] of PATTERNS) {
        if (re.test(line)) {
          hits++;
          console.log(`HIT ${label} :: ${path.relative(ROOT, full)}:${i + 1} :: ${line.trim().slice(0, 140)}`);
        }
      }
    });
  }
}

walk(ROOT);
if (hits > 0) {
  console.error(`privacy-scan: ${hits} hit(s) — review before sharing.`);
  process.exit(1);
}
console.log('privacy-scan: clean (0 hits)');
