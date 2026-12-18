// The emulated headset's body, as pure numbers and functions: how it sits or stands, and how often the headset loses a
// hand. test/embodied/driver.mjs imports these and passes them into the page, and test/unit/body-model.test.mjs checks
// them without a browser. Hand places are relative to the head and to the way the body faces: metres to the right, up
// and forward.

// How often the headset lost a hand, and for how long, by where the hand was. Each calibration is a list of rows tried in
// order: a hand within `nearM` of the head takes the first row; otherwise the first row whose `overDeg` the hand's angle
// off the line of sight exceeds. `perSecond` is the chance of a loss starting in one second, `medianMs` the median length
// of a loss; lengths spread log-normally around it (LOSS_SPREAD, the sigma of the logarithm).
export const LOSS_SPREAD = 0.8;
export const LOSS = {
  // Standing, from the worn sessions of 20 and 21 Oct 2026 (39,891 tracked hand-frames): about 0.9 losses a second within
  // 22 cm of the head, 0.15 more than 70 degrees off the line of sight, 0.04 between 45 and 70, almost none in view at
  // arm's length. Near the head or out of view a loss lasted about 2 s (median); elsewhere about 170 ms.
  october: {
    about: 'standing, worn sessions of Oct 2026',
    rows: [
      { nearM: 0.22, perSecond: 0.9, medianMs: 2000 },
      { overDeg: 70, perSecond: 0.15, medianMs: 2000 },
      { overDeg: 45, perSecond: 0.04, medianMs: 170 },
      { overDeg: -1, perSecond: 0.005, medianMs: 170 },
    ],
  },
  // Seated, from a seated worn session of Dec 2026 (175 s): the left hand was lost 3.1 times a minute, only while it was
  // more than 45 degrees under the line of sight: 0.05 losses a second between 45 and 70 degrees, 0.10 beyond 70, none in
  // view. A loss lasted 0.39 s median, 1.33 s at the 90th percentile, 2.16 s at the longest. Near the head the session
  // has too few frames to say, so the October rate stands there.
  december: {
    about: 'seated, a worn session of Dec 2026',
    rows: [
      { nearM: 0.22, perSecond: 0.9, medianMs: 2000 },
      { overDeg: 70, perSecond: 0.10, medianMs: 390 },
      { overDeg: 45, perSecond: 0.05, medianMs: 390 },
      { overDeg: -1, perSecond: 0, medianMs: 390 },
    ],
  },
};

// The two bodies. `headY` is the head's height above the floor in metres; `rest` each hand's place at rest and `restAim`
// its aim ([yaw, pitch] in degrees from the facing); `yawLimitDeg` how far the head turns each way of the body's facing
// (null: no limit, the body turns with the head); `turns` whether the body can turn in place; `steps` whether it can step;
// `leanM` how far a seated body's head can lean from the seat position, in metres on the floor plane (null: not seated).
export const POSTURES = {
  standing: {
    headY: 1.6,
    rest: { left: [-0.2, -0.55, 0.25], right: [0.2, -0.55, 0.25] },
    restAim: [0, 0],
    yawLimitDeg: null, turns: true, steps: true, leanM: null, loss: 'october',
  },
  // From the same seated session of Dec 2026: the head at 1.18 m, the wrists in the lap 0.34 m under the head and 0.40 m
  // from it: forward 0.185 m and out 0.10 m to each side, palms down. That is 62 degrees under a level line of sight; the
  // session measured 55 on average, with the head tipped down a little. A seated person turns the head about 70 degrees
  // each way and does not turn or step without standing up, but leans: a step asked of a seated body moves the head at
  // most 15 cm from where it sits.
  seated: {
    headY: 1.18,
    rest: { left: [-0.10, -0.34, 0.185], right: [0.10, -0.34, 0.185] },
    restAim: [0, -10],
    yawLimitDeg: 70, turns: false, steps: false, leanM: 0.15, loss: 'december',
  },
};

/** The body for a posture name; throws on a name it does not know. */
export function posture(name) {
  const p = POSTURES[name];
  if (!p) throw new Error(`posture takes ${Object.keys(POSTURES).join(' or ')}, not ${JSON.stringify(name)}`);
  return p;
}

/** The loss calibration a posture uses. */
export const lossFor = (postureName) => LOSS[posture(postureName).loss];

/**
 * The gaze direction for a head yaw and pitch in degrees (yaw left positive, pitch up positive), in the same axes as a
 * hand's place: [right, up, forward].
 */
export function gaze(yawDeg, pitchDeg) {   // no outside references, so it can be passed into the page as text
  const y = yawDeg * Math.PI / 180, p = pitchDeg * Math.PI / 180;
  return [-Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)];
}

/**
 * The loss rate for a hand: `offset` from the head to the wrist and `sight` the line of sight, in any one frame of axes.
 * Returns { perSecond, medianMs }. Written without outside references so the driver can pass it into the page as text.
 */
export function lossRate(calibration, offset, sight) {
  const d = Math.hypot(offset[0], offset[1], offset[2]), s = Math.hypot(sight[0], sight[1], sight[2]);
  const c = d < 1e-9 || s < 1e-9 ? 1 : (offset[0] * sight[0] + offset[1] * sight[1] + offset[2] * sight[2]) / (d * s);
  const ang = Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
  for (const row of calibration.rows) {
    if (row.nearM != null ? d < row.nearM : ang > row.overDeg) return { perSecond: row.perSecond, medianMs: row.medianMs };
  }
  return { perSecond: 0, medianMs: 0 };
}

/**
 * Where a look command leaves the head's yaw for a body facing `facingDeg`: the asked yaw, or the nearest limit when the
 * body cannot turn that far. Returns { yaw, held } with `held` true when the limit stopped it.
 */
export function clampYaw(wantDeg, facingDeg, limitDeg) {
  if (limitDeg == null) return { yaw: wantDeg, held: false };
  const rel = wantDeg - facingDeg, lim = Math.max(-limitDeg, Math.min(limitDeg, rel));
  return { yaw: facingDeg + lim, held: lim !== rel };
}

/**
 * Where a lean leaves the head on the floor plane: the asked place [x, z], or the nearest place within `maxM` of the seat
 * [x, z] in the same direction. Returns { x, z, held } with `held` true when the limit stopped it.
 */
export function capLean(seat, want, maxM) {
  const dx = want[0] - seat[0], dz = want[1] - seat[1], d = Math.hypot(dx, dz);
  if (maxM == null || d <= maxM) return { x: want[0], z: want[1], held: false };
  return { x: seat[0] + dx / d * maxM, z: seat[1] + dz / d * maxM, held: true };
}
