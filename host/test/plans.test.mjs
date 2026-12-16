import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RESULTS_BUDGET_BYTES,
  executePlan,
  normalizePlan,
  runPlan,
} from '../lib/plans.js';

const HWND = 100;
const SNAP1 = 'snap_aaaaaaaaaaaa';
const SNAP2 = 'snap_bbbbbbbbbbbb';
const ELEMENT_BASE = [
  { ref: 'ref_aaaaaaaaaaaa_1', role: 'Button', name: '保存', automationId: 'saveBtn', className: 'Button', bounds: { x: 10, y: 10, w: 80, h: 30 }, boundsSpace: 'screen_physical', enabled: true, offscreen: false, patterns: ['Invoke', 'SelectionItem'] },
  { ref: 'ref_aaaaaaaaaaaa_2', role: 'Button', name: '切换开关', automationId: 'toggleBtn', className: 'Button', bounds: { x: 10, y: 50, w: 80, h: 30 }, boundsSpace: 'screen_physical', enabled: true, offscreen: false, patterns: ['Toggle'] },
  { ref: 'ref_aaaaaaaaaaaa_3', role: 'Edit', name: '输入框', automationId: 'editBox', className: 'Edit', bounds: { x: 10, y: 90, w: 200, h: 30 }, boundsSpace: 'screen_physical', enabled: true, offscreen: false, patterns: ['Value'] },
  { ref: 'ref_aaaaaaaaaaaa_4', role: 'Button', name: '重复项', automationId: 'dup', className: 'Button', bounds: { x: 10, y: 130, w: 80, h: 30 }, boundsSpace: 'screen_physical', enabled: true, offscreen: false, patterns: ['Invoke'] },
  { ref: 'ref_aaaaaaaaaaaa_5', role: 'Button', name: '重复项', automationId: 'dup', className: 'Button', bounds: { x: 10, y: 170, w: 80, h: 30 }, boundsSpace: 'screen_physical', enabled: true, offscreen: false, patterns: ['Invoke'] },
];
const tick = () => new Promise((resolve) => setImmediate(resolve));

function makeHarness(overrides = {}) {
  // Wall-clock now (for real wait sleeps) with controllable forward jumps for limit tests.
  const clock = { t: 10000, now() { return Date.now() + (this.t - 10000); }, advance(ms) { this.t += ms; } };
  const record = {
    scenes: 0, leaseAcquires: 0, leaseReleases: 0, leaseOrder: [], leasesHeld: 0,
    actions: [], inputs: [], reads: [], readbacks: 0, screenshots: 0, currentKinds: [],
    activeSnapshotId: null, allowValueRead: overrides.allowValueRead ?? true,
    bounds: { ...(overrides.bounds ?? { x: 10, y: 20, w: 800, h: 600 }) },
    focus: { epoch: 5, hwnd: HWND },
    snapshots: new Map(),
    elements: {
      toggle: { checked: true, selected: false, expanded: false, value: null, patterns: ['Toggle'] },
      edit: { value: 'before', selected: false, checked: null, expanded: null, patterns: ['Value'] },
      save: { value: null, selected: null, checked: null, expanded: null, patterns: ['Invoke', 'SelectionItem'] },
    },
    valueSequences: {},
    readCallsByRef: {},
    ...overrides.record,
  };
  const lifecycle = {
    onLeaseAcquired: overrides.onLeaseAcquired ?? null,
    onLeaseRelease: overrides.onLeaseRelease ?? null,
  };
  const adapter = {
    allowValueRead: () => record.allowValueRead === true,
    stateFocus: () => ({ ...record.focus }),
    async scene({ hwnd, maxDepth, limit, includeOffscreen, includeState }) {
      record.scenes += 1;
      record.sceneArgs = { hwnd, maxDepth, limit, includeOffscreen, includeState };
      if (overrides.sceneError) return overrides.sceneError;
      const id = record.scenes === 1 ? SNAP1 : `snap_${String(record.scenes).padStart(12, 'b').slice(-12)}`;
      const target = { kind: 'window', hwnd: hwnd ?? HWND, title: 'Demo' };
      const obs = {
        snapshotId: id, kind: 'scene', target, resolvedFrom: hwnd === undefined ? 'foreground' : 'explicit',
        createdAt: clock.t, expiresAt: clock.t + 300000, source: ['uia', 'ocr'], complete: true, limitations: [],
        validity: { focusEpoch: record.focus.epoch, focusedHwnd: record.focus.hwnd, windowBounds: { ...record.bounds } },
        limits: { maxDepth: maxDepth ?? 4, depthReached: null, limit: limit ?? 40, nodeBudget: 500, visited: 5, returned: 5 },
        elements: JSON.parse(JSON.stringify(overrides.elements ?? ELEMENT_BASE)),
        ocr: { text: overrides.ocrText ?? 'Hello Demo 设置 剪贴板历史记录' },
      };
      if (overrides.complete === false) {
        obs.complete = false;
        obs.limitations = [{ code: 'OCR_PARTIAL', detail: 'fake' }];
      }
      record.snapshots.set(id, obs);
      record.activeSnapshotId = id;
      return { ok: true, observation: obs };
    },
    snapshotIsActive: (id) => record.activeSnapshotId === id,
    getActiveSnapshot: (target) => (record.activeSnapshotId && target?.kind === 'window' ? record.snapshots.get(record.activeSnapshotId) ?? null : null),
    async getWindowBounds(hwnd) {
      if (overrides.windowClosed) return { ok: false, code: 'E_WINDOW_CHANGED', error: 'window closed' };
      return { ok: true, bounds: { ...record.bounds } };
    },
    async assertActionRef({ ref, snapshotId, currentWindowBounds, focusRequired }) {
      const snapshot = [...record.snapshots.values()].find((s) => s.elements.some((e) => e.ref === ref));
      if (!snapshot || snapshot.snapshotId !== record.activeSnapshotId || (snapshotId && snapshotId !== snapshot.snapshotId)) {
        return { ok: false, code: 'E_SNAPSHOT_STALE', error: 'stale ref' };
      }
      const sb = snapshot.validity.windowBounds;
      if (!currentWindowBounds || sb.x !== currentWindowBounds.x || sb.y !== currentWindowBounds.y || sb.w !== currentWindowBounds.w || sb.h !== currentWindowBounds.h) {
        return { ok: false, code: 'E_WINDOW_CHANGED', error: 'bounds changed' };
      }
      if (focusRequired && snapshot.validity.focusEpoch !== record.focus.epoch) return { ok: false, code: 'E_FOCUS_LOST', error: 'focus changed' };
      return { ok: true };
    },
    async elementAction(args) {
      record.actions.push({ ...args, currentKind: overrides.currentKind?.() ?? overrides.currentKindRef?.() ?? null });
      if (overrides.elementResult) {
        const forced = typeof overrides.elementResult === 'function' ? overrides.elementResult(args) : overrides.elementResult;
        if (forced) return forced;
      }
      const el = [...record.snapshots.values()].flatMap((s) => s.elements).find((e) => e.ref === args.ref);
      if (!el) return { ok: false, code: 'E_SNAPSHOT_STALE', error: 'gone' };
      if (args.action === 'list_actions') {
        return { ok: true, dispatched: false, method: 'uia.list_actions', action: 'list_actions', actions: el.patterns.map((p) => ({ pattern: `${p === 'Value' ? 'Value.SetValue' : p === 'Invoke' ? 'Invoke.Invoke' : p === 'Toggle' ? 'Toggle.Toggle' : 'SelectionItem.Select'}`, pattern_name: p, supported: true })) };
      }
      const state = el.automationId === 'toggleBtn' ? record.elements.toggle : el.automationId === 'editBox' ? record.elements.edit : record.elements.save;
      if (args.action === 'select' && !el.patterns.includes('SelectionItem')) return { ok: false, code: 'E_ACTION_UNSUPPORTED', error: 'SelectionItem missing' };
      if (args.action === 'toggle') state.checked = !state.checked;
      if (args.action === 'set_value') state.value = String(args.value);
      if (args.action === 'select') state.selected = true;
      if (args.action === 'expand') state.expanded = true;
      if (args.action === 'collapse') state.expanded = false;
      return { ok: true, dispatched: true, method: 'uia.pattern', action: args.action, pattern: args.pattern ?? `${args.action}`, target: { kind: 'window', hwnd: HWND }, snapshotId: SNAP1, verified: { attempted: false, reason: 'allowUiaValueRead=false' } };
    },
    async readValue({ ref, snapshotId }) {
      record.reads.push({ ref, snapshotId });
      record.readCallsByRef[ref] = (record.readCallsByRef[ref] ?? 0) + 1;
      if (overrides.readError) return overrides.readError;
      const snap = [...record.snapshots.values()].find((s) => s.elements.some((e) => e.ref === ref));
      const el = snap?.elements.find((e) => e.ref === ref);
      if (!el) return { ok: false, code: 'E_SNAPSHOT_STALE', error: 'gone' };
      if (record.valueSequences[ref]?.length) {
        const next = record.valueSequences[ref].shift();
        return { ok: true, readable: true, value: null, selected: null, checked: null, expanded: null, ...next };
      }
      const state = el.automationId === 'toggleBtn' ? record.elements.toggle : el.automationId === 'editBox' ? record.elements.edit : record.elements.save;
      return { ok: true, readable: true, value: state.value ?? null, selected: state.selected ?? null, checked: state.checked ?? null, expanded: state.expanded ?? null };
    },
    async readback() {
      record.readbacks += 1;
      if (overrides.readbackError) return overrides.readbackError;
      return { ok: true };
    },
    acquirePlanLease(info) {
      record.leaseAcquires += 1;
      if (overrides.leaseBusy) {
        return { wait: async () => ({ ok: false, code: 'E_BUSY', waitedMs: 0 }), update() {}, release() { record.leaseReleases += 1; } };
      }
      let held = false;
      let released = false;
      const handle = {
        epoch: record.focus.epoch, hwnd: record.focus.hwnd,
        wait: async ({ timeoutMs, signal } = {}) => {
          if (overrides.leaseTimeout) {
            clock.advance(timeoutMs);
            return { ok: false, code: 'E_PLAN_TIMEOUT', waitedMs: timeoutMs };
          }
          if (overrides.leaseWaitAbort) {
            await new Promise((resolve) => {
              if (signal?.aborted) { resolve(); return; }
              signal?.addEventListener('abort', () => resolve(), { once: true });
              setTimeout(resolve, 500).unref?.();
            });
            if (signal?.aborted) return { ok: false, code: 'E_PLAN_CANCELLED', waitedMs: 1 };
          }
          if (overrides.leaseWaitMs) { await new Promise((resolve) => setTimeout(resolve, overrides.leaseWaitMs)); }
          if (signal?.aborted) return { ok: false, code: 'E_PLAN_CANCELLED', waitedMs: 1 };
          held = true;
          record.leasesHeld += 1;
          record.leaseOrder.push(`acquire:${info.stepId}`);
          lifecycle.onLeaseAcquired?.(info);
          record.leaseInfo = { ...info };
          return { ok: true, waitedMs: 0 };
        },
        update(updated) {
          if (held && !released) record.leaseInfo = { ...record.leaseInfo, ...updated };
        },
        release() {
          if (released) return;
          released = true;
          record.leaseReleases += 1;
          record.leaseOrder.push('release');
          if (held) record.leasesHeld -= 1;
          lifecycle.onLeaseRelease?.(info);
        },
      };
      return handle;
    },
    async inputAction(action, payload) {
      record.inputs.push({ action, payload, currentKind: overrides.currentKind?.() });
      if (overrides.inputError) return overrides.inputError;
      if (overrides.advanceOnInput) clock.advance(overrides.advanceOnInput);
      return { ok: true, action, step_count: 1 };
    },
    async screenshot({ target, region, maxWidth, includeImage }) {
      record.screenshots += 1;
      record.lastScreenshotArgs = { target, region, maxWidth, includeImage };
      if (overrides.screenshotError) return overrides.screenshotError;
      const n = record.screenshots;
      const id = `snap_${String(n).padStart(12, 'c')}`;
      const obs = {
        snapshotId: id, kind: 'frame', target: JSON.parse(JSON.stringify(target)),
        createdAt: clock.t, expiresAt: clock.t + 300000, source: ['screenshot'], complete: true, limitations: [],
        validity: { frameSeq: 10 + n, focusEpoch: record.focus.epoch, ...(target.kind === 'window' ? { windowBounds: { ...record.bounds } } : {}) },
      };
      record.snapshots.set(id, obs);
      return {
        ok: true, observation: obs, frame_id: 10 + n, width: 800, height: 600,
        frame_url: `http://127.0.0.1:1234/vhcu/frame?seq=${10 + n}&sig=x`, attachment: { attachmentId: `att_${n}` },
        ...(region ? { region_requested: region } : {}),
      };
    },
  };
  return {
    adapter, record, clock, lifecycle,
    run: (plan, opts = {}) => runPlan(plan, {
      adapter, hostLimits: opts.hostLimits ?? {}, signal: opts.signal, now: () => clock.now(), makePlanId: () => 'plan_0123456789ab', ...opts,
    }),
  };
}

const scene = (id = 's', extra = {}) => ({ id, op: 'scene', maxDepth: 4, limit: 40, ...extra });
const find = (id, inVar, extra = {}) => ({ id, op: 'find', in: `$${inVar}`, ...extra });
const act = (id, action, extra = {}) => ({ id, op: 'act', action, ...extra });

test('P2a schema: unknown/excluded fields/ops, forward refs, duplicate ids, return/repeat rules are E_PROTO', () => {
  const badPlans = [
    { steps: [{ id: 'a', op: 'hover' }] },
    { steps: [{ id: 'a', op: 'scene', unexpected: 1 }] },
    { target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'a', op: 'act', action: 'wait', ms: 1, on: '$x' }] },
    { steps: [find('f', 'later'), scene('later')] },
    { steps: [scene('a'), scene('a')] },
    { steps: [scene('a'), { id: 'r', op: 'return', include: ['$a.snapshotId'] }, scene('b')] },
    { steps: [scene('a'), { id: 're', op: 'repeat', times: 2, steps: [{ id: 'in', op: 'return', include: ['$a.snapshotId'] }] }] },
    { steps: [scene('a'), { id: 're', op: 'repeat', times: 2, steps: [{ id: 'inner', op: 'repeat', times: 2, steps: [scene('deep')] }] }] },
    { steps: [scene('a'), { id: 're', op: 'repeat', times: 2, while: true, steps: [scene('b')] }] },
    { steps: [scene('a'), { id: 'e', op: 'expect', on: '$a', expect: { roi: { contains: 'x' } } }] },
    { steps: [scene('a'), { id: 'e', op: 'expect', on: '$a', expect: { changed: true } }] },
    { steps: [scene('a'), { id: 'e', op: 'expect', on: '$a', expect: { title: { equals: 'x' } } }] },
    { steps: [scene('a'), { id: 'e', op: 'expect', on: '$a', expect: { hwnd: { equals: '1' } } }] },
    { steps: [scene('a'), { id: 'f', op: 'find', in: '$a', allowMultiple: true }] },
    { target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'c', op: 'act', action: 'hover', x: 1, y: 2 }] },
    { target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'c', op: 'act', action: 'paste', text: 'x' }] },
    { steps: [{ id: 'a', op: 'scene', mode: 'uia' }] },
    { target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'a', op: 'act', action: 'wait', ms: 1 }].concat([{ id: 'b', op: 'wait' }]) },
    { steps: [{ id: 'w', op: 'act', action: 'wait', ms: 1 }] },
    { steps: [{ id: 's', op: 'scene', maxDepth: 9 }] },
    { steps: [{ id: 's', op: 'scene', limit: 101 }] },
    { steps: [scene('s'), { id: 'e', op: 'expect', on: '$s', expect: { text: { contains: 'x' } }, timeoutMs: 50 }] },
    { steps: [scene('s'), { id: 'e', op: 'get', on: '$s', fields: ['bad'] }] },
    { variables: Array.from({ length: 21 }, (_, i) => [`v${i}`, i]).reduce((o, [k, v]) => ({ ...o, [k]: v }), {}), steps: [scene('s')] },
    { variables: { a: { nested: true } }, steps: [scene('s')] },
    { target: { kind: 'window', hwnd: 0 }, steps: [scene('s')] },
    { target: { kind: 'window', hwnd: HWND, extra: 1 }, steps: [scene('s')] },
    { target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'img', op: 'screenshot', region: { x: 50, y: 50, w: 20, h: 20 } }] },
    { steps: [scene('s'), { id: 'r', op: 'return', include: ['$s.validity.windowBounds'] }] },
  ];
  for (const plan of badPlans) {
    const result = normalizePlan(plan);
    assert.equal(result.ok, false, `should reject ${JSON.stringify(plan).slice(0, 140)}`);
    assert.equal(result.code, 'E_PROTO', `${JSON.stringify(plan).slice(0, 120)} => ${result.error}`);
  }
  assert.equal(normalizePlan({ steps: [{ id: 'a', op: 'scene', mode: 'auto', includeState: true }] }).ok, true);
});

test('P2a schema: template substitution, defaults and host-limit clamping', () => {
  const plan = {
    variables: { label: '设置', idx: 2 },
    limits: { maxSteps: 30, maxDurationMs: 60000, maxIterations: 15, maxSnapshots: 16 },
    steps: [scene('s', { limit: 100 }), { id: 'f', op: 'find', in: '$s', name: '{{label}} {{idx}}' }, { id: 'e', op: 'expect', on: '$s', expect: { text: { contains: '{{label}}' } }, timeoutMs: 0 }, { id: 'r', op: 'return', include: ['$s.snapshotId'] }],
  };
  const norm = normalizePlan(plan, { hostLimits: { maxSteps: 5, maxDurationMs: 8000, maxIterations: 3, maxSnapshots: 4 } });
  assert.equal(norm.ok, true, norm.error);
  assert.deepEqual(norm.plan.limits, { maxSteps: 5, maxDurationMs: 8000, maxIterations: 3, maxSnapshots: 4 });
  assert.equal(norm.plan.steps[1].name, '设置 2');
  assert.equal(norm.plan.steps[2].expect.text.contains, '设置');
  assert.equal(plan.steps[1].name, '{{label}} {{idx}}', 'normalize must not mutate caller plan');
  const badTemplate = normalizePlan({ variables: {}, steps: [scene('s'), { id: 'f', op: 'find', in: '$s', name: '{{missing}}' }] });
  assert.equal(badTemplate.code, 'E_PROTO');
  const defaults = normalizePlan({ steps: [scene('s')] });
  assert.deepEqual(defaults.plan.limits, { maxSteps: 40, maxDurationMs: 30000, maxIterations: 20, maxSnapshots: 8 });
});

test('P2a happy flow: scene→find→act→get→expect→screenshot→repeat→return with defaults', async () => {
  const h = makeHarness();
  const plan = {
    steps: [
      scene('s', { includeState: false }),
      find('f', 's', { name: '切换开关', role: 'Button' }),
      act('toggle1', 'toggle', { on: '$f' }),
      { id: 'g', op: 'get', on: '$f', fields: ['checked', 'patterns'] },
      { id: 'e1', op: 'expect', on: '$f', expect: { state: { checked: false } }, timeoutMs: 0 },
      find('edit', 's', { automationId: 'editBox' }),
      act('set1', 'set_value', { on: '$edit', value: 'hello' }),
      { id: 'e2', op: 'expect', on: '$edit', expect: { value: { equals: 'hello' } }, timeoutMs: 0 },
      { id: 'shot0', op: 'screenshot' },
      { id: 'shot1', op: 'screenshot', includeImage: true },
      { id: 'rep', op: 'repeat', times: 2, steps: [{ id: 'w', op: 'act', action: 'wait', ms: 1 }] },
      { id: 'r', op: 'return', include: ['$s.snapshotId', '$f.name', '$g.checked', '$e1.ok', '$e2.value', '$shot0.snapshotId', '$shot1.attachment', '$rep.iterations'] },
    ],
  };
  const out = await h.run(plan);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.planId, 'plan_0123456789ab');
  assert.equal(out.target.kind, 'window');
  assert.equal(out.target.hwnd, HWND);
  assert.deepEqual(out.results, {
    's.snapshotId': SNAP1, 'f.name': '切换开关', 'g.checked': false, 'e1.ok': true,
    'e2.value': 'hello', 'shot0.snapshotId': 'snap_ccccccccccc1',
    'shot1.attachment': { attachmentId: 'att_2' }, 'rep.iterations': 2,
  });
  assert.equal(out.stepsExecuted, 10 + 2); // 10 leaf steps incl 2 screenshots + repeat inner wait x2
  assert.deepEqual(out.images, [{ snapshotId: 'snap_ccccccccccc2', attachment: { attachmentId: 'att_2' }, frame_url: 'http://127.0.0.1:1234/vhcu/frame?seq=12&sig=x' }]);
  assert.equal(out.warnings.length, 0);
  assert.equal(h.record.leaseAcquires, 1);
  assert.equal(h.record.leaseReleases, 1);
  assert.equal(h.record.leasesHeld, 0);
  assert.equal(h.record.inputs.length, 0);
  assert.equal(out.inputQueue.slot, true);
  assert.equal(h.record.actions.filter((a) => a.action === 'toggle').length, 1);
  assert.equal(h.record.actions.filter((a) => a.action === 'set_value').length, 1);
  assert.equal(h.record.snapshots.get('snapshotMeta')?.snapshotId, undefined);
  assert.ok(out.snapshots.length >= 3);
  assert.ok(out.snapshots.every((m) => m.snapshotId && m.kind && m.source && Array.isArray(m.limitations)));
});

test('P2a find: zero => E_ELEMENT_NOT_FOUND/optional, multiple => E_ELEMENT_AMBIGUOUS, wrong in => E_PROTO', async () => {
  const h = makeHarness();
  const ambiguous = await h.run({ steps: [scene('s'), find('f', 's', { name: '重复项' })] });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.code, 'E_ELEMENT_AMBIGUOUS');
  assert.equal(ambiguous.failedStep, 'f');
  assert.equal(ambiguous.failedOp, 'find');
  const missing = await h.run({ steps: [scene('s'), find('f', 's', { name: 'does-not-exist' })] });
  assert.equal(missing.code, 'E_ELEMENT_NOT_FOUND');
  assert.equal(missing.failedStep, 'f');
  const optional = await h.run({ steps: [scene('s'), find('f', 's', { name: 'does-not-exist', optional: true }), { id: 'r', op: 'return', include: ['$f.found'] }] });
  assert.equal(optional.ok, true, JSON.stringify(optional));
  assert.deepEqual(optional.results, { 'f.found': false });
  const wrong = await h.run({ steps: [scene('s'), find('f', 'f', {})] });
  assert.equal(wrong.code, 'E_PROTO');
  const stale = await h.run({ steps: [scene('s'), scene('s2'), find('f', 's', { name: '保存' })] });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'E_SNAPSHOT_STALE');
});

test('P2a act conditional validation + select only SelectionItem (no ComboBox implicit value)', async () => {
  const badActs = [
    act('a', 'invoke'),
    act('a', 'click', { on: '$x', x: 1, y: 2 }),
    act('a', 'invoke', { on: '$x', value: 'v' }),
    act('a', 'perform_action', { on: '$x' }),
    act('a', 'perform_action', { on: '$x', pattern: 'Toggle.Toggle', value: 1 }),
    act('a', 'set_value', { on: '$x' }),
    act('a', 'set_value', { on: '$x', value: 'a', valueFrom: '$y' }),
    act('a', 'set_value', { on: '$x', value: 'a', valueFrom: '$y' }),
    act('a', 'select', { on: '$x', value: 'a' }),
    act('a', 'invoke', { on: '$x', pattern: 'Invoke.Invoke' }),
    act('a', 'type'),
    act('a', 'type', { text: 'x', extra: 1 }),
    act('a', 'key', { keys: [] }),
    act('a', 'key', { keys: ['a', 'b', 'c', 'd', 'e'] }),
    act('a', 'scroll', { amount: 0 }),
    act('a', 'scroll', { amount: 21 }),
    act('a', 'drag', { x1: 1, y1: 2, x2: 3 }),
    act('a', 'wait', { ms: 0 }),
    act('a', 'wait', { ms: 10001 }),
    act('a', 'right_click', { x: 1 }),
    act('a', 'unknown'),
  ];
  for (const step of badActs) {
    const target = { kind: 'window', hwnd: HWND };
    const res = normalizePlan({ target, steps: [{ id: 'x', op: 'scene' }, { id: 'y', op: 'scene' }, step] });
    // Some steps fail for the earlier duplicate? Ensure only act validation is evaluated by using a minimal valid prefix.
    const direct = normalizePlan({ target, steps: [step] });
    assert.equal(direct.ok, false, JSON.stringify(step));
    assert.equal(direct.code, 'E_PROTO', `${JSON.stringify(step)} => ${direct.error}`);
    void res;
  }
  const h = makeHarness();
  const combo = await h.run({
    target: { kind: 'window', hwnd: HWND },
    steps: [scene('s'), find('save', 's', { automationId: 'saveBtn' }), act('a', 'select', { on: '$save' })],
  });
  // saveBtn has Invoke + SelectionItem => select is allowed.
  assert.equal(combo.ok, true, JSON.stringify(combo));
  const h2 = makeHarness();
  const notSelectable = await h2.run({
    target: { kind: 'window', hwnd: HWND },
    steps: [scene('s'), find('toggle', 's', { automationId: 'toggleBtn' }), act('a', 'select', { on: '$toggle' })],
  });
  assert.equal(notSelectable.ok, false);
  assert.equal(notSelectable.code, 'E_ACTION_UNSUPPORTED');
  assert.equal(h2.record.actions.at(-1).action, 'select');
});

test('P2a wait is non-mutating: pure read/wait plan never acquires an input lease; expect.text uses static OCR with allow=false', async () => {
  const h = makeHarness({ allowValueRead: false });
  const out = await h.run({
    steps: [
      scene('s'),
      find('f', 's', { name: '保存' }),
      act('w', 'wait', { ms: 2 }),
      { id: 'e', op: 'expect', on: '$s', expect: { text: { contains: 'Hello Demo' } }, timeoutMs: 0 },
      { id: 'e2', op: 'expect', on: '$s', expect: { text: { equals: 'wrong' } }, onFail: 'continue' },
      { id: 'r', op: 'return', include: ['$w.waitedMs', '$e.ok', '$e2.ok'] },
    ],
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(h.record.leaseAcquires, 0);
  assert.equal(out.inputQueue.slot, false);
  assert.equal(out.inputQueue.waitedMs, 0);
  assert.deepEqual(out.results, { 'w.waitedMs': 2, 'e.ok': true, 'e2.ok': false });
  assert.equal(h.record.actions.length, 0);
  assert.equal(h.record.inputs.length, 0);
});

test('P2a get/expect.value|state require allowUiaValueRead=true; patterns/name metadata still works when false', async () => {
  const h = makeHarness({ allowValueRead: false });
  for (const step of [
    { id: 'g', op: 'get', on: '$f' },
    { id: 'g', op: 'get', on: '$f', fields: ['value', 'patterns'] },
    { id: 'e', op: 'expect', on: '$f', expect: { value: { contains: 'x' } }, timeoutMs: 0 },
    { id: 'e', op: 'expect', on: '$f', expect: { state: { checked: true } }, timeoutMs: 0 },
  ]) {
    const out = await h.run({ steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), step] });
    assert.equal(out.ok, false, JSON.stringify(step));
    assert.equal(out.code, 'E_DENIED');
    assert.equal(out.failedStep, step.id);
  }
  const meta = await h.run({ steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), { id: 'g', op: 'get', on: '$f', fields: ['patterns', 'name'] }, { id: 'r', op: 'return', include: ['$g.patterns', '$g.name'] }] });
  assert.equal(meta.ok, true, JSON.stringify(meta));
  assert.deepEqual(meta.results, { 'g.patterns': ['Toggle'], 'g.name': '切换开关' });
  assert.equal(h.record.reads.length, 0);
});

test('P2a expect live polling, onFail stop vs continue, and failed stop includes latest observation summary + re-observe hint', async () => {
  const h = makeHarness({ allowValueRead: true });
  const toggleRef = 'ref_aaaaaaaaaaaa_2';
  h.record.valueSequences[toggleRef] = [{ checked: false }, { checked: true }];
  const polling = await h.run({ steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), { id: 'e', op: 'expect', on: '$f', expect: { state: { checked: true } }, timeoutMs: 500, intervalMs: 50 }, { id: 'r', op: 'return', include: ['$e.ok', '$e.attempts'] }] });
  assert.equal(polling.ok, true, JSON.stringify(polling));
  assert.deepEqual(polling.results, { 'e.ok': true, 'e.attempts': 2 });
  assert.equal(h.record.readCallsByRef[toggleRef], 2);

  const h2 = makeHarness({ allowValueRead: true });
  h2.record.valueSequences['ref_aaaaaaaaaaaa_2'] = [{ checked: false }];
  h2.record.elements.toggle.checked = false;
  const stop = await h2.run({ steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), { id: 'e', op: 'expect', on: '$f', expect: { state: { checked: true } }, timeoutMs: 60, intervalMs: 50 }] });
  assert.equal(stop.ok, false);
  assert.equal(stop.failedStep, 'e');
  assert.equal(stop.failedOp, 'expect');
  assert.ok(stop.snapshots.length >= 1);
  assert.equal(stop.snapshots.at(-1).snapshotId, SNAP1);
  assert.match(stop.hint, /re-observe/);
  assert.equal(h2.record.readCallsByRef['ref_aaaaaaaaaaaa_2'] >= 1, true);

  const h3 = makeHarness({ allowValueRead: true });
  h3.record.valueSequences['ref_aaaaaaaaaaaa_2'] = [{ checked: false }];
  h3.record.elements.toggle.checked = false;
  const cont = await h3.run({ steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), { id: 'e', op: 'expect', on: '$f', expect: { state: { checked: true } }, timeoutMs: 0, onFail: 'continue' }, { id: 'r', op: 'return', include: ['$e.ok', '$e.matched'] }] });
  assert.equal(cont.ok, true, JSON.stringify(cont));
  assert.deepEqual(cont.results, { 'e.ok': false, 'e.matched': false });
});

test('P2a limits: maxSteps, cumulative repeat maxIterations and maxSnapshots => E_PLAN_LIMIT', async () => {
  const hSteps = makeHarness();
  const stepsOut = await hSteps.run({ target: { kind: 'window', hwnd: HWND }, limits: { maxSteps: 2 }, steps: [{ id: 'w1', op: 'act', action: 'wait', ms: 1 }, { id: 'w2', op: 'act', action: 'wait', ms: 1 }, { id: 'w3', op: 'act', action: 'wait', ms: 1 }] });
  assert.equal(stepsOut.code, 'E_PLAN_LIMIT');
  assert.equal(stepsOut.failedStep, 'w3');
  assert.equal(stepsOut.stepsExecuted, 2);

  const hIter = makeHarness();
  const iterOut = await hIter.run({ target: { kind: 'window', hwnd: HWND }, limits: { maxIterations: 3 }, steps: [{ id: 'r', op: 'repeat', times: 2, steps: [{ id: 'w', op: 'act', action: 'wait', ms: 1 }] }, { id: 'r2', op: 'repeat', times: 2, steps: [{ id: 'w2', op: 'act', action: 'wait', ms: 1 }] }] });
  assert.equal(iterOut.code, 'E_PLAN_LIMIT');
  assert.ok(iterOut.error.includes('maxIterations=3'));
  assert.equal(iterOut.stepsExecuted, 3);

  const hSnap = makeHarness();
  const snapOut = await hSnap.run({ target: { kind: 'window', hwnd: HWND }, limits: { maxSnapshots: 1 }, steps: [scene('s'), { id: 'img', op: 'screenshot' }] });
  assert.equal(snapOut.code, 'E_PLAN_LIMIT');
  assert.equal(snapOut.failedStep, 'img');
  assert.equal(hSnap.record.screenshots, 0);
});

test('P2a maxDurationMs is wall-clock incl lease wait; timeout returns E_PLAN_TIMEOUT without dispatch or replay', async () => {
  const hWait = makeHarness({ leaseTimeout: true });
  const outWait = await hWait.run({ target: { kind: 'window', hwnd: HWND }, limits: { maxDurationMs: 1000 }, steps: [{ id: 'c', op: 'act', action: 'click', x: 1, y: 2 }] });
  assert.equal(outWait.ok, false);
  assert.equal(outWait.code, 'E_PLAN_TIMEOUT');
  assert.equal(outWait.failedStep, 'c');
  assert.equal(outWait.stepsExecuted, 1);
  assert.equal(outWait.inputQueue.slot, false);
  assert.ok(outWait.inputQueue.waitedMs >= 900 && outWait.inputQueue.waitedMs <= 1000, `waitedMs=${outWait.inputQueue.waitedMs}`);
  assert.equal(hWait.record.inputs.length, 0);

  const hAdvance = makeHarness({ advanceOnInput: 1000 });
  const outAdvance = await hAdvance.run({ target: { kind: 'window', hwnd: HWND }, limits: { maxDurationMs: 1000 }, steps: [{ id: 'c', op: 'act', action: 'click', x: 1, y: 2 }, { id: 'w', op: 'act', action: 'wait', ms: 10 }] });
  assert.equal(outAdvance.code, 'E_PLAN_TIMEOUT');
  assert.equal(hAdvance.record.inputs.length, 1); // dispatched once; never replayed
  assert.equal(hAdvance.record.leasesHeld, 0);
});

test('P2a plan acquires only before first mutating step; inputQueue.current.kind=plan while held; pure UIA read-only plan never acquires', async () => {
  const kinds = [];
  let h;
  h = makeHarness({ currentKind: () => { const k = h.record.leaseInfo ? 'plan' : null; kinds.push(k); return k; } });
  const out = await h.run({
    steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), act('w', 'wait', { ms: 1 }), act('t', 'toggle', { on: '$f' }), act('g', 'list_actions', { on: '$f' }), { id: 'r', op: 'return', include: ['$t.ok', '$g.actions'] }],
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(h.record.leaseAcquires, 1);
  assert.equal(out.inputQueue.slot, true);
  assert.equal(h.record.leaseOrder[0], 'acquire:t');
  assert.equal(h.record.leaseReleases, 1);
  assert.equal(kinds.filter((k) => k === 'plan').length >= 2, true);
  const pure = makeHarness();
  const pureOut = await pure.run({ steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), act('g', 'list_actions', { on: '$f' }), { id: 'e', op: 'expect', on: '$s', expect: { text: { contains: 'Hello' } }, timeoutMs: 0 }] });
  assert.equal(pureOut.ok, true, JSON.stringify(pureOut));
  assert.equal(pureOut.inputQueue.slot, false);
  assert.equal(pure.record.leaseAcquires, 0);
});

test('P2a revalidation after lease acquire: stale snapshot/window move/resize/focus fail without dispatch; scheme A allows UIA with focus epoch changed', async () => {
  // stale snapshot right after lease acquisition
  let mutator = null;
  const hStale = makeHarness({ onLeaseAcquired: () => mutator?.() });
  mutator = () => { hStale.record.activeSnapshotId = null; };
  const stale = await hStale.run({ target: { kind: 'window', hwnd: HWND }, steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), act('t', 'toggle', { on: '$f' })] });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'E_SNAPSHOT_STALE');
  assert.equal(hStale.record.actions.filter((a) => a.action === 'toggle').length, 0);
  assert.equal(hStale.record.leaseReleases >= 1, true);

  // move / resize after observation, before mutating dispatch
  for (const moved of [{ x: 11, y: 20, w: 800, h: 600 }, { x: 10, y: 20, w: 801, h: 600 }]) {
    let change = null;
    const hMove = makeHarness({ onLeaseAcquired: () => change?.() });
    change = () => { hMove.record.bounds = moved; };
    const out = await hMove.run({ target: { kind: 'window', hwnd: HWND }, steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), act('t', 'toggle', { on: '$f' })] });
    assert.equal(out.ok, false);
    assert.equal(out.code, 'E_WINDOW_CHANGED');
    assert.equal(hMove.record.actions.length, 0);
  }

  // scheme A: pure UIA pattern with changed focus epoch succeeds; input action fails E_FOCUS_LOST without dispatch.
  const hFocus = makeHarness();
  hFocus.lifecycle.onLeaseAcquired = () => { hFocus.record.focus.epoch = 99; };
  const uia = await hFocus.run({ target: { kind: 'window', hwnd: HWND }, steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), act('t', 'toggle', { on: '$f' })] });
  assert.equal(uia.ok, true, JSON.stringify(uia));
  assert.equal(hFocus.record.actions.filter((a) => a.action === 'toggle').length, 1);

  const hInput = makeHarness();
  hInput.lifecycle.onLeaseAcquired = () => { hInput.record.focus.epoch = 99; };
  const input = await hInput.run({ target: { kind: 'window', hwnd: HWND }, steps: [scene('s'), act('c', 'click', { x: 3, y: 4 })] });
  assert.equal(input.ok, false);
  assert.equal(input.code, 'E_FOCUS_LOST');
  assert.equal(hInput.record.inputs.length, 0);
  assert.equal(hInput.record.leaseReleases >= 1, true);
});

test('P2a queue full => E_BUSY; cancellation during wait and during wait-action => E_PLAN_CANCELLED, no replay, lease released', async () => {
  const busy = makeHarness({ leaseBusy: true });
  const busyOut = await busy.run({ target: { kind: 'window', hwnd: HWND }, steps: [act('c', 'click', { x: 1, y: 2 })] });
  assert.equal(busyOut.code, 'E_BUSY');
  assert.equal(busyOut.failedStep, 'c');
  assert.equal(busy.record.inputs.length, 0);
  assert.equal(busyOut.inputQueue.slot, false);

  const waiting = makeHarness({ leaseWaitAbort: true });
  const ctrl = new AbortController();
  const waitingPromise = waiting.run({ target: { kind: 'window', hwnd: HWND }, steps: [act('c', 'click', { x: 1, y: 2 })] }, { signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 20);
  const waitOut = await waitingPromise;
  assert.equal(waitOut.code, 'E_PLAN_CANCELLED');
  assert.equal(waiting.record.inputs.length, 0);
  assert.equal(waitOut.inputQueue.slot, false);

  const w = makeHarness();
  const ctrl2 = new AbortController();
  const p = w.run({ target: { kind: 'window', hwnd: HWND }, steps: [scene('s'), act('slow', 'wait', { ms: 500 })] }, { signal: ctrl2.signal });
  setTimeout(() => ctrl2.abort(), 20);
  const cancelOut = await p;
  assert.equal(cancelOut.ok, false);
  assert.equal(cancelOut.code, 'E_PLAN_CANCELLED');
  assert.equal(cancelOut.failedStep, 'slow');
  assert.equal(w.record.leasesHeld, 0);
  assert.equal(w.record.inputs.length, 0);
});

test('P2a privacy/takeover/destructive refusal stops without dispatch; no retry of mutating side effects', async () => {
  for (const [forced, expected] of [
    [{ ok: false, code: 'E_PRIVACY_BLOCKED', error: 'privacy' }, 'E_PRIVACY_BLOCKED'],
    [{ ok: false, code: 'E_PAUSED_BY_USER', error: 'paused' }, 'E_PAUSED_BY_USER'],
    [{ ok: false, code: 'E_DENIED', error: 'approval denied' }, 'E_DENIED'],
  ]) {
    const h = makeHarness({ elementResult: forced });
    const out = await h.run({ target: { kind: 'window', hwnd: HWND }, steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), act('t', 'toggle', { on: '$f' })] });
    assert.equal(out.ok, false);
    assert.equal(out.code, expected);
    assert.equal(out.failedStep, 't');
    assert.equal(h.record.leasesHeld, 0);
    assert.equal(h.record.readbacks, 0);
  }
  const hDeny = makeHarness({ inputError: { ok: false, code: 'E_DENIED', error: 'destructive hotkey' } });
  const deny = await hDeny.run({ target: { kind: 'window', hwnd: HWND }, steps: [act('k', 'key', { keys: ['ctrl', 'shift', 'delete'] })] });
  assert.equal(deny.code, 'E_DENIED');
  assert.equal(hDeny.record.inputs.length, 1);
  assert.equal(hDeny.record.leasesHeld, 0);
});

test('P2a return: keys strip $, one-level field only, results JSON hard budget 8192 bytes with omitted item + RESULTS_BUDGET', async () => {
  const huge = 'x'.repeat(9000);
  const h = makeHarness({ ocrText: huge });
  const out = await h.run({
    steps: [scene('s'), { id: 'e', op: 'expect', on: '$s', expect: { text: { contains: 'x' } }, timeoutMs: 0 }, { id: 'r', op: 'return', include: ['$e.actual', '$s.snapshotId'] }],
  });
  assert.equal(out.ok, true, JSON.stringify({ ...out, results: undefined }));
  assert.deepEqual(out.results, { 's.snapshotId': SNAP1 });
  assert.deepEqual(out.warnings, ['RESULTS_BUDGET']);
  assert.ok(Buffer.byteLength(JSON.stringify(out.results), 'utf8') <= RESULTS_BUDGET_BYTES);
  // Large field after the small one must still be omitted without dropping earlier items.
  const h2 = makeHarness({ ocrText: huge });
  const out2 = await h2.run({ steps: [scene('s'), { id: 'e', op: 'expect', on: '$s', expect: { text: { contains: 'x' } }, timeoutMs: 0 }, { id: 'r', op: 'return', include: ['$s.snapshotId', '$e.actual'] }] });
  assert.deepEqual(out2.results, { 's.snapshotId': SNAP1 });
  assert.deepEqual(out2.warnings, ['RESULTS_BUDGET']);
});

test('P2a screenshot target freeze/includeImage: default false omits images, true includes refs; hwnd mismatch E_TARGET_CHANGED; region v1 unsupported E_PROTO', async () => {
  const h = makeHarness();
  const out = await h.run({ target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'img0', op: 'screenshot' }, { id: 'r', op: 'return', include: ['$img0.snapshotId', '$img0.width'] }] });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.images, undefined);
  assert.deepEqual(out.results, { 'img0.snapshotId': 'snap_ccccccccccc1', 'img0.width': 800 });
  assert.equal(h.record.lastScreenshotArgs.includeImage, false);

  const h2 = makeHarness();
  const out2 = await h2.run({ target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'img1', op: 'screenshot', includeImage: true }, { id: 'r', op: 'return', include: ['$img1.attachment'] }] });
  assert.equal(out2.ok, true, JSON.stringify(out2));
  assert.equal(out2.images.length, 1);
  assert.deepEqual(out2.images[0], { snapshotId: 'snap_ccccccccccc1', attachment: { attachmentId: 'att_1' }, frame_url: 'http://127.0.0.1:1234/vhcu/frame?seq=11&sig=x' });
  assert.equal(h2.record.lastScreenshotArgs.includeImage, true);

  const h3 = makeHarness();
  const bad = await h3.run({ target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'img', op: 'screenshot', hwnd: HWND + 1 }] });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_TARGET_CHANGED');
  assert.equal(h3.record.screenshots, 0);
  const regionUnsupported = await h3.run({ target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'img', op: 'screenshot', region: { x: 50, y: 50, w: 20, h: 20 } }] });
  assert.equal(regionUnsupported.code, 'E_PROTO');
  assert.match(regionUnsupported.error, /region/);
  assert.equal(h3.record.screenshots, 0);
  // --- error propagation / readback / screen target screenshots ---
  {
  // readback failure after dispatch must stop without retrying the dispatched element action.
  const h = makeHarness({ readbackError: { ok: false, code: 'E_STATE', error: 'readback failed' } });
  const rb = await h.run({ target: { kind: 'window', hwnd: HWND }, steps: [scene('s'), find('f', 's', { automationId: 'toggleBtn' }), act('t', 'toggle', { on: '$f' }), act('t2', 'toggle', { on: '$f' })] });
  assert.equal(rb.ok, false);
  assert.equal(rb.code, 'E_STATE');
  assert.equal(rb.failedStep, 't');
  assert.equal(h.record.actions.filter((a) => a.action === 'toggle').length, 1);
  assert.equal(h.record.leasesHeld, 0);

  // scene error code/error preserved; screen target cannot run scene.
  const hScene = makeHarness({ sceneError: { ok: false, code: 'E_UIA_UNAVAILABLE', error: 'no UIA', hint: 'restart' } });
  const sErr = await hScene.run({ steps: [scene('s')] });
  assert.equal(sErr.ok, false);
  assert.equal(sErr.code, 'E_UIA_UNAVAILABLE');
  assert.equal(sErr.failedStep, 's');
  assert.equal(sErr.failedOp, 'scene');
  const screenScene = makeHarness();
  const screenOut = await screenScene.run({ target: { kind: 'screen' }, steps: [scene('s')] });
  assert.equal(screenOut.code, 'E_TARGET_CHANGED');

  // screenshot: screen target passes target screen, region negative rejected; window screenshot error propagated.
  const hScreen = makeHarness();
  const screenShot = await hScreen.run({ target: { kind: 'screen' }, steps: [{ id: 'img', op: 'screenshot' }, { id: 'r', op: 'return', include: ['$img.snapshotId'] }] });
  assert.equal(screenShot.ok, true, JSON.stringify(screenShot));
  assert.equal(hScreen.record.lastScreenshotArgs.target.kind, 'screen');
  const hBadRegion = makeHarness();
  const badRegion = await hBadRegion.run({ target: { kind: 'screen' }, steps: [{ id: 'img', op: 'screenshot', region: { x: 10, y: 10, w: 20, h: 20 } }] });
  assert.equal(badRegion.code, 'E_PROTO');
  assert.equal(hBadRegion.record.screenshots, 0);
  const hShotErr = makeHarness({ screenshotError: { ok: false, code: 'E_WINDOW_GONE', error: 'gone' } });
  const shotErr = await hShotErr.run({ target: { kind: 'window', hwnd: HWND }, steps: [{ id: 'img', op: 'screenshot' }] });
  assert.equal(shotErr.code, 'E_WINDOW_GONE');
  }
});
