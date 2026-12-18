import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTrace, readersOver, noteStretches, metaMoves } from '../embodied/thumb-over-traces.mjs';

// The measurement tool itself, on the two recorded thumb fixtures of 21 Oct 2026 (the wearer's left hand, labelled
// blocks). The numbers it gives for the page's slide detector are what docs/FINDINGS.md cites.
const S3 = new URL('../fixtures/traces/2026-10-21-257866b7-quest3s-thumb.ndjson.gz', import.meta.url).pathname;
const Q2 = new URL('../fixtures/traces/2026-10-21-dd16d028-thumb.ndjson.gz', import.meta.url).pathname;
const over = (file, from, to) => { const { frames, layout } = loadTrace(file); const t0 = frames[0].t; return readersOver(frames, layout, 'left', { from: t0 + from * 1000, to: t0 + to * 1000 }); };

test('both fixture layouts load: the six-joint Quest 3S trace and the named-joint Quest 2 trace', () => {
  const a = loadTrace(S3), b = loadTrace(Q2);
  assert.equal(a.layout.thumbTip, 1); assert.equal(a.layout.pinkyMeta, 5); assert.ok(a.frames.length > 2000);
  assert.equal(b.layout.wrist, 0); assert.ok(b.layout.thumbTip >= 0 && b.layout.indexTip >= 0); assert.ok(b.frames.length > 10000);
});

test('the slide detector counts the tip block as about ten pushes, as the wearer performed them', () => {
  const r = over(S3, 6, 39);
  const pushes = r.ours.filter((e) => e.intent === 'push').length;
  assert.ok(pushes >= 9 && pushes <= 13, `tip block: ${pushes} pushes`);
});

test('the slide detector cannot tell the knuckle block from the tip block: about ten pushes there too, and no brake', () => {
  // The wearer slid toward the knuckle ten times (the stroke that means brake or back up); the detector keys on the rise
  // above the running minimum, which the slow return of each knuckle stroke makes as well. Measured 18 Dec 2026.
  const r = over(S3, 39, 66);
  const pushes = r.ours.filter((e) => e.intent === 'push').length, brakes = r.ours.filter((e) => e.intent === 'brake').length;
  assert.ok(pushes >= 8 && pushes <= 13, `knuckle block: ${pushes} pushes`);
  assert.equal(brakes, 0, `knuckle block: ${brakes} brakes`);
});

test('in the stretch without thumb strokes (pinch attempts and the wrist microphone) both readers fire on a hand doing something else', () => {
  // 30 s in which the wearer pinched and raised the wrist microphone and made no thumb stroke: the slide detector gives
  // five pushes (ten a minute) and the joystick ten excursions. Measured 18 Dec 2026 with the page's own off-axis distance.
  const r = over(S3, 120, 150);
  assert.ok(r.ours.length >= 3 && r.ours.length <= 8, `slide detector fired ${r.ours.length} times`);
  assert.ok(r.ours.every((e) => e.intent === 'push'), 'every fire a push');
  assert.ok(r.joystick.length >= 5, `joystick fired ${r.joystick.length} times`);
});

test('note stretches pair starts with ends, and the headset labels move as the page would act on them', () => {
  const ev = [
    { kind: 'record:start', t: 1000 }, { kind: 'record:end', t: 5000 }, { kind: 'record:start', t: 9000 },
    { kind: 'input:microgesture', t: 2000, data: { hand: 'left', gesture: 'swipe-backward' } },   // across: none
    { kind: 'input:microgesture', t: 2500, data: { hand: 'left', gesture: 'swipe-right' } },      // push
    { kind: 'input:microgesture', t: 2900, data: { hand: 'left', gesture: 'swipe-left' } },       // brake 400 ms after a push: the return stroke
    { kind: 'input:microgesture', t: 4500, data: { hand: 'left', gesture: 'swipe-left' } },       // brake, 2 s later: a move
    { kind: 'input:microgesture', t: 4600, data: { hand: 'right', gesture: 'swipe-left' } },      // the other hand: its own history
  ];
  assert.deepEqual(noteStretches(ev), [[1000, 5000], [9000, Infinity]]);
  assert.deepEqual(metaMoves(ev).map((m) => [m.intent, m.moved]), [['none', false], ['push', true], ['brake', false], ['brake', true], ['turn-right', true]]);
});
