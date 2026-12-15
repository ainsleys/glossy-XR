// The pinch rule that the emulated headset driver applies to a replayed hand (test/embodied/pinch-rule.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pinchStep } from '../embodied/pinch-rule.mjs';

// Runs the rule over gaps given in millimetres. Returns the index of each start and each end.
function run(gapsMm) {
  const state = {}, starts = [], ends = [];
  gapsMm.forEach((g, i) => {
    const e = pinchStep(state, g == null ? null : g / 1000);
    if (e === 'start') starts.push(i);
    if (e === 'end') ends.push(i);
  });
  return { starts, ends };
}

test('a gap falling through 40, 20 and 14 mm starts one pinch, at 14 mm', () => {
  const gaps = [45, 40, 20, 14, 10, 8];
  assert.deepEqual(run(gaps).starts, [gaps.indexOf(14)]);
});

test('a hand that hovers at 20 mm never pinches', () => {
  assert.deepEqual(run([45, 30, 20, 20, 21, 19, 20, 20, 35]).starts, []);
});

test('a replay that starts under the contact threshold pinches only after the gap has risen above the release threshold', () => {
  const gaps = [12, 10, 13, 20, 28, 31, 40, 20, 12, 10];
  assert.deepEqual(run(gaps).starts, [gaps.lastIndexOf(12)]);
  assert.deepEqual(run(gaps).ends, []);
  assert.deepEqual(run([12, 10, 13, 20, 28, 25, 14, 10]).starts, []);   // it never rose above 30 mm
});

test('a noisy contact around 15 mm is one pinch, which ends when the gap rises above 30 mm', () => {
  const gaps = [45, 30, 20, 14, 16, 14, 17, 25, 29, 31, 45];
  const r = run(gaps);
  assert.deepEqual(r.starts, [gaps.indexOf(14)]);
  assert.deepEqual(r.ends, [gaps.indexOf(31)]);
});

test('a lost hand keeps the pinch state', () => {
  const r = run([45, 10, null, null, 12, 40]);
  assert.deepEqual(r.starts, [1]);
  assert.deepEqual(r.ends, [5]);
});
