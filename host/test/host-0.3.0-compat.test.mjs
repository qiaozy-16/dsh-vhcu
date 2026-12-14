/**
 * Host compatibility contract for DSH 0.3.0-rc.2.
 *
 * 0.3.0 added WebRoute.auth (default 'required') and removed
 * connection.requestRejection(); 0.2.x ignores the extra `auth` field and keeps
 * using connectionRejection(). These tests pin the surface that makes both
 * hosts load the same bundle:
 *   1. every route declares auth explicitly; only the signed frame capability
 *      is anonymous;
 *   2. a 0.3.0-shaped connection service (no requestRejection) does not block
 *      the ordinary panel route;
 *   3. engines.dsh covers 0.2.2-rc.5 and 0.3.0-rc.2 and nothing unverified
 *      in between (0.2.3 pre-releases / 0.3.0-rc.1);
 *   4. the client bundle declaration is unchanged.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { apply } from '../../lib/index.js';
import { createMockCtx } from '../../dev/mock-ctx.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

function withEnv(fn) {
  const saved = { ...process.env };
  const suffix = `${process.pid}-${Date.now()}`;
  process.env.VHCU_MACROS_PATH = join(tmpdir(), `vhcu-h030-macros-${suffix}.json`);
  process.env.VHCU_SETTINGS_PATH = join(tmpdir(), `vhcu-h030-settings-${suffix}.json`);
  process.env.VHCU_SESSION_STATE_PATH = join(tmpdir(), `vhcu-h030-session-${suffix}.json`);
  process.env.VHCU_DISABLE_USER_TAKEOVER = '1';
  process.env.VHCU_DISABLE_FOCUS_GUARD = '1';
  return Promise.resolve()
    .then(() => fn())
    .finally(() => { process.env = saved; });
}

function callRoute(routes, path, { method = 'GET', headers = {} } = {}) {
  const route = routes.get(path);
  assert.ok(route, `missing route ${path}`);
  return new Promise((resolve, reject) => {
    let status = 0;
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(code) { status = code; this.headersSent = true; },
      end(text) {
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = text; }
        resolve({ status, body });
      },
    };
    const req = { method, url: path, headers: { host: '127.0.0.1', ...headers } };
    Promise.resolve(route.handler(req, res)).catch(reject);
  });
}

test('0.3.0: every route declares auth; only the signed frame capability is anonymous', async () => {
  await withEnv(async () => {
    const mock = createMockCtx({ logger: silentLogger });
    try {
      apply(mock.ctx);
      const entries = [...mock.routes.entries()];
      assert.ok(entries.length >= 11, 'expected the full route surface');
      for (const [path, route] of entries) {
        assert.equal(
          route.auth,
          path === '/vhcu/frame' ? 'anonymous' : 'required',
          `${path} auth`,
        );
      }
    } finally {
      mock.dispose();
    }
  });
});

test('0.3.0: a connection service without requestRejection does not gate the panel route', async () => {
  await withEnv(async () => {
    // 0.3.0 replaced requestRejection() with admit(); the plugin must not call
    // the removed method and must let platform route auth handle admission.
    const mock = createMockCtx({
      logger: silentLogger,
      services: { connection: { admit: () => ({ kind: 'allow' }) } },
    });
    try {
      apply(mock.ctx);
      const response = await callRoute(mock.routes, '/vhcu/state');
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      assert.equal(response.body.state.phase, 'idle');
    } finally {
      mock.dispose();
    }
  });
});

test('0.3.0: engines.dsh covers 0.2.2-rc.5 and 0.3.0-rc.2 only', () => {
  const pkg = readJson('package.json');
  assert.equal(
    pkg.engines.dsh,
    '>=0.1.5-rc.1 <0.3.0-0 || >=0.3.0-rc.2 <0.4.0-0',
  );
  // The new branch must not claim compatibility with the 0.2.3 pre-release
  // line or 0.3.0-rc.1, which were never verified.
  assert.ok(!pkg.engines.dsh.includes('0.2.3'));
  assert.ok(!pkg.engines.dsh.includes('0.3.0-rc.1'));
});

test('0.3.0: version and client bundle declaration stay consistent', () => {
  const pkg = readJson('package.json');
  const plugin = readJson('dsh.plugin.json');
  const lock = readJson('package-lock.json');
  assert.equal(pkg.version, '1.1.4');
  assert.equal(plugin.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(lock.packages[''].engines.dsh, pkg.engines.dsh);
  assert.equal(plugin.compatibility.dshReleases['0.3.0-rc.2'], 'compatible');
  assert.equal(plugin.compatibility.dshReleases['0.2.2-rc.5'], 'compatible');
  assert.deepEqual(pkg.dsh.client, { platform: 'web', inject: [] });
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
});
