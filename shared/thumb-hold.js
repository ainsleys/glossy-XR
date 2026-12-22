// The thumb as a held position on the index finger, read from the tracked joints only.
//
// Per frame the caller gives the thumb tip in the index finger's frame (thumbInFingerFrame in
// shared/thumb-joystick.js): `along` metres from the finger's proximal joint toward its tip, `across` metres to the
// side of the finger in the palm plane, `off` metres from the finger's axis (the page's way, sqrt(|d|^2 - along^2)).
// The reader keeps a rest point where the thumb sits when nothing is meant and reads the thumb's held deflection from
// it every frame: a reading, not an event. Built on a seated wearer's check of 18 Dec 2026: the thumb rides 40 to 60
// mm off the finger, rests at a steady `along` with `across` wandering up to 15 mm between rests, and a meant position
// is reached two to three seconds after asking and then held.
//
// The palm side of `across`: thumbInFingerFrame takes the palm normal out of the back of the hand on both hands and
// `across` along normal x finger. On the right hand that points away from the middle finger, so toward the palm (the
// thumb tucked over toward the middle finger) is negative `across`; on the left hand it points toward the middle
// finger, so toward the palm is positive. The reader turns `across` into palm-positive before using it:
// `deflection.across` is positive toward the palm on both hands. `rest.across` is kept as given.
//
// Right hand (movement): toward the tip and hold = forward; drawn back and tucked toward the palm, or drawn back
// deep, and hold = back. Across the finger is a second axis read at the same time, sideways (`strafe` in the
// reading, -1 to 1): toward the palm (toward the middle finger, which on a palm-down right hand is to the right) moves
// right, away from the palm moves left. A tuck that is part of back is back, not sideways: while back is read, or the
// thumb is drawn back past the back gate with the tuck, no sideways is read. Left hand (turning) has two readers behind one switch, `turn`:
//   'along'   toward the tip = turn right, toward the knuckle = turn left (the earlier mapping of the finger's ends);
//   'across'  across the finger either way = turn right, across with the thumb drawn toward the knuckle = turn left
//             (what the wearer did when asked to show a turn).
// Which one she uses is her choice, to be made after both are scored on her hands (by the hold-over-check script of the measurement harness, kept outside this repository)
// and tried in the headset.
//
// Constants marked TUNED were set by scoring the 18 Dec 2026 check: the forward gate is 15 mm, not 20, because her held
// tip was 17 to 22 mm past her rest; a command begins only after its gate has held a moment, because on the way to a
// held tip her thumb dipped toward the knuckle for up to 0.7 s; the deep route to back needs the thumb not to have gone
// away from the palm, which that dip and a hand tilted back both do; a command ends at once when the thumb goes past
// rest to the other end, and ends when its gate is no longer met and the thumb has stayed still, so a command can never
// outlast the thumb's return to a rest that has moved.
export const MM = 0.001;
export const HOLD = {
  initMs: 400,         // the rest is the median of the first 400 ms of still samples
  stillV: 0.03,        // m/s: below this the thumb is still
  speedMs: 150,        // speed is measured over this window: the joints jitter by a millimetre a frame, so frame-to-frame speed is mostly noise
  restTau: 1.0,        // s: the rest follows a still thumb inside the dead zone with this time constant
  // The band of plausible rests along the finger. The rest is taken and follows the thumb only inside it: no first rest
  // is taken while the thumb is still outside it, and a thumb parked outside it leaves the rest where it was. On 21 Dec 2026 in the
  // headset the rest followed the wearer's thumb to where it parked at the ends of the finger (left up to 77 mm, right
  // 66 mm). From there her relaxed left thumb at 52 mm read as turn-left for 15.5 s on end, and her right thumb could
  // not reach rest + 15 mm for forward. Her rests on the 18 Dec check were 39 to 55 mm. The floor was 35 mm at first;
  // in a prompted session later that day her left rest drifted to 31 and then 23 mm, under it, so no rest was taken and
  // turning "worked once and then stopped". The floor is 25 mm now; the ceiling stays at 58. A first rest outside the
  // band is not put at its edge: a relaxed open hand rests the thumb near 20 mm (the emulated hand does), and a rest put
  // at the edge read it at once as a held command, turn-left or back.
  restAlongMin: 25 * MM, restAlongMax: 58 * MM,
  gapMs: 400,          // a tracking gap longer than this starts the rest again
  deadAlong: 12 * MM, deadAcross: 15 * MM,
  offMax: 80 * MM,     // farther from the finger: the sample is skipped
  offHoldMs: 200,      // and the command held as it was for this long, then none
  releaseMs: 150,      // a command ends only after the thumb has been back inside the dead zone this long
  onsetMs: 150,        // right hand: a command begins only after its gate has held this long (TUNED)
  // left hand: a turn begins only this far into a steady hold. 1.5 s (TUNED on the check) let the wind-up dip toward the
  // knuckle on the way to the tip (held 0.3 to 1.2 s) pass unread; the wearer found it too long in the headset on 21 Dec
  // 2026 and turns smoothly now, where a stray turn is a small one. The page sets both onsets from its settings.
  turnOnsetMs: 700,
  // A further gate, off: a command begins only once the thumb has moved under onsetStillV for onsetStillMs. Tried at
  // 200 ms and 3 cm/s on the 18 Dec 2026 check, it did not stop the left hand's wind-up turns (the dip toward the knuckle
  // on the way to the tip is itself held still at 19 to 31 mm for 0.3 to 1.2 s) and it cost the right hand: tip holds 1
  // of 3 read (37%, 36%, 65%), back-up holds 0 of 2 (51%, 0%), as the tucked thumb's tracking jitters past 3 cm/s.
  onsetStillMs: 0, onsetStillV: 0.03,
  staleMs: 1000,       // a command whose gate is no longer met ends when the thumb has been still this long (TUNED)
  // forward: along >= rest + 12 mm, full at + 35 mm (TUNED from 20 and 45 on the check, then from 15 on 21 Dec 2026: her
  // fingertip hold at 69 mm against a rest of 55 is 14 mm). At the dead zone's edge, so a forward hold ends when the
  // thumb is back inside it for releaseMs.
  fwdOn: 12 * MM, fwdFull: 35 * MM,
  backOn: 12 * MM, backTuck: 20 * MM, backDeep: 25 * MM, backFull: 35 * MM,   // back: along <= rest - 12 mm and (tucked 20 mm toward the palm or along <= rest - 25 mm), full at - 35 mm
  backDeepAcross: 0,   // the deep route also needs the thumb not to have gone away from the palm (TUNED)
  sideOn: 15 * MM, sideOff: 12 * MM, sideFull: 35 * MM,   // right hand, sideways: across >= 15 mm from rest, ends under 12 mm, full at 35 mm
  turnRightOn: 15 * MM, turnLeftOn: 12 * MM,      // turn: 'along' reader. Turn right at + 15 mm, as forward (was 20): from the band's top at 58 mm, + 20 mm was past her held tip at 74 to 75 mm
  acrossOn: 25 * MM, acrossFull: 45 * MM, acrossAlong: 15 * MM,   // turn: 'across' reader
  turnFull: 25 * MM,   // 'along' reader: amount reaches 1 this far past its gate
};

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };

export class ThumbHold {
  /** @param {{hand: 'left'|'right', turn?: 'along'|'across'} & Partial<typeof HOLD>} opts */
  constructor({ hand, turn = 'along', ...over } = {}) {
    if (hand !== 'left' && hand !== 'right') throw new Error(`ThumbHold: hand must be left or right, not ${hand}`);
    this.hand = hand; this.turn = turn; this.k = { ...HOLD, ...over };
    this.palmSign = hand === 'right' ? -1 : 1;   // see the header: toward the palm is -across on the right hand, +across on the left
    this.reset();
  }
  reset() {
    this.rest = null; this.init = []; this.trail = []; this.lastSeen = 0; this.lastGood = 0;
    this.cmd = 'none'; this.amount = 0; this.since = 0; this.insideSince = 0; this.dev = { along: 0, across: 0 };
    this.pending = null; this.staleSince = 0; this.stillSince = 0; this.held = false; this.backGate = this.k.backOn;
    this.strafe = 0; this.strafeDir = 0; this.sidePending = null; this.sideOut = 0;
  }
  reading() {
    return { cmd: this.cmd, amount: this.amount, held: this.held, strafe: this.strafe, rest: this.rest ? { along: this.rest.along, across: this.rest.across } : null, deflection: { ...this.dev } };
  }
  /** `held`: the command's gate is met this frame (a command can stay on past it, between the gate and the dead zone).
   * @returns {{cmd: 'none'|'forward'|'back'|'turn-right'|'turn-left', amount: number, held: boolean, rest: {along:number, across:number}|null, deflection: {along:number, across:number}}} */
  sample(now, along, across, off) {
    const k = this.k;
    if (this.lastSeen && now - this.lastSeen > k.gapMs) this.reset();   // the hand was lost for a while: start the rest again
    this.lastSeen = now;
    if (!(off <= k.offMax) || !Number.isFinite(along) || !Number.isFinite(across)) {   // too far from the finger: skip, hold the command a moment
      if ((this.cmd !== 'none' || this.strafeDir) && now - this.lastGood > k.offHoldMs) { this.stop(); this.strafeDir = 0; this.strafe = 0; }
      return this.reading();
    }
    const dtS = this.lastGood ? Math.min(0.05, Math.max(0, (now - this.lastGood) / 1000)) : 0;   // capped: a gap is not time spent still
    this.lastGood = now;
    // speed over the last speedMs
    this.trail.push([now, along, across]);
    while (this.trail.length > 2 && now - this.trail[1][0] >= k.speedMs) this.trail.shift();
    const [t0, a0, c0] = this.trail[0];
    const still = now - t0 >= k.speedMs * 0.5 ? Math.hypot(along - a0, across - c0) / ((now - t0) / 1000) < k.stillV : false;
    const calm = now - t0 >= k.speedMs * 0.5 && Math.hypot(along - a0, across - c0) / ((now - t0) / 1000) < k.onsetStillV;
    if (calm) { if (!this.stillSince) this.stillSince = now; } else this.stillSince = 0;
    if (!this.rest) {
      if (!still || along < k.restAlongMin || along > k.restAlongMax) { this.init.length = 0; return this.reading(); }   // the first rest is 400 ms of a still thumb inside the band
      this.init.push([now, along, across]);
      if (now - this.init[0][0] < k.initMs) return this.reading();
      this.rest = { along: median(this.init.map((s) => s[1])), across: median(this.init.map((s) => s[2])) }; this.init.length = 0;
    }
    const da = along - this.rest.along, dc = (across - this.rest.across) * this.palmSign;
    this.dev = { along: da, across: dc };
    const inside = Math.abs(da) <= k.deadAlong && Math.abs(dc) <= k.deadAcross;
    const want = this.gate(da, dc);
    // begin (or change to) a command once its gate has held for onsetMs: a wind-up through another gate on the way to a
    // held position is not read (the wearer dipped toward the knuckle for up to 0.7 s before holding at the tip)
    if (want && want !== this.cmd) {
      if (this.pending?.cmd !== want) this.pending = { cmd: want, at: now };
      const settled = k.onsetStillMs <= 0 || (this.stillSince && now - this.stillSince >= k.onsetStillMs);
      if (settled && now - this.pending.at >= (this.hand === 'right' ? k.onsetMs : k.turnOnsetMs)) {
        this.cmd = want; this.since = now; this.insideSince = 0; this.pending = null;
        if (want === 'back') this.backGate = dc >= k.backTuck ? k.backOn : k.backDeep;   // the route it began by sets its amount while it lasts
      }
    } else this.pending = null;
    if (this.cmd !== 'none' && this.crossed(this.cmd, da)) this.stop();   // the thumb went past rest to the other end: not this command any more
    if (this.cmd !== 'none') {
      if (inside) { if (!this.insideSince) this.insideSince = now; if (now - this.insideSince >= k.releaseMs) this.stop(); }
      else this.insideSince = 0;
    }
    // stale: a command whose gate is no longer met, with the thumb still for staleMs between the dead zone and the gate.
    // Nothing is meant there, and the command would otherwise stay on (at amount 0) until the thumb came back inside the
    // dead zone, which a rest taken while the hand was still settling may never see.
    if (this.cmd !== 'none' && still && !want) {
      if (!this.staleSince) this.staleSince = now;
      if (now - this.staleSince >= k.staleMs) this.stop();
    } else this.staleSince = 0;
    this.amount = this.cmd === 'none' ? 0 : this.amountOf(this.cmd, da, dc);
    this.held = this.cmd !== 'none' && want === this.cmd;   // the gate is met now, not only held on by hysteresis
    if (this.hand === 'right') this.sideways(now, da, dc);
    // the rest follows the thumb only while it is still, inside the dead zone and nothing is read
    if (this.cmd === 'none' && still && inside && dtS > 0) {
      const f = 1 - Math.exp(-dtS / k.restTau);
      if (along >= k.restAlongMin && along <= k.restAlongMax) this.rest.along = this.inBand(this.rest.along + (along - this.rest.along) * f);   // a thumb parked outside the band leaves the rest
      this.rest.across += (across - this.rest.across) * f;
    }
    return this.reading();
  }
  inBand(along) { return Math.min(this.k.restAlongMax, Math.max(this.k.restAlongMin, along)); }
  /** The right hand's across axis: begins after onsetMs past sideOn, ends releaseMs under sideOff (or at once when back is read). */
  sideways(now, da, dc) {
    const k = this.k;
    const tuck = this.cmd === 'back' || this.pending?.cmd === 'back' || (da <= -k.backOn && dc >= k.backTuck);
    const want = !tuck && Math.abs(dc) >= k.sideOn ? Math.sign(dc) : 0;
    if (want && want !== this.strafeDir) {
      if (this.sidePending?.dir !== want) this.sidePending = { dir: want, at: now };
      if (now - this.sidePending.at >= k.onsetMs) { this.strafeDir = want; this.sidePending = null; this.sideOut = 0; }
    } else this.sidePending = null;
    if (this.strafeDir) {
      if (tuck) this.strafeDir = 0;
      else if (Math.abs(dc) < k.sideOff || Math.sign(dc) !== this.strafeDir) { if (!this.sideOut) this.sideOut = now; if (now - this.sideOut >= k.releaseMs) this.strafeDir = 0; }
      else this.sideOut = 0;
    }
    this.strafe = this.strafeDir ? this.strafeDir * clamp01((Math.abs(dc) - k.sideOn) / (k.sideFull - k.sideOn)) : 0;
  }
  stop() { this.cmd = 'none'; this.amount = 0; this.held = false; this.since = 0; this.insideSince = 0; this.pending = null; }
  /** Whether the thumb has gone past the dead zone on the far side from where `cmd` is read. */
  crossed(cmd, da) {
    const k = this.k;
    if (cmd === 'forward' || (cmd === 'turn-right' && this.turn === 'along')) return da < -k.deadAlong;
    if (cmd === 'back' || (cmd === 'turn-left' && this.turn === 'along')) return da > k.deadAlong;
    if (cmd === 'turn-left') return da > k.deadAlong;   // 'across' reader: turn-left is read with the thumb drawn back
    return false;
  }
  /** The command the deflection asks for now, or null. */
  gate(da, dc) {
    const k = this.k;
    if (this.hand === 'right') {
      if (da >= k.fwdOn) return 'forward';
      if (da <= -k.backOn && (dc >= k.backTuck || (da <= -k.backDeep && dc >= k.backDeepAcross))) return 'back';
      return null;
    }
    if (this.turn === 'across') {
      if (Math.abs(dc) < k.acrossOn) return null;
      if (Math.abs(da) <= k.acrossAlong) return 'turn-right';
      if (da <= -k.acrossAlong) return 'turn-left';
      return null;
    }
    if (da >= k.turnRightOn) return 'turn-right';
    if (da <= -k.turnLeftOn) return 'turn-left';
    return null;
  }
  /** 0 at the command's gate, 1 at its full deflection. */
  amountOf(cmd, da, dc) {
    const k = this.k;
    if (cmd === 'forward') return clamp01((da - k.fwdOn) / (k.fwdFull - k.fwdOn));
    // a back hold keeps the gate of the route it began by: a tuck that relaxes below backTuck while the thumb is still
    // drawn back does not drop the amount to 0 in a frame
    if (cmd === 'back') return clamp01((-da - this.backGate) / (k.backFull - this.backGate));
    if (this.turn === 'across') return clamp01((Math.abs(dc) - k.acrossOn) / (k.acrossFull - k.acrossOn));
    if (cmd === 'turn-right') return clamp01((da - k.turnRightOn) / k.turnFull);
    return clamp01((-da - k.turnLeftOn) / k.turnFull);
  }
}

// One hand's reader as the page feeds it (client/src/travel.js updateHold, and the harness's hold-over-check script). The
// rest is taken again whenever the hand may have come back somewhere else: when it is tracked again after being lost
// for longer than the reader's gap (400 ms; a frame or two lost keeps the hold), and when its wrist jumps more than
// HAND_JUMP_M between frames. The wrist must be given in the body's own space (the rig's, in the page), so that the
// body's travel and snap turns are not jumps (tracking re-acquired, or a replay taking over from
// another hand). Taking the rest again ends any command. The thumb's own jumps are not a reason: on the 18 Dec 2026
// check the thumb moved over 3 cm in the finger's plane between frames 42 times while holding and arriving at held
// positions (the tracker updates in steps), while the wrist never moved more than 12 mm in a frame.
export const HAND_JUMP_M = 0.03;
export class HandHold {
  /** @param {ConstructorParameters<typeof ThumbHold>[0]} opts */
  constructor(opts) { this.reader = new ThumbHold(opts); this.wasTracked = false; this.lostAt = 0; this.wrist = null; this.resets = 0; }
  reset() { this.reader.reset(); this.wrist = null; this.resets++; }
  /**
   * @param {number} now
   * @param {{tracked: boolean, wrist?: number[]|null, sample?: {along:number, across:number, off:number}|null}} frame
   *   tracked: the hand's joints are seen this frame; wrist: its position [x, y, z] in metres, in the body's space; sample: the thumb in the
   *   finger's frame, or null when there is none this frame (lost, or the page's settle after a jump)
   */
  feed(now, { tracked, wrist = null, sample = null }) {
    if (!tracked) { if (this.wasTracked) this.lostAt = now; }
    else if (!this.wasTracked && (!this.lostAt || now - this.lostAt > this.reader.k.gapMs)) this.reset();   // first seen, or back after a gap over gapMs
    this.wasTracked = tracked;
    if (tracked && wrist) {
      if (this.wrist && Math.hypot(wrist[0] - this.wrist[0], wrist[1] - this.wrist[1], wrist[2] - this.wrist[2]) > HAND_JUMP_M) this.reset();
      this.wrist = wrist.slice();
    }
    const r = this.reader;
    if (!sample) {
      if (r.lastSeen && now - r.lastSeen > r.k.gapMs) r.reset();
      return { ...r.reading(), cmd: 'none', amount: 0, held: false };   // nothing this frame reads nothing
    }
    return r.sample(now, sample.along, sample.across, sample.off);
  }
}
