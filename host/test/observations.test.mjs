import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ERROR_CODES } from '../../contract/lib/contract.js';
import {
  HOST_ERRORS,
  HOST_ERROR_CODES,
  hostError,
  hostErrorResult,
} from '../lib/errors.js';
import {
  createObservationRegistry,
  normalizeRect,
  REF_PATTERN,
  SNAPSHOT_ID_PATTERN,
} from '../lib/observations.js';
import { DEFAULT_SETTINGS, SettingsStore, mergeSettings } from '../lib/settings.js';
import { apply } from '../../lib/index.js';
import { createMockCtx } from '../../dev/mock-ctx.mjs';

const target = (hwnd = 0x1234, title = 'Test Window') => ({ kind: 'window', hwnd, title });
const rawElement = (overrides = {}) => ({
  workerElementToken: 'worker-secret-token-1',
  role: 'Button',
  name: '保存',
  automationId: 'saveBtn',
  className: 'Button',
  bounds: { x: 10, y: 20, width: 100, height: 30 },
  boundsSpace: 'screen_physical',
  enabled: true,
  offscreen: false,
  patterns: ['Invoke'],
  ...overrides,
});
const assertErrorCode = (fn, code) => {
  assert.throws(fn, (error) => {
    assert.equal(error?.code, code);
    return true;
  });
};

test('errors.js exports ten host-only definitions, unique and absent from contract ERROR_CODES', () => {
  assert.equal(HOST_ERROR_CODES.length, 10);
  assert.equal(new Set(HOST_ERROR_CODES).size, 10);
  for (const code of HOST_ERROR_CODES) {
    const def = HOST_ERRORS[code];
    assert.equal(def.code, code);
    assert.equal(def.retryable, false);
    assert.equal(typeof def.error, 'string');
    assert.ok(def.error.length > 0);
    assert.equal(typeof def.hint, 'string');
    assert.ok(def.hint.length > 0);
    assert.equal(code in ERROR_CODES, false, `${code} must not enter the daemon contract`);
  }
  const snap = hostError('E_SNAPSHOT_EXPIRED');
  assert.equal(snap.code, 'E_SNAPSHOT_EXPIRED');
  assert.equal(snap.retryable, false);
  assert.equal(snap.hint, HOST_ERRORS.E_SNAPSHOT_EXPIRED.hint);
  assert.deepEqual(hostErrorResult('E_WINDOW_CHANGED'), {
    ok: false,
    code: 'E_WINDOW_CHANGED',
    error: HOST_ERRORS.E_WINDOW_CHANGED.error,
    hint: HOST_ERRORS.E_WINDOW_CHANGED.hint,
  });
  assert.throws(() => hostError('E_NOT_A_HOST_CODE'), /unknown host error code/);
});

test('registry keeps ref -> {snapshotId,hwnd,workerElementToken,bounds,patterns} internal and hides the worker token', () => {
  let t = 1000;
  const registry = createObservationRegistry({ now: () => t });
  const observation = registry.addUiaObservation({
    kind: 'uia',
    target: target(0x1234),
    resolvedFrom: 'explicit',
    source: ['uia'],
    validity: { windowBounds: { x: 10, y: 20, w: 300, h: 200 }, focusEpoch: 2 },
    elements: [rawElement({ value: 'Alice' })],
  });
  assert.equal(SNAPSHOT_ID_PATTERN.test(observation.snapshotId), true);
  assert.equal(observation.kind, 'uia');
  const ref = observation.elements[0].ref;
  assert.equal(REF_PATTERN.test(ref), true);
  assert.equal('element_id' in observation.elements[0], false);
  assert.equal('workerElementToken' in observation.elements[0], false);
  assert.equal('source' in observation.elements[0], false);
  assert.equal(JSON.stringify(observation).includes('worker-secret-token-1'), false);

  const mapping = registry.resolveRef(ref);
  assert.deepEqual(mapping, {
    ref,
    snapshotId: observation.snapshotId,
    hwnd: 0x1234,
    workerElementToken: 'worker-secret-token-1',
    bounds: { x: 10, y: 20, w: 100, h: 30 },
    patterns: ['Invoke'],
  });
  mapping.patterns.push('Hacked');
  mapping.bounds.x = 999;
  assert.deepEqual(registry.resolveRef(ref).patterns, ['Invoke']);
  assert.equal(registry.resolveRef(ref).bounds.x, 10);

  // Old/legacy tokens are not refs; new refs are not legacy tokens.
  assertErrorCode(() => registry.resolveRef('el_legacy_old_token'), 'E_ELEMENT_NOT_FOUND');
  assertErrorCode(() => registry.resolveRef(ref, { snapshotId: 'snap_000000000000' }), 'E_SNAPSHOT_STALE');
  assertErrorCode(() => registry.resolveRef(ref, { snapshotId: 'bad' }), 'E_SNAPSHOT_NOT_FOUND');
  assertErrorCode(() => registry.resolveRef(ref, { expectHwnd: 0x9999 }), 'E_TARGET_CHANGED');
});

test('VhcElement view normalizes bounds, keeps patterns, omits element source and degrades unknown bounds to null', () => {
  const registry = createObservationRegistry({ now: () => 5000 });
  const obs = registry.addUiaObservation({
    kind: 'uia',
    target: target(),
    source: ['uia'],
    validity: { frameSeq: 3, changeId: 4, focusEpoch: 1, focusedHwnd: 0x1234 },
    elements: [
      rawElement({ patterns: ['Invoke', 'Toggle', 7] }),
      rawElement({
        workerElementToken: 'worker-token-2',
        bounds: { x: 1, y: 2, width: 0, height: 0 },
        boundsSpace: 'screen_physical',
        patterns: [],
      }),
      rawElement({ workerElementToken: 'worker-token-3', boundsSpace: 'mixed' }),
    ],
  });
  assert.equal(obs.source.length, 1);
  assert.equal(obs.source[0], 'uia');
  assert.equal(obs.complete, true);
  assert.deepEqual(obs.limitations, []);
  assert.deepEqual(obs.validity, { focusEpoch: 1, frameSeq: 3, changeId: 4, focusedHwnd: 0x1234 });
  const [first, second, third] = obs.elements;
  assert.equal(first.boundsSpace, 'screen_physical');
  assert.deepEqual(first.bounds, { x: 10, y: 20, w: 100, h: 30 });
  assert.deepEqual(first.patterns, ['Invoke', 'Toggle']);
  assert.equal('source' in first, false);
  assert.deepEqual(second.bounds, null);
  assert.equal(second.boundsSpace, 'unknown');
  assert.equal(second.patterns.length, 0);
  assert.deepEqual(third.bounds, null);
  assert.equal(third.boundsSpace, 'unknown');
  assert.equal(registry.resolveRef(second.ref).bounds, null);
});

test('complete iff limitations empty; only scene may use the double-unavailable empty source exception', () => {
  const registry = createObservationRegistry({ now: () => 6000 });
  const limited = registry.addUiaObservation({
    kind: 'uia',
    target: target(101),
    source: ['uia'],
    limitations: [{ code: 'TRUNCATED', detail: 'limit hit' }],
    elements: [rawElement({ workerElementToken: 'w-trunc', name: 'x' })],
  });
  assert.equal(limited.complete, false);
  assert.equal(limited.complete, limited.limitations.length === 0);

  const scene = registry.addUiaObservation({
    kind: 'scene',
    target: target(102),
    source: [],
    limitations: [
      { code: 'UIA_UNAVAILABLE', detail: 'no elements' },
      { code: 'OCR_PARTIAL', detail: 'no OCR text' },
    ],
    elements: [],
  });
  assert.deepEqual(scene.source, []);
  assert.equal(scene.complete, false);
  assert.equal(scene.complete, scene.limitations.length === 0);

  assert.throws(() => registry.addUiaObservation({
    kind: 'scene', target: target(103), source: [], limitations: [{ code: 'UIA_UNAVAILABLE' }], elements: [],
  }), /UIA_UNAVAILABLE and OCR_PARTIAL/);
  assert.throws(() => registry.addUiaObservation({
    kind: 'uia', target: target(104), source: [], limitations: [], elements: [],
  }), /non-empty source/);
  assert.throws(() => registry.addUiaObservation({
    kind: 'uia', target: target(105), source: ['uia'], limitations: [{ code: 'NOT_A_CODE' }], elements: [],
  }), /invalid snapshot limitation/);
  assert.equal(normalizeRect({ x: '1', y: 2, width: 3, height: 4 }).w, 3);
  assert.equal(normalizeRect({ x: 1, y: 2, w: 0, h: 4 }), null);
});

test('TTL expiry turns a ref into E_SNAPSHOT_EXPIRED and removes the snapshot', () => {
  let t = 10_000;
  const registry = createObservationRegistry({ now: () => t, config: { ttlMs: 1000, historyPerTarget: 8, maxSnapshots: 32 } });
  const obs = registry.addUiaObservation({
    kind: 'uia', target: target(201), source: ['uia'], elements: [rawElement({ workerElementToken: 'ttl-token' })],
  });
  const ref = obs.elements[0].ref;
  assert.equal(registry.resolveRef(ref).workerElementToken, 'ttl-token');
  t += 1000;
  assertErrorCode(() => registry.resolveRef(ref), 'E_SNAPSHOT_EXPIRED');
  assert.equal(registry.getSnapshot(obs.snapshotId), null);
  const summary = registry.summary();
  assert.equal(summary.activeCount, 0);
  assert.equal(summary.total, 0);
  assert.equal(summary.latest.length, 0);
});

test('new scene/uia supersedes the active ref; frame/events/state do not supersede; other windows stay independent', () => {
  const registry = createObservationRegistry({ now: () => 20_000 });
  const first = registry.addUiaObservation({
    kind: 'uia', target: target(301), source: ['uia'], elements: [rawElement({ workerElementToken: 'first-token' })],
  });
  const firstRef = first.elements[0].ref;
  const second = registry.addUiaObservation({
    kind: 'scene',
    target: target(301),
    source: ['uia', 'ocr'],
    ocr: { text: '你好' },
    elements: [rawElement({ workerElementToken: 'second-token' })],
  });
  const secondRef = second.elements[0].ref;
  assert.notEqual(firstRef, secondRef);
  assertErrorCode(() => registry.resolveRef(firstRef), 'E_SNAPSHOT_STALE');
  assert.equal(registry.resolveRef(secondRef).workerElementToken, 'second-token');
  assert.ok(registry.getSnapshot(first.snapshotId), 'superseded snapshot remains as read-only evidence');
  let summary = registry.summary();
  assert.equal(summary.activeCount, 1);
  assert.equal(summary.historyCount, 1);

  // Non-actionable observation kinds never supersede scene/uia.
  registry.addFrameObservation({ target: target(301), validity: { frameSeq: 9 } });
  registry.addEventsObservation({ target: target(301), events: { count: 1, kinds: ['daemon-diff'] } });
  registry.addStateObservation({ target: target(301), validity: { focusEpoch: 1 }, state: { phase: 'running' } });
  assert.equal(registry.resolveRef(secondRef).workerElementToken, 'second-token');

  const other = registry.addUiaObservation({
    kind: 'uia', target: target(302), source: ['uia'], elements: [rawElement({ workerElementToken: 'other-token' })],
  });
  assert.equal(registry.resolveRef(other.elements[0].ref).workerElementToken, 'other-token');
  summary = registry.summary();
  assert.equal(summary.activeCount, 2);
  assert.equal(summary.historyCount, 1);
  assert.equal(summary.total, 6);
});

test('history is bounded per target and global max evicts non-active snapshots; evicted refs become E_SNAPSHOT_EXPIRED', () => {
  const registry = createObservationRegistry({
    now: () => 30_000,
    config: { ttlMs: 100_000, historyPerTarget: 2, maxSnapshots: 8 },
  });
  const refs = [];
  const snapshots = [];
  for (let i = 0; i < 4; i += 1) {
    const obs = registry.addUiaObservation({
      kind: 'uia', target: target(401), source: ['uia'], elements: [rawElement({ workerElementToken: `hist-${i}` })],
    });
    refs.push(obs.elements[0].ref);
    snapshots.push(obs.snapshotId);
  }
  let summary = registry.summary();
  assert.equal(summary.activeCount, 1);
  assert.equal(summary.historyCount, 2);
  assert.equal(summary.total, 3);
  assertErrorCode(() => registry.resolveRef(refs[0]), 'E_SNAPSHOT_EXPIRED');
  assertErrorCode(() => registry.resolveRef(refs[1]), 'E_SNAPSHOT_STALE');
  assertErrorCode(() => registry.resolveRef(refs[2]), 'E_SNAPSHOT_STALE');
  assert.equal(registry.resolveRef(refs[3]).workerElementToken, 'hist-3');
  assert.equal(registry.getSnapshot(snapshots[0]), null);

  const capped = createObservationRegistry({
    now: () => 30_000,
    config: { ttlMs: 100_000, historyPerTarget: 8, maxSnapshots: 8 },
  });
  for (let i = 0; i < 12; i += 1) {
    capped.addStateObservation({ target: { kind: 'screen' }, validity: { changeId: i }, state: { i } });
  }
  summary = capped.summary();
  assert.equal(summary.total, 8);
  assert.equal(summary.latest.length, 8);
  assert.equal(summary.limits.maxSnapshots, 8);
});

test('assertRefUsable rejects window move and resize, supports optional focus check, and fails closed without bounds', () => {
  const registry = createObservationRegistry({ now: () => 40_000 });
  const obs = registry.addUiaObservation({
    kind: 'uia',
    target: target(501),
    source: ['uia'],
    validity: { windowBounds: { x: 10, y: 20, w: 300, h: 200 }, focusEpoch: 5 },
    elements: [rawElement({ workerElementToken: 'geom-token' })],
  });
  const ref = obs.elements[0].ref;
  assert.doesNotThrow(() => registry.assertRefUsable(ref, {
    currentWindowBounds: { x: 10, y: 20, w: 300, h: 200 }, currentFocusEpoch: 99, focusRequired: false,
  }));
  assertErrorCode(() => registry.assertRefUsable(ref, {
    currentWindowBounds: { x: 11, y: 20, w: 300, h: 200 },
  }), 'E_WINDOW_CHANGED');
  assertErrorCode(() => registry.assertRefUsable(ref, {
    currentWindowBounds: { x: 10, y: 20, w: 301, h: 200 },
  }), 'E_WINDOW_CHANGED');
  assertErrorCode(() => registry.assertRefUsable(ref, {
    currentWindowBounds: { x: 10, y: 20, w: 300, h: 200 }, currentFocusEpoch: 99, focusRequired: true,
  }), 'E_FOCUS_LOST');
  assert.equal(registry.assertRefUsable(ref, {
    currentWindowBounds: { x: 10, y: 20, w: 300, h: 200 }, currentFocusEpoch: 5, focusRequired: true,
  }).workerElementToken, 'geom-token');

  const noBounds = createObservationRegistry({ now: () => 40_000 });
  const bare = noBounds.addUiaObservation({
    kind: 'uia', target: target(502), source: ['uia'], elements: [rawElement({ workerElementToken: 'no-bounds' })],
  });
  assertErrorCode(() => noBounds.assertRefUsable(bare.elements[0].ref, {
    currentWindowBounds: { x: 0, y: 0, w: 100, h: 100 },
  }), 'E_WINDOW_CHANGED');
});

test('state is only populated with includeState AND allowUiaValueRead; patterns are always present', () => {
  const raw = rawElement({
    workerElementToken: 'state-token',
    role: 'Edit',
    name: '姓名',
    patterns: ['Value', 'Text'],
    value: 'Alice',
  });
  const make = (includeState, allowValueRead) => {
    const registry = createObservationRegistry({ now: () => 50_000 });
    return registry.addUiaObservation({
      kind: 'uia',
      target: target(601),
      source: ['uia'],
      elements: [raw],
      includeState,
      allowValueRead,
    }).elements[0];
  };
  const offOff = make(false, false);
  assert.equal('state' in offOff, false);
  assert.deepEqual(offOff.patterns, ['Value', 'Text']);
  const offOn = make(false, true);
  assert.equal('state' in offOn, false);
  const onOff = make(true, false);
  assert.equal('state' in onOff, false);
  assert.deepEqual(onOff.patterns, ['Value', 'Text']);
  const onOn = make(true, true);
  assert.deepEqual(onOn.state, { value: 'Alice', selected: null, checked: null, expanded: null });
  assert.deepEqual(onOn.patterns, ['Value', 'Text']);
});

test('frame/events/state observations keep kind-specific content, source and summary metadata; clear empties registry', () => {
  const registry = createObservationRegistry({ now: () => 60_000 });
  const frame = registry.addFrameObservation({
    target: { kind: 'screen' },
    validity: { frameSeq: 7, focusEpoch: 1 },
    image: { width: 1920, height: 1080, maxWidth: 1280, attachmentId: 'att-1', payloadMode: 'attachment', secretBytes: 'not-copied' },
  });
  assert.equal(frame.kind, 'frame');
  assert.deepEqual(frame.source, ['screenshot']);
  assert.equal(frame.complete, true);
  assert.deepEqual(frame.image, { width: 1920, height: 1080, maxWidth: 1280, attachmentId: 'att-1', payloadMode: 'attachment' });
  assert.equal('secretBytes' in frame.image, false);

  const events = registry.addEventsObservation({
    target: { kind: 'screen' }, validity: { changeId: 2 }, events: { count: 1, kinds: ['daemon-diff'] },
  });
  assert.equal(events.kind, 'events');
  assert.deepEqual(events.source, ['daemon-diff']);
  assert.deepEqual(events.events, { count: 1, kinds: ['daemon-diff'] });

  const state = registry.addStateObservation({
    target: target(701, 'State Window'),
    resolvedFrom: 'foreground',
    validity: { focusEpoch: 1, focusedHwnd: 701 },
    state: { phase: 'running' },
  });
  assert.equal(state.kind, 'state');
  assert.deepEqual(state.source, ['host-state']);
  assert.deepEqual(state.state, { phase: 'running' });
  assert.equal(state.resolvedFrom, 'foreground');

  let summary = registry.summary();
  assert.equal(summary.activeCount, 0);
  assert.equal(summary.total, 3);
  assert.equal(summary.latest.length, 3);
  assert.deepEqual(Object.keys(summary.latest[0]).sort(), ['complete', 'createdAt', 'kind', 'snapshotId', 'source', 'target'].sort());
  assert.equal(summary.latest[0].kind, 'state');
  registry.clear();
  summary = registry.summary();
  assert.equal(summary.total, 0);
  assert.deepEqual(summary.latest, []);
  assert.equal(registry.getSnapshot(frame.snapshotId), null);
});

test('snapshot settings default/bounds/merge/persist correctly', () => {
  assert.equal(DEFAULT_SETTINGS.snapshotTtlMs, 300000);
  assert.equal(DEFAULT_SETTINGS.snapshotHistoryPerTarget, 8);
  assert.equal(DEFAULT_SETTINGS.snapshotMax, 32);
  const valid = mergeSettings(DEFAULT_SETTINGS, {
    snapshotTtlMs: 60000,
    snapshotHistoryPerTarget: 0,
    snapshotMax: 16,
  });
  assert.deepEqual(
    [valid.snapshotTtlMs, valid.snapshotHistoryPerTarget, valid.snapshotMax],
    [60000, 0, 16],
  );
  const invalid = mergeSettings(DEFAULT_SETTINGS, {
    snapshotTtlMs: 0,
    snapshotHistoryPerTarget: 17,
    snapshotMax: 7,
  });
  assert.deepEqual(
    [invalid.snapshotTtlMs, invalid.snapshotHistoryPerTarget, invalid.snapshotMax],
    [300000, 8, 32],
  );
  const dir = mkdtempSync(join(tmpdir(), 'vhcu-obs-settings-'));
  try {
    const path = join(dir, 'settings.json');
    const store = new SettingsStore({ path });
    store.update({ snapshotTtlMs: 120000, snapshotHistoryPerTarget: 3, snapshotMax: 64 });
    const reloaded = new SettingsStore({ path }).settings;
    assert.deepEqual(
      [reloaded.snapshotTtlMs, reloaded.snapshotHistoryPerTarget, reloaded.snapshotMax],
      [120000, 3, 64],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plugin /vhcu/state exposes observations summary and keeps the existing 34 tools/routes', async () => {
  const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const dir = mkdtempSync(join(tmpdir(), 'vhcu-obs-plugin-'));
  const saved = { ...process.env };
  process.env.VHCU_MACROS_PATH = join(dir, 'macros.json');
  process.env.VHCU_SETTINGS_PATH = join(dir, 'settings.json');
  process.env.VHCU_SESSION_STATE_PATH = join(dir, 'session.json');
  process.env.VHCU_DISABLE_USER_TAKEOVER = '1';
  process.env.VHCU_DISABLE_FOCUS_GUARD = '1';
  const mock = createMockCtx({ logger: silentLogger });
  try {
    apply(mock.ctx);
    assert.equal(mock.tools.size, 34);
    assert.equal(mock.routes.size, 11);
    for (const name of ['vhcu_scene', 'vhcu_find_elements', 'vhcu_get_frame', 'vhcu_get_full_frame', 'vhcu_capture_target', 'vhcu_get_vision_events', 'vhcu_observe', 'vhcu_wait_for_change']) {
      assert.equal(mock.tools.has(name), true, `${name} must stay registered`);
    }
    const route = mock.routes.get('/vhcu/state');
    const response = await new Promise((resolve, reject) => {
      const res = {
        headersSent: false,
        setHeader() {},
        writeHead(code) { this.status = code; this.headersSent = true; },
        end(text) {
          let body = null;
          try { body = text ? JSON.parse(text) : null; } catch { body = text; }
          resolve({ status: this.status, body });
        },
      };
      const req = { method: 'GET', url: '/vhcu/state', headers: { host: '127.0.0.1' } };
      Promise.resolve(route.handler(req, res)).catch(reject);
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.deepEqual(response.body.state.observations, {
      activeCount: 0,
      historyCount: 0,
      total: 0,
      latest: [],
      limits: { ttlMs: 300000, historyPerTarget: 8, maxSnapshots: 32 },
    });
    assert.equal(response.body.state.settings.snapshotTtlMs, 300000);
    assert.equal(response.body.state.settings.snapshotHistoryPerTarget, 8);
    assert.equal(response.body.state.settings.snapshotMax, 32);
    assert.equal(response.body.state.elementCacheSize, 0);
  } finally {
    mock.dispose();
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
