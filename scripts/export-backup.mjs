#!/usr/bin/env node
/** p5-4 / 验收 #6 一键导出 + 恢复演练（第一版）。
 * 导出：VACUUM INTO 生成一致的单文件 SQLite 快照 + 复制 l0/events JSONL 与 cards + manifest（sha256）。
 * 校验：把导出 SQLite 复制到临时目录，只读打开，核对 integrity_check、L0/FTS 计数与 manifest 一致。
 * 用法：node scripts/export-backup.mjs [--data-dir <dir>] [--out <dir>] [--no-verify]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { TwinStore } from '../lib/store.mjs';

export function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

function copyDirIfExists(src, dst) {
  if (!fs.existsSync(src)) return 0;
  let n = 0; fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name); const d = path.join(dst, ent.name);
    if (ent.isDirectory()) n += copyDirIfExists(s, d);
    else if (ent.isFile()) { fs.copyFileSync(s, d); n += 1; }
  }
  return n;
}

function listFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) listFiles(p, base, out); else if (ent.isFile()) out.push(path.relative(base, p).replace(/\\/g, '/'));
  }
  return out;
}

export function exportBackup(dataDir, outDir) {
  const srcDb = path.join(dataDir, 'twin.sqlite');
  if (!fs.existsSync(srcDb)) throw new Error('twin.sqlite 不存在：' + srcDb);
  const store = new TwinStore({ dataDir }).open();
  let stats;
  try { stats = store.stats(); fs.mkdirSync(outDir, { recursive: true }); const destDb = path.join(outDir, 'twin.sqlite'); if (fs.existsSync(destDb)) fs.rmSync(destDb); store.db.exec("VACUUM INTO '" + destDb.replace(/'/g, "''") + "'"); } finally { store.close(); }
  const eventsCopied = copyDirIfExists(path.join(dataDir, 'l0', 'events'), path.join(outDir, 'l0', 'events'));
  const cardsCopied = copyDirIfExists(path.join(dataDir, 'cards'), path.join(outDir, 'cards'));
  const files = listFiles(outDir).filter((f) => f !== 'manifest.json').map((rel) => ({ rel, bytes: fs.statSync(path.join(outDir, rel)).size, sha256: sha256File(path.join(outDir, rel)) }));
  const manifest = { format: 'twin-memory-export-v1', createdAt: new Date().toISOString(), sourceDataDir: dataDir, schemaVersion: stats.schemaVersion, counts: { l0Events: stats.l0Events, facts: stats.facts, profileVersions: stats.profileVersions }, eventsCopied, cardsCopied, files };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

export function verifyRestore(outDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
  // 1) 校验清单里的每个文件哈希
  for (const f of manifest.files) { const actual = sha256File(path.join(outDir, f.rel)); if (actual !== f.sha256) throw new Error('哈希不一致: ' + f.rel); }
  // 2) 把 SQLite 快照复制到临时目录（模拟恢复），只读打开验证
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-restore-'));
  try {
    fs.copyFileSync(path.join(outDir, 'twin.sqlite'), path.join(tmp, 'twin.sqlite'));
    const db = new DatabaseSync(path.join(tmp, 'twin.sqlite'), { readOnly: true });
    try {
      const integrity = db.prepare('PRAGMA integrity_check').get();
      const ok = Object.values(integrity || {})[0];
      const l0 = db.prepare('SELECT COUNT(*) AS c FROM l0_events').get().c;
      const fts = db.prepare('SELECT COUNT(*) AS c FROM l0_fts').get().c;
      const facts = db.prepare('SELECT COUNT(*) AS c FROM facts').get().c;
      const restoredOk = ok === 'ok' && l0 === manifest.counts.l0Events && fts === l0 && facts === manifest.counts.facts;
      return { ok: restoredOk, integrity: ok, l0Events: l0, ftsCount: fts, facts, manifestCounts: manifest.counts, filesChecked: manifest.files.length };
    } finally { db.close(); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === new URL('file:///' + path.resolve(process.argv[1]).replace(/\\/g, '/')).href) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const dataDir = path.resolve(opt('--data-dir', path.join(dshHome, 'twin-memory')));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.resolve(opt('--out', path.join(dataDir, 'exports', 'export-' + stamp)));
  try {
    const manifest = exportBackup(dataDir, outDir);
    let verify = null;
    if (!args.includes('--no-verify')) verify = verifyRestore(outDir);
    console.log(JSON.stringify({ ok: !verify || verify.ok, outDir, counts: manifest.counts, eventsCopied: manifest.eventsCopied, cardsCopied: manifest.cardsCopied, files: manifest.files.length, verify }, null, 2));
    if (verify && !verify.ok) process.exitCode = 1;
  } catch (e) { console.error('[twin-memory] export failed:', e && e.message ? e.message : String(e)); process.exitCode = 1; }
}
