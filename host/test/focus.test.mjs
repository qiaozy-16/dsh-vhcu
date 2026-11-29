/**
 * @file focus.test.mjs — keyboard focus binding for type/hotkey injection.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FOCUS_CLICK_TTL_MS, focusReady } from '../lib/focus.js';

const base = { lastClickedHwnd: 42, lastClickedAt: 1_000, now: 1_000, activeHwnd: 42 };

test('focus: typing is allowed only on the window just clicked', () => {
  assert.equal(focusReady(base), true);
  assert.equal(focusReady({ ...base, activeHwnd: 43 }), false);
});

test('focus: no click yet blocks typing', () => {
  assert.equal(focusReady({ ...base, lastClickedHwnd: null }), false);
  assert.equal(focusReady({ ...base, lastClickedAt: 0 }), false);
});

test('focus: a stale click no longer authorises typing', () => {
  assert.equal(focusReady({ ...base, now: 1_000 + FOCUS_CLICK_TTL_MS + 1 }), false);
});

test('focus: unknown foreground fails closed', () => {
  assert.equal(focusReady({ ...base, activeHwnd: 0 }), false);
  assert.equal(focusReady({ ...base, activeHwnd: null }), false);
});
