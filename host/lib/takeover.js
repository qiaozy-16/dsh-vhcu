/**
 * @file takeover.js — pure helpers for the per-action soft-pause guard.
 *
 * The resident uiohook presence watcher was removed: a global mouse hook for the
 * whole vision session costs CPU, needs a native dependency at all times, and
 * fires on VHCU's own injected events. Takeover is now detected per physical
 * action:
 *
 *   1. the host samples the cursor twice ~100 ms apart and refuses to inject
 *      while the pointer is moving (a human is driving);
 *   2. during the SendInput batch a listener lives only for that batch and
 *      treats a mouse press away from our own planned target as a grab.
 *
 * Virtual/UIA injection never takes over: it does not move the physical cursor.
 */

/** Physical means a real SendInput batch; UIA and virtual never take over. */
export function wantsPhysicalInjection(op, mode) {
  if (typeof op === 'string' && op.startsWith('uia.')) return false;
  const value = String(mode ?? '').toLowerCase();
  return value === 'physical' || value === 'hybrid';
}

/**
 * Where this action will press the mouse, when that is knowable.
 * @returns {Array<{x:number,y:number}> | null} null = cannot distinguish our own
 *          press from a user grab, so the local listener stays off.
 */
export function expectedPressPoints(op, args = {}) {
  if (args?.is_relative_to_image === true) return null;
  const point = (x, y) => {
    const px = Number(x);
    const py = Number(y);
    return Number.isFinite(px) && Number.isFinite(py) ? { x: px, y: py } : null;
  };
  if (op === 'input.click') {
    const p = point(args?.x, args?.y);
    return p ? [p] : null;
  }
  if (op === 'input.drag' || op === 'input.middle_drag') {
    const p = point(args?.x1, args?.y1);
    return p ? [p] : null;
  }
  if (op === 'input.draw_shape') {
    const p = point(args?.start_x, args?.start_y);
    return p ? [p] : null;
  }
  // These never press the mouse themselves: any mouse press is the user's.
  if (['input.type', 'input.hotkey', 'input.scroll', 'input.macro.open_notepad', 'input.macro.save'].includes(op)) {
    return [];
  }
  return null;
}

/** True when two cursor samples are farther apart than the guard threshold. */
export function cursorMoved(from, to, thresholdPx = 2) {
  if (!from?.available || !to?.available) return false;
  const dx = Number(to.x) - Number(from.x);
  const dy = Number(to.y) - Number(from.y);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return Math.hypot(dx, dy) > Number(thresholdPx);
}

/** True when a press lands on one of our own planned targets. */
export function nearAnyPoint(x, y, points, tolerancePx = 12) {
  const px = Number(x);
  const py = Number(y);
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Array.isArray(points)) return false;
  return points.some(
    (point) => Math.abs(px - Number(point.x)) <= tolerancePx && Math.abs(py - Number(point.y)) <= tolerancePx,
  );
}
