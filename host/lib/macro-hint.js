/**
 * @file macro-hint.js — nudge the model to save a macro after repeated clicks.
 *
 * Long ad-hoc click runs are exactly what macros exist for. After more than
 * `threshold` consecutive successful click calls we attach a short `macro_hint`
 * to the tool result; any non-click tool or a failed call resets the run so the
 * hint never fires for unrelated work.
 */

export const CLICK_TOOLS = Object.freeze(['vhcu_mouse_click', 'vhcu_click_element']);
export const DEFAULT_MACRO_HINT_THRESHOLD = 5;

export class MacroHintTracker {
  constructor({ threshold = DEFAULT_MACRO_HINT_THRESHOLD } = {}) {
    this.threshold = Math.max(1, Number(threshold) || DEFAULT_MACRO_HINT_THRESHOLD);
    this.count = 0;
  }

  reset() {
    this.count = 0;
  }

  /**
   * Feed one tool result and return the result to hand back (possibly enriched).
   * @param {string} name tool name
   * @param {unknown} result tool result
   */
  apply(name, result) {
    if (!result || typeof result !== 'object' || result.ok === false) {
      this.count = 0;
      return result;
    }
    if (!CLICK_TOOLS.includes(name)) {
      this.count = 0;
      return result;
    }
    this.count += 1;
    if (this.count <= this.threshold) return result;
    return {
      ...result,
      macro_hint:
        `已连续点击 ${this.count} 次；若这是重复的多步流程，` +
        '建议用 vhcu_save_macro 保存为可复用宏。',
    };
  }
}
