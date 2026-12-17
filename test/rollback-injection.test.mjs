import test from 'node:test';
import assert from 'node:assert/strict';
import { rollbackInjectionConfig } from '../scripts/rollback-injection.mjs';

const SAMPLE = ['# comment', '- id: other', '  config:', '    injectCards: true', '- id: twin-memory', '  config:', '    enabled: true', '    injectCards: true', '    dataDir: C:/x', ''].join('\n');

test('rollback-injection: 只把 twin-memory 块 injectCards true 改 false，幂等，不误改其他块', () => {
  const r1 = rollbackInjectionConfig(SAMPLE);
  assert.equal(r1.changed, 1);
  const lines = r1.text.split('\n');
  assert.equal(lines[3], '    injectCards: true', '其他插件的 injectCards 不能被改');
  assert.equal(lines[7], '    injectCards: false');
  assert.equal(lines[6], '    enabled: true');
  assert.equal(lines[8], '    dataDir: C:/x');
  const r2 = rollbackInjectionConfig(r1.text);
  assert.equal(r2.changed, 0);
  assert.equal(r2.text, r1.text);
});

test('rollback-injection: 缺 twin-memory 块时拒绝（fail closed）', () => {
  assert.throws(() => rollbackInjectionConfig('- id: other\n  config:\n    injectCards: true\n'), (e) => e.code === 'BLOCK_NOT_FOUND');
});
