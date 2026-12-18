import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectOf, judge, nextAttempt, ATTEMPTS, TRIES_EACH } from '../embodied/naive-actor.mjs';
import { handJoints, strokeFrames } from '../fixtures/make-thumb-clips.mjs';
import { thumbInFingerFrame } from '../../shared/thumb-joystick.js';

const rad = Math.PI / 180;
test('the effect of an attempt is read along the facing: a rig that went backward along its own -z reads as negative forward, and a yaw drop as a right turn', () => {
  // facing 30 degrees: -z turned by 30 is (-sin 30, -cos 30)
  const before = [0, 0, 0, 30 * rad], after = [0.5 * Math.sin(30 * rad), 0, 0.5 * Math.cos(30 * rad), 0 * rad];   // 0.5 m straight back, turned to yaw 0
  const e = effectOf(before, after, 30);
  assert.ok(Math.abs(e.forward + 0.5) < 0.01, `forward ${e.forward}`);
  assert.ok(Math.abs(e.left) < 0.01, `left ${e.left}`);
  assert.equal(e.turn, -30);
  assert.equal(judge('back', e), 'yes');
  assert.equal(judge('forward', e), 'wrong way');
  assert.equal(judge('turn-right', e), 'yes');
  assert.equal(judge('turn-left', e), 'wrong way');
  assert.equal(judge('back', effectOf(before, before, 30)), 'nothing');
  // a sideways move is the wrong way for back and forward, not nothing
  assert.equal(judge('back', effectOf([0, 0, 0, 0], [0.5, 0, 0, 0], 0)), 'wrong way');
  // away from a thing: farther from it is yes, toward it is wrong way, with or without a facing
  const thing = [0, -1];
  assert.equal(judge('away', effectOf([0, 0, 0, 0], [0, 0, 0.5, 0], 0, thing)), 'yes');
  assert.equal(judge('away', effectOf([0, 0, 0, 0], [0, 0, -0.5, 0], 0, thing)), 'wrong way');
  assert.equal(judge('away', effectOf([0, 0, 0, 0], [0, 0, 0.5, 0], 0)), 'yes', 'without a thing, backing up counts as away');
});

test('the actor tries attempts in order of naturalness, drops one that did nothing twice or went the wrong way once, and repeats what worked', () => {
  const all = ATTEMPTS.back;
  assert.equal(nextAttempt('back', [], all), all[0]);
  const twice = [{ attempt: all[0], verdict: 'nothing' }, { attempt: all[0], verdict: 'nothing' }];
  assert.equal(nextAttempt('back', twice.slice(0, TRIES_EACH - 1), all), all[0], 'tried again once');
  assert.equal(nextAttempt('back', twice, all), all[1], 'dropped after two nothings');
  assert.equal(nextAttempt('back', [...twice, { attempt: all[1], verdict: 'wrong way' }], all), all[2], 'dropped after one wrong way');
  assert.equal(nextAttempt('back', [...twice, { attempt: all[1], verdict: 'yes' }], all), all[1], 'repeats what worked');
  assert.equal(nextAttempt('back', [...twice, { attempt: all[1], verdict: 'yes' }, { attempt: all[1], verdict: 'nothing' }], all), all[2], 'an attempt that worked and then stopped is dropped, not repeated');
  assert.equal(nextAttempt('back', [], [all[3]]), all[3], 'only what the library has');
  assert.equal(nextAttempt('back', [{ attempt: all[3], verdict: 'wrong way' }], [all[3]]), null, 'nothing left');
});

test('the drawn hand rests its thumb near the index finger on both sides, and a stroke moves it about 4 cm along the finger', () => {
  const L = { wrist: 0, thumbTip: 4, indexMeta: 5, indexProx: 6, indexTip: 9, pinkyMeta: 20 };
  const pick = (a, i) => [a[3 * i], a[3 * i + 1], a[3 * i + 2]];
  const frame = (J, side) => thumbInFingerFrame({ wrist: pick(J, L.wrist), indexMeta: pick(J, L.indexMeta), indexProx: pick(J, L.indexProx), indexTip: pick(J, L.indexTip), pinkyMeta: pick(J, L.pinkyMeta), thumbTip: pick(J, L.thumbTip) }, side === 'left');
  for (const side of ['right', 'left']) {
    const f = strokeFrames(side, 'thumb-toward-tip'), key = side === 'left' ? 'l' : 'r';
    const rest = frame(f[0][key], side), peak = frame(f[20][key], side);   // frame 20 is at 1.0 s, the top of the stroke
    assert.ok(rest.off < 0.03, `${side} thumb rests ${rest.off.toFixed(3)} m off the finger`);
    assert.ok(peak.along - rest.along > 0.035 && peak.along - rest.along < 0.055, `${side} stroke ${(peak.along - rest.along).toFixed(3)} m along`);
    assert.equal(handJoints(side).length, 75);
  }
});
