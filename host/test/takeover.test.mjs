/**
 * @file takeover.test.mjs — per-action soft-pause helpers.
 *
 * The resident global hook is gone; these functions decide whether one physical
 * action must be blocked (cursor moving) and where our own press is expected so
 * the local listener can tell it apart from a user grab.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  cursorMoved,
  expectedPressPoints,
  nearAnyPoint,
  wantsPhysicalInjection,
} from '../lib/takeover.js';

test('takeover: only physical/hybrid injection can take over', () => {
  assert.equal(wantsPhysicalInjection('input.click', 'physical'), true);
  assert.equal(wantsPhysicalInjection('input.click', 'hybrid'), true);
  assert.equal(wantsPhysicalInjection('input.click', 'virtual'), false);
  assert.equal(wantsPhysicalInjection('input.click', 'uia'), false);
  assert.equal(wantsPhysicalInjection('uia.click_point', 'physical'), false);
  assert.equal(wantsPhysicalInjection('input.click', ''), false);
});

test('takeover: cursor movement beyond the threshold blocks injection', () => {
  const a = { x: 100, y: 100, available: true };
  assert.equal(cursorMoved(a, { x: 101, y: 101, available: true }, 2), false);
  assert.equal(cursorMoved(a, { x: 104, y: 100, available: true }, 2), true);
  assert.equal(cursorMoved(a, { x: 100, y: 100, available: false }, 2), false);
  assert.equal(cursorMoved(null, a, 2), false);
});

test('takeover: a press near our planned target is ours, not a grab', () => {
  const points = [{ x: 400, y: 300 }];
  assert.equal(nearAnyPoint(405, 303, points, 12), true);
  assert.equal(nearAnyPoint(460, 300, points, 12), false);
  assert.equal(nearAnyPoint(400, 300, [], 12), false);
});

test('takeover: expected press points track the actual action', () => {
  assert.deepEqual(expectedPressPoints('input.click', { x: 10, y: 20 }), [{ x: 10, y: 20 }]);
  assert.deepEqual(expectedPressPoints('input.drag', { x1: 5, y1: 6 }), [{ x: 5, y: 6 }]);
  assert.deepEqual(expectedPressPoints('input.draw_shape', { start_x: 7, start_y: 8 }), [{ x: 7, y: 8 }]);
  assert.deepEqual(expectedPressPoints('input.type', {}), [], 'typing never presses the mouse');
  assert.equal(
    expectedPressPoints('input.click', { x: 10, y: 20, is_relative_to_image: true }),
    null,
    'relative coordinates cannot be compared with the physical hook',
  );
});

test('takeover: a refused physical injection surfaces the yellow panel banner', () => {
  const source = readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8');
  assert.match(source, /showInjectionGuard/);
  assert.ok(source.includes('正在调用物理光标，请暂停当前操作'));
  assert.match(source, /injectionGuard: \{ active: false/);
});
