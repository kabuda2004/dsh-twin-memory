import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { TwinStore } from '../lib/store.mjs'; import { reconcileFacts, searchFacts } from '../lib/facts.mjs';
test('facts-search: 按 subject/predicate/tags 匹配 active facts 并回链 source_refs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-fsearch-')); const s = new TwinStore({ dataDir: dir }).open();
  try { reconcileFacts(s, [{ subject: '示例设备', predicate: '周期费用', object: '100元', tags: ['运维','预算'], evidence_level: 'observed', source_refs: ['e1'] }, { subject: '示例用户', predicate: '偏好', object: '喝绿茶', tags: ['日常'], evidence_level: 'observed', source_refs: ['e2'] }]);
    const r = searchFacts(s, '示例设备'); assert.equal(r.length, 1); assert.equal(r[0].subject, '示例设备'); assert.deepEqual(r[0].source_refs, ['e1']);
    const r2 = searchFacts(s, '预算'); assert.equal(r2[0].subject, '示例设备');
    assert.equal(searchFacts(s, '日常', { tag: '运维' }).length, 0); assert.equal(searchFacts(s, '示例设备', { tag: '运维', subject: '示例设备' }).length, 1); assert.equal(searchFacts(s, '示例设备', { subject: '示例用户' }).length, 0);
    reconcileFacts(s, [{ subject: '设备维护', predicate: '计划', object: '更换滤芯', tags: ['维护'], evidence_level: 'observed', source_refs: ['e3'] }]);
    assert.ok(searchFacts(s, '更换滤芯').some((f) => f.subject === '设备维护'));
    assert.ok(searchFacts(s, '周期费用').some((f) => f.subject === '示例设备'));
    assert.equal(searchFacts(s, '不存在的关键词xyz').length, 0);
  } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
