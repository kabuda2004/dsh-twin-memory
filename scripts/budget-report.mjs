#!/usr/bin/env node
/** 记忆注入预算实测（只读）：全局四文件 + twin 两卡 + memory-evolve KEY（可选）。
 * 用法：node scripts/budget-report.mjs [--memories C:/DS/memories] [--twin-data <DATA_DIR>] [--project <id>] [--json]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const chars = (p) => { try { return [...fs.readFileSync(p, 'utf8')].length; } catch { return null; } };
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const memories = path.resolve(opt('--memories', 'C:/DS/memories'));
const twinData = path.resolve(opt('--twin-data', path.join(dshHome, 'twin-memory')));
const projectId = opt('--project', process.env.DSH_TWIN_PROJECT || 'f912c8951c15');
const globalFiles = ['INDEX.md', 'MEMORY.md', 'IDENTITY.md', 'SOUL.md'];
const global = globalFiles.map((f) => ({ file: f, chars: chars(path.join(memories, f)) }));
const cards = ['constitution.md', 'status.md'].map((f) => ({ file: f, chars: chars(path.join(twinData, 'cards', f)) }));
const keyFile = path.join(dshHome, 'memories-evolve', 'projects', projectId, 'KEY.md');
const keyChars = chars(keyFile);
const globalTotal = global.reduce((n, x) => n + (x.chars || 0), 0);
const cardsTotal = cards.reduce((n, x) => n + (x.chars || 0), 0);
const result = { global: { files: global, total: globalTotal, limit: 9000 }, twinCards: { files: cards, total: cardsTotal, budget: 4000 }, oldKey: { projectId, file: keyFile, chars: keyChars }, currentFixedMemoryChars: globalTotal + (keyChars || 0) + cardsTotal, targetAfterCutover: cardsTotal, note: '只读测量；当前=全局四文件+旧KEY全量+新卡；目标=切流后仅新卡（twin prefix/工具定义另计）' };
if (args.includes('--json')) console.log(JSON.stringify(result, null, 2));
else {
  console.log('全局四文件：' + global.map((x) => `${x.file}=${x.chars}`).join('，') + `；合计 ${globalTotal}/9000`);
  console.log('twin 两卡：' + cards.map((x) => `${x.file}=${x.chars}`).join('，') + `；合计 ${cardsTotal}/4000`);
  console.log(`旧 KEY（project ${projectId}）：${keyChars == null ? '未找到' : keyChars + ' 字符'}`);
  console.log(`当前固定记忆字符≈${result.currentFixedMemoryChars}；切流后目标≈${cardsTotal}`);
}
