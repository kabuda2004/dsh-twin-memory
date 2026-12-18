#!/usr/bin/env node
/** p5-1 人工/应急回滚：把 web profile cordis.patch.yml 里 twin-memory 的 injectCards 改回 false（停用 twin 卡片/工具；旧 KEY 摘要与 memory-global 停用状态不由本脚本恢复）。
 * 只改这一行，写前备份；DSH 配置监听会热重载（若未生效则重启 web）。用法：
 *   node scripts/rollback-injection.mjs --dry-run [--config <cordis.patch.yml>] [--reason "..."]
 *   node scripts/rollback-injection.mjs --reason "异常原因"（会真实改配置）
 *   node scripts/rollback-injection.mjs --help
 * 注意：不支持 --help 之外的未知参数；--help 只显示帮助，绝不改文件。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function rollbackInjectionConfig(text) {
  const lines = String(text).split(/\r?\n/);
  let inBlock = false; let found = false; let changed = 0; const out = [];
  for (const line of lines) {
    if (/^-\s+id:\s*/.test(line)) inBlock = /^-\s+id:\s*twin-memory\s*$/.test(line.trim());
    if (inBlock && /^\s+injectCards:\s*/.test(line)) {
      found = true;
      if (/^\s+injectCards:\s*true\s*$/.test(line)) { out.push(line.replace(/true\s*$/, 'false')); changed += 1; }
      else out.push(line);
    } else out.push(line);
  }
  if (!found) { const e = new Error('twin-memory 配置块未找到 injectCards 行，拒绝回滚（不改文件）'); e.code = 'BLOCK_NOT_FOUND'; throw e; }
  return { text: out.join('\n'), changed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('用法: node scripts/rollback-injection.mjs [--dry-run] [--config <cordis.patch.yml>] [--reason "原因"]\n只把 twin-memory.injectCards 改为 false（停用 twin 卡片/工具），写前备份。\n切流前的 memory-global/KEY 全量配置请用 rollback-cutover.mjs 恢复；--help 不会修改任何文件。');
    process.exit(0);
  }
  const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const config = path.resolve(opt('--config', path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml')));
  const reason = opt('--reason', 'manual');
  const dry = args.includes('--dry-run');
  try {
    const before = fs.readFileSync(config, 'utf8');
    const { text, changed } = rollbackInjectionConfig(before);
    let backup = null;
    if (changed > 0 && !dry) {
      backup = config + '.bak-rollback-' + new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(config, backup);
      const tmp = config + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, config);
    }
    console.log(JSON.stringify({ ok: true, changed: changed > 0, dryRun: dry, config, backup, reason, note: changed > 0 && !dry ? '已改 injectCards:false；热重载后 twin 卡片/工具停用（必要时重启 web）。旧 KEY 摘要与 memory-global 停用状态不变；要回退整个切流请用 rollback-cutover.mjs' : (changed > 0 ? 'dry-run：将关闭 twin 卡片/工具注入（未改文件）' : 'injectCards 已是 false，无需改动') }, null, 2));
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e.message, code: e.code || null }));
    process.exit(1);
  }
}
