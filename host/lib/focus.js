/**
 * @file focus.js — keyboard focus binding for type/hotkey injection.
 *
 * The model must click the target window before typing. A click records the
 * foreground HWND; keyboard tools only run while that same window still owns the
 * foreground and the click is recent. This is the cheap, deterministic half of
 * the anti-mistype defence (the other half is the daemon's user-idle check).
 */

export const FOCUS_CLICK_TTL_MS = 60_000;

/**
 * @param {{lastClickedHwnd:number|null, lastClickedAt:number, now?:number,
 *          activeHwnd:number|null, ttl?:number}} state
 * @returns {boolean} true only when the active foreground is the clicked window.
 */
export function focusReady({
  lastClickedHwnd,
  lastClickedAt,
  now = Date.now(),
  activeHwnd,
  ttl = FOCUS_CLICK_TTL_MS,
}) {
  const clicked = Number(lastClickedHwnd);
  const active = Number(activeHwnd);
  const at = Number(lastClickedAt);
  if (!Number.isInteger(clicked) || clicked <= 0) return false;
  if (!Number.isFinite(at) || at <= 0) return false;
  if (!Number.isFinite(Number(now)) || Number(now) - at > ttl) return false;
  if (!Number.isInteger(active) || active <= 0) return false;
  return active === clicked;
}
