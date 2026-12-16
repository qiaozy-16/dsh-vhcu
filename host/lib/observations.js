/**
 * @file observations.js — VHCU 2.0/P1a Observation Registry (sidecar).
 *
 * This registry is deliberately additive and never touches the legacy
 * `elementCache` used by the original 34 tools. Every observation gets a
 * snapshotId; scene/uia snapshots expose new `ref` identifiers bound to that
 * snapshot. A ref resolves internally to
 *   { ref, snapshotId, hwnd, workerElementToken, bounds, patterns }
 * where workerElementToken is the daemon/worker element token. That token is
 * never written into the public observation.
 *
 * Rules frozen in docs/vhcu-2.0-phase0-design-freeze.md (rev.3):
 *  - active: latest scene/uia snapshot per window target;
 *  - history: bounded per-target read-only snapshots (default 8);
 *  - global max (default 32); TTL (default 300000 ms);
 *  - new scene/uia observation for the same target supersedes the previous
 *    active snapshot (old refs => E_SNAPSHOT_STALE);
 *  - unknown/legacy tokens => E_ELEMENT_NOT_FOUND; expired/evicted => E_SNAPSHOT_EXPIRED;
 *  - complete is derived: complete === (limitations.length === 0);
 *  - boundsSpace 'unknown' implies bounds null;
 *  - VhcElement.source is not a field (source lives on the snapshot).
 */

import { randomBytes } from 'node:crypto';
import { hostError } from './errors.js';

export const OBSERVATION_KINDS = Object.freeze(['scene', 'uia', 'frame', 'events', 'state']);
export const OBSERVATION_SOURCES = Object.freeze([
  'uia', 'ocr', 'screenshot', 'daemon-diff', 'host-state', 'audio', 'fusion',
]);
export const OBSERVATION_LIMITATION_CODES = Object.freeze([
  'DEPTH_LIMIT', 'NODE_BUDGET', 'TRUNCATED', 'UNREADABLE_ELEMENTS', 'UIA_UNAVAILABLE', 'OCR_PARTIAL', 'SCREENSHOT_OLD',
]);
export const SNAPSHOT_ID_PATTERN = /^snap_[0-9a-f]{12}$/;
export const REF_PATTERN = /^ref_[0-9a-f]{12}_[0-9]{1,6}$/;
export const DEFAULT_OBSERVATION_CONFIG = Object.freeze({
  ttlMs: 300000,
  historyPerTarget: 8,
  maxSnapshots: 32,
});

const KIND_SET = new Set(OBSERVATION_KINDS);
const SOURCE_SET = new Set(OBSERVATION_SOURCES);
const LIMITATION_SET = new Set(OBSERVATION_LIMITATION_CODES);
const MAX_RETIRED_REFS = 2048;

function intInRange(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    ttlMs: intInRange(input.ttlMs, DEFAULT_OBSERVATION_CONFIG.ttlMs, 1, 3600000),
    historyPerTarget: intInRange(input.historyPerTarget, DEFAULT_OBSERVATION_CONFIG.historyPerTarget, 0, 16),
    maxSnapshots: intInRange(input.maxSnapshots, DEFAULT_OBSERVATION_CONFIG.maxSnapshots, 1, 128),
  };
}

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

/** Accept {x,y,w,h} or {x,y,width,height}; positive w/h required, otherwise null. */
export function normalizeRect(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const w = Number(raw.w ?? raw.width);
  const h = Number(raw.h ?? raw.height);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

function normalizeTarget(target) {
  if (!target || typeof target !== 'object') throw new TypeError('VhcTarget must be an object');
  if (target.kind === 'screen') return { kind: 'screen' };
  if (target.kind !== 'window') throw new TypeError(`unsupported VhcTarget.kind: ${String(target.kind)}`);
  const hwnd = Number(target.hwnd);
  if (!Number.isInteger(hwnd) || hwnd <= 0) throw new TypeError('VhcTarget window requires a positive integer hwnd');
  const out = { kind: 'window', hwnd };
  if (target.title !== undefined) out.title = target.title === null ? null : String(target.title);
  if (target.pid !== undefined) {
    if (target.pid === null) out.pid = null;
    else if (Number.isInteger(Number(target.pid)) && Number(target.pid) > 0) out.pid = Number(target.pid);
  }
  if (target.windowClass !== undefined) out.windowClass = target.windowClass === null ? null : String(target.windowClass);
  return out;
}

function targetKeyOf(target) {
  return target.kind === 'window' ? `w:${target.hwnd}` : 'screen';
}

function normalizeValidity(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of ['focusEpoch', 'frameSeq', 'changeId']) {
    const n = Number(src[key]);
    if (src[key] !== undefined && src[key] !== null && Number.isInteger(n) && n >= 0) out[key] = n;
  }
  const rect = normalizeRect(src.windowBounds);
  if (rect) out.windowBounds = rect;
  const focusedHwnd = Number(src.focusedHwnd);
  if (Number.isInteger(focusedHwnd) && focusedHwnd > 0) out.focusedHwnd = focusedHwnd;
  return out;
}

function normalizeLimits(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of ['maxDepth', 'depthReached', 'limit', 'nodeBudget', 'visited', 'returned']) {
    if (!(key in src)) continue;
    if (src[key] === null || src[key] === undefined) {
      out[key] = null;
      continue;
    }
    const n = Number(src[key]);
    if (Number.isInteger(n) && n >= 0) out[key] = n;
  }
  return out;
}

function normalizeSource(kind, source) {
  const list = Array.isArray(source) ? source : [];
  const out = [];
  for (const item of list) {
    if (!SOURCE_SET.has(item)) throw new TypeError(`unsupported snapshot source: ${String(item)}`);
    if (!out.includes(item)) out.push(item);
  }
  if (kind === 'scene') {
    if (out.length === 0) {
      // Only the documented double-unavailable exception may have an empty source.
      return out;
    }
    if (out.some((item) => item !== 'uia' && item !== 'ocr')) {
      throw new TypeError('scene snapshot source may only contain uia/ocr');
    }
    return out;
  }
  if (out.length === 0) throw new TypeError(`snapshot kind ${kind} requires a non-empty source`);
  return out;
}

function normalizeLimitations(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || !LIMITATION_SET.has(item.code)) {
      throw new TypeError(`invalid snapshot limitation: ${String(item?.code ?? item)}`);
    }
    const entry = { code: item.code };
    if (item.detail !== undefined) entry.detail = String(item.detail);
    if (item.retryHint !== undefined) entry.retryHint = String(item.retryHint);
    out.push(entry);
  }
  return out;
}

function makeSnapshotId() {
  return `snap_${randomBytes(6).toString('hex')}`;
}

function normalizedResolvedFrom(value) {
  return value === 'foreground' ? 'foreground' : 'explicit';
}

function elementView(raw, { ref, includeState, allowValueRead }) {
  const role = String(raw.role ?? raw.control_type ?? raw.controlType ?? '');
  const rawSpace = String(raw.boundsSpace ?? raw.bounds_space ?? 'unknown');
  const boundsValid = raw.bounds_valid !== false && raw.boundsValid !== false;
  const rawRect = normalizeRect(raw.bounds);
  const bounds = rawSpace === 'screen_physical' && boundsValid && rawRect ? rawRect : null;
  const boundsSpace = bounds ? 'screen_physical' : 'unknown';
  const patterns = Array.isArray(raw.patterns)
    ? raw.patterns.filter((p) => typeof p === 'string')
    : [];
  const enabledRaw = raw.enabled ?? raw.is_enabled;
  const offscreenRaw = raw.offscreen ?? raw.is_offscreen;
  const view = {
    ref,
    role,
    name: String(raw.name ?? ''),
    automationId: raw.automationId ?? raw.automation_id ?? null,
    className: raw.className ?? raw.class_name ?? null,
    bounds,
    boundsSpace,
    enabled: typeof enabledRaw === 'boolean' ? enabledRaw : null,
    offscreen: typeof offscreenRaw === 'boolean' ? offscreenRaw : null,
    patterns: [...patterns],
  };
  if (includeState && allowValueRead) {
    const state = {
      value: raw.value === undefined || raw.value === null ? null : String(raw.value),
      selected: typeof raw.selected === 'boolean' ? raw.selected : null,
      checked: (raw.checked === true || raw.checked === false || raw.checked === 'mixed') ? raw.checked : null,
      expanded: typeof raw.expanded === 'boolean' ? raw.expanded : null,
    };
    view.state = state;
  }
  return { view, bounds, patterns };
}

function normalizeImageMeta(image) {
  if (!image || typeof image !== 'object') return {};
  const out = {};
  for (const key of ['width', 'height', 'maxWidth']) {
    const n = Number(image[key]);
    if (image[key] !== undefined && Number.isFinite(n) && n >= 0) out[key] = Math.round(n);
  }
  if (image.attachmentId !== undefined) out.attachmentId = image.attachmentId === null ? null : String(image.attachmentId);
  if (image.path !== undefined) out.path = image.path === null ? null : String(image.path);
  if (image.payloadMode !== undefined) out.payloadMode = image.payloadMode === null ? null : String(image.payloadMode);
  if (image.urlExpiresAt !== undefined && Number.isFinite(Number(image.urlExpiresAt))) out.urlExpiresAt = Number(image.urlExpiresAt);
  return out;
}

/**
 * @param {object} [options]
 * @param {() => number} [options.now]
 * @param {object} [options.config] static {ttlMs, historyPerTarget, maxSnapshots}
 * @param {() => object} [options.getConfig] dynamic getter; merged over config
 */
export function createObservationRegistry({ now = Date.now, config = {}, getConfig = null } = {}) {
  const clock = typeof now === 'function' ? now : () => Number(now);
  const staticConfig = normalizeConfig(config);
  const snapshots = new Map(); // snapshotId -> record
  const refs = new Map(); // ref -> internal mapping
  const retiredRefs = new Map(); // ref -> { snapshotId, reason }
  const activeByTarget = new Map(); // window targetKey -> snapshotId
  const historyByTarget = new Map(); // window targetKey -> string[] (oldest -> newest)

  function resolveConfig() {
    let raw = { ...staticConfig };
    if (typeof getConfig === 'function') {
      const dynamic = getConfig();
      if (dynamic && typeof dynamic === 'object') raw = { ...raw, ...dynamic };
    }
    return normalizeConfig(raw);
  }

  function retireRef(ref, snapshotId) {
    refs.delete(ref);
    retiredRefs.delete(ref);
    retiredRefs.set(ref, { snapshotId, reason: 'expired' });
    while (retiredRefs.size > MAX_RETIRED_REFS) {
      retiredRefs.delete(retiredRefs.keys().next().value);
    }
  }

  function evictSnapshot(id, reason = 'expired') {
    const record = snapshots.get(id);
    if (!record) return;
    snapshots.delete(id);
    if (Array.isArray(record.refIds)) {
      for (const ref of record.refIds) retireRef(ref, id);
    }
    if (record.kind === 'scene' || record.kind === 'uia') {
      const key = record.targetKey;
      const hist = historyByTarget.get(key);
      if (Array.isArray(hist)) {
        const next = hist.filter((x) => x !== id);
        if (next.length) historyByTarget.set(key, next);
        else historyByTarget.delete(key);
      }
      if (activeByTarget.get(key) === id) activeByTarget.delete(key);
    }
    void reason;
  }

  function prune() {
    const cfg = resolveConfig();
    const at = clock();
    for (const [id, record] of [...snapshots]) {
      if (record.meta.expiresAt <= at) evictSnapshot(id, 'expired');
    }
    // Trim per-target read-only history.
    for (const [key, hist] of [...historyByTarget]) {
      let list = hist.filter((id) => snapshots.has(id));
      while (list.length > cfg.historyPerTarget) {
        const victim = list.shift();
        if (victim) evictSnapshot(victim, 'history');
      }
      list = list.filter((id) => snapshots.has(id));
      if (list.length) historyByTarget.set(key, list);
      else historyByTarget.delete(key);
    }
    // Global cap: evict oldest non-active snapshots first; active snapshots only if
    // there is nothing else left (e.g. a very small configured cap).
    let changed = true;
    while (snapshots.size > cfg.maxSnapshots && changed) {
      changed = false;
      const activeIds = new Set(activeByTarget.values());
      for (const id of snapshots.keys()) {
        if (!activeIds.has(id)) {
          evictSnapshot(id, 'capacity');
          changed = true;
          break;
        }
      }
      if (!changed && snapshots.size > 1) {
        const first = snapshots.keys().next().value;
        evictSnapshot(first, 'capacity');
        changed = true;
      }
      if (!changed) break;
    }
    return cfg;
  }

  function baseMeta(kind, { target, resolvedFrom, source, limitations, validity, limits }) {
    const rawTarget = normalizeTarget(target);
    const lims = normalizeLimitations(limitations);
    const src = normalizeSource(kind, source);
    if (kind === 'scene' && src.length === 0) {
      const codes = new Set(lims.map((x) => x.code));
      if (!codes.has('UIA_UNAVAILABLE') || !codes.has('OCR_PARTIAL')) {
        throw new TypeError('scene snapshot with empty source requires both UIA_UNAVAILABLE and OCR_PARTIAL limitations');
      }
    }
    if (kind === 'uia' && !src.includes('uia')) {
      throw new TypeError('uia snapshot requires source uia');
    }
    const at = clock();
    const cfg = resolveConfig();
    return {
      meta: {
        snapshotId: makeSnapshotId(),
        kind,
        target: rawTarget,
        resolvedFrom: normalizedResolvedFrom(resolvedFrom),
        createdAt: at,
        expiresAt: at + cfg.ttlMs,
        source: src,
        complete: lims.length === 0,
        limitations: lims,
        validity: normalizeValidity(validity),
        limits: normalizeLimits(limits),
      },
      targetKey: targetKeyOf(rawTarget),
    };
  }

  function remember(record) {
    snapshots.set(record.meta.snapshotId, record);
    prune();
    return record;
  }

  function viewOf(record) {
    return cloneJson({ ...record.meta, ...record.content });
  }

  function addUiaObservation({
    kind = 'uia',
    target,
    resolvedFrom = 'explicit',
    source = ['uia'],
    limitations = [],
    validity = {},
    limits = {},
    elements = [],
    ocr,
    windowTitle,
    counts,
    includeState = false,
    allowValueRead = false,
  } = {}) {
    if (kind !== 'uia' && kind !== 'scene') throw new TypeError(`addUiaObservation kind must be uia or scene`);
    if (!target || target.kind !== 'window') throw new TypeError('UIA/scene observations require a window target');
    if (!Array.isArray(elements)) throw new TypeError('elements must be an array');
    const base = baseMeta(kind, { target, resolvedFrom, source, limitations, validity, limits });
    const { snapshotId } = base.meta;
    const suffix = snapshotId.slice('snap_'.length);
    const hwnd = base.meta.target.hwnd;
    const publicElements = [];
    const refIds = [];
    for (let i = 0; i < elements.length; i += 1) {
      const raw = elements[i];
      if (!raw || typeof raw !== 'object') throw new TypeError('element must be an object');
      const token = typeof raw.workerElementToken === 'string' && raw.workerElementToken
        ? raw.workerElementToken
        : (typeof raw.element_id === 'string' ? raw.element_id : '');
      if (!token) throw new TypeError('raw element is missing its worker element token');
      const ref = `ref_${suffix}_${i + 1}`;
      const { view, bounds, patterns } = elementView(raw, { ref, includeState, allowValueRead });
      publicElements.push(view);
      refIds.push(ref);
      refs.set(ref, Object.freeze({
        ref,
        snapshotId,
        hwnd,
        workerElementToken: token,
        bounds: bounds ? Object.freeze({ ...bounds }) : null,
        patterns: Object.freeze([...patterns]),
      }));
    }
    const content = {
      elements: publicElements,
      counts: {
        visited: Number.isInteger(Number(counts?.visited ?? base.meta.limits.visited)) ? Number(counts?.visited ?? base.meta.limits.visited) : 0,
        returned: Number.isInteger(Number(counts?.returned)) ? Number(counts.returned) : publicElements.length,
      },
    };
    if (windowTitle !== undefined) content.windowTitle = windowTitle === null ? null : String(windowTitle);
    if (ocr !== undefined) content.ocr = cloneJson(ocr);
    base.meta.limits.returned = publicElements.length;
    const record = {
      meta: base.meta,
      kind,
      targetKey: base.targetKey,
      refIds,
      content,
    };
    // Supersede the previous active scene/uia snapshot for the same window.
    const previous = activeByTarget.get(base.targetKey);
    if (previous && previous !== snapshotId && snapshots.has(previous)) {
      const prevRecord = snapshots.get(previous);
      if (prevRecord) prevRecord.active = false;
      const hist = historyByTarget.get(base.targetKey) ?? [];
      hist.push(previous);
      historyByTarget.set(base.targetKey, hist);
    }
    activeByTarget.set(base.targetKey, snapshotId);
    return viewOf(remember(record));
  }

  function addSimpleObservation(kind, { target, resolvedFrom = 'explicit', source, limitations = [], validity = {}, limits = {}, payloadField, payload }) {
    if (!KIND_SET.has(kind) || kind === 'scene' || kind === 'uia') {
      throw new TypeError(`addSimpleObservation cannot create kind ${String(kind)}`);
    }
    const base = baseMeta(kind, { target, resolvedFrom, source, limitations, validity, limits });
    const content = {};
    content[payloadField] = cloneJson(payload ?? {});
    return viewOf(remember({
      meta: base.meta,
      kind,
      targetKey: base.targetKey,
      refIds: [],
      content,
    }));
  }

  function addFrameObservation({ target, resolvedFrom = 'explicit', source = ['screenshot'], limitations = [], validity = {}, limits = {}, image = {} } = {}) {
    return addSimpleObservation('frame', {
      target, resolvedFrom, source, limitations, validity, limits,
      payloadField: 'image', payload: normalizeImageMeta(image),
    });
  }

  function addEventsObservation({ target, resolvedFrom = 'explicit', source = ['daemon-diff'], limitations = [], validity = {}, limits = {}, events = {} } = {}) {
    return addSimpleObservation('events', {
      target, resolvedFrom, source, limitations, validity, limits,
      payloadField: 'events', payload: events,
    });
  }

  function addStateObservation({ target, resolvedFrom = 'explicit', source = ['host-state'], limitations = [], validity = {}, limits = {}, state = {} } = {}) {
    return addSimpleObservation('state', {
      target, resolvedFrom, source, limitations, validity, limits,
      payloadField: 'state', payload: state,
    });
  }

  function getSnapshot(snapshotId) {
    prune();
    if (typeof snapshotId !== 'string') return null;
    const record = snapshots.get(snapshotId);
    if (!record) return null;
    return viewOf(record);
  }

  /** P2a: whether a snapshot still exists, has not expired, and (for scene/uia) is the active one. */
  function snapshotIsActive(snapshotId) {
    prune();
    if (typeof snapshotId !== 'string') return false;
    const record = snapshots.get(snapshotId);
    if (!record) return false;
    if (record.meta.expiresAt <= clock()) return false;
    if (record.kind === 'scene' || record.kind === 'uia') {
      return record.active !== false && activeByTarget.get(record.targetKey) === snapshotId;
    }
    return true;
  }

  /** P2a: current active scene/uia snapshot for a target window (or null). */
  function getActiveSnapshotForTarget(target) {
    prune();
    let key;
    try { key = targetKeyOf(normalizeTarget(target)); } catch { return null; }
    const id = activeByTarget.get(key);
    if (!id) return null;
    const record = snapshots.get(id);
    if (!record || record.active === false) return null;
    if (record.meta.expiresAt <= clock()) return null;
    return viewOf(record);
  }

  function resolveRef(ref, { snapshotId, expectHwnd } = {}) {
    prune();
    if (typeof ref !== 'string' || !REF_PATTERN.test(ref)) {
      throw hostError('E_ELEMENT_NOT_FOUND', 'ref 必须来自新的 observation.elements[].ref；旧 element_id 不属于新命名空间');
    }
    const entry = refs.get(ref);
    if (!entry) {
      if (retiredRefs.has(ref)) throw hostError('E_SNAPSHOT_EXPIRED');
      throw hostError('E_ELEMENT_NOT_FOUND');
    }
    const record = snapshots.get(entry.snapshotId);
    if (!record) throw hostError('E_SNAPSHOT_EXPIRED');
    if (record.meta.expiresAt <= clock()) {
      evictSnapshot(entry.snapshotId, 'expired');
      throw hostError('E_SNAPSHOT_EXPIRED');
    }
    if (record.kind === 'scene' || record.kind === 'uia') {
      if (activeByTarget.get(record.targetKey) !== entry.snapshotId) throw hostError('E_SNAPSHOT_STALE');
    }
    if (snapshotId !== undefined) {
      if (typeof snapshotId !== 'string' || !SNAPSHOT_ID_PATTERN.test(snapshotId)) throw hostError('E_SNAPSHOT_NOT_FOUND');
      if (snapshotId !== entry.snapshotId) throw hostError('E_SNAPSHOT_STALE', 'snapshot_id 与该 ref 所属快照不一致');
    }
    if (expectHwnd !== undefined && expectHwnd !== null && Number(expectHwnd) !== entry.hwnd) {
      throw hostError('E_TARGET_CHANGED');
    }
    return {
      ...entry,
      bounds: entry.bounds ? { ...entry.bounds } : null,
      patterns: [...entry.patterns],
    };
  }

  /**
   * P1b/P2a hook: resolve a ref and verify it is still usable before dispatch.
   * focusRequired defaults to false (focusEpoch strategy A, pending confirmation
   * before P1b). Window bounds (including move or resize) are checked whenever
   * the caller supplies the current bounds.
   */
  function assertRefUsable(ref, { snapshotId, expectHwnd, currentWindowBounds, currentFocusEpoch, focusRequired = false } = {}) {
    const entry = resolveRef(ref, { snapshotId, expectHwnd });
    const record = snapshots.get(entry.snapshotId);
    if (currentWindowBounds !== undefined) {
      const nowRect = normalizeRect(currentWindowBounds);
      const snapRect = record?.meta?.validity?.windowBounds;
      if (!nowRect || !snapRect) throw hostError('E_WINDOW_CHANGED', '无法确认窗口边界与快照一致；请重新观察');
      if (nowRect.x !== snapRect.x || nowRect.y !== snapRect.y || nowRect.w !== snapRect.w || nowRect.h !== snapRect.h) {
        throw hostError('E_WINDOW_CHANGED', '窗口已移动或大小变化（windowBounds 改变）');
      }
    }
    if (focusRequired) {
      const snapEpoch = record?.meta?.validity?.focusEpoch;
      if (!Number.isInteger(snapEpoch) || currentFocusEpoch !== snapEpoch) throw hostError('E_FOCUS_LOST');
    }
    return entry;
  }

  function summary() {
    const cfg = prune();
    let historyCount = 0;
    for (const hist of historyByTarget.values()) historyCount += hist.length;
    const latest = [...snapshots.values()].slice(-8).reverse().map((r) => ({
      snapshotId: r.meta.snapshotId,
      kind: r.meta.kind,
      target: cloneJson(r.meta.target),
      source: [...r.meta.source],
      complete: r.meta.complete,
      createdAt: r.meta.createdAt,
    }));
    return {
      activeCount: activeByTarget.size,
      historyCount,
      total: snapshots.size,
      latest,
      limits: { ttlMs: cfg.ttlMs, historyPerTarget: cfg.historyPerTarget, maxSnapshots: cfg.maxSnapshots },
    };
  }

  function clear() {
    snapshots.clear();
    refs.clear();
    retiredRefs.clear();
    activeByTarget.clear();
    historyByTarget.clear();
  }

  return {
    addUiaObservation,
    addFrameObservation,
    addEventsObservation,
    addStateObservation,
    resolveRef,
    assertRefUsable,
    getSnapshot,
    snapshotIsActive,
    getActiveSnapshotForTarget,
    summary,
    clear,
    limits: resolveConfig,
  };
}

export default createObservationRegistry;
