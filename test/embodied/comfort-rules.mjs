// Comfort proxies from a session trace (16 Dec 2026). A person's nausea cannot be measured in an emulated headset, so this
// reads the motions that are known to bring it on out of the page's own 20 Hz trace (traceTick in client/src/travel.js):
// the rig's artificial movement and turning, as against the head's own movement in the play area, which a person feels
// and is never at odds with what they see. Pure, so it runs on a worn session's trace as well as an emulated one.
//
// What is measured, and why (the usual guidance for headsets: keep motion user-started, prefer teleports and snap turns
// to sustained glides and smooth turning, avoid accelerations, vertical motion and motion away from the line of sight):
//   moving     seconds the view is carried artificially, in bouts, and the metres; long bouts give vection without the body's agreement
//   dashes     bouts shorter than DASH_MS: the page's one-metre step is one; close to a teleport, and the gentlest kind
//   jolts      frames where artificial acceleration passes JOLT_MS2: the start of a push, a stop against furniture
//   turns      each artificial turn with its length in ms; a turn longer than SNAP_MS counts as smooth rotation
//   bumps      the rig's height changing by BUMP_M or more within BUMP_WINDOW_MS: a kerb, a rug drawn as a box
//   sideways   seconds carried more than SIDEWAYS_DEG from the line of sight; backward: more than BACKWARD_DEG
// The thresholds are this file's own proxies, not measurements on people. Each `flags` line names the one it passed.
export const RULES = { GAP_S: 0.25, SPEED_MIN: 0.05, DASH_MS: 350, JOLT_MS2: 2.5, SNAP_MS: 300, TURN_MIN_DEG_S: 5, BUMP_M: 0.03, BUMP_WINDOW_MS: 500, SIDEWAYS_DEG: 45, BACKWARD_DEG: 135,
  FLAG: { movingShare: 0.25, longestBoutS: 4, smoothTurnS: 1, bumpsPerMin: 3, sidewaysS: 3, backwardS: 3, joltsPerMin: 20 } };

const rotY = (v, yaw) => { const c = Math.cos(yaw), s = Math.sin(yaw); return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]; };
/** The head's line of sight on the floor, in scene space, from its quaternion in the rig's space and the rig's turn. */
export function gazeOnFloor(head, rigYaw) {
  const [, , , qx, qy, qz, qw] = head;
  const f = rotY([-2 * (qx * qz + qw * qy), -2 * (qy * qz - qw * qx), -(1 - 2 * (qx * qx + qy * qy))], rigYaw);
  const n = Math.hypot(f[0], f[2]);
  if (n < 0.1) return [-Math.sin(rigYaw), -Math.cos(rigYaw)];   // looking straight down or up: the line of sight has no direction on the floor, so the body's facing stands in
  return [f[0] / n, f[2] / n];
}
const worldHead = (f) => { const h = rotY(f.head.slice(0, 3), f.rig[3]); return [f.rig[0] + h[0], f.rig[1] + h[1], f.rig[2] + h[2]]; };
const wrapDeg = (d) => ((d + 180) % 360 + 360) % 360 - 180;

/** @param frames trace frames in order, each { t (ms), head [x,y,z,qx,qy,qz,qw], rig [x,y,z,yaw] } */
export function comfort(frames, R = RULES) {
  const out = { seconds: 0, frames: frames.length, moving: { seconds: 0, metres: 0, share: 0, bouts: 0, longestS: 0, dashes: 0 }, speed: { peak: 0, mean: 0 }, jolts: 0, turns: { count: 0, snaps: 0, smooth: 0, smoothSeconds: 0, meanMs: 0, peakDegS: 0 }, bumps: 0, sideways: 0, backward: 0, flags: [] };
  if (frames.length < 2) return out;
  out.seconds = +((frames.at(-1).t - frames[0].t) / 1000).toFixed(2);
  // Artificial motion of the head per frame: its movement in the scene less its own movement in the play area. A turn of
  // the rig swings a head that stands off the rig's centre, and that counts too: the view does move, however it came about.
  // A gap in the trace (the session left and came back) is a sample with `gap`: nothing is measured across it, and a
  // bout or a turn in progress ends there.
  const samples = [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1], b = frames[i], dt = (b.t - a.t) / 1000; if (!(dt > 0)) continue;
    if (dt > R.GAP_S) { samples.push({ t: b.t, dt, gap: true, v: [0, 0], speed: 0, dy: 0, omega: 0, gaze: gazeOnFloor(b.head, b.rig[3]) }); continue; }
    const wa = worldHead(a), wb = worldHead(b), own = rotY([b.head[0] - a.head[0], b.head[1] - a.head[1], b.head[2] - a.head[2]], b.rig[3]);
    const d = [wb[0] - wa[0] - own[0], wb[1] - wa[1] - own[1], wb[2] - wa[2] - own[2]];
    const v = [d[0] / dt, d[2] / dt], speed = Math.hypot(v[0], v[1]);
    samples.push({ t: b.t, dt, v, speed, dy: d[1], omega: wrapDeg((b.rig[3] - a.rig[3]) * 180 / Math.PI) / dt, gaze: gazeOnFloor(b.head, b.rig[3]) });
  }
  // moving bouts, dashes, speed, sideways and backward carriage
  let bout = null, speedSum = 0, speedN = 0;
  const endBout = () => { if (!bout) return; out.moving.bouts++; const s = bout.ms / 1000; out.moving.seconds += s; out.moving.longestS = Math.max(out.moving.longestS, s); if (bout.ms < R.DASH_MS) out.moving.dashes++; bout = null; };
  for (const s of samples) {
    if (s.gap) endBout();
    else if (s.speed >= R.SPEED_MIN) {
      bout ??= { ms: 0 }; bout.ms += s.dt * 1000; out.moving.metres += s.speed * s.dt; out.speed.peak = Math.max(out.speed.peak, s.speed); speedSum += s.speed; speedN++;
      const ang = Math.acos(Math.max(-1, Math.min(1, (s.v[0] * s.gaze[0] + s.v[1] * s.gaze[1]) / s.speed))) * 180 / Math.PI;
      if (ang > R.BACKWARD_DEG) out.backward += s.dt; else if (ang > R.SIDEWAYS_DEG) out.sideways += s.dt;
    } else endBout();
  }
  endBout();
  out.speed.mean = speedN ? +(speedSum / speedN).toFixed(2) : 0; out.speed.peak = +out.speed.peak.toFixed(2);
  // jolts: acceleration between consecutive samples
  for (let i = 1; i < samples.length; i++) { const a = samples[i - 1], b = samples[i]; if (a.gap || b.gap) continue; if (Math.hypot(b.v[0] - a.v[0], b.v[1] - a.v[1]) / b.dt >= R.JOLT_MS2) out.jolts++; }
  // turns: bouts of artificial rotation
  let turn = null; const turns = [];
  for (const s of samples) {
    if (!s.gap && Math.abs(s.omega) >= R.TURN_MIN_DEG_S) { turn ??= { ms: 0, deg: 0 }; turn.ms += s.dt * 1000; turn.deg += s.omega * s.dt; out.turns.peakDegS = Math.max(out.turns.peakDegS, Math.abs(s.omega)); }
    else if (turn) { turns.push(turn); turn = null; }
  }
  if (turn) turns.push(turn);
  out.turns.count = turns.length; out.turns.snaps = turns.filter((t) => t.ms <= R.SNAP_MS).length; out.turns.smooth = turns.length - out.turns.snaps;
  out.turns.smoothSeconds = +(turns.filter((t) => t.ms > R.SNAP_MS).reduce((m, t) => m + t.ms, 0) / 1000).toFixed(2);
  out.turns.meanMs = turns.length ? Math.round(turns.reduce((m, t) => m + t.ms, 0) / turns.length) : 0; out.turns.peakDegS = Math.round(out.turns.peakDegS);
  // bumps: height within a window
  for (let i = 0; i < samples.length; i++) {
    let dy = 0, j = i;
    for (; j < samples.length && samples[j].t - samples[i].t <= R.BUMP_WINDOW_MS && !samples[j].gap; j++) { dy += samples[j].dy; if (Math.abs(dy) >= R.BUMP_M) break; }
    if (j < samples.length && Math.abs(dy) >= R.BUMP_M) { out.bumps++; while (i + 1 < samples.length && samples[i + 1].t - samples[j].t <= R.BUMP_WINDOW_MS) i++; }   // one bump per window, however many samples the rise took
  }
  out.moving.seconds = +out.moving.seconds.toFixed(2); out.moving.metres = +out.moving.metres.toFixed(2); out.moving.longestS = +out.moving.longestS.toFixed(2); out.moving.share = out.seconds ? +(out.moving.seconds / out.seconds).toFixed(3) : 0;
  out.sideways = +out.sideways.toFixed(2); out.backward = +out.backward.toFixed(2);
  const perMin = (n) => (out.seconds ? n / (out.seconds / 60) : 0), F = R.FLAG;
  if (out.moving.share > F.movingShare) out.flags.push(`carried artificially ${Math.round(out.moving.share * 100)}% of the time (over ${F.movingShare * 100}%)`);
  if (out.moving.longestS > F.longestBoutS) out.flags.push(`one bout of artificial motion lasted ${out.moving.longestS} s (over ${F.longestBoutS} s)`);
  if (out.turns.smoothSeconds > F.smoothTurnS) out.flags.push(`${out.turns.smoothSeconds} s of smooth rotation (turns longer than ${R.SNAP_MS} ms; over ${F.smoothTurnS} s)`);
  if (perMin(out.bumps) > F.bumpsPerMin) out.flags.push(`${out.bumps} height bumps, ${perMin(out.bumps).toFixed(1)} a minute (over ${F.bumpsPerMin})`);
  if (out.sideways > F.sidewaysS) out.flags.push(`${out.sideways} s carried sideways to the line of sight (over ${F.sidewaysS} s)`);
  if (out.backward > F.backwardS) out.flags.push(`${out.backward} s carried backward (over ${F.backwardS} s)`);
  if (perMin(out.jolts) > F.joltsPerMin) out.flags.push(`${out.jolts} jolts, ${perMin(out.jolts).toFixed(1)} a minute (over ${F.joltsPerMin})`);
  return out;
}

/** Trace lines (NDJSON text) to frames with a head and a rig, in order. A line that is not JSON (a write cut short) is left out, not fatal. */
export function framesOf(ndjson) {
  const frames = [];
  for (const l of ndjson.split('\n')) { if (!l) continue; let f; try { f = JSON.parse(l); } catch { continue; } if (Array.isArray(f.head) && Array.isArray(f.rig)) frames.push(f); }
  return frames;
}

// ---- against worn sessions ------------------------------------------------------------------------------------------
// The thresholds above are guesses. What a person has actually been through in this page is in the traces of worn
// sessions, and `rates` puts a run and a worn session on the same footing: by the minute and by the metre carried, so a
// two-minute run compares with a twenty-minute session. comfort-reference.mjs builds a reference file from worn traces
// (the sessions and the largest rate of each kind among those with any artificial travel), and `againstReference` says
// which of a run's rates lie beyond anything in it. Beyond the reference is not "sick": it is "further than a wearer has
// been with this page", and a wearer's own account of those sessions is what makes the reference mean more. The worn
// sessions of Oct 2026 travelled by a continuous push only, so the page's later one-metre step (a metre in 220 ms, a
// peak near 6.5 m/s) and half-metre glide lie beyond that envelope in peak speed by construction; that is a fact about
// what has been tried on a person, not a verdict on the step.
// Per-metre rates need some distance under them: a few centimetres of drift and one jolt would give hundreds a metre.
export const MIN_METRES = 1;
export const RATE_KEYS = ['movingShare', 'longestBoutS', 'carriedSPerM', 'joltsPerMin', 'joltsPerM', 'bumpsPerMin', 'sidewaysSPerMin', 'backwardSPerMin', 'smoothTurnSPerMin', 'peakSpeed'];
/** The rates of a comfort result: by the minute, by the metre carried (null under MIN_METRES), and the plain ones. */
export function rates(c) {
  const min = c.seconds / 60, m = c.moving.metres;
  const perMin = (n) => (min > 0 ? +(n / min).toFixed(2) : 0), perM = (n) => (m >= MIN_METRES ? +(n / m).toFixed(2) : null);
  return { movingShare: c.moving.share, longestBoutS: c.moving.longestS, carriedSPerM: perM(c.moving.seconds), joltsPerMin: perMin(c.jolts), joltsPerM: perM(c.jolts), bumpsPerMin: perMin(c.bumps),
    sidewaysSPerMin: perMin(c.sideways), backwardSPerMin: perMin(c.backward), smoothTurnSPerMin: perMin(c.turns.smoothSeconds), peakSpeed: c.speed.peak };
}
/** A reference from worn sessions' comfort results: each session's rates, and the envelope (the largest of each rate among sessions that carried the view MIN_METRES or more). */
export function makeReference(sessions, note = '') {
  const rows = sessions.map(({ id, result }) => ({ id, seconds: result.seconds, metres: result.moving.metres, ...rates(result) }));
  const travelled = rows.filter((r) => r.metres >= MIN_METRES);
  const envelope = Object.fromEntries(RATE_KEYS.map((k) => [k, travelled.reduce((m, r) => (r[k] == null ? m : Math.max(m, r[k])), 0)]));
  return { note, sessions: rows, travelled: travelled.length, envelope };
}
/**
 * A run's rates against a reference: `rates`; `sessions`, how many worn sessions the envelope rests on; and `beyond`, one
 * line for each rate that is larger than the envelope's, with both values and, when it is well past, how many times
 * larger. Per-metre rates are left out when the run carried the view less than MIN_METRES. With no reference, or one
 * that rests on no session, nothing is beyond and `sessions` is 0.
 */
export function againstReference(c, ref) {
  const r = rates(c), beyond = [], env = ref?.envelope, sessions = Number(ref?.travelled) || 0;
  if (env && typeof env === 'object' && sessions > 0) {
    for (const k of RATE_KEYS) {
      const top = env[k]; if (r[k] == null || typeof top !== 'number') continue;
      if (r[k] > top) beyond.push(`${k} ${r[k]}: beyond the most in a worn session, ${top}${top > 0 && r[k] / top >= 1.1 ? ` (${(r[k] / top).toFixed(1)} times)` : ''}, of ${sessions} sessions`);
    }
  }
  return { rates: r, beyond, sessions };
}
