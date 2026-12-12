/**
 * HTTP admission: every browser API route must pass DSH Connection's
 * Host/Origin/browser-auth gate; /vhcu/frame is a signed capability and is
 * intentionally exempt because attachment readers do not carry a browser
 * session cookie.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { apply } from '../../lib/index.js';
import { createMockCtx } from '../../dev/mock-ctx.mjs';

const suffix = `${process.pid}-${Date.now()}`;
const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

function withEnv(fn) {
  const saved = { ...process.env };
  process.env.VHCU_MACROS_PATH = join(tmpdir(), `vhcu-http-macros-${suffix}.json`);
  process.env.VHCU_SETTINGS_PATH = join(tmpdir(), `vhcu-http-settings-${suffix}.json`);
  process.env.VHCU_SESSION_STATE_PATH = join(tmpdir(), `vhcu-http-session-${suffix}.json`);
  process.env.VHCU_DISABLE_USER_TAKEOVER = '1';
  process.env.VHCU_DISABLE_FOCUS_GUARD = '1';
  try {
    return fn(saved);
  } finally {
    process.env = saved;
  }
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

test('connection rejection blocks /vhcu/state before its handler', async () => {
  await withEnv(async () => {
    const mock = createMockCtx({
      logger: silentLogger,
      services: { connection: { requestRejection: () => 401 } },
    });
    try {
      apply(mock.ctx);
      const response = await callRoute(mock.routes, '/vhcu/state');
      assert.equal(response.status, 401);
      assert.equal(response.body.error, 'connection admission rejected');
    } finally {
      mock.dispose();
    }
  });
});

test('every browser route is gated, not just /vhcu/state', async () => {
  await withEnv(async () => {
    const mock = createMockCtx({
      logger: silentLogger,
      services: { connection: { requestRejection: () => 401 } },
    });
    try {
      apply(mock.ctx);
      const guarded = [...mock.routes.keys()].filter((path) => path !== '/vhcu/frame');
      assert.ok(guarded.length >= 10, 'expected the browser route surface');
      for (const path of guarded) {
        const response = await callRoute(mock.routes, path);
        assert.equal(response.status, 401, `${path} was not admission-gated`);
      }
    } finally {
      mock.dispose();
    }
  });
});

test('connection admission allows the normal panel GET', async () => {
  await withEnv(async () => {
    const mock = createMockCtx({
      logger: silentLogger,
      services: { connection: { requestRejection: () => undefined } },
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

test('missing connection service keeps the old same-origin behavior', async () => {
  await withEnv(async () => {
    const mock = createMockCtx({ logger: silentLogger });
    try {
      apply(mock.ctx);
      const response = await callRoute(mock.routes, '/vhcu/state', {
        headers: { origin: 'https://evil.example' },
      });
      assert.equal(response.status, 403);
      assert.equal(response.body.error, 'cross-origin');
    } finally {
      mock.dispose();
    }
  });
});

test('signed frame capability is not double-gated by browser admission', async () => {
  await withEnv(async () => {
    const mock = createMockCtx({
      logger: silentLogger,
      services: { connection: { requestRejection: () => 401 } },
    });
    try {
      apply(mock.ctx);
      const response = await callRoute(mock.routes, '/vhcu/frame', {
        headers: { host: '127.0.0.1' },
      });
      assert.equal(response.status, 403);
      assert.match(String(response.body.error), /invalid or expired frame link/);
    } finally {
      mock.dispose();
    }
  });
});
