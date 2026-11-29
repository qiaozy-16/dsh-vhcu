/**
 * @file macro-hint.test.mjs — after a run of clicks, suggest saving a macro.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MacroHintTracker } from '../lib/macro-hint.js';

test('macro-hint: fires only after more than five consecutive clicks', () => {
  const tracker = new MacroHintTracker();
  for (let i = 1; i <= 5; i += 1) {
    const result = tracker.apply('vhcu_mouse_click', { ok: true, message: `click ${i}` });
    assert.equal(result.macro_hint, undefined, `click ${i} must not carry a hint`);
  }
  const sixth = tracker.apply('vhcu_mouse_click', { ok: true, message: 'click 6' });
  assert.match(sixth.macro_hint, /连续点击 6 次/);
  assert.match(sixth.macro_hint, /vhcu_save_macro/);
  assert.equal(sixth.message, 'click 6', 'the original result is preserved');
});

test('macro-hint: another tool or a failed click resets the run', () => {
  const tracker = new MacroHintTracker();
  for (let i = 0; i < 5; i += 1) tracker.apply('vhcu_mouse_click', { ok: true });
  tracker.apply('vhcu_type_text', { ok: true });
  for (let i = 0; i < 5; i += 1) {
    assert.equal(tracker.apply('vhcu_mouse_click', { ok: true }).macro_hint, undefined);
  }
  assert.equal(tracker.apply('vhcu_mouse_click', { ok: false, error: 'nope' }).macro_hint, undefined);
  assert.equal(tracker.count, 0);
});

test('macro-hint: click_element also counts as a click', () => {
  const tracker = new MacroHintTracker({ threshold: 2 });
  tracker.apply('vhcu_click_element', { ok: true });
  tracker.apply('vhcu_click_element', { ok: true });
  const third = tracker.apply('vhcu_click_element', { ok: true });
  assert.match(third.macro_hint, /连续点击 3 次/);
});
