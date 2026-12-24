// The thumb in the index finger's frame (thumbInFingerFrame), over traces of thumb strokes.
// The traces are made up by test/fixtures/make-thumb-traces.mjs: no person and no headset made them. They show that the
// arithmetic finds the strokes the script put there. They prove nothing about a real headset or a real hand.
// With GLOSSY_TEST_TRACES set, the last test runs over a recorded trace kept outside the repository (README, "Testing").
// Run: node --test test/unit/thumb-finger-frame.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { slidesTrace, joystickTrace } from '../fixtures/make-thumb-traces.mjs';
import { thumbInFingerFrame } from '../../shared/thumb-joystick.js';
import { framesOf, within, recorded, noRecording } from '../fixtures/read-traces.mjs';

const made = slidesTrace(), frames = framesOf(made.text);
const series = (name) => within(frames, made.blocks[name]);
// Strokes: full swings of the thumb. The series crosses its midline with hysteresis (`band` either side); one stroke =
// one excursion to the far side and back.
const strokes = (xs, band) => {
  const mid = (Math.max(...xs) + Math.min(...xs)) / 2;
  let n = 0, high = xs[0] > mid;
  for (const x of xs) {
    if (!high && x > mid + band) { high = true; n++; }
    else if (high && x < mid - band) high = false;
  }
  return n;
};
const span = (xs) => Math.max(...xs) - Math.min(...xs);
const quantile = (xs, p) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * p)];
const middle90 = (xs) => quantile(xs, 0.95) - quantile(xs, 0.05);
/** Mean speed of the frames that move toward the tip and of those that move toward the knuckle, in m/s. */
const speeds = (s) => {
  const up = [], down = [];
  for (let i = 1; i < s.length; i++) { const v = (s[i].along - s[i - 1].along) / ((s[i].t - s[i - 1].t) / 1000); if (!Number.isFinite(v) || Math.abs(v) < 0.005) continue; (v > 0 ? up : down).push(Math.abs(v)); }
  const mean = (a) => a.reduce((m, x) => m + x, 0) / a.length;
  return { tipward: mean(up), knuckleward: mean(down) };
};

// What holds for a trace of these four blocks, whoever or whatever made it.
function everyFrameReads(name, s, least) {
  assert.ok(s.length > least, `${name}: ${s.length} frames`);
  const seen = s.filter((x) => Number.isFinite(x.along)).length;
  assert.equal(seen, s.length, `${name}: thumb visible in ${seen}/${s.length} frames`);
  const near = s.filter((x) => x.off <= 0.10).length;
  assert.equal(near, s.length, `${name}: thumb within 10 cm of the finger in ${near}/${s.length} frames`);
}
function slowOutFastBack(tip, knuckle) {
  // In the tip block the thumb creeps toward the tip and snaps back toward the knuckle; in the knuckle block the reverse.
  const t = speeds(tip), k = speeds(knuckle);
  assert.ok(t.knuckleward > 1.5 * t.tipward, `tip block: out ${t.tipward.toFixed(3)} m/s vs back ${t.knuckleward.toFixed(3)} m/s`);
  assert.ok(k.tipward > 1.5 * k.knuckleward, `knuckle block: out ${k.knuckleward.toFixed(3)} m/s vs back ${k.tipward.toFixed(3)} m/s`);
}
function acrossAwayIsLarger(away, toward) {
  const a = middle90(away.map((x) => x.across)), t = middle90(toward.map((x) => x.across));
  assert.ok(a > 0.02, `across away from the palm: 5–95 % range ${(a * 100).toFixed(1)} cm`);
  assert.ok(t < a, `across toward the palm: ${(t * 100).toFixed(1)} cm, away ${(a * 100).toFixed(1)} cm`);
}

test('the made-up traces say that they are made up, and are the same text on every machine', () => {
  for (const [name, trace, sha] of [['slides', made, 'ae720943cd752a2f'], ['joystick', joystickTrace(), 'c1e599b6ef5d96f3']]) {
    const first = JSON.parse(trace.text.slice(0, trace.text.indexOf('\n')));
    assert.ok(first.madeUp === true && /^Made up, not recorded/.test(first.about), `${name}: ${first.about}`);
    // A changed sum means a changed generator (then check the traces and write the new sum) or arithmetic that differs here.
    assert.equal(crypto.createHash('sha256').update(trace.text).digest('hex').slice(0, 16), sha, name);
  }
});

test('the thumb is read where the script put it, in every frame, however the hand is turned', () => {
  const seen = frames.map((f, i) => [f, made.thumb[i]]).filter(([f]) => f.seen);
  assert.equal(frames.length - seen.length, made.thumb.filter((x) => !x).length, 'frames without a hand');
  for (const axis of ['along', 'across']) {
    const wrong = seen.map(([f, put]) => Math.abs(f[axis] - put[axis]));
    assert.ok(quantile(wrong, 0.5) < 0.001 && Math.max(...wrong) < 0.005, `${axis}: off by ${(quantile(wrong, 0.5) * 1000).toFixed(2)} mm in the median, ${(Math.max(...wrong) * 1000).toFixed(2)} mm at most`);
  }
});

test('the same hand mirrored, as a right hand, reads the same along and off, and across the other way round', () => {
  const lines = made.text.trim().split('\n'), mirrored = lines.map((line, i) => { const f = JSON.parse(line); if (i && f.l) f.l = f.l.map((x, k) => (k % 3 ? x : -x)); return JSON.stringify(f); });
  const right = framesOf(mirrored.join('\n'), false);
  for (const [i, f] of frames.entries()) {
    if (!f.seen) continue;
    const g = right[i], wrong = Math.max(Math.abs(g.along - f.along), Math.abs(g.off - f.off), Math.abs(g.across + f.across));
    assert.ok(wrong < 1e-9, `frame ${i}: ${JSON.stringify(g)} against ${JSON.stringify(f)}`);
  }
});

test('off is the distance from the finger, across and above together', () => {
  // a flat left hand, the finger along -z: the thumb 30 mm across it and 40 mm above is 50 mm off
  const hand = { wrist: [0, 0, 0], indexMeta: [0.02, 0, -0.04], pinkyMeta: [-0.02, 0, -0.04], indexProx: [0.02, 0, -0.1], indexTip: [0.02, 0, -0.18] };
  const { along, across, off } = thumbInFingerFrame({ ...hand, thumbTip: [0.05, 0.04, -0.15] });
  assert.deepEqual([along, across, off].map((x) => Math.round(x * 1000)), [50, -30, 50]);
});

test('every frame of the made-up blocks gives a reading, with the thumb within 10 cm of the finger', () => {
  for (const name of Object.keys(made.blocks)) everyFrameReads(name, series(name), 450);
});

test('the made-up strokes can be counted, and have the length the script gave them', () => {
  for (const [name, axis] of [['tip', 'along'], ['knuckle', 'along'], ['acrossAway', 'across']]) {
    const xs = series(name).map((x) => x[axis]), want = made.blocks[name];
    assert.equal(strokes(xs, 0.015), want.strokes, `${name}: strokes`);
    // each stroke is up to 6 % longer or shorter than asked, and noise adds a few millimetres at the ends
    assert.ok(span(xs) > want[axis] * 0.98 && span(xs) < want[axis] * 1.06 + 0.006, `${name} spans ${span(xs)} m, asked for ${want[axis]}`);
  }
});

test('the made-up strokes are slow out and fast back, and the speeds show which way is out', () => slowOutFastBack(series('tip'), series('knuckle')));

test('across the finger, made-up strokes half hidden by the finger read smaller than those in full view', () => acrossAwayIsLarger(series('acrossAway'), series('acrossToward')));

test('recorded slides: every frame reads, the strokes can be counted, slow out and fast back, across away larger than toward', { skip: noRecording }, () => {
  const r = recorded('slides'), block = (name) => within(r.frames, r.blocks[name]);
  for (const name of Object.keys(r.blocks)) everyFrameReads(name, block(name), 400);
  for (const name of ['tip', 'knuckle']) {
    const xs = block(name).map((x) => x.along), [least, most] = r.strokes[name], n = strokes(xs, 0.015);
    assert.ok(span(xs) > 0.06 && span(xs) < 0.12, `${name} block spans ${span(xs)} m`);
    assert.ok(n >= least && n <= most, `${name} block: ${n} strokes, performed ${least} to ${most}`);
  }
  slowOutFastBack(block('tip'), block('knuckle'));
  acrossAwayIsLarger(block('acrossAway'), block('acrossToward'));
});
