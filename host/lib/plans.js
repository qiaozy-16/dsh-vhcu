/**
 * @file plans.js — P2a declarative, bounded `vhcu_run_plan` executor.
 *
 * Pure host-side validation/execution. All desktop/supervisor I/O goes
 * through the injected `adapter` so tests can use a deterministic fake while
 * the real adapter lives in lib/index.js. No arbitrary JavaScript evaluation.
 */

import { randomBytes } from 'node:crypto';

export const PLAN_LIMITS_DEFAULTS = Object.freeze({
  maxSteps: 40, maxDurationMs: 15000, maxIterations: 20, maxSnapshots: 8,
});
export const RESULTS_BUDGET_BYTES = 8192;

const ID_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const VAR_REF_RE = /^\$[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const RETURN_REF_RE = /^\$([A-Za-z_][A-Za-z0-9_]{0,31})(?:\.([A-Za-z_][A-Za-z0-9_]{0,31}))?$/;
const ELEMENT_ACTIONS = new Set(['invoke', 'perform_action', 'set_value', 'select', 'toggle', 'expand', 'collapse', 'list_actions']);
const INPUT_ACTIONS = new Set(['click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'drag', 'wait']);
const MUTATING_ELEMENT_ACTIONS = new Set(['invoke', 'perform_action', 'set_value', 'select', 'toggle', 'expand', 'collapse']);
const MUTATING_INPUT_ACTIONS = new Set(['click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'drag']);
const ALLOWED_OPS = new Set(['scene', 'find', 'act', 'get', 'expect', 'screenshot', 'repeat', 'return']);
const EXPECT_KEYS = new Set(['text', 'value', 'state']);
const GET_FIELDS = new Set(['value', 'selected', 'checked', 'expanded', 'patterns', 'name']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const invalid = (error, hint, code = 'E_PROTO') => ({ ok: false, code, error, ...(hint ? { hint } : {}) });

function onlyKeys(obj, allowed) {
  for (const key of Object.keys(obj)) if (!allowed.has(key)) return key;
  return null;
}

function validateTarget(target) {
  if (!isObj(target)) return 'target 必须是对象';
  if (target.kind === 'window') {
    const bad = onlyKeys(target, new Set(['kind', 'hwnd', 'title', 'pid', 'windowClass']));
    if (bad) return `target 未知字段: ${bad}`;
    if (!intIn(target.hwnd, 1, Number.MAX_SAFE_INTEGER)) return 'target.hwnd 必须是正整数';
    if (target.title !== undefined && target.title !== null && typeof target.title !== 'string') return 'target.title 类型错误';
    if (target.pid !== undefined && target.pid !== null && !Number.isInteger(target.pid)) return 'target.pid 类型错误';
    if (target.windowClass !== undefined && target.windowClass !== null && typeof target.windowClass !== 'string') return 'target.windowClass 类型错误';
    return null;
  }
  if (target.kind === 'screen') {
    const bad = onlyKeys(target, new Set(['kind']));
    if (bad) return `target(screen) 未知字段: ${bad}`;
    return null;
  }
  return 'target.kind 必须是 window 或 screen';
}

function substituteTemplates(value, variables, missing) {
  if (typeof value === 'string') {
    return value.replace(/\{\{([A-Za-z_][A-Za-z0-9_]{0,31})\}\}/g, (match, name) => {
      if (!Object.prototype.hasOwnProperty.call(variables, name)) {
        if (missing.size < 1) missing.add(name);
        return match;
      }
      return String(variables[name]);
    });
  }
  if (Array.isArray(value)) return value.map((item) => substituteTemplates(item, variables, missing));
  if (isObj(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = substituteTemplates(item, variables, missing);
    return out;
  }
  return value;
}

/**
 * Runtime/static plan validation + limit computation. Rejects anything outside
 * the frozen rev.3 P2a subset (unknown ops/fields, while/roi/changed/title/
 * hwnd expectations, hover/paste, non-auto scene.mode, nested repeat/return).
 * @returns {{ok:true, plan: object} | {ok:false, code:string, error:string, hint?:string}}
 */
export function normalizePlan(rawPlan, { hostLimits = {} } = {}) {
  if (!isObj(rawPlan)) return invalid('plan 必须是对象');
  const badTop = onlyKeys(rawPlan, new Set(['target', 'variables', 'limits', 'steps']));
  if (badTop) return invalid(`plan 未知字段: ${badTop}`);
  if (!Array.isArray(rawPlan.steps) || rawPlan.steps.length < 1 || rawPlan.steps.length > 40) {
    return invalid('steps 必须是 1..40 项的数组');
  }
  // Deep clone first; validation must never mutate the caller's plan.
  let cloned;
  try { cloned = JSON.parse(JSON.stringify(rawPlan)); } catch { return invalid('plan 必须可 JSON 序列化'); }

  if (cloned.target !== undefined) {
    const targetError = validateTarget(cloned.target);
    if (targetError) return invalid(targetError);
  }
  const variables = cloned.variables ?? {};
  if (!isObj(variables)) return invalid('variables 必须是对象');
  if (Object.keys(variables).length > 20) return invalid('variables 最多 20 项');
  for (const [name, value] of Object.entries(variables)) {
    if (!ID_RE.test(name)) return invalid(`variables 名称非法: ${name}`);
    if (!isScalar(value)) return invalid(`variables.${name} 必须是 string/number/boolean`);
  }
  const limitsIn = cloned.limits ?? {};
  if (!isObj(limitsIn)) return invalid('limits 必须是对象');
  const badLimits = onlyKeys(limitsIn, new Set(['maxSteps', 'maxDurationMs', 'maxIterations', 'maxSnapshots']));
  if (badLimits) return invalid(`limits 未知字段: ${badLimits}`);
  const pLimits = PLAN_LIMITS_DEFAULTS;
  const bounds = { maxSteps: [1, 40], maxDurationMs: [1000, 60000], maxIterations: [1, 20], maxSnapshots: [1, 16] };
  for (const [key, [lo, hi]] of Object.entries(bounds)) {
    if (limitsIn[key] !== undefined && !intIn(limitsIn[key], lo, hi)) return invalid(`limits.${key} 必须在 ${lo}..${hi}`);
  }
  const hostDefault = {
    maxSteps: intIn(hostLimits.maxSteps, 1, 40) ? hostLimits.maxSteps : pLimits.maxSteps,
    maxDurationMs: intIn(hostLimits.maxDurationMs, 1000, 60000) ? hostLimits.maxDurationMs : pLimits.maxDurationMs,
    maxIterations: intIn(hostLimits.maxIterations, 1, 20) ? hostLimits.maxIterations : pLimits.maxIterations,
    maxSnapshots: intIn(hostLimits.maxSnapshots, 1, 16) ? hostLimits.maxSnapshots : pLimits.maxSnapshots,
  };
  const effective = {
    maxSteps: Math.min(limitsIn.maxSteps ?? pLimits.maxSteps, hostDefault.maxSteps),
    maxDurationMs: Math.min(limitsIn.maxDurationMs ?? pLimits.maxDurationMs, hostDefault.maxDurationMs),
    maxIterations: Math.min(limitsIn.maxIterations ?? pLimits.maxIterations, hostDefault.maxIterations),
    maxSnapshots: Math.min(limitsIn.maxSnapshots ?? pLimits.maxSnapshots, hostDefault.maxSnapshots),
  };

  // Substitute {{name}} in step strings only (initial scalar parameters).
  const missing = new Set();
  cloned.steps = substituteTemplates(cloned.steps, variables, missing);
  if (missing.size) return invalid(`未知模板变量 {{${[...missing][0]}}}`);

  const usedNames = new Set();
  const declared = new Set();
  const steps = cloned.steps;

  const checkVarRef = (ref, where) => {
    if (typeof ref !== 'string' || !VAR_REF_RE.test(ref)) return `${where} 必须是 $name 变量引用`;
    if (!declared.has(ref.slice(1))) return `${where} 引用了未声明或前向变量: ${ref}`;
    return null;
  };
  const registerName = (name, where) => {
    if (typeof name !== 'string' || !ID_RE.test(name)) return `${where} 名称非法: ${String(name)}`;
    if (usedNames.has(name)) return `${where} 名称重复: ${name}`;
    usedNames.add(name);
    return null;
  };

  function validateCommon(step) {
    if (!isObj(step)) return 'step 必须是对象';
    if (typeof step.id !== 'string' || !ID_RE.test(step.id)) return 'step.id 非法';
    if (typeof step.op !== 'string' || !ALLOWED_OPS.has(step.op)) return `不支持的 op: ${String(step.op)}`;
    if (step.save !== undefined && (typeof step.save !== 'string' || !ID_RE.test(step.save))) return 'step.save 非法';
    return null;
  }

  function validateStepsArray(list, { insideRepeat = false, topLevel = false } = {}) {
    if (!Array.isArray(list)) return 'steps 必须是数组';
    for (let index = 0; index < list.length; index += 1) {
      const step = list[index];
      const err = validateStep(step, { insideRepeat, topLevel, isLast: index === list.length - 1 });
      if (err) return err;
    }
    return null;
  }

  function validateExpectObject(expect) {
    if (!isObj(expect)) return 'expect 必须是对象';
    const keys = Object.keys(expect);
    if (keys.length !== 1) return 'expect 必须恰好有一个断言键（text/value/state）';
    const key = keys[0];
    if (!EXPECT_KEYS.has(key)) return `expect 不支持 ${key}（仅 text/value/state）`;
    const spec = expect[key];
    if (!isObj(spec)) return `expect.${key} 必须是对象`;
    if (key === 'state') {
      const bad = onlyKeys(spec, new Set(['selected', 'checked', 'expanded']));
      if (bad) return `expect.state 未知字段: ${bad}`;
      if (!Object.keys(spec).length) return 'expect.state 至少需要一个字段';
      if (spec.selected !== undefined && typeof spec.selected !== 'boolean') return 'expect.state.selected 必须是布尔';
      if (spec.expanded !== undefined && typeof spec.expanded !== 'boolean') return 'expect.state.expanded 必须是布尔';
      if (spec.checked !== undefined && ![true, false, 'mixed'].includes(spec.checked)) return 'expect.state.checked 只能是 true/false/"mixed"';
      return null;
    }
    const bad = onlyKeys(spec, new Set(['contains', 'equals']));
    if (bad) return `expect.${key} 未知字段: ${bad}`;
    if (!('contains' in spec) && !('equals' in spec)) return `expect.${key} 需要 contains 或 equals`;
    if ('contains' in spec && typeof spec.contains !== 'string') return `expect.${key}.contains 必须是字符串`;
    if ('equals' in spec && typeof spec.equals !== 'string') return `expect.${key}.equals 必须是字符串`;
    return null;
  }

  function validateStep(step, { insideRepeat, topLevel, isLast }) {
    const commonError = validateCommon(step);
    if (commonError) return commonError;
    const op = step.op;
    const base = ['id', 'op', 'save'];

    if (op === 'repeat') {
      if (insideRepeat) return 'repeat 不允许嵌套';
      const bad = onlyKeys(step, new Set([...base, 'times', 'steps']));
      if (bad) return `repeat 未知字段: ${bad}`;
      if (!intIn(step.times, 1, 20)) return 'repeat.times 必须在 1..20';
      if (!Array.isArray(step.steps) || step.steps.length < 1 || step.steps.length > 20) return 'repeat.steps 必须是 1..20 项';
      for (const child of step.steps) {
        if (!isObj(child) || child.op === 'repeat' || child.op === 'return') return 'repeat.steps 不允许嵌套 repeat/return';
      }
      const idErr = registerName(step.id, 'step.id');
      if (idErr) return idErr;
      if (step.save !== undefined) {
        const saveErr = registerName(step.save, 'step.save');
        if (saveErr) return saveErr;
      }
      const innerErr = validateStepsArray(step.steps, { insideRepeat: true, topLevel: false });
      if (innerErr) return innerErr;
      // repeat binds $id (summary) after its children succeed.
      declared.add(step.id);
      if (step.save !== undefined) declared.add(step.save);
      return null;
    }

    if (op === 'return') {
      if (!topLevel) return 'return 只能出现在顶层';
      if (!isLast) return 'return 必须是顶层最后一步且仅一个';
      const bad = onlyKeys(step, new Set([...base, 'include']));
      if (bad) return `return 未知字段: ${bad}`;
      if (!Array.isArray(step.include) || step.include.length < 1 || step.include.length > 12) return 'return.include 必须是 1..12 项';
      const seen = new Set();
      for (const item of step.include) {
        if (typeof item !== 'string' || !RETURN_REF_RE.test(item)) return `return.include 引用非法: ${String(item)}`;
        if (seen.has(item)) return `return.include 重复: ${item}`;
        seen.add(item);
        const baseName = item.slice(1).split('.')[0];
        if (!declared.has(baseName)) return `return.include 引用了未声明或前向变量: ${item}`;
      }
      const idErr = registerName(step.id, 'step.id');
      if (idErr) return idErr;
      if (step.save !== undefined) {
        const saveErr = registerName(step.save, 'step.save');
        if (saveErr) return saveErr;
      }
      return null;
    }

    // All non-repeat/return steps. Register names only after validating
    // references, so a step can never refer to itself.
    let refError = null;
    if (op === 'scene') {
      const bad = onlyKeys(step, new Set([...base, 'mode', 'hwnd', 'maxDepth', 'limit', 'includeOffscreen', 'includeState']));
      if (bad) return `scene 未知字段: ${bad}`;
      if (step.mode !== undefined && step.mode !== 'auto') return 'scene.mode 仅支持 auto';
      if (step.hwnd !== undefined && !intIn(step.hwnd, 1, Number.MAX_SAFE_INTEGER)) return 'scene.hwnd 必须是正整数';
      if (step.maxDepth !== undefined && !intIn(step.maxDepth, 1, 8)) return 'scene.maxDepth 必须在 1..8';
      if (step.limit !== undefined && !intIn(step.limit, 1, 100)) return 'scene.limit 必须在 1..100';
      if (step.includeOffscreen !== undefined && typeof step.includeOffscreen !== 'boolean') return 'scene.includeOffscreen 必须是布尔';
      if (step.includeState !== undefined && typeof step.includeState !== 'boolean') return 'scene.includeState 必须是布尔';
    } else if (op === 'find') {
      const bad = onlyKeys(step, new Set([...base, 'in', 'role', 'name', 'nameContains', 'automationId', 'optional']));
      if (bad) return `find 未知字段: ${bad}`;
      refError = checkVarRef(step.in, 'find.in');
      if (refError) return refError;
      for (const key of ['role', 'name', 'nameContains', 'automationId']) {
        if (step[key] !== undefined && typeof step[key] !== 'string') return `find.${key} 必须是字符串`;
      }
      if (step.name !== undefined && step.nameContains !== undefined) return 'find.name 与 nameContains 不能同时出现';
      if (step.optional !== undefined && typeof step.optional !== 'boolean') return 'find.optional 必须是布尔';
    } else if (op === 'get') {
      const bad = onlyKeys(step, new Set([...base, 'on', 'fields']));
      if (bad) return `get 未知字段: ${bad}`;
      refError = checkVarRef(step.on, 'get.on');
      if (refError) return refError;
      if (step.fields !== undefined) {
        if (!Array.isArray(step.fields)) return 'get.fields 必须是数组';
        const seen = new Set();
        for (const field of step.fields) {
          if (!GET_FIELDS.has(field)) return `get.fields 不支持 ${String(field)}`;
          if (seen.has(field)) return `get.fields 重复: ${field}`;
          seen.add(field);
        }
      }
    } else if (op === 'expect') {
      const bad = onlyKeys(step, new Set([...base, 'on', 'expect', 'timeoutMs', 'intervalMs', 'onFail']));
      if (bad) return `expect 未知字段: ${bad}`;
      refError = checkVarRef(step.on, 'expect.on');
      if (refError) return refError;
      const expErr = validateExpectObject(step.expect);
      if (expErr) return expErr;
      if (step.timeoutMs !== undefined && !intIn(step.timeoutMs, 0, 5000)) return 'expect.timeoutMs 必须在 0..5000';
      if (step.intervalMs !== undefined && !intIn(step.intervalMs, 50, 1000)) return 'expect.intervalMs 必须在 50..1000';
      if (step.onFail !== undefined && !['stop', 'continue'].includes(step.onFail)) return 'expect.onFail 只能是 stop/continue';
      if ('text' in step.expect && step.timeoutMs !== undefined && step.timeoutMs !== 0) return 'expect.text 的 timeoutMs 只能省略或为 0';
    } else if (op === 'screenshot') {
      const bad = onlyKeys(step, new Set([...base, 'hwnd', 'region', 'maxWidth', 'includeImage']));
      if (bad) return `screenshot 未知字段: ${bad}`;
      if (step.hwnd !== undefined && !intIn(step.hwnd, 1, Number.MAX_SAFE_INTEGER)) return 'screenshot.hwnd 必须是正整数';
      if (step.maxWidth !== undefined && !intIn(step.maxWidth, 320, 1920)) return 'screenshot.maxWidth 必须在 320..1920';
      if (step.includeImage !== undefined && typeof step.includeImage !== 'boolean') return 'screenshot.includeImage 必须是布尔';
      if (step.region !== undefined) {
        if (!isObj(step.region)) return 'screenshot.region 必须是对象';
        const badRegion = onlyKeys(step.region, new Set(['x', 'y', 'w', 'h']));
        if (badRegion) return `screenshot.region 未知字段: ${badRegion}`;
        if (!Number.isInteger(step.region.x) || !Number.isInteger(step.region.y) || !intIn(step.region.w, 1, Number.MAX_SAFE_INTEGER) || !intIn(step.region.h, 1, Number.MAX_SAFE_INTEGER)) {
          return 'screenshot.region 需要整数 x,y 与正整数 w,h';
        }
      }
    } else if (op === 'act') {
      const action = step.action;
      if (typeof action !== 'string' || (!ELEMENT_ACTIONS.has(action) && !INPUT_ACTIONS.has(action))) {
        return `不支持的 act.action: ${String(action)}`;
      }
      const hasOn = Object.prototype.hasOwnProperty.call(step, 'on');
      if (ELEMENT_ACTIONS.has(action)) {
        if (!hasOn) return `${action} 必须带 on 元素变量`;
        refError = checkVarRef(step.on, 'act.on');
        if (refError) return refError;
        const allowedByAction = {
          invoke: ['id', 'op', 'save', 'action', 'on'],
          toggle: ['id', 'op', 'save', 'action', 'on'],
          expand: ['id', 'op', 'save', 'action', 'on'],
          collapse: ['id', 'op', 'save', 'action', 'on'],
          list_actions: ['id', 'op', 'save', 'action', 'on'],
          select: ['id', 'op', 'save', 'action', 'on'],
          perform_action: ['id', 'op', 'save', 'action', 'on', 'pattern', 'argument'],
          set_value: ['id', 'op', 'save', 'action', 'on', 'value', 'valueFrom'],
        };
        const bad = onlyKeys(step, new Set(allowedByAction[action]));
        if (bad) return `act.${action} 不接受字段: ${bad}`;
        if (action === 'perform_action') {
          if (typeof step.pattern !== 'string' || !step.pattern.trim()) return 'perform_action 需要非空 pattern';
        }
        if (action === 'set_value') {
          const hasValue = Object.prototype.hasOwnProperty.call(step, 'value');
          const hasFrom = Object.prototype.hasOwnProperty.call(step, 'valueFrom');
          if (hasValue === hasFrom) return 'set_value 需要 value 或 valueFrom 二选一';
          if (hasValue && !isScalar(step.value)) return 'set_value.value 必须是 string/number/boolean';
          if (hasFrom) {
            const fromErr = checkVarRef(step.valueFrom, 'set_value.valueFrom');
            if (fromErr) return fromErr;
          }
        }
      } else {
        if (hasOn) return `${action} 是输入动作，不接受 on`;
        const actionFields = {
          click: ['x', 'y'], double_click: ['x', 'y'], right_click: ['x', 'y'],
          type: ['text'], key: ['keys'], scroll: ['amount'], drag: ['x1', 'y1', 'x2', 'y2'], wait: ['ms'],
        }[action];
        const bad = onlyKeys(step, new Set([...base, 'action', ...actionFields]));
        if (bad) return `act.${action} 不接受字段: ${bad}`;
        if (['click', 'double_click', 'right_click'].includes(action)) {
          if (!Number.isInteger(step.x) || !Number.isInteger(step.y)) return `${action} 需要整数 x,y`;
        } else if (action === 'type') {
          if (typeof step.text !== 'string') return 'type 需要字符串 text';
        } else if (action === 'key') {
          if (!Array.isArray(step.keys) || step.keys.length < 1 || step.keys.length > 4 || step.keys.some((k) => typeof k !== 'string' || !k.length)) {
            return 'key 需要 1..4 个非空字符串 keys';
          }
        } else if (action === 'scroll') {
          if (!intIn(step.amount, -20, 20) || step.amount === 0) return 'scroll.amount 必须是 -20..20 的非零整数';
        } else if (action === 'drag') {
          if (![step.x1, step.y1, step.x2, step.y2].every(Number.isInteger)) return 'drag 需要整数 x1,y1,x2,y2';
        } else if (action === 'wait') {
          if (!intIn(step.ms, 1, 10000)) return 'wait.ms 必须在 1..10000';
        }
      }
    }

    const idErr = registerName(step.id, 'step.id');
    if (idErr) return idErr;
    if (step.save !== undefined) {
      const saveErr = registerName(step.save, 'step.save');
      if (saveErr) return saveErr;
    }
    declared.add(step.id);
    if (step.save !== undefined) declared.add(step.save);
    return null;
  }

  const stepsErr = validateStepsArray(steps, { insideRepeat: false, topLevel: true });
  if (stepsErr) return invalid(stepsErr);

  // Top-level return may only appear once (and as last step).
  const returnCount = steps.filter((s) => s.op === 'return').length;
  if (returnCount > 1) return invalid('return 只允许一个且必须是最后一步');
  if (cloned.target === undefined && steps[0].op !== 'scene') {
    return invalid('顶层 target 省略时首步必须是 scene');
  }
  const normalized = {
    target: cloned.target,
    variables,
    limits: effective,
    steps,
  };
  return { ok: true, plan: normalized };
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

class PlanAbort extends Error {
  constructor(code, message, hint) {
    super(message);
    this.code = code;
    this.planMessage = message;
    this.hint = hint;
  }
}

const abortError = (code, message, hint) => new PlanAbort(code, message, hint);

function snapshotMeta(obs) {
  if (!obs || typeof obs !== 'object') return null;
  const meta = {};
  for (const key of ['snapshotId', 'kind', 'target', 'resolvedFrom', 'createdAt', 'expiresAt', 'source', 'complete', 'limitations', 'validity', 'limits']) {
    if (obs[key] !== undefined) meta[key] = obs[key];
  }
  return meta;
}

function isElementVar(value) {
  return isObj(value) && typeof value.ref === 'string' && /^ref_[0-9a-f]{12}_[0-9]{1,6}$/.test(value.ref);
}

function isSnapshotVar(value) {
  return isObj(value) && typeof value.snapshotId === 'string' && /^snap_[0-9a-f]{12}$/.test(value.snapshotId) && typeof value.kind === 'string';
}

function matchesTextSpec(actual, spec) {
  const value = actual === null || actual === undefined ? '' : String(actual);
  if ('contains' in spec && !value.includes(spec.contains)) return false;
  if ('equals' in spec && value !== spec.equals) return false;
  return true;
}

/**
 * Execute an already normalized plan. Adapter contract (all async):
 *  allowValueRead(): boolean
 *  scene({hwnd?,maxDepth,limit,includeOffscreen,includeState}) -> old vhcu_scene result (+observation)
 *  snapshotIsActive(snapshotId) -> boolean
 *  elementAction(args) -> vhcu_element_action result
 *  readValue({ref,snapshotId?}) -> {ok:true, readable,value,selected,checked,expanded} | error result
 *  assertActionRef({ref,snapshotId?,currentWindowBounds?,focusRequired?}) -> {ok:true} | error result
 *  getWindowBounds(hwnd) -> {ok:true, bounds:{x,y,w,h}} | error result
 *  getActiveSnapshot(target) -> snapshot view | null
 *  readback() -> {ok:true} | error result
 *  acquirePlanLease({planId,stepId,action,detail}) -> {wait({timeoutMs,signal}) -> {ok, waitedMs, code?}, update(...), release()}
 *  inputAction(action, payload) -> {ok:true,...} | error result
 *  screenshot({target,maxWidth,region}) -> old capture result (+observation)
 *  stateFocus(): {epoch, hwnd}
 */
export async function executePlan(normalized, {
  adapter, startedAt, planId, signal, now = Date.now,
} = {}) {
  if (!adapter) throw new TypeError('executePlan requires adapter');
  const plan = normalized;
  const limits = plan.limits;
  const deadline = startedAt + limits.maxDurationMs;
  const elapsed = () => Math.max(0, now() - startedAt);
  const remaining = () => deadline - now();
  let stepsExecuted = 0;
  let iterations = 0;
  let snapshotsCreated = 0;
  const vars = new Map();
  const snapshotsOut = [];
  const warnings = [];
  const images = [];
  let results = null;
  let target = plan.target ? JSON.parse(JSON.stringify(plan.target)) : null;
  let targetFrozen = Boolean(target);
  let readbackSatisfied = false;
  let lease = null;
  let leaseWasAcquired = false;
  let leaseWaitedMs = 0;
  let leaseInfo = null;

  const throwIfCancelled = () => {
    if (signal?.aborted) throw abortError('E_PLAN_CANCELLED', '计划已取消', '当前步骤 settle 后已停止；不会自动重放已派发的副作用。');
  };
  const throwIfOutOfTime = () => {
    if (remaining() <= 0) throw abortError('E_PLAN_TIMEOUT', '计划总时长 maxDurationMs 已到达', '先检查当前桌面/应用状态，再决定是否重新规划；不会自动重放已派发的动作。');
  };
  const checkClock = () => { throwIfCancelled(); throwIfOutOfTime(); };

  const releaseLease = () => {
    if (!lease) return;
    try { lease.release(); } catch { /* best-effort */ }
    lease = null;
  };

  const buildOutput = ({ error = null, failedStep = null, failedOp = null } = {}) => {
    const out = {
      ok: !error,
      planId,
      ...(target ? { target: JSON.parse(JSON.stringify(target)) } : {}),
      stepsExecuted,
      elapsedMs: elapsed(),
      inputQueue: { waitedMs: leaseWaitedMs, slot: leaseWasAcquired },
      snapshots: snapshotsOut,
      warnings,
    };
    if (error) {
      out.code = error.code;
      out.error = error.planMessage ?? error.message ?? String(error);
      if (error.hint) out.hint = error.hint;
      out.failedStep = failedStep;
      out.failedOp = failedOp;
    }
    if (results !== null) out.results = results;
    if (images.length) out.images = images;
    return out;
  };

  let currentStep = null;
  try {
    checkClock();
    for (let index = 0; index < plan.steps.length; index += 1) {
      const step = plan.steps[index];
      checkClock();
      if (step.op === 'return') {
        results = buildReturn(step.include, vars, warnings);
        break;
      }
      if (step.op === 'repeat') {
        currentStep = { id: step.id, op: 'repeat' };
        for (let rep = 0; rep < step.times; rep += 1) {
          iterations += 1;
          if (iterations > limits.maxIterations) {
            throw abortError('E_PLAN_LIMIT', `repeat 累计迭代超过 maxIterations=${limits.maxIterations}`, '拆小计划或降低 repeat.times。');
          }
          for (const child of step.steps) {
            checkClock();
            currentStep = { id: child.id, op: child.op };
            await executeLeaf(child, child);
          }
        }
        vars.set(step.id, { ok: true, iterations: step.times });
        if (step.save !== undefined) vars.set(step.save, { ok: true, iterations: step.times });
        continue;
      }
      currentStep = { id: step.id, op: step.op };
      await executeLeaf(step, step);
    }

    checkClock();
    if (!readbackSatisfied) {
      const rb = await adapter.readback();
      if (!rb?.ok) {
        throw abortError(rb?.code ?? 'E_STATE', rb?.error ?? '计划结束前 readback 失败', rb?.hint ?? '重新观察确认当前状态。');
      }
      readbackSatisfied = true;
    }
    return buildOutput();
  } catch (error) {
    // Cancellation wins over other errors if the signal is aborted.
    const failure = signal?.aborted
      ? abortError('E_PLAN_CANCELLED', '计划已取消', '当前步骤 settle 后已停止；不会自动重放已派发的副作用。')
      : error;
    return buildOutput({ error: failure, failedStep: currentStep?.id ?? null, failedOp: currentStep?.op ?? null });
  } finally {
    releaseLease();
  }

  function bindResult(step, value) {
    vars.set(step.id, value);
    if (step.save !== undefined) vars.set(step.save, value);
  }

  function resolveRefValue(ref) {
    const name = ref.slice(1);
    return vars.has(name) ? { found: true, value: vars.get(name) } : { found: false };
  }

  async function executeLeaf(step, stepInfo) {
    if (stepsExecuted >= limits.maxSteps) {
      throw abortError('E_PLAN_LIMIT', `已执行步骤达到 maxSteps=${limits.maxSteps}`, '拆小计划或减少步骤/repeat.times。');
    }
    stepsExecuted += 1;
    currentStep = { id: stepInfo.id, op: stepInfo.op };
    switch (step.op) {
      case 'scene': return doScene(step);
      case 'find': return doFind(step);
      case 'act': return doAct(step);
      case 'get': return doGet(step);
      case 'expect': return doExpect(step);
      case 'screenshot': return doScreenshot(step);
      default: throw abortError('E_PROTO', `不支持的步骤 op: ${step.op}`);
    }
  }

  async function ensureEpisodeLease(step) {
    if (!lease) {
      throwIfOutOfTime();
      const action = step.action ?? step.op;
      const detail = `plan ${planId} · ${step.id} · ${action}`;
      let handle;
      try {
        handle = adapter.acquirePlanLease({ planId, stepId: step.id, action, detail });
      } catch (error) {
        throw abortError(error?.code ?? 'E_BUSY', error?.planMessage ?? error?.message ?? String(error), error?.hint);
      }
      const waited = await handle.wait({ timeoutMs: Math.max(0, remaining()), signal });
      leaseWaitedMs += Math.max(0, Number(waited?.waitedMs) || 0);
      if (!waited?.ok) {
        const code = waited?.code ?? 'E_PLAN_TIMEOUT';
        const msg = code === 'E_BUSY'
          ? '输入队列已满（E_BUSY）'
          : code === 'E_PLAN_CANCELLED'
            ? '等待输入租约时计划已取消'
            : code === 'E_PLAN_TIMEOUT'
              ? '等待输入租约期间 maxDurationMs 已耗尽'
              : waited?.error ?? '无法获取输入租约';
        const hint = code === 'E_PLAN_TIMEOUT'
          ? '等待输入动作完成/释放后重新规划；不会自动重放已派发的动作。'
          : code === 'E_BUSY'
            ? '等待当前输入动作完成后再提交计划。'
            : waited?.hint;
        throw abortError(code, msg, hint);
      }
      lease = handle;
      leaseWasAcquired = true;
      leaseInfo = { planId, stepId: step.id, action, detail, epoch: handle.epoch, hwnd: handle.hwnd };
      lease.update?.({ planId, ...leaseInfo });
    } else {
      leaseInfo = { planId, stepId: step.id, action: step.action ?? step.op, detail: `plan ${planId} · ${step.id} · ${step.action ?? step.op}` };
      lease.update?.(leaseInfo);
    }
    checkClock();
    // Revalidate after acquiring/holding the lease and immediately before dispatch.
    const validation = await revalidateBeforeAction(step);
    if (!validation?.ok) {
      throw abortError(validation?.code ?? 'E_STATE', validation?.error ?? '动作前重验证失败', validation?.hint);
    }
  }

  async function currentWindowBoundsOrThrow(hwnd) {
    const res = await adapter.getWindowBounds(hwnd);
    if (!res?.ok) {
      throw abortError('E_WINDOW_CHANGED', res?.error ?? `窗口已移动、关闭或无法确认当前 bounds（hwnd=${hwnd}）`, '重新 scene/find 获取新快照后重新规划。');
    }
    return res.bounds;
  }

  async function getActiveSnapshotOrNull() {
    if (!target || target.kind !== 'window') return null;
    try { return await adapter.getActiveSnapshot(target); } catch { return null; }
  }

  async function revalidateBeforeAction(step) {
    throwIfCancelled();
    throwIfOutOfTime();
    if (target && target.kind === 'window') {
      let bounds;
      try { bounds = await currentWindowBoundsOrThrow(target.hwnd); } catch (error) { return { ok: false, code: error.code, error: error.planMessage, hint: error.hint }; }
      if (step.action && ELEMENT_ACTIONS.has(step.action)) {
        const refValue = resolveRefValue(step.on).value;
        if (!isElementVar(refValue)) return { ok: false, code: 'E_PROTO', error: `act.on ${step.on} 不是元素变量` };
        const res = await adapter.assertActionRef({
          ref: refValue.ref,
          ...(refValue.snapshotId ? { snapshotId: refValue.snapshotId } : {}),
          currentWindowBounds: bounds,
          focusRequired: false,
        });
        if (!res?.ok) return res;
      } else {
        // Input actions: coordinate/keyboard focus epoch remains strict.
        const active = await getActiveSnapshotOrNull();
        if (active?.validity?.windowBounds) {
          if (!sameBounds(active.validity.windowBounds, bounds)) {
            return { ok: false, code: 'E_WINDOW_CHANGED', error: '窗口已移动或缩放（当前 windowBounds 与快照不一致）', hint: '重新 scene/find 后再规划；本步未派发。' };
          }
        }
        if (!(await validateInputFocus(active))) {
          return { ok: false, code: 'E_FOCUS_LOST', error: '输入动作的焦点/前台纪元已变化或被冻结目标不匹配', hint: '重新观察并将目标窗口置前；本步未派发。' };
        }
      }
    } else if (step.action && ELEMENT_ACTIONS.has(step.action)) {
      // Plan target screen cannot own element actions.
      return { ok: false, code: 'E_TARGET_CHANGED', error: 'screen target 不支持元素动作', hint: '使用 window target。' };
    }
    // Target existence / focus for screen targets: require vision state still healthy.
    if (step.action && INPUT_ACTIONS.has(step.action) && step.action !== 'wait') {
      if (!(await validateInputFocus(null))) {
        return { ok: false, code: 'E_FOCUS_LOST', error: '输入动作的焦点纪元已变化', hint: '重新观察后再规划；本步未派发。' };
      }
    }
    return { ok: true };
  }

  async function validateInputFocus(activeSnapshot) {
    const focus = adapter.stateFocus?.() ?? {};
    if (leaseInfo?.epoch !== undefined && leaseInfo.epoch !== focus.epoch) return false;
    if (activeSnapshot?.validity?.focusEpoch !== undefined && activeSnapshot.validity.focusEpoch !== focus.epoch) return false;
    if (target?.kind === 'window') {
      if (focus.hwnd !== target.hwnd) return false;
      if (leaseInfo?.hwnd !== undefined && leaseInfo.hwnd !== target.hwnd) return false;
    }
    return true;
  }

  function sameBounds(a, b) {
    return Boolean(a && b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
  }

  async function doScene(step) {
    if (step.hwnd !== undefined) {
      if (target && (target.kind !== 'window' || target.hwnd !== step.hwnd)) {
        throw abortError('E_TARGET_CHANGED', `scene.hwnd=${step.hwnd} 与已冻结 target 不一致`, '一个 plan 只能操作一个冻结目标；请新建 plan。');
      }
    }
    if (target && target.kind === 'screen') {
      throw abortError('E_TARGET_CHANGED', 'screen target 上不支持 scene（scene 只观察窗口）', '改用 window target 或不要 scene。');
    }
    if (snapshotsCreated >= limits.maxSnapshots) {
      throw abortError('E_PLAN_LIMIT', `scene 超过 maxSnapshots=${limits.maxSnapshots}`, '降低 scene/screenshot 次数或调高 limits.maxSnapshots（受设置上限约束）。');
    }
    const hwnd = target ? target.hwnd : step.hwnd;
    const result = await adapter.scene({
      ...(hwnd !== undefined ? { hwnd } : {}),
      maxDepth: step.maxDepth ?? 4,
      limit: step.limit ?? 40,
      includeOffscreen: step.includeOffscreen ?? false,
      includeState: step.includeState ?? false,
    });
    if (!result?.ok) throw abortError(result.code ?? 'E_UIA_FAILED', result.error ?? 'scene 失败', result.hint);
    const obs = result.observation;
    if (!isSnapshotVar(obs)) throw abortError('E_STATE', 'scene 未生成新 observation 快照', '检查视觉守护状态。');
    if (!target) {
      target = JSON.parse(JSON.stringify(obs.target));
      targetFrozen = true;
    } else if (obs.target?.kind !== target.kind || (target.kind === 'window' && obs.target?.hwnd !== target.hwnd)) {
      throw abortError('E_TARGET_CHANGED', 'scene 返回的 target 与已冻结 target 不一致', '重新开始新 plan；不要在同一 plan 切换窗口。');
    }
    snapshotsCreated += 1;
    snapshotsOut.push(snapshotMeta(obs));
    bindResult(step, obs);
    readbackSatisfied = true;
    return obs;
  }

  async function doFind(step) {
    const source = resolveRefValue(step.in);
    if (!source.found || !isSnapshotVar(source.value)) {
      throw abortError('E_PROTO', `find.in ${step.in} 不是 scene/uia snapshot 变量`, 'in 必须指向之前的 scene 输出变量。');
    }
    const snapshot = source.value;
    if (!['scene', 'uia'].includes(snapshot.kind)) {
      throw abortError('E_PROTO', `find.in ${step.in} 的 kind=${snapshot.kind} 不支持 find（需 scene/uia）`, '在 scene 结果上 find。');
    }
    const active = await adapter.snapshotIsActive(snapshot.snapshotId);
    if (active === false) {
      throw abortError('E_SNAPSHOT_STALE', `快照 ${snapshot.snapshotId} 已被新观察取代`, '重新 scene/find；不要使用旧快照。');
    }
    const elements = Array.isArray(snapshot.elements) ? snapshot.elements : [];
    const matches = elements.filter((el) => {
      if (!el || typeof el !== 'object') return false;
      if (step.role !== undefined && el.role !== step.role) return false;
      if (step.automationId !== undefined && el.automationId !== step.automationId) return false;
      if (step.name !== undefined && String(el.name ?? '').toLocaleLowerCase() !== step.name.toLocaleLowerCase()) return false;
      if (step.nameContains !== undefined && !String(el.name ?? '').toLocaleLowerCase().includes(step.nameContains.toLocaleLowerCase())) return false;
      return true;
    });
    if (matches.length === 0) {
      if (step.optional) {
        bindResult(step, { found: false });
        return { found: false };
      }
      throw abortError('E_ELEMENT_NOT_FOUND', `find 未找到匹配元素（in=${snapshot.snapshotId}）`, 're-observe 或放宽/修正匹配条件；也可设 optional:true。');
    }
    if (matches.length > 1) {
      throw abortError('E_ELEMENT_AMBIGUOUS', `find 匹配到 ${matches.length} 个元素，必须唯一（不支持 allowMultiple）`, '增加 role/name/nameContains/automationId 过滤条件；不静默取第一个。');
    }
    const element = { ...matches[0], snapshotId: snapshot.snapshotId };
    if (!isElementVar(element)) {
      throw abortError('E_ACTION_UNSUPPORTED', '匹配元素没有可用的新快照 ref', '该元素可能 bounds 不可确认（boundsSpace unknown）；改用旧工具/视觉定位。');
    }
    if (element.boundsSpace === 'unknown' || element.boundsSpace === undefined) {
      // Non-actionable when bounds cannot be confirmed as screen_physical.
      if (element.bounds !== null && element.bounds !== undefined) {
        throw abortError('E_ACTION_UNSUPPORTED', '元素 boundsSpace 不是 screen_physical，不能安全执行元素动作', '改用旧工具/视觉方式。');
      }
    }
    bindResult(step, element);
    return element;
  }

  async function doAct(step) {
    const action = step.action;
    if (ELEMENT_ACTIONS.has(action)) {
      if (target && target.kind !== 'window') {
        throw abortError('E_TARGET_CHANGED', 'screen target 上不能执行元素动作', '改用 window target。');
      }
      const refValue = resolveRefValue(step.on);
      if (!refValue.found || !isElementVar(refValue.value)) {
        throw abortError('E_PROTO', `act.on ${step.on} 不是可用元素变量（find 可能 optional 未命中）`, '只对成功 find 得到的元素变量执行元素动作。');
      }
      const element = refValue.value;
      const mutating = MUTATING_ELEMENT_ACTIONS.has(action);
      if (mutating) await ensureEpisodeLease(step);
      else checkClock();
      const args = { ref: element.ref, action };
      if (element.snapshotId) args.snapshot_id = element.snapshotId;
      if (action === 'perform_action') {
        args.pattern = step.pattern;
        if (Object.prototype.hasOwnProperty.call(step, 'argument')) args.argument = step.argument;
      } else if (action === 'set_value') {
        let value = step.value;
        if (step.valueFrom !== undefined) {
          const from = resolveRefValue(step.valueFrom);
          if (!from.found) throw abortError('E_PROTO', `set_value.valueFrom ${step.valueFrom} 未绑定`, '仅引用之前的步骤变量。');
          if (isScalar(from.value)) value = from.value;
          else if (isObj(from.value) && isScalar(from.value.value)) value = from.value.value;
          else throw abortError('E_PROTO', `set_value.valueFrom ${step.valueFrom} 不是标量或 get 结果`, 'valueFrom 需要标量或包含标量 value 的对象。');
        }
        args.value = value;
      }
      let result;
      try {
        result = await adapter.elementAction(args);
      } catch (error) {
        result = { ok: false, code: error?.code ?? 'E_UIA_FAILED', error: error?.message ?? String(error), hint: error?.hint };
      }
      if (!result?.ok) {
        throw abortError(result.code ?? 'E_ACTION_UNSUPPORTED', result.error ?? `元素动作 ${action} 失败`, result.hint);
      }
      bindResult(step, result);
      if (mutating) {
        const rb = await adapter.readback();
        if (!rb?.ok) {
          throw abortError(rb?.code ?? 'E_STATE', rb?.error ?? 'mutating 步骤后的轻量 readback 失败', rb?.hint ?? '重新观察确认桌面/应用状态；不要重放已派发动作。');
        }
        readbackSatisfied = true;
      }
      return result;
    }

    // Input actions. wait is non-mutating and never acquires the input slot.
    if (action === 'wait') {
      await abortableSleep(step.ms);
      const result = { ok: true, action: 'wait', waitedMs: step.ms };
      bindResult(step, result);
      return result;
    }
    await ensureEpisodeLease(step);
    const payload = {};
    for (const key of ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'text', 'keys', 'amount', 'ms']) {
      if (step[key] !== undefined) payload[key] = step[key];
    }
    let result;
    try {
      result = await adapter.inputAction(action, payload);
    } catch (error) {
      result = { ok: false, code: error?.code ?? 'E_STATE', error: error?.message ?? String(error), hint: error?.hint };
    }
    if (!result?.ok) throw abortError(result.code ?? 'E_STATE', result.error ?? `输入动作 ${action} 失败`, result.hint);
    bindResult(step, result);
    const rb = await adapter.readback();
    if (!rb?.ok) throw abortError(rb?.code ?? 'E_STATE', rb?.error ?? 'mutating 输入后的轻量 readback 失败', rb?.hint);
    readbackSatisfied = true;
    return result;
  }

  async function doGet(step) {
    const value = resolveRefValue(step.on);
    if (!value.found || !isElementVar(value.value)) {
      throw abortError('E_PROTO', `get.on ${step.on} 不是元素变量`, 'get 只能作用于成功 find 得到的元素变量。');
    }
    const element = value.value;
    const fields = Array.isArray(step.fields) ? step.fields : ['value', 'selected', 'checked', 'expanded'];
    const stateFields = fields.filter((f) => ['value', 'selected', 'checked', 'expanded'].includes(f));
    const result = {};
    for (const field of fields) {
      if (field === 'patterns') result.patterns = Array.isArray(element.patterns) ? [...element.patterns] : [];
      if (field === 'name') result.name = element.name ?? '';
    }
    if (stateFields.length) {
      if (adapter.allowValueRead() !== true) {
        throw abortError('E_DENIED', 'allowUiaValueRead=false：禁止读取 value/state', '先在 VHCU 设置开启 allowUiaValueRead，或只 get patterns/name。');
      }
      const live = await adapter.readValue({ ref: element.ref, ...(element.snapshotId ? { snapshotId: element.snapshotId } : {}) });
      if (!live?.ok) throw abortError(live.code ?? 'E_UIA_FAILED', live.error ?? 'get 读取失败', live.hint);
      readbackSatisfied = true;
      for (const field of stateFields) result[field] = live[field] ?? null;
    }
    bindResult(step, result);
    return result;
  }

  async function doExpect(step) {
    const value = resolveRefValue(step.on);
    if (!value.found) throw abortError('E_PROTO', `expect.on ${step.on} 未绑定`, 'on 必须引用之前的步骤变量。');
    const spec = step.expect;
    const onFailContinue = step.onFail === 'continue';
    const timeoutMs = step.timeoutMs === undefined ? 1000 : step.timeoutMs;
    const intervalMs = step.intervalMs ?? 100;
    let result;

    if ('text' in spec) {
      const snapshot = value.value;
      if (!isSnapshotVar(snapshot) || snapshot.kind !== 'scene') {
        throw abortError('E_PROTO', `expect.text 的 on ${step.on} 必须指向 scene snapshot 变量`, 'text 断言只读取 scene OCR 快照。');
      }
      const actual = String(snapshot.ocr?.text ?? '');
      const matched = matchesTextSpec(actual, spec.text);
      result = {
        kind: 'text', ok: matched, matched, expected: spec.text,
        ...(snapshot.ocr?.text !== undefined ? { actual } : { actual: null }),
      };
      readbackSatisfied = true; // explicit snapshot assertion counts as readback
      bindResult(step, result);
      if (!matched && !onFailContinue) {
        throw abortError('E_STATE', `expect.text 不满足（step=${step.id}）`, 're-observe：重新调用 vhcu_scene 并检查 OCR 文本；本步只读未派发。');
      }
      return result;
    }

    // value / state: live one-shot poll of uia.value; allowUiaValueRead gate.
    if (!isElementVar(value.value)) {
      throw abortError('E_PROTO', `expect.${'value' in spec ? 'value' : 'state'} 的 on ${step.on} 不是元素变量`, 'on 必须指向成功 find 得到的元素变量。');
    }
    if (adapter.allowValueRead() !== true) {
        throw abortError('E_DENIED', 'allowUiaValueRead=false：禁止读取 value/state', '先开启 VCHU 设置 allowUiaValueRead=true，再重试计划。');
    }
    const element = value.value;
    const pollStart = now();
    const stepDeadline = pollStart + timeoutMs;
    let attempts = 0;
    let last = null;
    let matched = false;
    let lastRead = null;
    while (true) {
      throwIfCancelled();
      throwIfOutOfTime();
      attempts += 1;
      const live = await adapter.readValue({ ref: element.ref, ...(element.snapshotId ? { snapshotId: element.snapshotId } : {}) });
      if (!live?.ok) throw abortError(live.code ?? 'E_UIA_FAILED', live.error ?? 'expect 读取失败', live.hint);
      readbackSatisfied = true;
      lastRead = live;
      if ('value' in spec) {
        last = live.value ?? null;
        matched = matchesTextSpec(last, spec.value);
      } else {
        last = { selected: live.selected ?? null, checked: live.checked ?? null, expanded: live.expanded ?? null };
        matched = Object.entries(spec.state).every(([key, expected]) => last[key] === expected);
      }
      if (matched) break;
      const planRemaining = remaining();
      if (planRemaining <= 0) {
        throw abortError('E_PLAN_TIMEOUT', 'expect 轮询期间 maxDurationMs 已耗尽', '先检查当前状态再重新规划；不会重放已派发动作。');
      }
      const stepRemaining = stepDeadline - now();
      if (timeoutMs <= 0 || stepRemaining <= 0) break;
      const sleepMs = Math.min(intervalMs, stepRemaining, planRemaining);
      if (sleepMs <= 0) break;
      await abortableSleep(sleepMs);
    }
    result = 'value' in spec
      ? { kind: 'value', ok: matched, matched, value: last, expected: spec.value, attempts }
      : { kind: 'state', ok: matched, matched, state: last, expected: spec.state, attempts };
    bindResult(step, result);
    if (!matched && !onFailContinue) {
      throw abortError('E_TIMEOUT', `expect.${'value' in spec ? 'value' : 'state'} 在 ${timeoutMs}ms 内未满足（step=${step.id}）`, 're-observe：重新读取元素/重新 scene 并确认状态；不会重放已派发动作。');
    }
    return result;
  }

  async function doScreenshot(step) {
    if (!target) throw abortError('E_STATE', 'screenshot 时尚未确定 plan target', '先 scene 或提供顶层 target。');
    if (step.hwnd !== undefined) {
      if (target.kind !== 'window' || target.hwnd !== step.hwnd) {
        throw abortError('E_TARGET_CHANGED', `screenshot.hwnd=${step.hwnd} 与已冻结 target 不一致`, 'screenshot 只能截 plan target。');
      }
    }
    if (target.kind === 'window') {
      const bounds = await currentWindowBoundsOrThrow(target.hwnd);
      if (step.region) {
        const r = step.region;
        if (r.x < bounds.x || r.y < bounds.y || r.x + r.w > bounds.x + bounds.w || r.y + r.h > bounds.y + bounds.h) {
          throw abortError('E_PROTO', 'screenshot.region 超出冻结窗口的 screen_physical bounds', 'region 使用 screen_physical 坐标，且必须完全位于目标窗口内。');
        }
      }
    } else if (step.region) {
      const r = step.region;
      if (r.x < 0 || r.y < 0) throw abortError('E_PROTO', 'screenshot.region 超出屏幕（x/y 不得为负）', 'region 使用 screen_physical 坐标。');
    }
    if (snapshotsCreated >= limits.maxSnapshots) {
      throw abortError('E_PLAN_LIMIT', `screenshot 超过 maxSnapshots=${limits.maxSnapshots}`, '减少 scene/screenshot 次数或调高 limits.maxSnapshots。');
    }
    const result = await adapter.screenshot({
      target: JSON.parse(JSON.stringify(target)),
      ...(step.region ? { region: { ...step.region } } : {}),
      ...(step.maxWidth !== undefined ? { maxWidth: step.maxWidth } : {}),
      includeImage: step.includeImage === true,
    });
    if (!result?.ok) throw abortError(result.code ?? 'E_STATE', result.error ?? 'screenshot 失败', result.hint);
    const obs = result.observation;
    if (!isSnapshotVar(obs)) throw abortError('E_STATE', 'screenshot 未生成 frame observation', '检查视觉守护/截图通道。');
    snapshotsCreated += 1;
    snapshotsOut.push(snapshotMeta(obs));
    const handle = {
      kind: 'image', snapshotId: obs.snapshotId, target: obs.target,
      ...(step.region ? { region: { ...step.region } } : {}),
      ...(result.attachment !== undefined ? { attachment: result.attachment } : {}),
      ...(result.frame_url ? { frame_url: result.frame_url } : {}),
      ...(result.width !== undefined ? { width: result.width } : {}),
      ...(result.height !== undefined ? { height: result.height } : {}),
      frameSeq: obs.validity?.frameSeq ?? result.frame_id ?? null,
    };
    bindResult(step, handle);
    readbackSatisfied = true;
    if (step.includeImage === true) {
      images.push({
        snapshotId: obs.snapshotId,
        ...(result.attachment !== undefined ? { attachment: result.attachment } : {}),
        ...(result.frame_url ? { frame_url: result.frame_url } : {}),
      });
    }
    return handle;
  }

  async function abortableSleep(ms) {
    if (ms <= 0) { checkClock(); return; }
    const until = now() + ms;
    while (true) {
      checkClock();
      const left = until - now();
      if (left <= 0) break;
      const chunk = Math.min(left, remaining(), 50);
      if (chunk <= 0) throw abortError('E_PLAN_TIMEOUT', '计划总时长 maxDurationMs 已到达', '先检查当前状态再重新规划；不会重放已派发动作。');
      await new Promise((resolve) => setTimeout(resolve, Math.min(chunk, 100)));
      if (signal?.aborted) throw abortError('E_PLAN_CANCELLED', '计划已取消', '当前步骤 settle 后已停止；不会自动重放已派发动作。');
    }
    checkClock();
  }
}

function buildReturn(include, vars, warnings) {
  const results = {};
  let warned = false;
  for (const spec of include) {
    const match = RETURN_REF_RE.exec(spec);
    if (!match) continue;
    const base = match[1];
    const field = match[2];
    if (!vars.has(base)) continue;
    let value = vars.get(base);
    if (field !== undefined) {
      value = value !== null && value !== undefined ? value[field] : undefined;
    }
    if (value === undefined) continue;
    const key = spec.slice(1);
    const candidate = { ...results, [key]: value };
    let bytes;
    try { bytes = Buffer.byteLength(JSON.stringify(candidate), 'utf8'); } catch { continue; }
    if (bytes > RESULTS_BUDGET_BYTES) {
      if (!warned) { warnings.push('RESULTS_BUDGET'); warned = true; }
      continue;
    }
    results[key] = value;
  }
  return results;
}

/**
 * Validate + execute one plan. Always returns a vhcu:run-plan-output-shaped
 * object (required planId/stepsExecuted/elapsedMs even on validation errors).
 */
export async function runPlan(rawPlan, {
  adapter, hostLimits = {}, signal, now = Date.now, makePlanId,
} = {}) {
  const startedAt = now();
  const planId = (makePlanId ?? (() => `plan_${randomBytes(6).toString('hex')}`))();
  const norm = normalizePlan(rawPlan, { hostLimits });
  if (!norm.ok) {
    return {
      ok: false, code: norm.code, error: norm.error, ...(norm.hint ? { hint: norm.hint } : {}),
      planId, stepsExecuted: 0, elapsedMs: Math.max(0, now() - startedAt),
      inputQueue: { waitedMs: 0, slot: false }, snapshots: [], warnings: [],
    };
  }
  return executePlan(norm.plan, { adapter, startedAt, planId, signal, now });
}
