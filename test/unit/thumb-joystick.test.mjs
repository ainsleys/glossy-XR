// The joystick reader (ThumbJoystick) over traces of thumb strokes.
// The traces are made up by test/fixtures/make-thumb-traces.mjs: no person and no headset made them. They show that the
// reader reports the strokes the script put there and no others. They prove nothing about a real headset or a real hand.
// With GLOSSY_TEST_TRACES set, the last test runs over a recorded trace kept outside the repository (README, "Testing").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ThumbJoystick, EXC_M } from '../../shared/thumb-joystick.js';
import { joystickTrace } from '../fixtures/make-thumb-traces.mjs';
import { framesOf, within, recorded, noRecording } from '../fixtures/read-traces.mjs';

const made = joystickTrace(), frames = framesOf(made.text);
/** What the reader reports over some frames, counted per direction. `tell`: a lost hand resets the reader, as a page would. */
function excursions(some, { tell = true } = {}) {
  const joy = new ThumbJoystick(), count = {};
  for (const f of some) {
    if (!f.seen) { if (tell) joy.reset(); continue; }
    const e = joy.sample(f.t, f.along, f.across, f.off);
    if (e) count[e.dir] = (count[e.dir] || 0) + 1;
  }
  return count;
}
const total = (c) => Object.values(c).reduce((a, b) => a + b, 0);
const dominant = (c) => Object.entries(c).sort((a, b) => b[1] - a[1])[0];

// What holds for a trace of these four blocks, whoever or whatever made it.
function oneDirectionEach({ forward, left, right }) {
  for (const [name, c] of Object.entries({ forward, left, right })) {
    assert.ok(total(c) >= 8, `${name}: too few excursions ${JSON.stringify(c)}`);
    assert.ok(dominant(c)[1] / total(c) >= 0.7, `${name}: no dominant direction ${JSON.stringify(c)}`);
  }
  const l = dominant(left)[0], r = dominant(right)[0];
  assert.ok((l === 'tip' && r === 'knuckle') || (l === 'knuckle' && r === 'tip'), `left ${l} vs right ${r}`);
}
const flicksGoAcross = (c) => assert.ok((c['across+'] || 0) + (c['across-'] || 0) >= 12, JSON.stringify(c));
const all = (trace) => Object.fromEntries(Object.entries(trace.blocks).map(([name, b]) => [name, excursions(within(trace.frames, b))]));

test('each made-up stroke is reported once and in its own direction; the way back, small moves, a floating thumb and a lost hand report nothing', () => {
  for (const [name, b] of Object.entries(made.blocks)) assert.deepEqual(excursions(within(frames, b)), b.fires, name);
});
test('a reader that is not told of a lost hand starts over by itself after the gap', () => {
  assert.deepEqual(excursions(within(frames, made.blocks.forward), { tell: false }), made.blocks.forward.fires);
});
/** Samples fed by hand: `ms` at one place (in mm), a frame every 50 ms. Returns the reader's reports. */
function feeder() {
  const joy = new ThumbJoystick(); let t = 0;
  return { stay(ms, along, across = 0, off = 40) { const out = []; for (const end = t + ms; t < end;) { t += 50; const e = joy.sample(t, along / 1000, across / 1000, off / 1000); if (e) out.push(e); } return out; }, skip(ms) { t += ms; } };
}
const dirs = (events) => events.map((e) => e.dir);
test('a report gives the size of the move, at least the threshold', () => {
  const f = feeder(); f.stay(1000, 50);
  const [e] = f.stay(100, 10);
  assert.equal(e.dir, 'knuckle'); assert.ok(e.size >= EXC_M && Math.abs(e.size - 0.04) < 1e-9, `size ${e.size}`);
});
test('the rest is kept over a short gap in the samples, and over a sample too far from the finger', () => {
  const gap = feeder(); gap.stay(1000, 50); gap.skip(600);
  assert.deepEqual(dirs(gap.stay(50, 10)), ['knuckle'], 'after 0.65 s without a sample');
  const far = feeder(); far.stay(1000, 50);
  assert.deepEqual(far.stay(100, 50, 0, 150), [], 'too far to read');
  assert.deepEqual(dirs(far.stay(50, 10)), ['knuckle'], 'after two samples 150 mm off');
});
test('a thumb that dwells where a stroke took it rests there, and the very next move counts', () => {
  const f = feeder(); f.stay(1000, 50);
  assert.deepEqual(dirs(f.stay(450, 10)), ['knuckle']);              // still for 350 ms at the last of these samples, not before
  assert.deepEqual(dirs(f.stay(50, 50)), ['tip']);
});
test('one direction dominates each made-up block, left and right are opposite ends of the finger, and a quick flick goes across it', () => {
  const c = all({ frames, blocks: made.blocks });
  oneDirectionEach(c); flicksGoAcross(c.flick);
});
test('a still thumb fires nothing', () => {
  const joy = new ThumbJoystick(); let fired = 0;
  for (let t = 0; t < 5000; t += 50) if (joy.sample(t, 0.05 + 0.002 * Math.sin(t / 300), 0.01 + 0.001 * Math.cos(t / 200), 0.03)) fired++;
  assert.equal(fired, 0);
});
test('recorded strokes: one direction dominates each block, left and right are opposite ends of the finger, and a quick flick goes across it', { skip: noRecording }, () => {
  const c = all(recorded('joystick'));
  oneDirectionEach(c); flicksGoAcross(c.flick);
});
