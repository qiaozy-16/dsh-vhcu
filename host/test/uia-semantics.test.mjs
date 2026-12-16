import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ELEMENT_ACTION_NAMES,
  ELEMENT_ACTION_PATTERNS,
  buildVerified,
  mapPerformError,
  mapWorkerRefError,
  resolveActionPattern,
  validateElementActionArgs,
} from '../lib/element-action.js';
import { createObservationRegistry } from '../lib/observations.js';
import { apply } from '../../lib/index.js';
import { createMockCtx } from '../../dev/mock-ctx.mjs';

const REF = 'ref_0123456789ab_1';
const TARGET = { kind: 'window', hwnd: 0x1234, title: 'Test Window' };
const RAW = {
  workerElementToken: 'worker-secret-token',
  role: 'Button',
  name: '保存',
  automationId: 'saveBtn',
  className: 'Button',
  bounds: { x: 10, y: 20, width: 100, height: 30 },
  boundsSpace: 'screen_physical',
  patterns: ['Invoke', 'Toggle', 'SelectionItem'],
};
const assertCode = (fn, code) => assert.throws(fn, (error) => {
  assert.equal(error?.code, code);
  return true;
});

test('P1b element_action argument validator accepts all eight actions and exact fields', () => {
  assert.deepEqual(ELEMENT_ACTION_NAMES, ['list_actions', 'invoke', 'perform_action', 'set_value', 'select', 'toggle', 'expand', 'collapse']);
  for (const action of ['list_actions', 'invoke', 'toggle', 'expand', 'collapse']) {
    assert.deepEqual(validateElementActionArgs({ ref: REF, action }), { ref: REF, action });
  }
  assert.deepEqual(validateElementActionArgs({ ref: ` ${REF} `, action: 'select' }), { ref: REF, action: 'select' });
  assert.deepEqual(validateElementActionArgs({ ref: REF, action: 'set_value', value: 'hello' }), { ref: REF, action: 'set_value' });
  assert.deepEqual(validateElementActionArgs({ ref: REF, action: 'set_value', value: 42 }), { ref: REF, action: 'set_value' });
  assert.deepEqual(validateElementActionArgs({ ref: REF, action: 'set_value', value: false }), { ref: REF, action: 'set_value' });
  assert.deepEqual(validateElementActionArgs({ ref: REF, action: 'perform_action', pattern: 'Toggle.Toggle' }), { ref: REF, action: 'perform_action' });
  assert.deepEqual(validateElementActionArgs({ ref: REF, action: 'perform_action', pattern: 'Value.SetValue', argument: 'x', snapshot_id: 'snap_0123456789ab' }), { ref: REF, action: 'perform_action' });
});

test('P1b element_action validator rejects unknown fields and wrong per-action fields as E_PROTO logic', () => {
  const invalid = [
    {},
    { ref: '', action: 'invoke' },
    { ref: REF, action: 'click' },
    { ref: REF, action: 'invoke', extra: 1 },
    { ref: REF, action: 'invoke', element_id: 'el_old' },
    { ref: REF, action: 'invoke', snapshotId: 'snap_0123456789ab' },
    { ref: REF, action: 'invoke', snapshot_id: 'bad' },
    { ref: REF, action: 'invoke', pattern: 'Invoke.Invoke' },
    { ref: REF, action: 'invoke', value: true },
    { ref: REF, action: 'list_actions', argument: 1 },
    { ref: REF, action: 'select', value: 'x' },
    { ref: REF, action: 'select', pattern: 'SelectionItem.Select' },
    { ref: REF, action: 'select', argument: null },
    { ref: REF, action: 'set_value' },
    { ref: REF, action: 'set_value', value: { bad: true } },
    { ref: REF, action: 'set_value', value: 'x', pattern: 'Value.SetValue' },
    { ref: REF, action: 'perform_action' },
    { ref: REF, action: 'perform_action', pattern: '  ' },
    { ref: REF, action: 'perform_action', pattern: 'Toggle.Toggle', value: true },
  ];
  for (const args of invalid) {
    assert.equal(typeof validateElementActionArgs(args).error, 'string', JSON.stringify(args));
  }
});

test('P1b resolveActionPattern freezes action -> Pattern.Action mapping and select is parameterless', () => {
  assert.deepEqual(ELEMENT_ACTION_PATTERNS.toggle, { pattern: 'Toggle.Toggle', patternName: 'Toggle' });
  assert.deepEqual(resolveActionPattern('invoke', { ref: REF }), { pattern: 'Invoke.Invoke' });
  assert.deepEqual(resolveActionPattern('toggle', {}), { pattern: 'Toggle.Toggle' });
  assert.deepEqual(resolveActionPattern('expand', {}), { pattern: 'ExpandCollapse.Expand' });
  assert.deepEqual(resolveActionPattern('collapse', {}), { pattern: 'ExpandCollapse.Collapse' });
  assert.deepEqual(resolveActionPattern('select', {}), { pattern: 'SelectionItem.Select' });
  assert.deepEqual(resolveActionPattern('set_value', { value: 'Alice' }), { pattern: 'Value.SetValue', argument: 'Alice' });
  assert.deepEqual(resolveActionPattern('perform_action', { pattern: 'Toggle.Toggle' }), { pattern: 'Toggle.Toggle' });
  assert.deepEqual(resolveActionPattern('perform_action', { pattern: 'Value.SetValue', argument: 'Bob' }), { pattern: 'Value.SetValue', argument: 'Bob' });
  assert.equal(typeof resolveActionPattern('perform_action', { pattern: 'Value.SetValue' }).error, 'string');
  assert.equal(typeof resolveActionPattern('perform_action', { pattern: 'Value.SetValue', argument: {} }).error, 'string');
  assert.equal(typeof resolveActionPattern('perform_action', { pattern: 'Value.SetValue', argument: null }).error, 'string');
  assert.equal(typeof resolveActionPattern('perform_action', { pattern: 'Value.SetValue', argument: true }).error, 'undefined');
  assert.equal(typeof resolveActionPattern('unknown', {}).error, 'string');
});

test('P1b worker error mapping: stale ref -> E_SNAPSHOT_STALE, unsupported -> E_ACTION_UNSUPPORTED, E_UIA_* preserved', () => {
  for (const code of ['E_ELEMENT_NOT_FOUND', 'E_ELEMENT_STALE']) {
    const mapped = mapWorkerRefError({ code, message: 'gone', hint: 'h' });
    assert.equal(mapped.ok, false);
    assert.equal(mapped.code, 'E_SNAPSHOT_STALE');
    assert.match(mapped.hint, /重新调用 vhcu_scene/);
  }
  const unavailable = { code: 'E_UIA_UNAVAILABLE', message: 'no COM', hint: 'restart' };
  assert.deepEqual(mapWorkerRefError(unavailable), { ok: false, code: 'E_UIA_UNAVAILABLE', error: 'no COM', hint: 'restart' });
  assert.deepEqual(mapPerformError({ code: 'E_UIA_TIMEOUT', message: 'slow' }), { ok: false, code: 'E_UIA_TIMEOUT', error: 'slow', hint: undefined });
  assert.equal(mapPerformError({ code: 'E_UIA_FAILED', message: 'pattern Toggle.Toggle is not supported by the element' }).code, 'E_ACTION_UNSUPPORTED');
  assert.equal(mapPerformError({ code: 'E_UIA_FAILED', message: 'unsupported UIA pattern: Nope.Nope' }).code, 'E_ACTION_UNSUPPORTED');
  assert.equal(mapPerformError({ code: 'E_ELEMENT_STALE', message: 'gone' }).code, 'E_SNAPSHOT_STALE');
  assert.equal(mapPerformError({ code: 'E_UIA_FAILED', message: 'Toggle.Toggle failed: access denied' }).code, 'E_UIA_FAILED');
});

test('P1b verified builder is one-shot data: off -> attempted false; readable -> ok true; read failure -> ok false without dispatch mutation', () => {
  assert.deepEqual(buildVerified({ allowValueRead: false }), { attempted: false, reason: 'allowUiaValueRead=false' });
  const ok = buildVerified({
    allowValueRead: true,
    valueResult: { readable: true, value: 'v', selected: true, checked: false, expanded: null },
  });
  assert.deepEqual(ok, { attempted: true, ok: true, readable: true, value: 'v', selected: true, checked: false, expanded: null });
  const unreadable = buildVerified({ allowValueRead: true, valueResult: { readable: false } });
  assert.deepEqual(unreadable, { attempted: true, ok: false, readable: false, error: '元素没有可读的值/状态模式' });
  const failed = buildVerified({ allowValueRead: true, readError: { code: 'E_UIA_TIMEOUT', message: 'slow' } });
  assert.deepEqual(failed, { attempted: true, ok: false, code: 'E_UIA_TIMEOUT', error: 'slow' });
  assert.deepEqual(Object.keys(ok).sort(), ['attempted', 'checked', 'expanded', 'ok', 'readable', 'selected', 'value']);
});

test('P1b plugin registers vhcu_element_action (35 tools) and rejects old element_id / bad args before touching a daemon', async () => {
  const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
  const dir = mkdtempSync(join(tmpdir(), 'vhcu-uia-semantics-'));
  const saved = { ...process.env };
  process.env.VHCU_MACROS_PATH = join(dir, 'macros.json');
  process.env.VHCU_SETTINGS_PATH = join(dir, 'settings.json');
  process.env.VHCU_SESSION_STATE_PATH = join(dir, 'session.json');
  process.env.VHCU_DISABLE_USER_TAKEOVER = '1';
  process.env.VHCU_DISABLE_FOCUS_GUARD = '1';
  const mock = createMockCtx({ logger: silentLogger });
  try {
    apply(mock.ctx);
    assert.equal(mock.tools.size, 35);
    const tool = mock.tools.get('vhcu_element_action');
    assert.ok(tool);
    assert.match(tool.description, /^\[首选\]/);
    assert.match(tool.description, /observation\.elements\[\]\.ref/);
    assert.match(tool.description, /不接受旧 element_id/);
    assert.equal(tool.parameters.additionalProperties, false);
    assert.deepEqual(tool.parameters.required, ['ref', 'action']);
    assert.match(tool.parameters.properties.ref.pattern, /ref_/);
    assert.deepEqual(tool.parameters.properties.action.enum, [...ELEMENT_ACTION_NAMES]);

    const oldToken = await tool.execute({ ref: 'el_eFEz_QPwCq9CuACf', action: 'invoke' }, {});
    assert.equal(oldToken.ok, false);
    assert.equal(oldToken.code, 'E_ELEMENT_NOT_FOUND');
    const unknownRef = await tool.execute({ ref: REF, action: 'invoke' }, {});
    assert.equal(unknownRef.code, 'E_ELEMENT_NOT_FOUND');
    const proto = await tool.execute({ ref: REF, action: 'select', value: 'x' }, {});
    assert.equal(proto.code, 'E_PROTO');
    const stepId = await tool.execute({ ref: REF, action: 'invoke', step_id: 'x' }, {});
    assert.equal(stepId.code, 'E_PROTO');
    const unknownAction = await tool.execute({ ref: REF, action: 'click' }, {});
    assert.equal(unknownAction.code, 'E_PROTO');
  } finally {
    mock.dispose();
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1b scheme A revalidation: window move/resize rejected, UIA helpers accept default focus policy, strict caller still gets E_FOCUS_LOST', () => {
  const registry = createObservationRegistry({ now: () => 70_000 });
  const obs = registry.addUiaObservation({
    kind: 'uia', target: TARGET, source: ['uia'],
    validity: { windowBounds: { x: 10, y: 20, w: 300, h: 200 }, focusEpoch: 5 },
    elements: [RAW],
  });
  const ref = obs.elements[0].ref;
  assert.equal(registry.assertRefUsable(ref, {
    currentWindowBounds: { x: 10, y: 20, w: 300, h: 200 }, currentFocusEpoch: 99, focusRequired: false,
  }).workerElementToken, 'worker-secret-token');
  assertCode(() => registry.assertRefUsable(ref, { currentWindowBounds: { x: 11, y: 20, w: 300, h: 200 } }), 'E_WINDOW_CHANGED');
  assertCode(() => registry.assertRefUsable(ref, { currentWindowBounds: { x: 10, y: 20, w: 301, h: 200 } }), 'E_WINDOW_CHANGED');
  assertCode(() => registry.assertRefUsable(ref, {
    currentWindowBounds: { x: 10, y: 20, w: 300, h: 200 }, currentFocusEpoch: 99, focusRequired: true,
  }), 'E_FOCUS_LOST');
});

test('P1b mapping: host resolves new ref to internal worker token/hwnd while old token and new ref never mix', () => {
  const registry = createObservationRegistry({ now: () => 80_000 });
  const obs = registry.addUiaObservation({
    kind: 'uia', target: TARGET, source: ['uia'], validity: { windowBounds: { x: 10, y: 20, w: 300, h: 200 } }, elements: [RAW],
  });
  const ref = obs.elements[0].ref;
  const entry = registry.resolveRef(ref, { snapshotId: obs.snapshotId });
  assert.equal(entry.workerElementToken, 'worker-secret-token');
  assert.equal(entry.hwnd, TARGET.hwnd);
  assert.deepEqual(entry.patterns, ['Invoke', 'Toggle', 'SelectionItem']);
  assert.equal(JSON.stringify(obs).includes('worker-secret-token'), false);
  assert.equal('element_id' in obs.elements[0], false);
  assertCode(() => registry.resolveRef('el_eFEz_QPwCq9CuACf'), 'E_ELEMENT_NOT_FOUND');
  const second = registry.addUiaObservation({
    kind: 'scene', target: TARGET, source: ['uia'], elements: [RAW],
  });
  assertCode(() => registry.resolveRef(ref), 'E_SNAPSHOT_STALE');
  assert.equal(registry.resolveRef(second.elements[0].ref).workerElementToken, 'worker-secret-token');
});
