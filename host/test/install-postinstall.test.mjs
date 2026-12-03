/**
 * @file install-postinstall.test.mjs — npm postinstall must never fail or link.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

function runPostinstall(profilePackage) {
  const root = mkdtempSync(join(tmpdir(), 'vhcu-postinstall-'));
  const dshHome = join(root, 'dsh');
  const profileDir = join(dshHome, 'profiles', 'test');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify(profilePackage, null, 2)}\n`);
  // Simulate an existing package/junction conflict that used to abort npm install.
  mkdirSync(join(profileDir, 'node_modules', 'dsh-vhcu'), { recursive: true });
  writeFileSync(join(profileDir, 'node_modules', 'dsh-vhcu', 'marker.txt'), 'keep');
  const result = spawnSync(process.execPath, ['scripts/install.mjs', '--profile', 'test', '--skip-engine'], {
    cwd: REPO,
    env: {
      ...process.env,
      DSH_HOME: dshHome,
      npm_lifecycle_event: 'postinstall',
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { root, profileDir, result };
}

test('postinstall: registration is skipped and exits 0', () => {
  const { root, profileDir, result } = runPostinstall({
    name: 'profile',
    version: '1.0.0',
    dependencies: {},
    dsh: { profile: { bundles: [] } },
  });
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /postinstall: registration skipped/);
    assert.equal(existsSync(join(profileDir, 'node_modules', 'dsh-vhcu', 'marker.txt')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('postinstall: a malformed profile is non-fatal', () => {
  const { root, result } = runPostinstall({
    name: 'profile',
    version: '1.0.0',
    dsh: { profile: { bundles: 'not-an-array' } },
  });
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /postinstall skipped \(non-fatal\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
