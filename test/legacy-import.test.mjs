import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { discoverLegacySources, chunkMarkdown, importLegacy } from '../lib/legacy-import.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-legacy-test-'));
  const memories = path.join(root, 'memories');
  const evolve = path.join(root, 'evolve');
  const put = (p, content) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content, 'utf8'); };
  put(path.join(memories, 'MEMORY.md'), '# 核心记忆\n\nOwner 的旧事实：他曾经每周日晚上整理周报。\n\n第二段：核心里有一个暗号 api key sk-abcdefghijklmnopqrstuvwxyz0123456789。');
  put(path.join(memories, 'daily', '2026-12-16.md'), '# 2026-12-16 日记\n\n今天把公众号的旧稿归档完了。\n\n情绪：有点累但踏实。');
  put(path.join(memories, 'topics', 'foo.md'), '# 主题\n\n这是一条可检索的旧主题：青鸟七号。');
  put(path.join(memories, 'archive', 'old.md'), '# 旧归档\n\n不应导入的归档关键字：黑箱子。');
  put(path.join(memories, 'legacy', 'raw.md'), '不应导入的旧原始文件：旧机器。');
  put(path.join(memories, '.hidden', 'x.md'), '隐藏目录不应导入。');
  put(path.join(evolve, 'projects', 'abc', 'KEY.md'), '- [2026-12-01] 项目关键旧事：记忆体必须本地优先。');
  put(path.join(evolve, 'projects', 'abc', 'MEMORY.md'), '- [2026-12-02] 项目流水：跑通了一个原型。');
  put(path.join(evolve, 'projects', 'abc', 'KEY-archive.md'), '归档 KEY 不应导入：冷宫。');
  put(path.join(evolve, 'daily', '2026-12-16.md'), '今天的旧日志：影子采集跑通了。');
  put(path.join(evolve, 'daily', '.captures', 'x.jsonl'), '{}');
  return { root, memories, evolve };
}

test('legacy: 只读发现（memories 全部 md 但跳 archive/legacy/隐藏；evolve 只取 KEY/MEMORY/daily）', () => {
  const f = fixture();
  const docs = discoverLegacySources({ memoriesDir: f.memories, evolveDir: f.evolve });
  const rels = docs.map((d) => d.sourceKind + ':' + d.relPath);
  assert.ok(rels.includes('memories:MEMORY.md'));
  assert.ok(rels.includes('memories:daily/2026-12-16.md'));
  assert.ok(rels.includes('memories:topics/foo.md'));
  assert.ok(!rels.some((r) => r.includes('archive/old.md')));
  assert.ok(!rels.some((r) => r.includes('legacy/raw.md')));
  assert.ok(!rels.some((r) => r.includes('.hidden')));
  assert.ok(rels.includes('memories-evolve:projects/abc/KEY.md'));
  assert.ok(rels.includes('memories-evolve:projects/abc/MEMORY.md'));
  assert.ok(rels.includes('memories-evolve:daily/2026-12-16.md'));
  assert.ok(!rels.some((r) => r.includes('KEY-archive.md')));
  assert.ok(!rels.some((r) => r.includes('.captures')));
  fs.rmSync(f.root, { recursive: true, force: true });
});

test('legacy: chunkMarkdown 按块切片不超长、不丢正文；长块硬切', () => {
  const blocks = [];
  for (let i = 0; i < 12; i += 1) blocks.push(`第${i}段：` + '内容'.repeat(60));
  const text = '# 标题\n\n' + blocks.join('\n\n');
  const chunks = chunkMarkdown(text, 400);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) assert.ok(c.length <= 400);
  const joined = chunks.join('');
  for (let i = 0; i < 12; i += 1) assert.ok(joined.includes(`第${i}段：`));
  const long = '甲'.repeat(950);
  const cut = chunkMarkdown(long, 300);
  assert.equal(cut.length, 4);
  assert.ok(cut.every((c) => c.length <= 300));
  assert.equal(cut.join(''), long);
  assert.deepEqual(chunkMarkdown('   '), []);
});

test('legacy: importLegacy 幂等入库 + 元数据/脱敏 + 可按旧事检索 + 旧库不改动', () => {
  const f = fixture();
  const dataDir = path.join(f.root, 'data');
  const before = fs.readdirSync(f.memories).sort();
  const run1 = importLegacy({ dataDir, memoriesDir: f.memories, evolveDir: f.evolve, maxChunkChars: 500 }, () => new TwinStore({ dataDir }));
  assert.equal(run1.files, 6, '3 memories files + 3 evolve files');
  assert.ok(run1.chunks >= 5);
  assert.equal(run1.inserted, run1.chunks);
  assert.equal(run1.skippedDuplicates, 0);
  assert.ok(run1.redactedFiles >= 1, 'secret assignment was redacted');
  assert.deepEqual(run1.errors, []);
  const run2 = importLegacy({ dataDir, memoriesDir: f.memories, evolveDir: f.evolve, maxChunkChars: 500 }, () => new TwinStore({ dataDir }));
  assert.equal(run2.inserted, 0);
  assert.equal(run2.skippedDuplicates, run2.chunks);
  assert.deepEqual(fs.readdirSync(f.memories).sort(), before, 'source dir untouched');

  const store = new TwinStore({ dataDir }).open();
  try {
    const r1 = store.searchL0({ query: '青鸟七号' });
    assert.ok(r1.results.length >= 1);
    assert.equal(r1.results[0].role, 'document');
    assert.equal(r1.results[0].type, 'import/markdown');
    assert.equal(r1.results[0].meta.origin, 'legacy-import');
    assert.equal(r1.results[0].meta.sourceRel, 'topics/foo.md');
    const r2 = store.searchL0({ query: '记忆体必须本地优先' });
    assert.ok(r2.results.some((x) => x.meta.sourceRel === 'projects/abc/KEY.md'));
    const r3 = store.searchL0({ query: '归档完了' });
    assert.ok(r3.results.length >= 1);
    // 文件日期（2026-12-16 本地中午）应进 timeMs
    const d = new Date(2026, 11, 16, 12, 0, 0).getTime();
    const r4 = store.searchL0({ query: '有点累但踏实' });
    assert.ok(r4.results.length >= 1);
    assert.equal(r4.results[0].timeMs, d);
    // 脱敏：搜索原密钥不得命中，占位符可命中
    assert.equal(store.searchL0({ query: 'sk-abcdefghijklmnopqrstuvwxyz0123456789' }).results.length, 0);
    const red = store.searchL0({ query: 'REDACTED_API_KEY' });
    assert.ok(red.results.some((x) => x.redacted));
    // 跳过归档/隐藏
    assert.equal(store.searchL0({ query: '黑箱子' }).results.length, 0);
    assert.equal(store.searchL0({ query: '冷宫' }).results.length, 0);
    // 同会话旧文档可展开
    const any = r1.results[0];
    const ctx = store.getL0Context(any.eventId);
    assert.ok(ctx.target.text.includes('青鸟七号'));
  } finally { store.close(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('legacy: dryRun 不建库、不写文件', () => {
  const f = fixture();
  const dataDir = path.join(f.root, 'dry-data');
  const r = importLegacy({ dataDir, memoriesDir: f.memories, evolveDir: f.evolve, dryRun: true }, () => new TwinStore({ dataDir }));
  assert.ok(r.chunks > 0);
  assert.equal(r.inserted, 0);
  assert.equal(fs.existsSync(dataDir), false);
  fs.rmSync(f.root, { recursive: true, force: true });
});
