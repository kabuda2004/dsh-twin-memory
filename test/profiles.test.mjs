import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { createProfileDraft, confirmProfileVersion, rejectProfileDraft, listProfileVersions, getActiveProfile, diffLines } from '../lib/profiles.mjs';

function fresh() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-profiles-')); const store = new TwinStore({ dataDir: dir }).open(); return { store, close: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } }; }

test('profile_versions: draft 自动算 diff → 只能 Owner 确认 → 新版确认后旧 confirmed 变 superseded 且不删；draft 不生效', () => {
  const { store, close } = fresh();
  try {
    const d1 = createProfileDraft(store, { profile: 'self', version: '2026-12', snapshot_md: '我是无限。\n- 说话：冷静简洁\n- 习惯：先调研', source_refs: ['e1'] }, { now: new Date(2026, 11, 17, 10, 0, 0) });
    assert.equal(d1.status, 'draft'); assert.equal(d1.approved_by, null); assert.match(d1.diff_md, /首版/);
    assert.equal(getActiveProfile(store, 'self'), null, '未确认 draft 不能成为生效画像');
    assert.throws(() => confirmProfileVersion(store, d1.id, { approvedBy: '无限' }), (e) => e.code === 'AUTH_REQUIRED');
    assert.throws(() => confirmProfileVersion(store, d1.id, {}), (e) => e.code === 'AUTH_REQUIRED');
    assert.equal(listProfileVersions(store, { status: 'draft' }).length, 1);
    const c1 = confirmProfileVersion(store, d1.id, { approvedBy: 'Owner', now: new Date(2026, 11, 17, 11, 0, 0) });
    assert.equal(c1.status, 'confirmed'); assert.equal(c1.approved_by, 'Owner');
    assert.equal(getActiveProfile(store, 'self').version, '2026-12');
    // 新版本 draft 基于已确认版本算 diff
    const d2 = createProfileDraft(store, { profile: 'self', version: '2027-01', snapshot_md: '我是无限。\n- 说话：冷静简洁\n- 习惯：先调研再下结论' }, { now: new Date(2027, 0, 2, 10, 0, 0) });
    assert.match(d2.diff_md, /- - 习惯：先调研/);
    assert.match(d2.diff_md, /\+ - 习惯：先调研再下结论/);
    assert.equal(getActiveProfile(store, 'self').version, '2026-12', 'draft 不影响生效版本');
    // 未确认前再发一版 draft 也基于当前 confirmed 计算
    const c2 = confirmProfileVersion(store, d2.id, { approvedBy: 'Owner', now: new Date(2027, 0, 3, 10, 0, 0) });
    assert.equal(c2.status, 'confirmed');
    const all = listProfileVersions(store, { profile: 'self' });
    assert.equal(all.length, 2, '旧版本保留');
    assert.equal(all.find((x) => x.version === '2026-12').status, 'superseded');
    assert.equal(getActiveProfile(store, 'self').version, '2027-01');
    // 已确认不可重复确认；重复版本号不可覆盖；拒绝只作用于 draft
    assert.throws(() => confirmProfileVersion(store, d2.id, { approvedBy: 'Owner' }), /只有 draft/);
    assert.throws(() => createProfileDraft(store, { profile: 'self', version: '2027-01', snapshot_md: 'x' }), /已存在/);
    const d3 = createProfileDraft(store, { profile: 'self', version: '2027-02', snapshot_md: '尝试性改动' });
    const r3 = rejectProfileDraft(store, d3.id);
    assert.equal(r3.status, 'rejected');
    assert.equal(getActiveProfile(store, 'self').version, '2027-01', '被拒 draft 不影响生效版本');
    assert.equal(diffLines('a\nb', 'a\nb'), '（无行级变化）');
    assert.throws(() => createProfileDraft(store, { profile: '', version: '1', snapshot_md: 'x' }), /profile 必填/);
    assert.throws(() => createProfileDraft(store, { profile: 'self', version: '1', snapshot_md: ' ' }), /snapshot_md 必填/);
    // 去个人化：ownerName 可配置（默认 Owner 兼容）
    const od = createProfileDraft(store, { profile: 'demo2', version: '1', snapshot_md: '示例画像' });
    assert.throws(() => confirmProfileVersion(store, od.id, { approvedBy: 'Owner', ownerName: 'CustomOwner' }), (e) => e.code === 'AUTH_REQUIRED');
    const oc = confirmProfileVersion(store, od.id, { approvedBy: 'customowner', ownerName: 'CustomOwner' });
    assert.equal(oc.status, 'confirmed'); assert.equal(oc.approved_by, 'CustomOwner');
  } finally { close(); }
});
