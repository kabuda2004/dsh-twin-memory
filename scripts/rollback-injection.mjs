#!/usr/bin/env node
/** p5-1 人工/应急回滚：把 web profile cordis.patch.yml 里 twin-memory 的 injectCards 改回 false（旧体系原样保留）。
 * 只改这一行，写前备份；不自动重启 web。用法：
 *   node scripts/rollback-injection.mjs [--config <cordis.patch.yml>] [--reason "..."] [--dry-run]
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
    console.log(JSON.stringify({ ok: true, changed: changed > 0, dryRun: dry, config, backup, reason, note: changed > 0 && !dry ? '已改 injectCards:false；需重启 web 生效（旧注入体系仍在）' : (changed > 0 ? 'dry-run：将关闭注入' : 'injectCards 已是 false，无需改动') }, null, 2));
  } catch (e) {
    console.error(JSON.stringify({ ok: false, error: e.message, code: e.code || null }));
    process.exit(1);
  }
}
