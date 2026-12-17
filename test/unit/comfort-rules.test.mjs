// The comfort proxies (test/embodied/comfort-rules.mjs) on made-up traces at 20 Hz: a still rig, the page's own kinds of
// travel (a 220 ms turn, a 220 ms one-metre step, a decaying push), and the motions the proxies are meant to catch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comfort, gazeOnFloor, RULES, rates, makeReference, againstReference, RATE_KEYS, MIN_METRES } from '../embodied/comfort-rules.mjs';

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

test('a gap in the trace is not a bout: the session left and came back somewhere else', () => {
  const f = (t, x) => ({ t, head: [0, 1.6, 0, ...Q0], rig: [x, 0, 0, 0] });
  const c = comfort([f(0, 0), f(50, 0), f(10_050, 1), f(10_100, 1)]);
  assert.deepEqual([c.moving.bouts, c.moving.longestS, c.moving.share, c.jolts, c.flags.length], [0, 0, 0, 0, 0]);
  // and a push on either side of the gap is two bouts, not one that spans it
  const push = (t0, x0) => Array.from({ length: 21 }, (_, i) => f(t0 + i * 50, x0 + i * 0.05));
  const c2 = comfort([...push(0, 0), ...push(10_000, 5)]);
  assert.equal(c2.moving.bouts, 2);
  assert.ok(c2.moving.longestS < 1.1, `longest ${c2.moving.longestS}`);
});

test('looking straight down while pushed forward is not carriage backward or sideways', () => {
  const Q_DOWN = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];   // pitched -90 degrees
  assert.deepEqual(gazeOnFloor([0, 1.6, 0, ...Q_DOWN], 0).map((v) => Math.round(v * 1000) / 1000 + 0), [0, -1]);   // the body faces -z
  const c = comfort(trace(2, (t) => ({ rig: [0, 0, -t, 0], q: Q_DOWN })));
  assert.deepEqual([c.backward, c.sideways], [0, 0]);
  assert.ok(c.moving.seconds > 1.5);
});

test('a line that is not JSON is left out of the frames, not fatal', async () => {
  const { framesOf } = await import('../embodied/comfort-rules.mjs');
  const frames = framesOf('{"t":0,"head":[0,1.6,0,0,0,0,1],"rig":[0,0,0,0]}\n{"t":50,"head":[0,1.6,0,0,0,0,1],"rig":[0\n{"t":100,"head":[0,1.6,0,0,0,0,1],"rig":[0,0,0,0]}\n');
  assert.deepEqual(frames.map((f) => f.t), [0, 100]);
});

test('the metres carried are the length of the artificial path', () => {
  const c = comfort(trace(3, (t) => ({ rig: [0, 0, -(t < 1 ? 0 : t < 1.22 ? ease((t - 1) / 0.22) : 1), 0] })));   // the one-metre step
  assert.ok(Math.abs(c.moving.metres - 1) < 0.05, String(c.moving.metres));
  assert.equal(comfort(trace(3, () => ({ rig: [0, 0, 0, 0] }))).moving.metres, 0);
});

test('rates are by the minute and by the metre carried, and per-metre rates are null when nothing was carried', () => {
  const still = rates(comfort(trace(30, () => ({ rig: [0, 0, 0, 0] }))));
  assert.equal(still.carriedSPerM, null); assert.equal(still.joltsPerM, null); assert.equal(still.joltsPerMin, 0);
  const z = (t) => (t < 1 ? 0 : -1.2 * (1 - Math.exp(-(t - 1) / 1.0)));   // a push of about 1.1 m over a few seconds
  const c = comfort(trace(60, (t) => ({ rig: [0, 0, z(t), 0] }))), r = rates(c);
  assert.ok(c.jolts >= 1); assert.equal(r.joltsPerMin, +(c.jolts / 1).toFixed(2));   // a one-minute trace
  assert.ok(Math.abs(r.carriedSPerM - c.moving.seconds / c.moving.metres) < 0.01);
  for (const k of RATE_KEYS) assert.ok(k in r, k);
});

test('a reference takes its envelope from the sessions that travelled, and a run beyond it is named', () => {
  const still = comfort(trace(30, () => ({ rig: [0, 0, 0, 0] })));
  const gentle = comfort(trace(60, (t) => ({ rig: [0, 0, -(t < 1 ? 0 : t < 1.22 ? ease((t - 1) / 0.22) : 1), 0] })));   // one step in a minute
  const ref = makeReference([{ id: 'aaaaaaaa', result: still }, { id: 'bbbbbbbb', result: gentle }], 'made up');
  assert.equal(ref.travelled, 1);
  assert.equal(ref.sessions.length, 2);
  assert.equal(ref.envelope.longestBoutS, gentle.moving.longestS, 'the still session contributes nothing');
  const long = comfort(trace(60, (t) => ({ rig: [0, 0, -Math.max(0, Math.min(6, t - 1)), 0] })));   // carried for six seconds at 1 m/s
  const a = againstReference(long, ref);
  assert.ok(a.beyond.some((l) => l.startsWith('longestBoutS')), a.beyond.join('; '));
  assert.ok(a.beyond.some((l) => /beyond the most in a worn session, .* times\)/.test(l)), a.beyond.join('; '));
  assert.deepEqual(againstReference(gentle, ref).beyond, [], 'a run like the worn session is within it');
  assert.equal(againstReference(gentle, null).beyond.length, 0, 'no reference, nothing beyond');
});

test('per-metre rates need a metre carried, and a reference that rests on no session puts nothing beyond', () => {
  assert.equal(MIN_METRES, 1);
  const creep = comfort(trace(10, (t) => ({ rig: [0, 0, -(t < 1 ? 0 : t < 1.22 ? 0.06 * ease((t - 1) / 0.22) : 0.06), 0] })));   // six centimetres
  assert.ok(creep.moving.metres > 0 && creep.moving.metres < MIN_METRES);
  assert.equal(rates(creep).joltsPerM, null);
  const stillRef = makeReference([{ id: 'aaaaaaaa', result: comfort(trace(30, () => ({ rig: [0, 0, 0, 0] }))) }]);
  assert.equal(stillRef.travelled, 0);
  const long = comfort(trace(60, (t) => ({ rig: [0, 0, -Math.max(0, Math.min(6, t - 1)), 0] })));
  assert.deepEqual(againstReference(long, stillRef).beyond, []);
  for (const bad of [null, undefined, 42, 'x', [], {}, { envelope: null }, { envelope: 'abc', travelled: 3 }, { envelope: { peakSpeed: '0.1' }, travelled: 3 }]) {
    const a = againstReference(long, bad); assert.deepEqual(a.beyond, [], JSON.stringify(bad)); assert.equal(typeof a.sessions, 'number');
  }
});
