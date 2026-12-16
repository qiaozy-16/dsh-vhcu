/**
 * @file element-action.js — pure rules for P1b `vhcu_element_action`.
 *
 * Kept free of supervisor/daemon/I/O so the validation matrix, worker-error
 * mapping and one-shot `verified` semantics are unit-testable without a live
 * desktop. The host tool resolves refs through Observation Registry; nothing
 * here accepts or returns worker element tokens.
 */

import { SNAPSHOT_ID_PATTERN } from './observations.js';

export const ELEMENT_ACTION_NAMES = Object.freeze([
  'list_actions', 'invoke', 'perform_action', 'set_value', 'select', 'toggle', 'expand', 'collapse',
]);

/** Fixed action -> concrete UIA Pattern.Action mapping (only perform_action supplies its own). */
export const ELEMENT_ACTION_PATTERNS = Object.freeze({
  invoke: Object.freeze({ pattern: 'Invoke.Invoke', patternName: 'Invoke' }),
  set_value: Object.freeze({ pattern: 'Value.SetValue', patternName: 'Value' }),
  select: Object.freeze({ pattern: 'SelectionItem.Select', patternName: 'SelectionItem' }),
  toggle: Object.freeze({ pattern: 'Toggle.Toggle', patternName: 'Toggle' }),
  expand: Object.freeze({ pattern: 'ExpandCollapse.Expand', patternName: 'ExpandCollapse' }),
  collapse: Object.freeze({ pattern: 'ExpandCollapse.Collapse', patternName: 'ExpandCollapse' }),
});

/**
 * Validate the exact model-facing tool arguments. Unknown fields or fields not
 * applicable to the chosen action are rejected as E_PROTO.
 * @returns {{ref: string, action: string} | {error: string}}
 */
export function validateElementActionArgs(args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { error: 'argument must be an object' };
  const allowed = new Set(['ref', 'snapshot_id', 'action', 'pattern', 'argument', 'value']);
  const unknown = Object.keys(args).filter((key) => !allowed.has(key));
  if (unknown.length) return { error: `unknown field(s): ${unknown.join(', ')}` };
  if (typeof args.ref !== 'string' || !args.ref.trim()) return { error: 'ref is required' };
  if (!ELEMENT_ACTION_NAMES.includes(args.action)) {
    return { error: `action must be one of ${ELEMENT_ACTION_NAMES.join('/')}` };
  }
  const has = (key) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined;
  if (has('snapshot_id') && (typeof args.snapshot_id !== 'string' || !SNAPSHOT_ID_PATTERN.test(args.snapshot_id))) {
    return { error: 'snapshot_id must match snap_<12hex>' };
  }
  const action = args.action;
  if (action === 'perform_action') {
    if (typeof args.pattern !== 'string' || !args.pattern.trim()) return { error: 'perform_action requires pattern' };
    if (has('value')) return { error: 'perform_action does not accept value' };
  } else if (action === 'set_value') {
    if (!has('value') || !['string', 'number', 'boolean'].includes(typeof args.value)) {
      return { error: 'set_value requires value of type string/number/boolean' };
    }
    if (has('pattern') || has('argument')) return { error: 'set_value accepts only value' };
  } else if (action === 'select') {
    // SelectionItem.Select() is parameterless; ComboBox choices are selected
    // by acting on a ListItem ref after expand + fresh observation.
    if (has('value') || has('pattern') || has('argument')) return { error: 'select accepts no value/pattern/argument' };
  } else if (has('value') || has('pattern') || has('argument')) {
    return { error: `${action} accepts no value/pattern/argument` };
  }
  return { ref: args.ref.trim(), action };
}

/**
 * Resolve the concrete Pattern.Action and argument for an already validated
 * mutating action. `perform_action` passes its explicit pattern (and optional
 * argument) through; fixed actions use the frozen mapping.
 * @returns {{pattern: string, argument?: unknown} | {error: string}}
 */
export function resolveActionPattern(action, args = {}) {
  if (action === 'perform_action') {
    const pattern = String(args.pattern ?? '').trim();
    if (!pattern) return { error: 'perform_action requires pattern' };
    if (pattern === 'Value.SetValue') {
      const valid = args.argument !== undefined && args.argument !== null
        && ['string', 'number', 'boolean'].includes(typeof args.argument);
      if (!valid) return { error: 'Value.SetValue requires a string/number/boolean argument' };
    }
    return {
      pattern,
      ...(Object.prototype.hasOwnProperty.call(args, 'argument') ? { argument: args.argument } : {}),
    };
  }
  const spec = ELEMENT_ACTION_PATTERNS[action];
  if (!spec) return { error: `unsupported action ${String(action)}` };
  if (action === 'set_value') return { pattern: spec.pattern, argument: args.value };
  return { pattern: spec.pattern };
}

/**
 * Map a worker/uia error during patterns/perform to the host tool vocabulary.
 * Valid-ref element disappearance is E_SNAPSHOT_STALE; unsupported patterns are
 * E_ACTION_UNSUPPORTED; genuine worker UIA failures keep E_UIA_* unchanged.
 */
export function mapWorkerRefError(error, fallback = 'E_UIA_FAILED') {
  const code = String(error?.code ?? fallback);
  if (code === 'E_ELEMENT_NOT_FOUND' || code === 'E_ELEMENT_STALE') {
    return {
      ok: false,
      code: 'E_SNAPSHOT_STALE',
      error: '元素已不存在或节点已失效（worker token 不再有效）',
      hint: '重新调用 vhcu_scene / vhcu_find_elements，获取新的 observation 与 ref；不要复用旧引用。',
    };
  }
  return { ok: false, code, error: error?.message ?? String(error), hint: error?.hint };
}

/** Map a failed `uia.perform` call, recognizing worker-reported unsupported patterns. */
export function mapPerformError(error) {
  const message = String(error?.message ?? '');
  if (/not supported|unsupported UIA pattern/i.test(message)) {
    return { ok: false, code: 'E_ACTION_UNSUPPORTED', error: message, hint: error?.hint };
  }
  return mapWorkerRefError(error);
}

/**
 * Build the exact one-shot `verified` object.
 * - allowUiaValueRead=false => attempted:false, reason; no error.
 * - read error or readable:false => attempted:true, ok:false; never flips dispatch.
 * - readable:true => attempted:true, ok:true with nullable value/state fields.
 */
export function buildVerified({ allowValueRead = false, valueResult = null, readError = null } = {}) {
  if (allowValueRead !== true) return { attempted: false, reason: 'allowUiaValueRead=false' };
  if (readError) {
    return {
      attempted: true,
      ok: false,
      code: readError?.code ?? 'E_UIA_FAILED',
      error: readError?.message ?? String(readError),
    };
  }
  if (valueResult?.readable === true) {
    return {
      attempted: true,
      ok: true,
      readable: true,
      value: valueResult.value ?? null,
      selected: valueResult.selected ?? null,
      checked: valueResult.checked ?? null,
      expanded: valueResult.expanded ?? null,
    };
  }
  return { attempted: true, ok: false, readable: false, error: '元素没有可读的值/状态模式' };
}
