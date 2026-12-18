import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const probe = "import { DEFAULT_OWNER_NAME, isOwner } from './lib/owner.mjs'; const candidate = process.env.DSH_TWIN_OWNER_NAME || 'Owner'; console.log(JSON.stringify([DEFAULT_OWNER_NAME, isOwner(candidate)]));";

test('owner 配置：新部署可用 DSH_TWIN_OWNER_NAME 指定默认主人，不依赖源码硬编码', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: repo, env: { ...process.env, DSH_TWIN_OWNER_NAME: 'DeployOwner' }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.trim()), ['DeployOwner', true]);
});

test('owner 配置：未设置环境变量时保持历史默认，不改变既有授权兼容性', () => {
  const env = { ...process.env }; delete env.DSH_TWIN_OWNER_NAME;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: repo, env, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out.trim()), ['Owner', true]);
});
