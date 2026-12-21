import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ThumbHold, HandHold, HOLD } from '../../shared/thumb-hold.js';
import { thumbInFingerFrame } from '../../shared/thumb-joystick.js';

// A thumb at 90 samples a second. Positions in millimetres; the reader takes metres.
const MS = 1000 / 90, mm = (x) => x / 1000;
function feeder(opts) {
  const r = new ThumbHold(opts); let t = 1000, at = { along: 50, across: 20, off: 45 }, out = null;
  const step = () => { t += MS; out = r.sample(t, mm(at.along), mm(at.across), mm(at.off)); return out; };
  return {
    r,
    get t() { return t; },
    /** stay at `to` (or where the thumb is) for `ms` */
    hold(ms, to = {}) { at = { ...at, ...to }; const cmds = []; for (let e = 0; e < ms; e += MS) cmds.push(step().cmd); return { last: out, cmds }; },
    /** move in a straight line to `to` over `ms` */
    move(to, ms) { const from = { ...at }; const n = Math.max(1, Math.round(ms / MS)); for (let i = 1; i <= n; i++) { at = { ...from }; for (const k of Object.keys(to)) at[k] = from[k] + ((to[k] - from[k]) * i) / n; step(); } return out; },
    skip(ms) { t += ms; },
  };
}
const restMm = (o) => ({ along: Math.round(o.rest.along * 1000), across: Math.round(o.rest.across * 1000) });

test('the rest is taken from the first 400 ms of a still thumb, not before, and not while it moves', () => {
  const f = feeder({ hand: 'right' });
  f.move({ along: 57 }, 150);                          // moving: no rest yet
  assert.equal(f.r.rest, null);
  const a = f.hold(300);
  assert.equal(a.last.rest, null, 'under 400 ms of stillness');
  const b = f.hold(300);
  assert.deepEqual(restMm(b.last), { along: 57, across: 20 });
  assert.equal(b.last.cmd, 'none');
});

test('the rest follows a still thumb inside the dead zone with a time constant of about a second, and not outside it', () => {
  const f = feeder({ hand: 'right' });
  f.hold(800);
  f.move({ along: 58, across: 28 }, 150);              // 8 mm along and 8 across: inside the dead zone
  const one = f.hold(1000).last;                       // after about one time constant most of the way
  assert.ok(one.rest.along > mm(54) && one.rest.along < mm(57), `along rest ${one.rest.along}`);
  const later = f.hold(4000).last;
  assert.deepEqual(restMm(later), { along: 58, across: 28 });
  // outside the dead zone (13 mm toward the knuckle, not a command) the rest stays where it was
  f.move({ along: 45 }, 150);
  const out = f.hold(2000).last;
  assert.deepEqual(restMm(out), { along: 58, across: 28 });
  assert.equal(out.cmd, 'none');
});

test('the dead zone: 12 mm along and 15 mm across read nothing', () => {
  const f = feeder({ hand: 'right' });
  f.hold(800);
  for (const to of [{ along: 62 }, { along: 38 }, { across: 35 }, { across: 5 }]) {
    f.move(to, 200);
    assert.ok(f.hold(1500).cmds.every((c) => c === 'none'), JSON.stringify(to));
    f.move({ along: 50, across: 20 }, 200); f.hold(1500);
  }
});

// The forward gate is at the dead zone's edge by default (12 mm since 21 Dec 2026). The tests of a gate beyond the dead
// zone, and of what happens between the two, run with the earlier 15 mm gate as an option.
const GATE15 = { hand: 'right', fwdOn: 0.015 };
test('forward: toward the tip past the gate, amount 0 at the gate rising to 1 at full deflection', () => {
  assert.equal(HOLD.fwdOn, HOLD.deadAlong);
  const f = feeder(GATE15), fwdOn = GATE15.fwdOn;
  f.hold(800);
  f.move({ along: 50 + HOLD.deadAlong * 1000 + 2 }, 200);   // past the dead zone (where the rest would follow), short of the gate
  assert.ok(HOLD.deadAlong * 1000 + 2 < fwdOn * 1000);
  assert.equal(f.hold(1000).last.cmd, 'none', 'short of the gate');
  f.move({ along: 50 + (fwdOn + HOLD.fwdFull) * 500 }, 100);   // halfway between gate and full
  const half = f.hold(500).last;
  assert.equal(half.cmd, 'forward');
  assert.ok(Math.abs(half.amount - 0.5) < 0.02, `amount ${half.amount}`);
  f.move({ along: 50 + HOLD.fwdFull * 1000 + 10 }, 100);
  assert.equal(f.hold(300).last.amount, 1);
});

test('back has two routes: drawn back and tucked toward the palm, or drawn back deep; drawn back alone is not back', () => {
  // tuck: 15 mm back (past the 12 mm gate) and 22 mm toward the palm, which is -across on the right hand
  let f = feeder({ hand: 'right' }); f.hold(800);
  f.move({ along: 35, across: -2 }, 200);
  let o = f.hold(500).last;
  assert.equal(o.cmd, 'back');
  assert.ok(o.amount > 0 && o.amount < 0.2, `just past the gate: ${o.amount}`);
  f.move({ along: 50 - HOLD.backFull * 1000 - 5 }, 200);
  assert.equal(f.hold(300).last.amount, 1);
  // drawn back 15 mm without the tuck: nothing
  f = feeder({ hand: 'right' }); f.hold(800);
  f.move({ along: 35 }, 200);
  assert.ok(f.hold(1500).cmds.every((c) => c === 'none'));
  // deep: 28 mm back, across unchanged
  f = feeder({ hand: 'right' }); f.hold(800);
  f.move({ along: 22 }, 200);
  o = f.hold(500).last;
  assert.equal(o.cmd, 'back');
  // deep but gone away from the palm (+across on the right hand), as a hand tilted back does: nothing
  f = feeder({ hand: 'right' }); f.hold(800);
  f.move({ along: 22, across: 32 }, 200);
  assert.ok(f.hold(1500).cmds.every((c) => c === 'none'));
});

test('a command begins only after its gate has held for the onset time, so a wind-up through the other end is not read', () => {
  const f = feeder({ hand: 'right' }); f.hold(800);
  f.move({ along: 20 }, 60);                          // a dip 30 mm toward the knuckle for 100 ms on the way to the tip
  const dip = f.hold(100).cmds;
  f.move({ along: 75 }, 80);
  const tip = f.hold(800).cmds;
  assert.ok(!dip.includes('back') && !tip.includes('back'), 'the dip read as back');
  assert.equal(tip.at(-1), 'forward');
});

test('hysteresis: a command holds between the gate and the dead zone and releases 150 ms after the thumb is back inside', () => {
  const f = feeder({ hand: 'right' }); f.hold(800);
  f.move({ along: 80 }, 150); assert.equal(f.hold(400).last.cmd, 'forward');
  f.move({ along: 64 }, 100);                         // 14 mm: under the gate, outside the dead zone
  assert.ok(f.hold(500).cmds.every((c) => c === 'forward'));
  f.move({ along: 52 }, MS);                          // inside, in one frame
  const back = f.hold(300).cmds;
  const n = back.indexOf('none') + 1;                  // frames after the first one inside
  assert.ok(n > 1, 'released at once');
  assert.ok(n * MS >= HOLD.releaseMs && n * MS <= HOLD.releaseMs + 2 * MS, `released after ${Math.round(n * MS)} ms`);
});

test('a thumb over 80 mm from the finger is skipped: the command holds for 200 ms, then none', () => {
  const f = feeder({ hand: 'right' }); f.hold(800, { off: 60 });   // a 60 mm rest is read
  assert.notEqual(f.r.rest, null);
  f.move({ along: 80 }, 150); assert.equal(f.hold(400).last.cmd, 'forward');
  const far = f.hold(400, { off: 85 }).cmds;
  const n = far.indexOf('none');
  assert.ok(n * MS >= HOLD.offHoldMs - MS && n * MS <= HOLD.offHoldMs + 2 * MS, `held ${Math.round(n * MS)} ms`);
  // a rest is never taken from samples over 80 mm off
  const g = feeder({ hand: 'right' }); g.hold(1000, { off: 85 });
  assert.equal(g.r.rest, null);
});

test('left hand, along reader: toward the tip turns right, toward the knuckle turns left', () => {
  const f = feeder({ hand: 'left', turn: 'along' }); f.hold(800, { along: 40, across: -20 });
  f.move({ along: 40 + HOLD.turnRightOn * 1000 + 8 }, 150); assert.equal(f.hold(1800).last.cmd, 'turn-right');
  f.move({ along: 40 }, 150); assert.equal(f.hold(1800).last.cmd, 'none');
  f.move({ along: 40 - HOLD.turnLeftOn * 1000 - 4 }, 150); assert.equal(f.hold(1800).last.cmd, 'turn-left');
  f.move({ along: 40 }, 150); f.hold(1800);
  f.move({ across: 25 }, 150); assert.equal(f.hold(1800).last.cmd, 'none', 'across means nothing to the along reader');
});

test('left hand, across reader: across the finger either way turns right, across with the thumb drawn back turns left', () => {
  const f = feeder({ hand: 'left', turn: 'across' }); f.hold(800, { along: 40, across: -20 });
  f.move({ across: 25 }, 200); assert.equal(f.hold(1800).last.cmd, 'turn-right', 'across toward the palm');
  f.move({ across: -20 }, 200); f.hold(1800);
  f.move({ across: -50 }, 200); assert.equal(f.hold(1800).last.cmd, 'turn-right', 'across away from the palm');
  f.move({ across: -20 }, 200); f.hold(1800);
  f.move({ along: 20, across: 20 }, 200); assert.equal(f.hold(1800).last.cmd, 'turn-left');
  f.move({ along: 40, across: -20 }, 200); f.hold(1800);
  f.move({ along: 70 }, 200); assert.equal(f.hold(1800).last.cmd, 'none', 'toward the tip means nothing to the across reader');
});

// Two hands built as mirror images, palms down, fingers pointing along -z, in metres: the right hand's thumb side is -x,
// the left hand's +x. "Toward the palm" is toward the middle finger, so -x... on the left hand +x is the thumb side and
// the middle finger lies toward -x; on the right hand it lies toward +x.
function hand(side, thumb) {
  const s = side === 'right' ? -1 : 1;   // x of the thumb side
  const J = { wrist: [0, 0, 0], indexMeta: [s * 0.02, 0, -0.02], pinkyMeta: [-s * 0.03, 0, -0.02], indexProx: [s * 0.025, 0, -0.09], indexTip: [s * 0.025, 0, -0.17] };
  return { ...J, thumbTip: [s * 0.025 + s * thumb.side, 0.03, -0.09 - thumb.along] };   // thumb.side: metres toward the thumb side of the index finger
}
test('toward the palm reads the same on both hands: -across on the right, +across on the left, palm-positive deflection on both', () => {
  for (const side of ['right', 'left']) {
    const at = (thumb) => thumbInFingerFrame(hand(side, thumb), side === 'left');
    const rest = at({ along: 0.035, side: 0.02 }), tucked = at({ along: 0.035, side: -0.01 });   // 30 mm toward the middle finger
    const raw = tucked.across - rest.across;
    assert.ok(side === 'right' ? raw < -0.025 : raw > 0.025, `${side}: raw across change ${raw}`);
    const r = new ThumbHold({ hand: side }); let t = 0, o;
    for (let i = 0; i < 90; i++) o = r.sample((t += MS), rest.along, rest.across, 0.04);
    for (let i = 0; i < 30; i++) o = r.sample((t += MS), tucked.along, tucked.across, 0.04);
    assert.ok(o.deflection.across > 0.025, `${side}: deflection ${o.deflection.across}`);
  }
  // and the right hand's tuck plus a draw back reads back, the wearer's own "back up"
  const back = thumbInFingerFrame(hand('right', { along: 0.015, side: -0.02 }), false), rest = thumbInFingerFrame(hand('right', { along: 0.035, side: 0.02 }), false);
  const r = new ThumbHold({ hand: 'right' }); let t = 0, o;
  for (let i = 0; i < 90; i++) o = r.sample((t += MS), rest.along, rest.across, 0.04);
  for (let i = 0; i < 60; i++) o = r.sample((t += MS), back.along, back.across, 0.04);
  assert.equal(o.cmd, 'back');
});

test('a tracking gap over 400 ms takes the rest again; a shorter one keeps it', () => {
  const f = feeder({ hand: 'right' }); f.hold(800);
  f.skip(300); f.hold(50, { along: 70 });            // outside the dead zone, so the rest does not follow
  assert.equal(restMm(f.r.reading()).along, 50, 'short gap: kept');
  f.skip(500);
  const right = f.hold(100, { along: 70 }).last;
  assert.equal(right.rest, null, 'long gap: taken again');
  assert.equal(right.cmd, 'none');
  assert.equal(f.hold(600).last.rest, null, 'not taken again while the thumb is parked outside the band of rests');
  assert.deepEqual(restMm(f.hold(600, { along: 56 }).last), { along: 56, across: 20 }, 'taken once it is still inside');
});

test('a command whose gate is no longer met ends when the thumb has stayed still between the gate and the dead zone', () => {
  const f = feeder(GATE15); f.hold(800);
  f.move({ along: 80 }, 150); assert.equal(f.hold(400).last.cmd, 'forward');
  f.move({ along: 63 }, 100);
  const cmds = f.hold(1600).cmds;
  assert.equal(cmds[0], 'forward');
  assert.equal(cmds.at(-1), 'none');
});

test('a command ends at once when the thumb goes past rest to the other end', () => {
  const f = feeder({ hand: 'right' }); f.hold(800);
  f.move({ along: 80 }, 150); assert.equal(f.hold(400).last.cmd, 'forward');
  f.move({ along: 36 }, 60);                          // 14 mm toward the knuckle, not back
  assert.equal(f.hold(MS).last.cmd, 'none');
});

test('with the stillness gate on, a thumb sweeping past the gate does not begin a command until it settles', () => {
  const f = feeder({ hand: 'right', onsetStillMs: 200 }); f.hold(800);
  f.move({ along: 90 }, 400);                         // 40 mm in 0.4 s: 10 cm/s, past the gate for most of it
  assert.equal(f.r.reading().cmd, 'none', 'began while moving');
  assert.equal(f.hold(400).last.cmd, 'forward');
});

test('with a 1.5 s turn onset the left hand lets a 1.2 s dip toward the knuckle pass; at the default 700 ms only a shorter one passes', () => {
  const short = feeder({ hand: 'left' }); short.hold(800, { along: 40, across: -20 });
  assert.equal(HOLD.turnOnsetMs, 700);
  short.move({ along: 15 }, 100);
  assert.ok(!short.hold(500).cmds.includes('turn-left'), 'a 0.5 s dip read as a turn left');
  const long = feeder({ hand: 'left' }); long.hold(800, { along: 40, across: -20 });
  long.move({ along: 15 }, 100);
  assert.ok(long.hold(1200).cmds.includes('turn-left'), 'the cost of 700 ms: the longest dip on the check is read');
  const f = feeder({ hand: 'left', turnOnsetMs: 1500 }); f.hold(800, { along: 40, across: -20 });
  f.move({ along: 15 }, 100);                         // the wind-up: 25 mm toward the knuckle, held 1.2 s, the longest on the check
  const dip = f.hold(1200).cmds;
  f.move({ along: 72 }, 150);
  const tip = f.hold(1800).cmds;
  assert.ok(!dip.includes('turn-left') && !tip.includes('turn-left'), 'the dip read as a turn left');
  assert.equal(tip.at(-1), 'turn-right');
});

test('held says whether the gate is met now, not only whether the command is still on', () => {
  const f = feeder(GATE15); f.hold(800);
  f.move({ along: 80 }, 150);
  let o = f.hold(400).last; assert.equal(o.cmd, 'forward'); assert.equal(o.held, true);
  f.move({ along: 63 }, 100);                         // between the dead zone and the gate: still on, asks for nothing
  o = f.hold(200).last; assert.equal(o.cmd, 'forward'); assert.equal(o.held, false); assert.equal(o.amount, 0);
});

test('a back hold begun by the tuck keeps its amount when the tuck relaxes', () => {
  const f = feeder({ hand: 'right' }); f.hold(800);
  f.move({ along: 30, across: -10 }, 200);            // 20 mm back, tucked 30 mm toward the palm
  const a = f.hold(400).last; assert.equal(a.cmd, 'back');
  f.move({ across: 5 }, 60);                          // the tuck relaxes to 15 mm, along unchanged
  const b = f.hold(200).last;
  assert.equal(b.cmd, 'back');
  assert.ok(Math.abs(b.amount - a.amount) < 0.01, `amount ${a.amount} -> ${b.amount}`);
});

// HandHold, the reader as the page feeds it: frames with whether the hand is tracked, its wrist and the thumb sample.
function handFeeder(opts) {
  const h = new HandHold(opts); let t = 1000; const cmds = [];
  const run = (ms, frame) => { for (let e = 0; e < ms; e += MS) { t += MS; cmds.push(h.feed(t, frame).cmd); } return h.reader.reading(); };
  return { h, cmds, run };
}
const at = (along, across, wrist = [0, 1.2, -0.3]) => ({ tracked: true, wrist, sample: { along: mm(along), across: mm(across), off: mm(45) } });

test('a hand whose wrist jumps over 3 cm takes its rest again at the new place, and the jump reads no command', () => {
  const f = handFeeder({ hand: 'left' });
  assert.deepEqual(restMm(f.run(800, at(36, -60))), { along: 36, across: -60 });   // a stale rest: another hand's pose
  const n = f.cmds.length;
  const o = f.run(1500, at(40, -20, [0.1, 1.25, -0.25]));                           // the real hand, 12 cm away, thumb 40 mm off the old rest
  assert.deepEqual(restMm(o), { along: 40, across: -20 });
  assert.ok(f.cmds.slice(n).every((c) => c === 'none'), `read ${[...new Set(f.cmds.slice(n))]}`);
});

test('a hand lost for a moment keeps its hold; one lost for over 400 ms takes its rest again, and the command ends', () => {
  const f = handFeeder({ hand: 'right' });
  f.run(800, at(50, 20));
  f.run(600, at(80, 20));
  assert.equal(f.cmds.at(-1), 'forward');
  f.run(200, { tracked: false });                                                    // 200 ms: a blink of the tracker
  f.run(100, at(80, 20));
  assert.equal(f.cmds.at(-1), 'forward', 'a 200 ms loss ended the hold');
  assert.equal(f.h.resets, 1);
  f.run(500, { tracked: false });                                                    // 500 ms: over the 400 ms gap
  const n = f.cmds.length;
  const o = f.run(1500, at(70, 20));                                                 // back, resting where the tip hold was
  assert.equal(o.rest, null);                                                        // outside the band of rests: no rest is taken there
  assert.ok(f.cmds.slice(n).every((c) => c === 'none'));
});

test('the thumb jumping over 3 cm with the wrist still is a move, not a reason to take the rest again', () => {
  const f = handFeeder({ hand: 'right' });
  f.run(800, at(50, 20));
  const o = f.run(600, at(90, 20));                                                  // 40 mm in one frame, as the tracker's steps do
  assert.equal(f.cmds.at(-1), 'forward');
  assert.equal(restMm(o).along, 50);
  assert.equal(f.h.resets, 1);                                                       // only the first appearance
});

// The band of rests (21 Dec 2026, in the headset): the rest followed the wearer's thumb to the ends of the finger, and
// then a relaxed thumb read as a command (left) or the tip was out of reach (right).
test('a thumb parked at 77 mm for 5 s does not take the rest above 58 mm, on either hand, and no first rest is taken outside the band', () => {
  for (const hand of ['right', 'left']) {
    const f = feeder({ hand }); f.hold(800, { along: 52 });
    f.move({ along: 77 }, 1500);                         // slowly, so it is still enough for the rest to follow if it could
    f.hold(5000);
    assert.ok(f.r.rest.along <= 0.058 + 1e-9, `${hand}: rest at ${(f.r.rest.along * 1000).toFixed(1)} mm`);
    const fresh = feeder({ hand }); const parked = fresh.hold(5000, { along: 77 });
    assert.equal(parked.last.rest, null, `${hand}: no first rest is taken at 77 mm`);
    assert.ok(parked.cmds.every((c) => c === 'none'), `${hand}: a thumb parked at 77 mm with no rest reads nothing`);
    const low = feeder({ hand }); const open = low.hold(5000, { along: 20 });
    assert.ok(open.last.rest === null && open.cmds.every((c) => c === 'none'), `${hand}: nor at 20 mm, a relaxed open hand`);
  }
});

test('from a rest of 58 mm a relaxed thumb at 52 mm reads none, and a hold at 74 mm reads forward (right) and turn-right (left)', () => {
  for (const [hand, want] of [['right', 'forward'], ['left', 'turn-right']]) {
    const f = feeder({ hand }); f.hold(800, { along: 58 });
    assert.equal(restMm(f.r.reading()).along, 58);
    f.move({ along: 52 }, 300);
    assert.ok(f.hold(15_500).cmds.every((c) => c === 'none'), `${hand}: relaxed thumb read a command`);
    const g = feeder({ hand }); g.hold(800, { along: 58 });
    g.move({ along: 74 }, 300);
    assert.equal(g.hold(2000).last.cmd, want, hand);
  }
});

// The right thumb as a two-axis joystick (21 Dec 2026): across the finger is sideways, read with forward and back.
test('right hand, across the finger: 25 mm reads a sideways amount either way, combined with forward, and the tuck still reads back', () => {
  const f = feeder({ hand: 'right' }); f.hold(800, { along: 45, across: 0 });
  assert.deepEqual(restMm(f.r.reading()), { along: 45, across: 0 });
  f.move({ across: -25 }, 150);                        // toward the palm on the right hand is -across: right
  let o = f.hold(400).last;
  assert.equal(o.cmd, 'none');
  assert.ok(Math.abs(o.strafe - 0.5) < 0.01, `strafe ${o.strafe}`);   // (25 - 15) / (35 - 15)
  f.move({ across: 0 }, 150); o = f.hold(400).last;
  assert.equal(o.strafe, 0, 'back near the rest: no sideways');
  f.move({ across: 25 }, 150); o = f.hold(400).last;
  assert.ok(Math.abs(o.strafe + 0.5) < 0.01, 'away from the palm: left');
  f.move({ along: 65 }, 150); o = f.hold(400).last;    // and toward the tip at the same time: forward and left together
  assert.equal(o.cmd, 'forward'); assert.ok(o.strafe < -0.4);
  const g = feeder({ hand: 'right' }); g.hold(800, { along: 45, across: 0 });
  g.move({ along: 30, across: -25 }, 150);             // drawn back 15 mm and tucked 25 mm toward the palm
  const tuck = g.hold(600);
  assert.equal(tuck.last.cmd, 'back');
  assert.equal(tuck.last.strafe, 0, 'a tuck is back, not sideways');
  const left = feeder({ hand: 'left' }); left.hold(800, { along: 45, across: 0 }); left.move({ across: 25 }, 150);
  assert.equal(left.hold(400).last.strafe, 0, 'the left hand has no sideways axis');
});

test('forward reads at 12 mm past the rest: her fingertip hold at 69 mm against a rest of 55', () => {
  const f = feeder({ hand: 'right' }); f.hold(800, { along: 55 });
  f.move({ along: 69 }, 150);
  assert.equal(f.hold(600).last.cmd, 'forward');
  const g = feeder({ hand: 'left' }); g.hold(5000, { along: 28 });
  assert.equal(restMm(g.r.reading()).along, 28, 'a left rest at 28 mm, under the old 35 mm floor, is taken');
});
