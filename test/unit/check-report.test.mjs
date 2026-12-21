import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerFrame, handAngles, summarise, formatReport, percentile } from '../../test/embodied/check-report.mjs';
import { checkSteps } from '../../shared/check-steps.js';

// A synthetic left hand, palm down, fingers pointing along -z, the thumb on the +x side. The index finger's first joint
// is at z = -0.09 and its tip at z = -0.16, so a thumb tip at z = -0.09 - a lies `a` metres along the finger.
function leftHand(along, { pitchDeg = 0 } = {}) {
  const J = new Array(75).fill(0);
  const set = (i, p) => { J[3 * i] = p[0]; J[3 * i + 1] = p[1]; J[3 * i + 2] = p[2]; };
  for (let i = 0; i < 25; i++) set(i, [0, 0, -0.05]);                 // the joints the report does not read sit in the palm
  set(0, [0, 0, 0]);                       // wrist
  set(4, [0.03, -0.01, -0.09 - along]);    // thumb tip: 1 cm to the side of the index finger, 1 cm below it
  set(5, [0.02, 0, -0.04]);                // index metacarpal
  set(6, [0.02, 0, -0.09]);                // index proximal
  set(9, [0.02, 0, -0.16]);                // index tip
  set(11, [0, 0, -0.09]);                  // middle proximal
  set(20, [-0.03, 0, -0.04]);              // pinky metacarpal
  if (pitchDeg) {                          // the whole hand turned about the wrist's x axis, fingers up for positive angles
    const c = Math.cos((pitchDeg * Math.PI) / 180), s = Math.sin((pitchDeg * Math.PI) / 180);
    for (let i = 0; i < 25; i++) { const y = J[3 * i + 1], z = J[3 * i + 2]; J[3 * i + 1] = y * c - z * s; J[3 * i + 2] = y * s + z * c; }
  }
  return J;
}

test('the finger frame reads the thumb along the index finger, and the angles read a hand tilted up', () => {
  const ff = fingerFrame(leftHand(0.03), 'left');
  assert.ok(Math.abs(ff.along - 0.03) < 1e-9, `along ${ff.along}`);
  assert.ok(Math.abs(Math.abs(ff.across) - 0.01) < 1e-9, `across ${ff.across}`);      // 1 cm to the side of the index finger
  assert.ok(Math.abs(ff.off - Math.hypot(0.01, 0.01)) < 1e-9, `off ${ff.off}`);        // and 1 cm below it
  assert.ok(fingerFrame(leftHand(-0.02), 'left').along < 0);
  const flat = handAngles(leftHand(0)), up = handAngles(leftHand(0, { pitchDeg: 30 }));
  assert.ok(Math.abs(flat.pitch) < 1e-6 && Math.abs(flat.roll) < 1e-6);
  assert.ok(Math.abs(up.pitch - 30) < 1e-6, `pitch ${up.pitch}`);
  assert.equal(percentile([3, 1, 2], 0.5), 2);
  assert.equal(percentile([0, 10], 0.1), 1);
});

test('the summary takes the last 2.5 s of each hold, counts tracked frames, and says which way the turn went', () => {
  const steps = checkSteps(), at = (kind, hand) => steps.findIndex((s) => s.kind === kind && s.hand === hand);
  const frames = [];
  let t = 0;
  // 20 frames a second; `value(ms)` is the thumb's position along the finger at that point in the step, null when untracked
  const step = (i, ms, value) => { for (let k = 0; k < ms / 50; k++, t += 50) { const v = value(k * 50); frames.push({ t, step: i, prompt: steps[i].text, hand: steps[i].hand, phase: steps[i].phase, head: [0, 1.2, 0, 0, 0, 0, 1], l: v == null ? null : leftHand(v), r: null }); } };
  step(at('rest', 'left'), 4000, (ms) => (ms < 1000 ? null : 0.0));                  // a quarter of the rest untracked
  step(at('tip', 'left'), 4000, (ms) => (ms < 1500 ? 0.10 : 0.03));                  // getting there; only the last 2.5 s counts
  step(at('knuckle', 'left'), 4000, () => -0.02);
  step(at('turn-right', 'left'), 4000, () => -0.015);
  step(at('turn-left', 'left'), 4000, () => 0.025);
  frames.push({ t, step: steps.length - 1, prompt: steps.at(-1).text, hand: null, phase: 'done', head: [0, 1.2, 0, 0, 0, 0, 1], l: null, r: null });

  const s = summarise(frames);
  const rest = s.get('left', 'rest'), tip = s.get('left', 'tip'), knuckle = s.get('left', 'knuckle');
  assert.equal(rest.frames, 80);
  assert.equal(rest.tracked, 0.75);
  assert.ok(Math.abs(rest.along.median) < 1e-9);
  assert.equal(tip.along.n, 50);                                         // 2.5 s at 20 a second
  assert.ok(Math.abs(tip.along.median - 0.03) < 1e-9, `tip median ${tip.along.median}`);
  assert.ok(Math.abs(tip.along.p90 - 0.03) < 1e-9, 'the 1.5 s of getting there are left out');
  assert.ok(knuckle.along.median < rest.along.median && tip.along.median > rest.along.median);
  assert.deepEqual(s.turns, { 'turn-right': 'knuckle', 'turn-left': 'tip' });
  const text = formatReport(s);
  assert.match(text, /turn right = toward the knuckle/);
  assert.match(text, /turn left = toward the tip/);
  assert.match(text, /^left\s+tip\s+80\s+100%/m);
});
