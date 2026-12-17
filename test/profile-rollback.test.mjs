import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TwinStore } from '../lib/store.mjs';
import { createProfileDraft, confirmProfileVersion, rollbackProfileVersion, getActiveProfile, listProfileVersions } from '../lib/profiles.mjs';

test('profiles: rollback to previous confirmed version with owner guard', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-profile-rb-'));
  const store = new TwinStore({ dataDir: dir }).open();
  try {
    const now = new Date(2026, 11, 17, 12, 0, 0);
    const d1 = createProfileDraft(store, { profile: 'demo', version: 'v1', snapshot_md: 'old v1' }, { now });
    confirmProfileVersion(store, d1.id, { approvedBy: 'Owner', now });
    const d2 = createProfileDraft(store, { profile: 'demo', version: 'v2', snapshot_md: 'new v2' }, { now });
    confirmProfileVersion(store, d2.id, { approvedBy: 'Owner', now });
    assert.equal(getActiveProfile(store, 'demo').version, 'v2');
    assert.throws(() => rollbackProfileVersion(store, 'demo', d1.id, { approvedBy: 'assistant', now }), (e) => e.code === 'AUTH_REQUIRED');
    const rb = rollbackProfileVersion(store, 'demo', d1.id, { approvedBy: 'Owner', now });
    assert.equal(rb.status, 'confirmed');
    assert.equal(getActiveProfile(store, 'demo').version, 'v1');
    assert.equal(listProfileVersions(store, 'demo').find((x) => x.version === 'v2').status, 'superseded');
  } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
