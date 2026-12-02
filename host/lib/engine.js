/**
 * @file engine.js — decide which daemon engine to run.
 *
 * Three shapes exist:
 *   - bundled:  dist/vhcu-daemon/vhcu-daemon.exe (the Release zip / full.zip)
 *   - source:   `python -m vhcu_daemon` from a development checkout
 *   - explicit: VHCU_PYTHON points at a user-managed interpreter/venv
 *
 * An npm install ships code only (no dist, no models). Without a dev tree it
 * must fail with the engine guidance instead of a confusing Python spawn error.
 */

import { existsSync as defaultExists } from 'node:fs';
import { join } from 'node:path';

export const ENGINE_MISSING_MESSAGE =
  'VHCU engine is missing. Please download the full.zip from GitHub Releases and extract it into this directory, or run scripts/install.mjs for repair.';

const SOURCE_DAEMON_ARGS = ['-u', '-m', 'vhcu_daemon'];

/**
 * @param {{root: string, env?: NodeJS.ProcessEnv, exists?: (path: string) => boolean,
 *          isDevTree?: boolean}} options
 * @returns {{mode: 'python'|'source'|'bundled', pythonPath?: string,
 *            cmd?: string, daemonArgs: string[]}}
 */
export function resolveDaemonEngine({
  root,
  env = process.env,
  exists = defaultExists,
  isDevTree = false,
} = {}) {
  if (!root) throw new TypeError('resolveDaemonEngine requires root');

  const explicit = String(env.VHCU_PYTHON ?? '').trim();
  if (explicit) {
    return { mode: 'python', pythonPath: explicit, daemonArgs: [...SOURCE_DAEMON_ARGS] };
  }

  const bundled = String(env.VHCU_ENGINE_PATH ?? '').trim()
    || join(root, 'dist', 'vhcu-daemon', 'vhcu-daemon.exe');
  const hasBundled = exists(bundled);

  // A development checkout keeps using the live Python source so tests and
  // `npm run demo` exercise the working tree, not a stale PyInstaller build.
  if (isDevTree && !(env.VHCU_USE_BUNDLED_ENGINE === '1' && hasBundled)) {
    return { mode: 'source', daemonArgs: [...SOURCE_DAEMON_ARGS] };
  }
  if (hasBundled) {
    return { mode: 'bundled', cmd: bundled, daemonArgs: [] };
  }

  const error = new Error(ENGINE_MISSING_MESSAGE);
  error.code = 'E_UNAVAILABLE';
  error.hint =
    'npm 包只包含代码，不包含引擎与模型；请下载 Release 的 full.zip 解压到插件目录，或运行 scripts/install.mjs。';
  throw error;
}
