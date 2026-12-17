/**
 * 历史记忆只读导入（p2-4a）：把旧全局记忆库 / 旧 memory-evolve 日志按 Markdown 切片写入 L0。
 * 铁律：只读源文件；不改/不删/不移动旧库；全部写入是追加式幂等（eventId 含内容哈希）；
 *       入库前全文脱敏；每条带 origin/sourcePath/sourceMtime/chunkIndex 等 provenance。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { localDateStamp } from './capture.mjs';
import { redactSecrets } from './redact.mjs';

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const posix = (p) => p.split(path.sep).join('/');

/** Legacy `memories` 目录：全部 .md，但跳过 archive/legacy/.git/隐藏目录。 */
function isMemoriesCandidate(relPath) {
  const parts = relPath.split('/');
  if (parts.some((p) => p.startsWith('.'))) return false;
  if (parts[0] === 'archive' || parts[0] === 'legacy' || parts[0] === 'node_modules') return false;
  return relPath.toLowerCase().endsWith('.md');
}

/** Legacy `memories-evolve` 目录：只取 projects/<id>/{KEY.md,MEMORY.md} 与 daily/*.md。 */
function isEvolveCandidate(relPath) {
  const parts = relPath.split('/');
  if (parts.some((p) => p.startsWith('.'))) return false;
  if (relPath.toLowerCase().endsWith('archive.md')) return false;
  if (parts[0] === 'daily' && parts.length === 2 && /\.md$/i.test(parts[1])) return true;
  if (parts[0] === 'projects' && parts.length === 3 && (parts[2] === 'KEY.md' || parts[2] === 'MEMORY.md')) return true;
  return false;
}

function walk(dir, base, filter, out, maxFiles) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (out.length >= maxFiles) return;
    const fp = path.join(dir, e.name);
    if (e.isDirectory()) { walk(fp, base, filter, out, maxFiles); continue; }
    if (!e.isFile()) continue;
    const rel = posix(path.relative(base, fp));
    if (filter(rel)) out.push(rel);
  }
}

/**
 * 只读扫描磁盘 → 文件清单（不写入）。
 * @param {{memoriesDir?:string, evolveDir?:string, maxFilesPerRoot?:number}} opts
 */
export function discoverLegacySources(opts = {}) {
  const max = Math.max(1, Math.min(5000, Number(opts.maxFilesPerRoot) || 3000));
  const docs = [];
  if (opts.memoriesDir && fs.existsSync(opts.memoriesDir)) {
    const base = path.resolve(opts.memoriesDir);
    const rels = [];
    walk(base, base, isMemoriesCandidate, rels, max);
    for (const rel of rels) {
      const fp = path.join(base, rel);
      const st = fs.statSync(fp);
      docs.push({ sourceKind: 'memories', sourceRoot: base, relPath: rel, filePath: fp, mtimeMs: st.mtimeMs, bytes: st.size });
    }
  }
  if (opts.evolveDir && fs.existsSync(opts.evolveDir)) {
    const base = path.resolve(opts.evolveDir);
    const rels = [];
    walk(base, base, isEvolveCandidate, rels, max);
    for (const rel of rels) {
      const fp = path.join(base, rel);
      const st = fs.statSync(fp);
      docs.push({ sourceKind: 'memories-evolve', sourceRoot: base, relPath: rel, filePath: fp, mtimeMs: st.mtimeMs, bytes: st.size });
    }
  }
  docs.sort((a, b) => (a.sourceKind + '|' + a.relPath).localeCompare(b.sourceKind + '|' + b.relPath));
  return docs;
}

function timeFromName(relPath, fallbackMs) {
  const name = path.posix.basename(relPath);
  let m = name.match(/(20\d\d)-(\d\d)-(\d\d)/);
  if (m) {
    const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0).getTime();
    if (Number.isFinite(t)) return t;
  }
  m = name.match(/(20\d\d)-(\d\d)(?!-\d)/);
  if (m) {
    const t = new Date(Number(m[1]), Number(m[2]) - 1, 15, 12, 0, 0).getTime();
    if (Number.isFinite(t)) return t;
  }
  return fallbackMs;
}

/**
 * 按 Markdown 块切片；保持原文顺序与内容（仅合并/切分空白边界）。
 * 每次尽量在空行/标题边界切；单块超长按 maxChars 硬切（优先换行）。
 */
export function chunkMarkdown(text, maxChars = 3000) {
  const max = Math.max(200, Number(maxChars) || 3000);
  const src = String(text ?? '').replace(/\r\n/g, '\n').replace(/^\uFEFF/, '').trim();
  if (!src) return [];
  const blocks = src.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const chunks = [];
  let cur = '';
  const flush = () => { if (cur) { chunks.push(cur); cur = ''; } };
  for (const block of blocks) {
    if (block.length > max) {
      flush();
      let s = block;
      while (s.length > max) {
        let cut = s.lastIndexOf('\n', max);
        if (cut < Math.floor(max * 0.5)) cut = max;
        chunks.push(s.slice(0, cut).trim());
        s = s.slice(cut).trim();
      }
      if (s) chunks.push(s);
      continue;
    }
    const next = cur ? cur + '\n\n' + block : block;
    if (next.length > max) { flush(); cur = block; } else cur = next;
  }
  flush();
  return chunks.filter(Boolean);
}

/**
 * 执行导入（幂等）。dryRun 只解析/切片统计不改 DB。
 * @param {{dataDir:string,memoriesDir?:string,evolveDir?:string,dryRun?:boolean,maxChunkChars?:number,logs?:(msg:string)=>void,maxFilesPerRoot?:number}} opts
 * @returns {{files:number,filesRead:number,chunks:number,inserted:number,skippedDuplicates:number,redactedFiles:number,redactions:number,errors:string[],roots:{memoriesDir?:string,evolveDir?:string}}}
 */
export function importLegacy(opts, storeFactory) {
  const stats = { files: 0, filesRead: 0, chunks: 0, inserted: 0, skippedDuplicates: 0, redactedFiles: 0, redactions: 0, errors: [], roots: { memoriesDir: opts.memoriesDir || null, evolveDir: opts.evolveDir || null } };
  const docs = discoverLegacySources(opts);
  stats.files = docs.length;
  const store = opts.dryRun ? null : storeFactory().open();
  const maxChunk = Math.max(200, Number(opts.maxChunkChars) || 3000);
  try {
    for (const d of docs) {
      try {
        const raw = fs.readFileSync(d.filePath, 'utf8');
        stats.filesRead += 1;
        const red = redactSecrets(raw);
        const redacted = red.count > 0;
        if (redacted) { stats.redactedFiles += 1; stats.redactions += red.count; }
        const chunks = chunkMarkdown(red.text, maxChunk);
        const timeMs = timeFromName(d.relPath, d.mtimeMs);
        const fileHash = sha256(raw);
        for (let i = 0; i < chunks.length; i += 1) {
          const text = chunks[i];
          const contentHash = sha256(text);
          const eventId = `legacy:${d.sourceKind}:${d.relPath}#${i}:${contentHash.slice(0, 16)}`;
          const rec = {
            eventId, sessionId: `legacy:${d.sourceKind}`, seq: null, timeMs, type: 'import/markdown', role: 'document',
            text, redacted,
            contentHash,
            createdAt: new Date(timeMs).toISOString(), localDate: localDateStamp(timeMs),
            meta: {
              origin: 'legacy-import', sourceKind: d.sourceKind, sourceRel: d.relPath, sourcePath: d.filePath,
              sourceMtimeMs: Math.round(d.mtimeMs), sourceBytes: d.bytes, sourceHash: fileHash,
              chunkIndex: i, chunkCount: chunks.length, ...(redacted ? { redacted: red.count } : {}),
            },
          };
          stats.chunks += 1;
          if (!opts.dryRun) {
            const r = store.appendL0(rec);
            if (r.inserted) stats.inserted += 1; else stats.skippedDuplicates += 1;
          }
        }
      } catch (e) {
        stats.errors.push(`${d.relPath}: ${e.message}`);
      }
    }
  } finally {
    if (store) store.close();
  }
  return stats;
}
