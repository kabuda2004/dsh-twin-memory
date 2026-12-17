import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCards } from '../lib/cards.mjs';
import { apply } from '../lib/index.js';

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'twin-cards-test-')); }
function writeCards(dir, constitution, status) {
  const cards = path.join(dir, 'cards');
  fs.mkdirSync(cards, { recursive: true });
  if (constitution !== undefined) fs.writeFileSync(path.join(cards, 'constitution.md'), constitution, 'utf8');
  if (status !== undefined) fs.writeFileSync(path.join(cards, 'status.md'), status, 'utf8');
}

test('cards: 两卡正常合并，字符数统计为最终文本长度且 ≤ 预算', () => {
  const dir = tmpDir();
  writeCards(dir, '我是无限，Owner 的数字分身。三条原则：不替他做人、记忆是本体、可交接。', '当前：记忆插件 M2 开发中；目标：先让白天闭环跑通。');
  const r = loadCards({ dataDir: dir });
  assert.equal(r.ok, true);
  assert.ok(r.chars > 0 && r.chars <= 4000);
  assert.equal(r.chars, r.text.length);
  assert.match(r.text, /宪法卡/);
  assert.match(r.text, /当前状态卡/);
  assert.match(r.text, /不替他做人/);
  assert.ok(r.parts.constitutionChars > 0 && r.parts.statusChars > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cards: 只有一张卡也可注入；两张都没有则空（不报错）', () => {
  const a = tmpDir(); writeCards(a, '只有宪法卡'); assert.equal(loadCards({ dataDir: a }).ok, true); assert.match(loadCards({ dataDir: a }).text, /只有宪法卡/);
  const b = tmpDir(); assert.equal(loadCards({ dataDir: b }).ok, true); assert.equal(loadCards({ dataDir: b }).text, '');
  fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true });
});

test('cards: 负向——超预算 fail closed（不返回截断文本）', () => {
  const dir = tmpDir();
  writeCards(dir, '宪'.repeat(2001), '状态');
  const r = loadCards({ dataDir: dir });
  assert.equal(r.ok, false);
  assert.equal(r.text, '');
  assert.match(r.error, /宪法卡 2001 字符，超过单卡上限 2000/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cards: 负向——单卡合规但合计超总预算仍 fail closed', () => {
  const dir = tmpDir();
  writeCards(dir, '宪'.repeat(2000), '状'.repeat(2000));
  const r = loadCards({ dataDir: dir, maxCardsChars: 3000 });
  assert.equal(r.ok, false);
  assert.equal(r.text, '');
  assert.match(r.error, /超过常驻上限 3000/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cards: 含 {{变量}} 的正文按字面处理（interpolate:false 标记 + 文本不丢失）', () => {
  const dir = tmpDir();
  writeCards(dir, '模板字符 {{cwd}} 必须原样保留', '状态 {{model}}');
  const r = loadCards({ dataDir: dir });
  assert.equal(r.ok, true);
  assert.ok(r.text.includes('{{cwd}}'));
  assert.ok(r.text.includes('{{model}}'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('plugin: injectCards:false 不注册 systemPrompt 段；true 时注册 twin:cards、order=20、interpolate:false 并动态反映预算错误', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-plugin-cards-'));
  // fake ctx closure: methods must write to c, not `this`
  const mk = () => {
    const c = { handlers: [], toolDefs: {}, sectionDefs: [], disposer: null };
    c.effect = (fn) => { c.disposer = fn(); };
    c.on = (name, handler, opts) => { const h = { name, handler, opts }; c.handlers.push(h); return () => { c.handlers = c.handlers.filter((x) => x !== h); }; };
    c.tools = { register(d) { c.toolDefs[d.name] = d; } };
    c.systemPrompt = { section(def) { c.sectionDefs.push(def); return () => { c.sectionDefs = c.sectionDefs.filter((x) => x !== def); }; } };
    return c;
  };
  const c1 = mk();
  apply(c1, { enabled: true, dataDir: base, injectCards: false });
  assert.equal(c1.sectionDefs.length, 0);
  c1.disposer();

  writeCards(base, '宪法卡 {{cwd}}', '状态卡');
  const c2 = mk();
  apply(c2, { enabled: true, dataDir: base, injectCards: true });
  assert.equal(c2.sectionDefs.length, 1);
  const sec = c2.sectionDefs[0];
  assert.equal(sec.name, 'twin:cards');
  assert.equal(sec.order, 20);
  assert.equal(sec.interpolate, false);
  const txt = sec.text({});
  assert.ok(txt.includes('宪法卡 {{cwd}}') && txt.includes('状态卡'));
  assert.ok(txt.length <= 4000);
  // 改坏（超预算）→ 动态返回空（fail closed，不抛错不截断）
  fs.writeFileSync(path.join(base, 'cards', 'constitution.md'), '宪'.repeat(2500), 'utf8');
  assert.equal(sec.text({}), '');
  c2.disposer();
  fs.rmSync(base, { recursive: true, force: true });
});
