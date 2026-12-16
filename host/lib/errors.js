/**
 * @file errors.js — host-only error vocabulary for the VHCU 2.0 observation /
 * plan / semantic-action layer.
 *
 * These definitions are intentionally NOT part of the daemon wire contract
 * (`contract/lib/contract.js` ERROR_CODES). They describe tool-level failures
 * produced by `lib/index.js`, `host/lib/observations.js` and (later)
 * `host/lib/plans.js`. P1a exports all ten definitions up front so P1b/P2a can
 * use them without changing this module's shape; P1a itself only raises the
 * three snapshot errors.
 */

export const HOST_ERRORS = Object.freeze({
  E_SNAPSHOT_STALE: Object.freeze({
    code: 'E_SNAPSHOT_STALE',
    retryable: false,
    error: '快照已失效：该引用所属的快照已被同窗口的新观察取代，或元素已不存在',
    hint: '重新调用 vhcu_scene / vhcu_find_elements，获取新的 observation 与 ref；不要复用旧引用。',
  }),
  E_SNAPSHOT_EXPIRED: Object.freeze({
    code: 'E_SNAPSHOT_EXPIRED',
    retryable: false,
    error: '快照已过期：超过 TTL 或已被容量/历史淘汰',
    hint: '重新观察获取新的 observation 与 ref；不要跨长时间等待持有旧引用。',
  }),
  E_SNAPSHOT_NOT_FOUND: Object.freeze({
    code: 'E_SNAPSHOT_NOT_FOUND',
    retryable: false,
    error: '找不到指定的 snapshotId',
    hint: '检查 snapshotId 是否来自当前运行的 observation；必要时重新观察。',
  }),
  E_TARGET_CHANGED: Object.freeze({
    code: 'E_TARGET_CHANGED',
    retryable: false,
    error: '目标窗口与已绑定的 target/snapshot 不一致',
    hint: '不要跨窗口混用引用或坐标；重新对同一个目标观察或开新计划。',
  }),
  E_WINDOW_CHANGED: Object.freeze({
    code: 'E_WINDOW_CHANGED',
    retryable: false,
    error: '窗口已移动或大小变化，或相关帧/坐标已失效',
    hint: '重新截图/重新观察获取新的 snapshot 后再操作；不要复用旧坐标或旧引用。',
  }),
  E_ACTION_UNSUPPORTED: Object.freeze({
    code: 'E_ACTION_UNSUPPORTED',
    retryable: false,
    error: '请求的元素动作或 UIA 模式不受当前元素支持',
    hint: '用 list_actions / patterns 查看可用动作，或改用 click、键盘输入、视觉坐标方式。',
  }),
  E_PLAN_CANCELLED: Object.freeze({
    code: 'E_PLAN_CANCELLED',
    retryable: false,
    error: '计划已被取消',
    hint: '不会重放已分派的副作用；先检查目标当前状态，再决定是否重新发起新计划。',
  }),
  E_PLAN_LIMIT: Object.freeze({
    code: 'E_PLAN_LIMIT',
    retryable: false,
    error: '计划超过步数 / 迭代次数 / 快照数等限制',
    hint: '缩小计划；查看 failedStep 与已执行步骤后重试。',
  }),
  E_PLAN_TIMEOUT: Object.freeze({
    code: 'E_PLAN_TIMEOUT',
    retryable: false,
    error: '计划超过 maxDurationMs 墙钟上限（含等待输入租约的时间）',
    hint: '计划已停止并释放租约；不会重放已分派副作用。检查当前状态后重新规划。',
  }),
  E_ELEMENT_AMBIGUOUS: Object.freeze({
    code: 'E_ELEMENT_AMBIGUOUS',
    retryable: false,
    error: '元素查找匹配到多个控件，默认要求唯一匹配',
    hint: '收紧 role/name/automationId，或改用更具体的查询；不要猜测取第一个。',
  }),
});

/** Canonical list of the ten host-only codes. */
export const HOST_ERROR_CODES = Object.freeze(Object.keys(HOST_ERRORS));

/**
 * Existing contract/host codes that the new layer may also surface unchanged.
 * They are NOT host-only definitions and are not counted in HOST_ERROR_CODES.
 */
const SHARED_ERROR_FALLBACKS = Object.freeze({
  E_ELEMENT_NOT_FOUND: Object.freeze({
    code: 'E_ELEMENT_NOT_FOUND',
    retryable: false,
    error: '找不到对应元素引用（旧 element_id/未知 token 不适用于新快照）',
    hint: '新工具只接受 observation.elements[].ref；请重新调用 vhcu_scene / vhcu_find_elements。',
  }),
  E_FOCUS_LOST: Object.freeze({
    code: 'E_FOCUS_LOST',
    retryable: false,
    error: '前台焦点已变化，当前快照不再适用于需要焦点一致的动作',
    hint: '重新观察目标窗口并确认其处于所需的前台状态后再试。',
  }),
});

/** True only for codes exported by this module. */
export function isHostErrorCode(code) {
  return Object.prototype.hasOwnProperty.call(HOST_ERRORS, code);
}

/**
 * Return a fresh Error with {code, retryable, hint, detail?}. The optional
 * detail is additive and must not contain worker element tokens.
 */
export function hostError(code, detail) {
  const def = HOST_ERRORS[code] ?? SHARED_ERROR_FALLBACKS[code];
  if (!def) throw new Error(`unknown host error code: ${code}`);
  const error = new Error(def.error);
  error.code = code;
  error.retryable = def.retryable;
  error.hint = def.hint;
  if (detail !== undefined) error.detail = detail;
  return error;
}

/** Plain tool-shaped failure result. */
export function hostErrorResult(code, detail) {
  const def = HOST_ERRORS[code] ?? SHARED_ERROR_FALLBACKS[code];
  if (!def) throw new Error(`unknown host error code: ${code}`);
  return {
    ok: false,
    code,
    error: def.error,
    hint: def.hint,
    ...(detail === undefined ? {} : { detail }),
  };
}
