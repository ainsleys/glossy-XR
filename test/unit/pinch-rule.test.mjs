// The pinch rule that the emulated headset driver applies to a replayed hand (test/embodied/pinch-rule.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pinchStep, pinchDelay, PINCH_DELAY_MS, PINCH_FALL_M, PINCH_FALL_MS } from '../embodied/pinch-rule.mjs';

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

// Runs the rule over gaps in millimetres sampled every 50 ms, as a trace is, with the time given. Returns the index of each start and end.
function runAt50(gapsMm) {
  const state = {}, starts = [], ends = [];
  gapsMm.forEach((g, i) => {
    const e = pinchStep(state, g == null ? null : g / 1000, i * 50);
    if (e === 'start') starts.push(i);
    if (e === 'end') ends.push(i);
  });
  return { starts, ends };
}

test('with times, a quick close still starts at the contact threshold and ends above the release threshold', () => {
  const gaps = [45, 40, 20, 14, 10, 8, 20, 31, 45];
  assert.deepEqual(runAt50(gaps).starts, [gaps.indexOf(14)]);
  assert.deepEqual(runAt50(gaps).ends, [gaps.indexOf(31)]);
});

test('a hand that drifts down under the contact threshold over half a second is not pinching', () => {
  assert.equal(PINCH_FALL_M, 0.010); assert.equal(PINCH_FALL_MS, 150);
  const gaps = [40, 38, 36, 34, 32, 30, 28, 26, 24, 22, 20, 18, 16, 14, 12, 12, 12, 12];   // 2 mm every 50 ms: 6 mm in any 150 ms window
  assert.deepEqual(runAt50(gaps).starts, []);
});

test('the fall must reach 10 mm within the 150 ms window: 9 mm does not start, 10 mm does', () => {
  assert.deepEqual(runAt50([45, 23, 20, 17, 14, 14, 14]).starts, [], 'from 23 at 150 ms before: a 9 mm fall');
  const gaps = [45, 24, 20, 17, 14, 14, 14];
  assert.deepEqual(runAt50(gaps).starts, [gaps.indexOf(14)], 'from 24: a 10 mm fall');
});

test('with times, a hand lost in the middle of a close keeps its window and pinches when it comes back', () => {
  const gaps = [40, 30, null, 10, 10, 10];
  assert.deepEqual(runAt50(gaps).starts, [3]);
  assert.deepEqual(run(gaps).starts, [3], 'as without times');
});

test('a hand resting just under the contact threshold that then closes pinches at the close (a worn clip of Oct 2026; the replay begins under the threshold)', () => {
  const gaps = [11, 14, 13, 14, 15, 16, 18, 17, 16, 16, 17, 17, 18, 15, 5, 5, 5, 5, 23, 39, 42];
  const r = runAt50(gaps);
  assert.deepEqual(r.starts, [gaps.indexOf(5)]);
  assert.deepEqual(r.ends, [gaps.indexOf(39)]);
  assert.deepEqual(run(gaps).starts, [], 'without times the rest blocks the pinch, as before');
});

// Runs the rule and the delay over [time in ms, gap in mm] samples. Returns the time of each select start and end.
function runTimed(samples) {
  const state = {}, delay = {}, starts = [], ends = [];
  for (const [t, g] of samples) {
    const e = pinchDelay(delay, pinchStep(state, g / 1000), t);
    if (e === 'start') starts.push(t);
    if (e === 'end') ends.push(t);
  }
  return { starts, ends };
}
const every10 = (gapsMm) => gapsMm.map((g, i) => [i * 10, g]);   // one sample each 10 ms

test('the select starts PINCH_DELAY_MS after the contact', () => {
  assert.equal(PINCH_DELAY_MS, 50);
  const gaps = [45, 40, 14, 10, 8, 8, 8, 8, 8, 8, 8];   // contact at 20 ms
  assert.deepEqual(runTimed(every10(gaps)).starts, [20 + PINCH_DELAY_MS]);
});

test('a contact shorter than the delay gives no select', () => {
  const r = runTimed(every10([45, 40, 14, 10, 20, 35, 45, 45, 45, 45]));   // closed from 20 ms, open above 30 mm at 50 ms
  assert.deepEqual(r.starts, []);
  assert.deepEqual(r.ends, []);
});

test('the end of a select is not delayed', () => {
  const gaps = [45, 14, 8, 8, 8, 8, 8, 8, 8, 20, 31, 45, 45, 45, 45, 45];
  const r = runTimed(every10(gaps));
  assert.deepEqual(r.starts, [10 + PINCH_DELAY_MS]);
  assert.deepEqual(r.ends, [gaps.indexOf(31) * 10]);
});
