/**
 * @file engine.test.mjs — bundled engine vs source daemon vs missing engine.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { ENGINE_MISSING_MESSAGE, resolveDaemonEngine } from '../lib/engine.js';

const ROOT = 'C:/plugin/dsh-vhcu';

test('engine: explicit VHCU_PYTHON wins', () => {
  const engine = resolveDaemonEngine({
    root: ROOT,
    env: { VHCU_PYTHON: 'C:/venv/python.exe' },
    exists: () => true,
    isDevTree: false,
  });
  assert.equal(engine.mode, 'python');
  assert.equal(engine.pythonPath, 'C:/venv/python.exe');
  assert.deepEqual(engine.daemonArgs, ['-u', '-m', 'vhcu_daemon']);
});

test('engine: a development tree uses the source daemon', () => {
  const engine = resolveDaemonEngine({ root: ROOT, env: {}, exists: () => false, isDevTree: true });
  assert.equal(engine.mode, 'source');
  assert.deepEqual(engine.daemonArgs, ['-u', '-m', 'vhcu_daemon']);
});

test('engine: a release install uses the bundled executable', () => {
  const expected = join(ROOT, 'dist', 'vhcu-daemon', 'vhcu-daemon.exe');
  const engine = resolveDaemonEngine({
    root: ROOT,
    env: {},
    exists: (path) => path === expected,
    isDevTree: false,
  });
  assert.equal(engine.mode, 'bundled');
  assert.equal(engine.cmd, expected);
  assert.deepEqual(engine.daemonArgs, []);
});

test('engine: a code-only npm install gets the full.zip guidance', () => {
  assert.throws(
    () => resolveDaemonEngine({ root: ROOT, env: {}, exists: () => false, isDevTree: false }),
    (error) => {
      assert.equal(error.code, 'E_UNAVAILABLE');
      assert.equal(error.message, ENGINE_MISSING_MESSAGE);
      assert.match(error.hint, /full\.zip/);
      return true;
    },
  );
});
