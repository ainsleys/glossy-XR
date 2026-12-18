// The emulated headset's body (test/embodied/body-model.mjs): the two postures, the loss table each picks, and the head's
// yaw limit when seated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { POSTURES, LOSS, posture, lossFor, lossRate, gaze, clampYaw, capLean } from '../embodied/body-model.mjs';

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} is not within ${eps} of ${b}`);
const deg = (v) => Math.atan2(-v[1], v[2]) * 180 / Math.PI;   // angle under a level line of sight, for a hand straight ahead or to one side

test('standing keeps the October body: head at 1.6 m, hands at the waist, turns and steps', () => {
  const s = posture('standing');
  assert.equal(s.headY, 1.6);
  assert.deepEqual(s.rest, { left: [-0.2, -0.55, 0.25], right: [0.2, -0.55, 0.25] });
  assert.equal(s.yawLimitDeg, null);
  assert.equal(s.turns, true);
  assert.equal(s.steps, true);
});

test('seated: head at 1.18 m, wrists in the lap 0.34 m under the head and 0.40 m from it, out to each side', () => {
  const s = posture('seated');
  assert.equal(s.headY, 1.18);
  for (const side of ['left', 'right']) {
    const w = s.rest[side];
    close(-w[1], 0.34, 1e-9, `${side} wrist under the head`);
    close(Math.hypot(...w), 0.40, 0.005, `${side} wrist from the head`);
    assert.ok(w[2] > 0, `${side} wrist is forward`);
    assert.ok(deg([0, w[1], Math.hypot(w[0], w[2])]) > 45, `${side} wrist lies more than 45 degrees under a level gaze`);
  }
  assert.ok(s.rest.left[0] < 0 && s.rest.right[0] > 0, 'each hand a little out to its own side');
  assert.equal(s.yawLimitDeg, 70);
  assert.equal(s.turns, false);
  assert.equal(s.steps, false);
  assert.equal(s.leanM, 0.15);
});

test('an unknown posture is refused by name', () => {
  assert.throws(() => posture('lying'), /posture takes standing or seated/);
});

test('the loss table is picked by posture: October standing, December seated', () => {
  assert.equal(lossFor('standing'), LOSS.october);
  assert.equal(lossFor('seated'), LOSS.december);
  assert.equal(POSTURES.standing.loss, 'october');
  assert.equal(POSTURES.seated.loss, 'december');
});

// A hand 0.5 m from the head, `under` degrees below a level line of sight straight ahead.
const handAt = (under) => [0, -0.5 * Math.sin(under * Math.PI / 180), 0.5 * Math.cos(under * Math.PI / 180)];
const ahead = gaze(0, 0);

test('December rates: none in view, 0.05 a second from 45 to 70 degrees, 0.10 beyond, 390 ms median', () => {
  assert.deepEqual(lossRate(LOSS.december, handAt(10), ahead), { perSecond: 0, medianMs: 390 });
  assert.deepEqual(lossRate(LOSS.december, handAt(44), ahead), { perSecond: 0, medianMs: 390 });
  assert.deepEqual(lossRate(LOSS.december, handAt(55), ahead), { perSecond: 0.05, medianMs: 390 });
  assert.deepEqual(lossRate(LOSS.december, handAt(80), ahead), { perSecond: 0.10, medianMs: 390 });
});

test('October rates are unchanged: 0.005, 0.04, 0.15 by angle', () => {
  assert.deepEqual(lossRate(LOSS.october, handAt(10), ahead), { perSecond: 0.005, medianMs: 170 });
  assert.deepEqual(lossRate(LOSS.october, handAt(55), ahead), { perSecond: 0.04, medianMs: 170 });
  assert.deepEqual(lossRate(LOSS.october, handAt(80), ahead), { perSecond: 0.15, medianMs: 2000 });
});

test('within 22 cm of the head both tables keep the October rate', () => {
  for (const t of [LOSS.october, LOSS.december]) assert.deepEqual(lossRate(t, [0, -0.09, 0.06], ahead), { perSecond: 0.9, medianMs: 2000 });
});

test('the angle is taken from where the head looks: looking down at the lap brings the hand into view', () => {
  const lap = POSTURES.seated.rest.left;
  assert.equal(lossRate(LOSS.december, lap, gaze(0, 0)).perSecond, 0.05, 'level gaze: the lap is 62 degrees under it');
  assert.equal(lossRate(LOSS.december, lap, gaze(0, -40)).perSecond, 0, 'looking 40 degrees down: in view');
  assert.equal(lossRate(LOSS.december, POSTURES.seated.rest.right, gaze(70, 0)).perSecond, 0.10, 'head turned 70 degrees left: the right hand is far off the line of sight');
});

test('gaze: yaw left positive, pitch up positive, in [right, up, forward]', () => {
  const g = gaze(90, 0); close(g[0], -1, 1e-9, 'yaw 90 looks left'); close(g[2], 0, 1e-9, 'and not forward');
  close(gaze(0, 90)[1], 1, 1e-9, 'pitch 90 looks up');
});

test('the seated head stops at 70 degrees each way of the facing; standing has no limit', () => {
  assert.deepEqual(clampYaw(30, 0, 70), { yaw: 30, held: false });
  assert.deepEqual(clampYaw(120, 0, 70), { yaw: 70, held: true });
  assert.deepEqual(clampYaw(-200, 0, 70), { yaw: -70, held: true });
  assert.deepEqual(clampYaw(100, 40, 70), { yaw: 100, held: false });
  assert.deepEqual(clampYaw(500, 0, null), { yaw: 500, held: false });
});

test('a seated lean stops 0.15 m from the seat in the direction asked; within that it goes where asked', () => {
  assert.deepEqual(capLean([0, 0.6], [0.05, 0.55], 0.15), { x: 0.05, z: 0.55, held: false });
  const l = capLean([0, 0.6], [0, 0.1], 0.15);   // half a metre forward
  assert.equal(l.held, true); close(l.x, 0, 1e-9, 'straight ahead'); close(l.z, 0.45, 1e-9, '0.15 m forward');
  const d = capLean([0, 0.6], [0.3, 0.9], 0.15);   // back and to the right
  close(Math.hypot(d.x, d.z - 0.6), 0.15, 1e-9, 'on the 0.15 m circle'); close(d.x, d.z - 0.6, 1e-9, 'in the asked direction');
  assert.deepEqual(capLean([0, 0.6], [2, 2], null), { x: 2, z: 2, held: false });
});
