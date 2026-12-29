import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HeadsetOff } from '../../shared/headset-off.js';

const DESK = { x: 0.2, y: 1.15, z: 0.4 };
const moved = (m) => ({ ...DESK, x: DESK.x + m });
/** A headset read 50 times a second: run(ms, what) feeds frames for that long and returns the state after the last one. */
function headset(head = DESK) {
  const rule = new HeadsetOff();
  let now = 1000;
  const frame = (what = {}) => rule.read({ now, wall: 5e9 + now }, { head, hand: false, speech: false, ...what });
  frame();
  return {
    rule,
    run(ms, what) { for (const end = now + ms; now < end;) { now += 20; frame(typeof what === 'function' ? what(now) : what); } return rule.state; },
    sleep(ms, wall = ms) { now += ms; return rule.read({ now, wall: 5e9 + now + wall - ms }, { head, hand: false, speech: false }); },
    idle(ms) { for (const end = now + ms; now < end;) { now += 1000; rule.idle({ now, wall: 5e9 + now }); } return rule.state; },
    hide(on) { rule.setHidden(on, now); return rule.state; },
  };
}

test('a still head with no hand and no speech is paused after 10 s, and not before', () => {
  const h = headset();
  assert.equal(h.run(9980), 'worn');
  assert.equal(h.run(20), 'paused');
  assert.equal(h.rule.why, 'still');
});
test('a position that wanders by 2 mm does not count as movement', () => {
  const wander = (now) => ({ head: { x: DESK.x + 0.001 * Math.sin(now / 700), y: DESK.y + 0.001 * Math.cos(now / 900), z: DESK.z } });
  assert.equal(headset().run(10_100, wander), 'paused');
});
test('a head that moves 14 mm in 10 s is a living one', () => {
  assert.equal(headset().run(300_000, (now) => ({ head: moved(0.007 * Math.sin((now / 10_000) * Math.PI)) })), 'worn');
});
test('a hand seen on one frame starts the 10 s anew', () => {
  const h = headset();
  h.run(8000); h.run(20, { hand: true });
  assert.equal(h.run(9980), 'worn');
  assert.equal(h.run(20), 'paused');
});
test('speech prevents the pause at 10 s, and the 10 s run from its last frame', () => {
  const h = headset();
  h.run(8000);
  assert.equal(h.run(20_000, { speech: true }), 'worn');         // a remark that runs is speech on every frame of it, its own pauses too
  assert.equal(h.run(9980), 'worn');
  assert.equal(h.run(20), 'paused');
});
test('a head that is still for 60 s with no hand is paused whatever is heard, and ended 60 s later', () => {
  const h = headset();
  assert.equal(h.run(59_980, { speech: true }), 'worn');
  assert.equal(h.run(20, { speech: true }), 'paused');
  assert.equal(h.run(59_980, { speech: true }), 'paused');       // speech does not make it go on
  assert.equal(h.run(20, { speech: true }), 'ended');
});
test('a hand and a movement start the 60 s anew too', () => {
  for (const sign of [{ hand: true }, { head: moved(0.01) }]) {
    const h = headset();
    h.run(50_000, { speech: true }); h.run(20, { speech: true, ...sign });
    assert.equal(h.run(50_000, { speech: true }), 'worn');
  }
});
test('from the pause it goes on when a hand is tracked', () => {
  const h = headset();
  h.run(10_000);
  assert.equal(h.run(20, { hand: true }), 'worn');
  assert.equal(h.rule.back, 'hand');
  assert.equal(h.run(9980), 'worn');                             // and has its whole 10 s again
});
test('from the pause it goes on when the head is more than 2 cm from where it rested, and not at 1.9 cm', () => {
  const h = headset();
  h.run(10_000);
  assert.equal(h.run(1000, { head: moved(0.019) }), 'paused');
  assert.equal(h.run(20, { head: moved(0.021) }), 'worn');
  assert.equal(h.rule.back, 'moved');
});
test('60 s paused in one stretch ends it, and nothing brings it back but a new session', () => {
  const h = headset();
  h.run(10_000);
  assert.equal(h.run(59_980), 'paused');
  assert.equal(h.run(20), 'ended');
  assert.equal(h.run(1000, { hand: true, head: moved(1) }), 'ended');
  h.rule.begin();
  assert.equal(h.run(20), 'worn');
});
test('two pauses do not add up', () => {
  const h = headset();
  h.run(50_000); h.run(20, { hand: true });
  assert.equal(h.run(60_000), 'paused');
});
test('the first frame after more than 5 s without one is ended, also with a hand on it, from worn and from paused', () => {
  assert.equal(headset().sleep(5000), 'worn');
  for (const before of [100, 10_000]) {
    const h = headset();
    h.run(before);
    assert.equal(h.sleep(5001), 'ended');
    assert.equal(h.rule.why, 'gap');
  }
});
test('a gap counts by the time of day when the page clock stood still', () => {
  assert.equal(headset().sleep(20, 60_000), 'ended');
});
test('while no frame comes a timer pauses after 5 s and ends 60 s later, and the next frame records nothing', () => {
  const h = headset();
  assert.equal(h.idle(5000), 'worn');
  assert.equal(h.idle(1000), 'paused');
  assert.equal(h.rule.why, 'gap');
  assert.equal(h.sleep(20), 'ended');
  const long = headset();
  assert.equal(long.idle(65_000), 'paused');
  assert.equal(long.idle(1000), 'ended');
});
test('hidden with no frame, as the WebXR standard has it: shown again after 3 s it goes on, after 6 s the first frame ends it', () => {
  const h = headset();
  assert.equal(h.hide(true), 'paused');
  assert.equal(h.idle(3000), 'paused');
  h.hide(false);
  assert.equal(h.sleep(20), 'worn');
  assert.equal(h.rule.back, 'visible');
  h.hide(true);
  assert.equal(h.idle(6000), 'paused');
  h.hide(false);
  assert.equal(h.sleep(20), 'ended');
  assert.equal(h.rule.why, 'gap');
});
test('hidden on a headset that goes on sending frames: paused at once, a hand or a movement does not end that, and it goes on at the first frame when shown again', () => {
  const h = headset();
  assert.equal(h.hide(true), 'paused');
  assert.equal(h.rule.why, 'hidden');
  assert.equal(h.run(1000, { hand: true, head: moved(0.5) }), 'paused');
  assert.equal(h.hide(false), 'paused');
  assert.equal(h.run(20), 'worn');
  assert.equal(h.rule.back, 'visible');
  h.hide(true);
  assert.equal(h.run(60_000), 'ended');
});
test('a headset on a desk that is hidden and shown again stays paused: that is no act of a wearer', () => {
  const h = headset();
  h.run(10_000); h.hide(true); h.run(1000); h.hide(false);
  assert.equal(h.run(1000), 'paused');
});
