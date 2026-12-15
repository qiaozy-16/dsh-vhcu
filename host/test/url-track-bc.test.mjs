/**
 * @file url-track-bc.test.mjs — B+C URL track: attachment-backed signed URLs +
 * honest short-lived daemon URLs.
 *
 * Covers:
 *   - /vhcu/frame?att= serves the durable attachment PNG (200, no cookie),
 *     rejects bad/expired/tampered signatures (403), missing/non-PNG objects or
 *     privacy-blocked state (410 E_FRAME_GONE / 403), and dies on host restart.
 *   - attachmentPayloadFields: accepts===false still attaches and returns
 *     payload_mode:'url' + an att= URL; explicit url mode also attaches;
 *     identical frames dedupe (one object, one ledger entry).
 *   - attach failure: save failure keeps the short-lived daemon URL; a failed
 *     daemon fetch yields frame_url null with re-observe guidance (no dead link).
 *   - daemon URL TTL is short (5s); daemon 404 for a seq URL maps to
 *     410 E_FRAME_EVICTED; other failures stay 502 E_CAPTURE.
 *   - vhcu_get_vision_events: response copy is mutated, shared source objects
 *     are untouched; only attached events get att URLs.
 *   - cleanup: unexpired urlPins are merged AFTER the async session scan; pins
 *     issued while the scan runs are protected; expired pins are not.
 *
 * Test-only seam: VHCU_TEST_HOOKS=1 exposes signing helpers + a supervisor
 * setter on ctx.__vhcuTest. Nothing here touches a real daemon or real store.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';

import { apply } from '../../lib/index.js';
import { createMockCtx } from '../../dev/mock-ctx.mjs';

const HEX_A = 'a1'.repeat(32);
const HEX_B = 'b2'.repeat(32);
const ALT_ORIGIN = 'http://127.0.0.1:59999';
const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

// Minimal PNG signature + a few bytes; isPng only checks the 8-byte magic.
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('vhcu-test-png-body'),
]);

function objectPath(root, id) {
  return join(root, 'objects', id.slice(0, 2), id);
}

function writeObject(root, id, data = PNG) {
  mkdirSync(join(root, 'objects', id.slice(0, 2)), { recursive: true });
  writeFileSync(objectPath(root, id), data);
}

function withPlugin(fn, { services = {}, env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vhcu-urlbc-'));
  const saved = { ...process.env };
  Object.assign(process.env, {
    VHCU_TEST_HOOKS: '1',
    VHCU_MACROS_PATH: join(dir, 'macros.json'),
    VHCU_SETTINGS_PATH: join(dir, 'settings.json'),
    VHCU_SESSION_STATE_PATH: join(dir, 'session.json'),
    VHCU_ATTACHMENTS_REGISTRY: join(dir, 'attachments_registry.json'),
    VHCU_ATTACHMENTS_ROOT: join(dir, 'attachments', 'v1'),
    VHCU_SESSIONS_ROOT: join(dir, 'sessions'),
    VHCU_DISABLE_USER_TAKEOVER: '1',
    VHCU_DISABLE_FOCUS_GUARD: '1',
    VHCU_TAKEOVER_INPUT_IDLE_MS: '0',
    ...env,
  });
  const resolvedServices = typeof services === 'function' ? services(dir) : services;
  const mock = createMockCtx({ logger: silentLogger, services: resolvedServices });
  mock.ctx.webServer.setOrigin(ALT_ORIGIN);
  apply(mock.ctx);
  return Promise.resolve(fn(mock, dir, mock.ctx.__vhcuTest)).finally(() => {
    mock.dispose();
    process.env = saved;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
}

function callRoute(routes, path, { method = 'GET', headers = {}, body = null } = {}) {
  const route = routes.get(path.split('?')[0]);
  assert.ok(route, `route ${path} missing`);
  return new Promise((resolve, reject) => {
    let payload = null;
    const res = {
      headersSent: false,
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[String(k).toLowerCase()] = String(v); },
      writeHead(status, hdrs = {}) {
        this.statusCode = status;
        this.headersSent = true;
        for (const [k, v] of Object.entries(hdrs)) this.headers[k.toLowerCase()] = String(v);
      },
      end(chunk) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ''));
        resolve({ status: this.statusCode, headers: this.headers, buffer: buf, text: buf.toString('utf8') });
      },
    };
    const req = {
      method,
      url: path,
      headers: { host: '127.0.0.1', ...headers },
      async *[Symbol.asyncIterator]() {
        if (payload !== null) yield Buffer.from(payload);
      },
      on() {},
      destroy() {},
    };
    if (body !== null) {
      payload = JSON.stringify(body);
      req.headers['content-type'] = req.headers['content-type'] ?? 'application/json';
      req.headers['content-length'] = String(Buffer.byteLength(payload));
    }
    Promise.resolve(route.handler(req, res)).catch(reject);
  });
}

async function startImagePlane() {
  const state = {
    status: 200,
    png: PNG,
    hits: 0,
    lastUrl: null,
    server: null,
    port: 0,
    async close() { await new Promise((r) => state.server.close(r)); },
  };
  state.server = http.createServer((req, res) => {
    state.hits += 1;
    state.lastUrl = req.url;
    if (state.status !== 200) {
      res.writeHead(state.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'no frame captured yet' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(state.png.length) });
    res.end(state.png);
  });
  await new Promise((resolve) => state.server.listen(0, '127.0.0.1', resolve));
  state.port = state.server.address().port;
  return state;
}

function fakeStore(root) {
  const store = {
    calls: 0,
    objects: new Map(),
    async saveImage({ data }) {
      store.calls += 1;
      const id = createHash('sha256').update(data).digest('hex');
      store.objects.set(id, Buffer.from(data));
      writeObject(root, id, data);
      return { attachmentId: `sha256:${id}`, mediaType: 'image/png', bytes: data.length, width: 10, height: 10 };
    },
  };
  return store;
}

function fakeSupervisor(plane) {
  return {
    state: 'ready',
    readyInfo: { port: plane.port, token: 'tok' },
    async send() { throw new Error('not used in these tests'); },
  };
}

function execFor() {
  return { agent: { session: { requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) } } };
}

const llm = (modalities) => ({ resolveModelInfo: async () => ({ inputModalities: modalities }) });
const signedQuery = (url) => new URL(url).searchParams;

// ── attachment URL capability route ──────────────────────────────────────
test('att URL: valid signature serves the attachment PNG without a cookie', async () => {
  const root = join(mkdtempSync(join(tmpdir(), 'vhcu-urlbc-serve-')), 'v1');
  const dir = mkdtempSync(join(tmpdir(), 'vhcu-urlbc-serve-plugin-'));
  try {
    await withPlugin(async ({ routes }, _dir, hooks) => {
      writeObject(join(process.env.VHCU_ATTACHMENTS_ROOT), HEX_A);
      const url = hooks.buildAttachmentFrameUrl(HEX_A, Date.now() + 60_000);
      const res = await callRoute(routes, url.slice(ALT_ORIGIN.length));
      assert.equal(res.status, 200);
      assert.equal(res.headers['content-type'], 'image/png');
      assert.equal(res.headers['content-length'], String(PNG.length));
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(res.headers['x-vhcu-frame-storage'], 'attachment');
      assert.deepEqual(res.buffer, PNG);
      assert.equal(res.headers['x-vhcu-frame-storage'], 'attachment', 'never daemon-memory');
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('att URL: bad/expired/tampered signatures and malformed ids are 403', async () => {
  await withPlugin(async ({ routes }, _dir, hooks) => {
    writeObject(join(process.env.VHCU_ATTACHMENTS_ROOT), HEX_A);
    writeObject(join(process.env.VHCU_ATTACHMENTS_ROOT), HEX_B);
    const good = hooks.buildAttachmentFrameUrl(HEX_A, Date.now() + 60_000);
    const parsed = new URL(good);
    const badSig = new URL(good); badSig.searchParams.set('sig', '0'.repeat(64));
    assert.equal((await callRoute(routes, badSig.pathname + badSig.search)).status, 403);

    const expired = hooks.buildAttachmentFrameUrl(HEX_A, Date.now() - 1000);
    assert.equal((await callRoute(routes, expired.slice(ALT_ORIGIN.length))).status, 403);

    // A signature minted for A must not work when the att parameter is swapped to B.
    const swapped = new URL(good); swapped.searchParams.set('att', HEX_B);
    assert.equal((await callRoute(routes, swapped.pathname + swapped.search)).status, 403);

    const malformed = new URL(good); malformed.searchParams.set('att', '../../etc/passwd');
    assert.equal((await callRoute(routes, malformed.pathname + malformed.search)).status, 403);
    assert.ok(parsed.searchParams.get('sig'), 'sanity: original URL is signed');
  });
});

test('att URL: missing object / non-PNG is 410 E_FRAME_GONE; privacy blocked is 403 before read', async () => {
  await withPlugin(async ({ routes }, _dir, hooks) => {
    const root = process.env.VHCU_ATTACHMENTS_ROOT;
    const missing = hooks.buildAttachmentFrameUrl(HEX_A, Date.now() + 60_000);
    const r1 = await callRoute(routes, missing.slice(ALT_ORIGIN.length));
    assert.equal(r1.status, 410);
    assert.equal(JSON.parse(r1.text).code, 'E_FRAME_GONE');

    writeObject(root, HEX_A, Buffer.from('not a png at all'));
    const r2 = await callRoute(routes, hooks.buildAttachmentFrameUrl(HEX_A, Date.now() + 60_000).slice(ALT_ORIGIN.length));
    assert.equal(r2.status, 410, 'non-PNG object is treated as gone');
    assert.equal(JSON.parse(r2.text).code, 'E_FRAME_GONE');

    writeObject(root, HEX_A, PNG);
    hooks.state.privacy = { blocked: true, title: 'secret' };
    try {
      const r3 = await callRoute(routes, hooks.buildAttachmentFrameUrl(HEX_A, Date.now() + 60_000).slice(ALT_ORIGIN.length));
      assert.equal(r3.status, 403, 'privacy gate runs before the object read');
      assert.match(r3.text, /privacy guard|privacy/i);
    } finally {
      hooks.state.privacy = { blocked: false, title: null };
    }
  });
});

test('att URL: signatures die on host restart (new per-process secret)', async () => {
  await withPlugin(async ({ routes }, _dir, hooks) => {
    writeObject(join(process.env.VHCU_ATTACHMENTS_ROOT), HEX_A);
    const oldUrl = hooks.buildAttachmentFrameUrl(HEX_A, Date.now() + 60_000);
    // Same env/home, new plugin instance = new process secret.
    const second = createMockCtx({ logger: silentLogger });
    second.ctx.webServer.setOrigin(ALT_ORIGIN);
    apply(second.ctx);
    try {
      const res = await callRoute(second.routes, oldUrl.slice(ALT_ORIGIN.length));
      assert.equal(res.status, 403);
    } finally {
      second.dispose();
    }
    // Still fine on the original instance (sanity that the URL itself was valid).
    assert.equal((await callRoute(routes, oldUrl.slice(ALT_ORIGIN.length))).status, 200);
  });
});

test('TTL: daemon URLs are short-lived; attachment URLs keep the five-minute TTL', async () => {
  await withPlugin(async ({ routes }, _dir, hooks) => {
    writeObject(join(process.env.VHCU_ATTACHMENTS_ROOT), HEX_A);
    const daemonUrl = hooks.frameUrl({ x: 0, y: 0, w: 10, h: 10 }, { width: 10, height: 10 }, { maxWidth: 320, seq: 7 });
    const q = signedQuery(daemonUrl);
    const ttl = Number(q.get('exp')) - Date.now();
    assert.ok(ttl > 0 && ttl <= 6000, `daemon URL TTL should be about 5s, got ${ttl}`);
    assert.equal(q.get('seq'), '7');

    const attUrl = hooks.attachmentFrameUrl(HEX_A);
    const attTtl = Number(signedQuery(attUrl).get('exp')) - Date.now();
    assert.ok(attTtl > 250_000 && attTtl <= 300_500, `attachment URL TTL should be about 5min, got ${attTtl}`);
    assert.ok(hooks.urlPins.has(HEX_A), 'issuing an attachment URL pins its object');
    assert.ok((await callRoute(routes, attUrl.slice(ALT_ORIGIN.length))).status === 200);
  });
});

// ── payload choices ──────────────────────────────────────────────────────
test('accepts===false: still attaches, returns payload_mode url + an att= URL', async () => {
  const plane = await startImagePlane();
  let store;
  try {
    await withPlugin(async ({ routes }, dir, hooks) => {
      hooks.setSupervisor(fakeSupervisor(plane));
      const fields = await hooks.attachmentPayloadFields({
        exec: execFor(), roi: { x: 0, y: 0, w: 10, h: 10 }, screen: { width: 10, height: 10 },
        maxWidth: 320, seq: 5, imageWidth: 10, imageHeight: 10, mode: 'attachment',
      });
      assert.equal(fields.payload_mode, 'url');
      assert.equal(fields.payload_mode_downgraded, true);
      assert.equal(fields.attachment, undefined, 'no image block for an image-less route');
      assert.match(fields.payload_hint, /URL 只是链接/);
      assert.match(fields.url_attachment_id, /^[a-f0-9]{64}$/);
      assert.equal(store.calls, 1, 'attached even though the route cannot consume images');
      const url = hooks.frameUrlForPayload(fields, { x: 0, y: 0, w: 10, h: 10 }, { width: 10, height: 10 }, { maxWidth: 320, seq: 5 });
      assert.ok(url.includes(`att=${fields.url_attachment_id}`), url);
      // Real route serves the snapshot.
      const res = await callRoute(routes, url.slice(ALT_ORIGIN.length));
      assert.equal(res.status, 200);
      // Ledger recorded the attachment once.
      const reg = JSON.parse(readFileSync(join(dir, 'attachments_registry.json'), 'utf8'));
      assert.equal(reg.items.length, 1);
      assert.equal(reg.items[0].id, fields.url_attachment_id);
    }, { services: (dir) => { store = fakeStore(join(dir, 'attachments', 'v1')); return { attachments: store, llm: llm(['text']) }; } });
  } finally {
    await plane.close();
  }
});

test('explicit url mode still attaches and points at the snapshot; identical frames dedupe', async () => {
  const plane = await startImagePlane();
  let store;
  try {
    await withPlugin(async ({ routes }, dir, hooks) => {
      hooks.setSupervisor(fakeSupervisor(plane));
      const args = {
        exec: execFor(), roi: { x: 0, y: 0, w: 10, h: 10 }, screen: { width: 10, height: 10 },
        maxWidth: 320, seq: 5, imageWidth: 10, imageHeight: 10, mode: 'url',
      };
      const first = await hooks.attachmentPayloadFields(args);
      const second = await hooks.attachmentPayloadFields(args);
      assert.equal(first.payload_mode, 'url');
      assert.equal(first.payload_mode_downgraded, undefined, 'explicit url choice is not a downgrade');
      assert.equal(first.attachment, undefined);
      assert.match(first.payload_hint, /5 分钟/);
      assert.equal(first.url_attachment_id, second.url_attachment_id, 'identical pixels -> same content-addressed id');
      assert.equal(store.calls, 2, 'saveImage is attempted, but the host dedupes by content hash');
      const reg = JSON.parse(readFileSync(join(dir, 'attachments_registry.json'), 'utf8'));
      assert.equal(reg.items.length, 1, 'ledger dedupes by id (no unbounded growth from repeated identical frames)');
      const url = hooks.frameUrlForPayload(first, { x: 0, y: 0, w: 10, h: 10 }, { width: 10, height: 10 }, { maxWidth: 320, seq: 5 });
      assert.equal((await callRoute(routes, url.slice(ALT_ORIGIN.length))).status, 200);
    }, { services: (dir) => { store = fakeStore(join(dir, 'attachments', 'v1')); return { attachments: store, llm: llm(['text', 'image']) }; } });
  } finally {
    await plane.close();
  }
});

// ── attach failure semantics ─────────────────────────────────────────────
test('attach save failure: daemon URL stays usable (short TTL), not dropped', async () => {
  const plane = await startImagePlane();
  let store;
  try {
    await withPlugin(async (_m, _d, hooks) => {
      hooks.setSupervisor(fakeSupervisor(plane));
      const fields = await hooks.attachmentPayloadFields({
        exec: execFor(), roi: { x: 0, y: 0, w: 10, h: 10 }, screen: { width: 10, height: 10 },
        maxWidth: 320, seq: 5, imageWidth: 10, imageHeight: 10, mode: 'attachment',
      });
      assert.equal(store.calls, 1);
      assert.equal(fields.payload_mode, 'url');
      assert.equal(fields.payload_mode_downgraded, true);
      assert.equal(fields.url_attachment_id, null);
      assert.equal(fields.url_daemon_ok, true, 'fetch succeeded; only the save failed');
      assert.match(fields.payload_hint, /仅数秒内有效/);
      const url = hooks.frameUrlForPayload(fields, { x: 0, y: 0, w: 10, h: 10 }, { width: 10, height: 10 }, { maxWidth: 320, seq: 5 });
      assert.ok(url && url.includes('seq=5'), 'falls back to the live daemon frame URL');
    }, { services: () => { store = { calls: 0, async saveImage() { store.calls += 1; throw new Error('disk full'); } }; return { attachments: store, llm: llm(['text', 'image']) }; } });
  } finally {
    await plane.close();
  }
});

test('attach daemon 404: frame_url is null with re-observe guidance (no dead link)', async () => {
  const plane = await startImagePlane();
  plane.status = 404;
  let store;
  try {
    await withPlugin(async (_m, _d, hooks) => {
      hooks.setSupervisor(fakeSupervisor(plane));
      const fields = await hooks.attachmentPayloadFields({
        exec: execFor(), roi: { x: 0, y: 0, w: 10, h: 10 }, screen: { width: 10, height: 10 },
        maxWidth: 320, seq: 5, imageWidth: 10, imageHeight: 10, mode: 'attachment',
      });
      assert.equal(fields.payload_mode, 'url');
      assert.equal(fields.url_attachment_id, null);
      assert.equal(fields.url_daemon_ok, false);
      assert.match(fields.payload_hint, /请重新调用 vhcu_observe → vhcu_get_frame/);
      assert.equal(store.calls, 0, 'no attachment was saved');
      const url = hooks.frameUrlForPayload(fields, { x: 0, y: 0, w: 10, h: 10 }, { width: 10, height: 10 }, { maxWidth: 320, seq: 5 });
      assert.equal(url, null, 'a known-evicted daemon frame must not yield a valid-looking URL');
    }, { services: (dir) => { store = fakeStore(join(dir, 'attachments', 'v1')); return { attachments: store, llm: llm(['text', 'image']) }; } });
  } finally {
    await plane.close();
  }
});

// ── daemon route error mapping ───────────────────────────────────────────
test('daemon /vhcu/frame: seq + daemon 404 -> 410 E_FRAME_EVICTED; other failures stay 502', async () => {
  const plane = await startImagePlane();
  plane.status = 404;
  try {
    await withPlugin(async ({ routes }, _dir, hooks) => {
      hooks.setSupervisor(fakeSupervisor(plane));
      hooks.state.phase = 'running';
      hooks.state.privacy = { blocked: false, title: null };
      const withSeq = hooks.frameUrl({ x: 0, y: 0, w: 10, h: 10 }, { width: 10, height: 10 }, { maxWidth: 320, seq: 9 });
      const r1 = await callRoute(routes, withSeq.slice(ALT_ORIGIN.length));
      assert.equal(r1.status, 410);
      const j1 = JSON.parse(r1.text);
      assert.equal(j1.code, 'E_FRAME_EVICTED');
      assert.match(j1.error, /vhcu_observe|vhcu_get_frame/);

      // No seq + 404 (no frame captured at all): not an eviction; keep 502.
      const noSeq = hooks.frameUrl({ x: 0, y: 0, w: 10, h: 10 }, { width: 10, height: 10 }, { maxWidth: 320, seq: null });
      const r2 = await callRoute(routes, noSeq.slice(ALT_ORIGIN.length));
      assert.equal(r2.status, 502);
      assert.equal(JSON.parse(r2.text).code, 'E_CAPTURE');

      // seq + daemon 500: other failure stays 502.
      plane.status = 500;
      const r3 = await callRoute(routes, withSeq.slice(ALT_ORIGIN.length));
      assert.equal(r3.status, 502);
      assert.equal(JSON.parse(r3.text).code, 'E_CAPTURE');
    });
  } finally {
    await plane.close();
  }
});

// ── events: clone + limited attachment URL rewrite ───────────────────────
test('events: response copy is rewritten; shared ring/panel objects are not mutated', async () => {
  await withPlugin(async (_m, _d, hooks) => {
    const shared = [
      { id: 1, frame_url: 'daemon-1', rois: [{ id: 'r1', frame_url: 'daemon-r1', x: 0, y: 0, w: 10, h: 10 }], screen: { width: 10, height: 10 } },
      { id: 2, frame_url: 'daemon-2', rois: [{ id: 'r2', frame_url: 'daemon-r2', x: 0, y: 0, w: 10, h: 10 }], screen: { width: 10, height: 10 } },
    ];
    const before = JSON.stringify(shared);
    const copy = hooks.cloneEventsForResponse(shared);
    copy[0].attachment = { attachmentId: `sha256:${HEX_A}` };
    hooks.applyEventAttachmentUrls(copy);

    assert.ok(copy[0].frame_url.includes(`att=${HEX_A}`), 'attached event gets the att URL');
    assert.ok(copy[0].rois[0].frame_url.includes(`att=${HEX_A}`), 'its first ROI URL is rewritten too');
    assert.equal(copy[1].frame_url, 'daemon-2', 'unattached event keeps its URL');
    assert.equal(copy[1].rois[0].frame_url, 'daemon-r2');
    assert.equal(JSON.stringify(shared), before, 'shared event objects were never mutated');
    assert.notEqual(copy[0].rois[0], shared[0].rois[0], 'ROI objects are copies');
  });
});

test('events: attachEventImages attaches max 3 first-ROI events on the copy only', async () => {
  const plane = await startImagePlane();
  let store;
  try {
    await withPlugin(async (_m, _d, hooks) => {
      hooks.setSupervisor(fakeSupervisor(plane));
      const shared = Array.from({ length: 4 }, (_, i) => ({
        id: i + 1, frame_url: `daemon-${i + 1}`,
        rois: [{ id: `r${i + 1}`, frame_url: `daemon-r${i + 1}`, x: 0, y: 0, w: 10, h: 10 }],
        screen: { width: 10, height: 10 },
      }));
      const before = JSON.stringify(shared);
      const copy = hooks.cloneEventsForResponse(shared);
      const attached = await hooks.attachEventImages({ exec: execFor(), events: copy });
      assert.equal(attached, 3, 'EVENTS_MAX_IMAGES = 3');
      hooks.applyEventAttachmentUrls(copy);
      assert.ok(copy[0].frame_url.includes('att='));
      assert.ok(copy[2].frame_url.includes('att='));
      assert.equal(copy[3].frame_url, 'daemon-4', '4th event is not attached and keeps its URL');
      assert.equal(copy[3].attachment, undefined);
      assert.equal(store.calls, 3, 'no attachment writes beyond the three attached events');
      assert.equal(JSON.stringify(shared), before, 'source events untouched');
    }, { services: (dir) => { store = fakeStore(join(dir, 'attachments', 'v1')); return { attachments: store, llm: llm(['text', 'image']) }; } });
  } finally {
    await plane.close();
  }
});

// ── cleanup vs urlPins ───────────────────────────────────────────────────
test('cleanup: unexpired urlPins are merged AFTER the async session scan (race) and protected', async () => {
  if (typeof zlib.zstdCompressSync !== 'function') return;
  const dir = mkdtempSync(join(tmpdir(), 'vhcu-urlbc-race-'));
  const saved = { ...process.env };
  try {
    Object.assign(process.env, {
      VHCU_TEST_HOOKS: '1',
      VHCU_MACROS_PATH: join(dir, 'macros.json'),
      VHCU_SETTINGS_PATH: join(dir, 'settings.json'),
      VHCU_SESSION_STATE_PATH: join(dir, 'session.json'),
      VHCU_ATTACHMENTS_REGISTRY: join(dir, 'attachments_registry.json'),
      VHCU_ATTACHMENTS_ROOT: join(dir, 'attachments', 'v1'),
      VHCU_SESSIONS_ROOT: join(dir, 'sessions'),
      VHCU_DISABLE_USER_TAKEOVER: '1',
      VHCU_DISABLE_FOCUS_GUARD: '1',
      VHCU_TAKEOVER_INPUT_IDLE_MS: '0',
    });
    const root = join(dir, 'attachments', 'v1');
    writeObject(root, HEX_A);
    // A valid session log (unrelated content) forces the async worker scan path.
    mkdirSync(join(dir, 'sessions', 'ws', 's1'), { recursive: true });
    writeFileSync(join(dir, 'sessions', 'ws', 's1', 'session.v4.jsonl.zstd'),
      zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', version: 4 }) + '\n')));
    // Ledger: A (real object, will be pinned during the scan), B (missing object).
    writeFileSync(join(dir, 'attachments_registry.json'), JSON.stringify({
      version: 1, revision: 1, items: [{ id: HEX_A, bytes: 100, at: 1 }, { id: HEX_B, bytes: 200, at: 2 }],
    }), 'utf8');

    const logger = silentLogger;
    const mock = createMockCtx({ logger });
    mock.ctx.webServer.setOrigin(ALT_ORIGIN);
    apply(mock.ctx);
    try {
      const hooks = mock.ctx.__vhcuTest;
      const pending = callRoute(mock.routes, '/vhcu/attachments', {
        method: 'POST', headers: { 'x-vhcu': '1' }, body: { action: 'cleanup', keep_count: 0 },
      });
      // Issue (pin) an attachment URL while collectReferencedAttachmentIdsAsync
      // is still running. It must be protected by the post-await merge.
      setTimeout(() => { hooks.attachmentFrameUrl(HEX_A); }, 0);
      const res = await pending;
      assert.equal(res.status, 200, res.text);
      const body = JSON.parse(res.text);
      assert.equal(body.protectedCount, 1, 'the url-pinned id is protected');
      assert.equal(body.missing, 1, 'the unpinned missing entry was forgotten');
      assert.equal(body.trashed, 0, 'no recycle-bin call for the protected object');
      assert.equal(body.attachments.count, 1);
      assert.ok(readFileSync(objectPath(root, HEX_A)).length > 0, 'pinned object still on disk');
    } finally {
      mock.dispose();
    }
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('cleanup: expired urlPins do not protect, unexpired pins do', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vhcu-urlbc-pins-'));
  const saved = { ...process.env };
  try {
    Object.assign(process.env, {
      VHCU_TEST_HOOKS: '1',
      VHCU_MACROS_PATH: join(dir, 'macros.json'),
      VHCU_SETTINGS_PATH: join(dir, 'settings.json'),
      VHCU_SESSION_STATE_PATH: join(dir, 'session.json'),
      VHCU_ATTACHMENTS_REGISTRY: join(dir, 'attachments_registry.json'),
      VHCU_ATTACHMENTS_ROOT: join(dir, 'attachments', 'v1'),
      VHCU_SESSIONS_ROOT: join(dir, 'sessions'),
      VHCU_DISABLE_USER_TAKEOVER: '1',
      VHCU_DISABLE_FOCUS_GUARD: '1',
      VHCU_TAKEOVER_INPUT_IDLE_MS: '0',
    });
    // Both entries have no object on disk: cleanup only forgets them (no trash).
    writeFileSync(join(dir, 'attachments_registry.json'), JSON.stringify({
      version: 1, revision: 1, items: [{ id: HEX_A, bytes: 100, at: 1 }, { id: HEX_B, bytes: 200, at: 2 }],
    }), 'utf8');
    const mock = createMockCtx({ logger: silentLogger });
    mock.ctx.webServer.setOrigin(ALT_ORIGIN);
    apply(mock.ctx);
    try {
      const hooks = mock.ctx.__vhcuTest;
      hooks.urlPins.set(HEX_A, Date.now() - 1000); // already expired
      hooks.urlPins.set(HEX_B, Date.now() + 60_000); // still live
      const res = await callRoute(mock.routes, '/vhcu/attachments', {
        method: 'POST', headers: { 'x-vhcu': '1' }, body: { action: 'cleanup', keep_count: 0 },
      });
      assert.equal(res.status, 200, res.text);
      const body = JSON.parse(res.text);
      assert.equal(body.protectedCount, 1, 'only the unexpired URL pin protects');
      assert.equal(body.missing, 1, 'the expired-pin entry was reclaimed as missing');
      assert.equal(hooks.urlPins.has(HEX_A), false, 'expired pin was pruned');
      assert.equal(hooks.urlPins.has(HEX_B), true, 'live pin remains');
    } finally {
      mock.dispose();
    }
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
