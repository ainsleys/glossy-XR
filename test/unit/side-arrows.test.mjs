import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SideArrows, arrowPlace, aimedAt, TurnGap, shortWay, SIDES, TURN_BY } from '../../shared/side-arrows.js';

const HEAD = { x: 0.3, y: 1.15, z: 0.6 }, rad = (d) => (d * Math.PI) / 180;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
/** A head read every 10 ms: hold(turned, ms) returns the sides that show after it. */
function wearer() {
  const arrows = new SideArrows();
  let now = 1000;
  return { arrows, hold(turned, ms) { for (const end = now + ms; now < end; now += 10) arrows.read(turned, HEAD, now); arrows.read(turned, HEAD, now); return SIDES.filter((s) => arrows.shown[s]); } };
}
/** The direction from an eye to a point, turned by some degrees to the left and up. */
function toward(eye, at, left = 0, up = 0) {
  const d = [at.x - eye.x, at.y - eye.y, at.z - eye.z], yaw = Math.atan2(-d[0], -d[2]) + rad(left), pitch = Math.atan2(d[1], Math.hypot(d[0], d[2])) + rad(up);
  return { x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) };
}

test('an arrow shows on the side the head has been turned to, past 35 degrees for 300 ms, and not before', () => {
  assert.deepEqual(wearer().hold(36, 290), []);
  assert.deepEqual(wearer().hold(36, 300), ['left']);
  assert.deepEqual(wearer().hold(-36, 300), ['right']);
  assert.deepEqual(wearer().hold(35, 5000), []);
});
test('a short look shows nothing, and the next one starts its 300 ms anew', () => {
  const w = wearer();
  w.hold(50, 200); w.hold(20, 50);
  assert.deepEqual(w.hold(50, 250), []);
  assert.deepEqual(w.hold(50, 50), ['left']);
});
test('an arrow hides when the head has been back within 30 degrees for 500 ms, and stays at 31', () => {
  const w = wearer();
  w.hold(50, 300);
  assert.deepEqual(w.hold(31, 5000), ['left']);
  assert.deepEqual(w.hold(30, 480), ['left']);
  assert.deepEqual(w.hold(31, 50), ['left']);              // the 500 ms start anew
  assert.deepEqual(w.hold(30, 490), ['left']);
  assert.deepEqual(w.hold(30, 20), []);
});
test('a head that goes on to the other side has one arrow there and none behind it', () => {
  const w = wearer();
  w.hold(50, 300);
  assert.deepEqual(w.hold(-50, 600), ['right']);
});
test('an arrow keeps the place the head had when it came up, until it is cleared', () => {
  const a = new SideArrows();
  a.read(50, { x: 0, y: 1, z: 0 }, 0); a.read(50, HEAD, 300); a.read(50, { x: 2, y: 1, z: 2 }, 400);
  assert.deepEqual(a.shown, { left: HEAD, right: null });
  a.clear();
  assert.deepEqual(a.shown, { left: null, right: null });
});
test('an arrow stands 50 degrees aside of the body\'s forward, at the height of the eyes, 1.2 m away', () => {
  for (const forward of [0, -120]) for (const side of SIDES) {
    const p = arrowPlace(HEAD, forward, side), d = { x: p.x - HEAD.x, y: p.y - HEAD.y, z: p.z - HEAD.z };
    near(Math.hypot(d.x, d.y, d.z), 1.2);
    near(shortWay((Math.atan2(-d.x, -d.z) * 180) / Math.PI - forward), side === 'left' ? 50 : -50);
    near(d.y, 0);
  }
});
test('the head is aimed at an arrow within its 10 cm square, 2.4 degrees each way at 1.2 m, also from beside the place it came up for', () => {
  for (const side of SIDES) {
    const at = arrowPlace(HEAD, -120, side);
    for (const [left, up, hit] of [[0, 0, true], [2.2, 0, true], [-2.2, 0, true], [0, 2.2, true], [0, -2.2, true], [2.7, 0, false], [-2.7, 0, false], [0, 2.7, false], [0, -2.7, false], [180, 0, false]]) {
      assert.equal(aimedAt(at, HEAD, HEAD, toward(HEAD, at, left, up)), hit, `${side} ${left} ${up}`);
    }
    const beside = { x: HEAD.x + 0.2, y: HEAD.y - 0.1, z: HEAD.z + 0.1 };
    assert.equal(aimedAt(at, HEAD, beside, toward(beside, at)), true);
    assert.equal(aimedAt(at, HEAD, beside, toward(HEAD, at)), false);
  }
});
test('a turn within 400 ms of the last one is not let through, and does not push the next one back', () => {
  const g = new TurnGap();
  assert.deepEqual([1000, 1100, 1399, 1400, 1500, 1800].map((t) => g.take(t)), [true, false, false, true, false, true]);
});
test('the left arrow turns to the left and the right one to the right, a quarter turn', () => {
  assert.deepEqual(TURN_BY, { left: 90, right: -90 });
  assert.deepEqual([shortWay(270), shortWay(-190), shortWay(40)], [-90, 170, 40]);
});
