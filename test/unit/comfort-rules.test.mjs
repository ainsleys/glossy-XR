// The comfort proxies (test/embodied/comfort-rules.mjs) on made-up traces at 20 Hz: a still rig, the page's own kinds of
// travel (a 220 ms turn, a 220 ms one-metre step, a decaying push), and the motions the proxies are meant to catch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comfort, gazeOnFloor, RULES } from '../embodied/comfort-rules.mjs';

const Q0 = [0, 0, 0, 1], Q_LEFT90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
const rotY = (v, yaw) => { const c = Math.cos(yaw), s = Math.sin(yaw); return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; };
/** frames every 50 ms for `seconds`, from a function of t (seconds) giving { rig: [x, y, z, yaw], head: [x, y, z], q } */
const trace = (seconds, at) => { const out = []; for (let t = 0; t <= seconds + 1e-9; t += 0.05) { const f = at(t); out.push({ t: Math.round(t * 1000), head: [...(f.head || [0, 1.6, 0]), ...(f.q || Q0)], rig: f.rig }); } return out; };
const ease = (k) => k * (2 - k);   // the page's glide

test('a still rig: nothing is measured and nothing is flagged', () => {
  const c = comfort(trace(5, () => ({ rig: [0, 0, 0, 0] })));
  assert.equal(c.seconds, 5);
  assert.deepEqual([c.moving.seconds, c.moving.bouts, c.turns.count, c.jolts, c.bumps, c.sideways, c.backward, c.flags.length], [0, 0, 0, 0, 0, 0, 0, 0]);
});

test('the head walking in the play area is not artificial motion', () => {
  const c = comfort(trace(4, (t) => ({ rig: [0, 0, 0, 0], head: [Math.min(1, t / 2), 1.6, 0] })));
  assert.equal(c.moving.seconds, 0);
  assert.equal(c.jolts, 0);
});

test('the line of sight on the floor follows the head and the rig', () => {
  assert.deepEqual(gazeOnFloor([0, 1.6, 0, ...Q0], 0).map((v) => Math.round(v * 1000) / 1000 + 0), [0, -1]);           // facing -z
  assert.deepEqual(gazeOnFloor([0, 1.6, 0, ...Q_LEFT90], 0).map((v) => Math.round(v * 1000) / 1000 + 0), [-1, 0]);     // the head turned left
  assert.deepEqual(gazeOnFloor([0, 1.6, 0, ...Q0], Math.PI / 2).map((v) => Math.round(v * 1000) / 1000 + 0), [-1, 0]); // the rig turned left
});

test("the page's 220 ms turn about the head is a snap turn, with no artificial translation", () => {
  const headLocal = [0.5, 1.6, 0.2], world = [0.5, 1.6, 0.2];
  const c = comfort(trace(3, (t) => { const yaw = (Math.PI / 6) * (t < 1 ? 0 : t < 1.22 ? ease((t - 1) / 0.22) : 1); const h = rotY(headLocal, yaw); return { rig: [world[0] - h[0], 0, world[2] - h[2], yaw], head: headLocal }; }));
  assert.equal(c.turns.count, 1);
  assert.equal(c.turns.snaps, 1);
  assert.equal(c.turns.smooth, 0);
  assert.equal(c.moving.seconds, 0, 'the pivot keeps the head where it is');
  assert.deepEqual(c.flags, []);
});

test('a turn drawn out over three seconds is smooth rotation, and is flagged', () => {
  const c = comfort(trace(5, (t) => ({ rig: [0, 0, 0, (Math.PI / 2) * Math.max(0, Math.min(1, (t - 1) / 3))] })));
  assert.equal(c.turns.count, 1);
  assert.equal(c.turns.smooth, 1);
  assert.ok(c.turns.smoothSeconds >= 2.9 && c.turns.smoothSeconds <= 3.1, String(c.turns.smoothSeconds));
  assert.ok(c.flags.some((f) => /smooth rotation/.test(f)), c.flags.join('; '));
});

test("the page's one-metre step in 220 ms is a dash, one short bout", () => {
  const c = comfort(trace(3, (t) => ({ rig: [0, 0, -(t < 1 ? 0 : t < 1.22 ? ease((t - 1) / 0.22) : 1), 0] })));
  assert.equal(c.moving.bouts, 1);
  assert.equal(c.moving.dashes, 1);
  assert.ok(c.moving.seconds <= RULES.DASH_MS / 1000, String(c.moving.seconds));
  assert.equal(c.sideways, 0);
});

test('a push that decays over seconds is one long bout with a jolt at its start, along the line of sight', () => {
  const z = (t) => (t < 1 ? 0 : -1.2 * 1.5 * (1 - Math.exp(-(t - 1) / 1.5)));   // 1.2 m/s, decaying with a 1.5 s time constant
  const c = comfort(trace(7, (t) => ({ rig: [0, 0, z(t), 0] })));
  assert.equal(c.moving.bouts, 1);
  assert.equal(c.moving.dashes, 0);
  assert.ok(c.moving.seconds > 4 && c.moving.seconds < 5.2, String(c.moving.seconds));
  assert.ok(c.speed.peak > 1.0 && c.speed.peak <= 1.25, String(c.speed.peak));
  assert.ok(c.jolts >= 1, 'the start');
  assert.equal(c.sideways, 0);
  assert.equal(c.backward, 0);
  assert.ok(c.flags.some((f) => /one bout of artificial motion/.test(f)), c.flags.join('; '));
});

test('the same push with the head turned to the side is carried sideways, and backward when the head faces the other way', () => {
  const z = (t) => (t < 1 ? 0 : -1.2 * 1.5 * (1 - Math.exp(-(t - 1) / 1.5)));
  const side = comfort(trace(7, (t) => ({ rig: [0, 0, z(t), 0], q: Q_LEFT90 })));
  assert.ok(side.sideways > 4, String(side.sideways));
  assert.ok(side.flags.some((f) => /sideways/.test(f)));
  const back = comfort(trace(7, (t) => ({ rig: [0, 0, z(t), 0], q: [0, 1, 0, 0] })));   // turned right round
  assert.ok(back.backward > 4, String(back.backward));
  assert.ok(back.flags.some((f) => /backward/.test(f)));
});

test('a rise of 15 cm in a tenth of a second is a bump; the floor followed gently is not', () => {
  assert.equal(comfort(trace(3, (t) => ({ rig: [0, t < 1 ? 0 : Math.min(0.15, (t - 1) * 1.5), 0, 0] }))).bumps, 1);
  assert.equal(comfort(trace(3, (t) => ({ rig: [0, Math.min(0.15, t * 0.01), 0, 0] }))).bumps, 0);   // 1 cm a second
});
