// An actor who does not know the controls. It is given goals in a wearer's words (back up, go forward, turn right,
// get clear of the thing in front of you) and a repertoire of natural attempts for each, as recorded or drawn thumb
// strokes in a gesture library; it learns only from what a person in the headset gets: whether the view moved or
// turned, and what the status line said. It tries the attempts in order of how natural they are, repeats what worked,
// drops what did nothing twice, and gives up at a budget. Written after a worn session of 18 Dec 2026 in which the
// emulated runs had always known the mapping and so never asked "back up" and tried what feels like back.
//
//   node test/embodied/naive-actor.mjs --driver http://127.0.0.1:3400 [--goals <goals.json>] [--out <report.json>] [--budget 12] [--seconds 60]
//   goals.json: [{ id, kind: back | forward | turn-right | turn-left | away, rig: { x, y, z, yaw }, look: { yaw, pitch }, thing: [x, z] }]
//
// The driver must be running with the repertoire as its gesture library (--gestures) and the thumb reading under test
// (--thumb ours|meta). Attempt names are the library's clip names: <hand>-thumb-toward-tip, <hand>-thumb-toward-knuckle,
// <hand>-thumb-across-out, <hand>-thumb-across-in (test/fixtures/make-thumb-clips.mjs draws a public set; a wearer's own
// strokes, cut from a private session, use the same names). An attempt the library lacks is skipped and reported.
// The person's place and facing (the head in the scene, the rig's turn plus the head's) come from the checker's state,
// standing in for what the person sees, as does the status line; the library's names come from the same state.
import fs from 'node:fs';

/** What a goal asks for, and how the actor reads its own progress. */
export const GOALS = {
  back: { want: 'back', metres: 0.5, text: 'back up' },
  forward: { want: 'forward', metres: 1.0, text: 'go forward' },
  'turn-right': { want: 'turn-right', degrees: 60, text: 'turn to the right' },
  'turn-left': { want: 'turn-left', degrees: 60, text: 'turn to the left' },
  away: { want: 'away', metres: 2.0, text: 'get clear of the thing in front of you' },   // a goal of this kind names the thing: { thing: [x, z] }
};
// Natural attempts per want, most natural first: what people reach for unprompted (elicitation studies: the finger
// points, the hand pushes or pulls) and what a wearer did in Dec 2026 when she wanted to back up (a swipe across the
// finger, toward the palm). Each is a clip name in the library; <h> is the hand.
export const ATTEMPTS = {
  back: ['right-thumb-across-in', 'right-thumb-toward-knuckle', 'left-thumb-across-in', 'left-thumb-toward-knuckle', 'right-thumb-across-out', 'left-thumb-across-out'],
  forward: ['right-thumb-toward-tip', 'right-thumb-across-out', 'left-thumb-toward-tip', 'left-thumb-across-out', 'right-thumb-across-in', 'left-thumb-across-in'],
  'turn-right': ['left-thumb-toward-tip', 'right-thumb-toward-tip', 'left-thumb-across-out', 'right-thumb-across-out', 'left-thumb-toward-knuckle', 'right-thumb-toward-knuckle'],
  'turn-left': ['left-thumb-toward-knuckle', 'right-thumb-toward-knuckle', 'left-thumb-across-in', 'right-thumb-across-in', 'left-thumb-toward-tip', 'right-thumb-toward-tip'],
};
ATTEMPTS.away = ATTEMPTS.back;   // getting clear of a thing in front is backing up, then anything that moves away
export const TRIES_EACH = 2;      // an attempt that did nothing twice is dropped

/**
 * The effect of one attempt, from the person's place before and after ([x, y, z, yaw radians], the head in the scene,
 * with the rig's turn): metres along the facing (forward positive) and to the left of it, the turn in degrees, and the
 * metres moved. `facingDeg` is where the person looks on the floor: the rig's turn plus the head's, since the page steps
 * and pushes along the gaze. With `thing` [x, z], `clear` is how much farther from it the person ended.
 */
export function effectOf(before, after, facingDeg, thing = null) {
  const dx = after[0] - before[0], dz = after[2] - before[2];
  const r = (facingDeg * Math.PI) / 180, fx = -Math.sin(r), fz = -Math.cos(r);          // -z turned by the facing
  const forward = dx * fx + dz * fz, left = dx * fz - dz * fx;
  let turn = ((after[3] - before[3]) * 180) / Math.PI; turn = ((turn + 540) % 360) - 180;
  const clear = thing ? Math.hypot(after[0] - thing[0], after[2] - thing[1]) - Math.hypot(before[0] - thing[0], before[2] - thing[1]) : null;
  return { forward: +forward.toFixed(3), left: +left.toFixed(3), turn: +turn.toFixed(1), metres: +Math.hypot(dx, dz).toFixed(3), clear: clear === null ? null : +clear.toFixed(3) };
}
/** Did the effect serve the want? 'yes', 'wrong way', or 'nothing'. The page's turn-right is a negative yaw (rig.rotation.y). */
export function judge(want, e) {
  const moved = e.metres >= 0.15, turned = Math.abs(e.turn) >= 10, other = moved || turned ? 'wrong way' : 'nothing';
  if (want === 'back') return e.forward <= -0.15 ? 'yes' : other;
  if (want === 'forward') return e.forward >= 0.15 ? 'yes' : other;
  if (want === 'turn-right') return e.turn <= -10 ? 'yes' : other;
  if (want === 'turn-left') return e.turn >= 10 ? 'yes' : other;
  if (want === 'away') { const c = e.clear ?? -e.forward; return c >= 0.15 ? 'yes' : moved && c <= -0.15 ? 'wrong way' : moved || turned ? 'wrong way' : 'nothing'; }
  return 'nothing';
}
/**
 * The next attempt given the history so far: [{ attempt, verdict }]. Repeats the last attempt while it keeps working;
 * otherwise the first attempt in order not yet dropped (dropped: judged 'nothing' TRIES_EACH times, or 'wrong way' once,
 * or 'nothing' or 'wrong way' after it had worked). Null when none is left.
 */
export function nextAttempt(want, history, available) {
  const order = ATTEMPTS[want].filter((a) => available.includes(a));
  const last = history[history.length - 1];
  if (last && last.verdict === 'yes') return last.attempt;
  for (const a of order) {
    const hs = history.filter((h) => h.attempt === a);
    if (hs.some((h) => h.verdict === 'wrong way')) continue;
    if (hs.some((h) => h.verdict === 'yes')) continue;                      // it worked once and then stopped: a wall, or a reader that reads it two ways
    if (hs.filter((h) => h.verdict === 'nothing').length >= TRIES_EACH) continue;
    return a;
  }
  return null;
}

/** Runs the goals against a driver. Returns the report. */
export async function run({ driver, goals, budget = 12, seconds = 60, log = () => {} }) {
  const call = async (p, body) => { const r = await fetch(driver + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`); return r.json(); };
  // The checker reports the rig as [x, z, yaw (radians), y] and the head in the play area's space; the person's place is
  // the head in the scene, [x, y, z, yaw], and the facing is the rig's turn plus the head's, the gaze the page moves along.
  const state = async () => {
    const s = await call('/checker/state'); const r = s.page.rig, h = s.page.head || { x: 0, y: 0, z: 0, yaw: 0 };
    const c = Math.cos(r[2]), sn = Math.sin(r[2]);
    s.page.rig = [r[0], r[3], r[1], r[2]];
    s.page.person = [r[0] + h.x * c + h.z * sn, r[3] + h.y, r[1] - h.x * sn + h.z * c, r[2]];
    s.page.facing = (r[2] * 180) / Math.PI + (h.yaw || 0);
    return s;
  };
  // Wait until the person is still (a push fades over a few seconds; a glide takes 220 ms), at most `max` ms.
  const still = async (max = 6000) => { let s = await state(); for (const t0 = Date.now(); Date.now() - t0 < max;) { await new Promise((r) => setTimeout(r, 300)); const n = await state(); const d = Math.hypot(n.page.person[0] - s.page.person[0], n.page.person[2] - s.page.person[2]) + Math.abs(n.page.person[3] - s.page.person[3]); s = n; if (d < 0.002) break; } return s; };
  const s00 = await state();
  const available = s00.gestures || [];
  const report = { driver, available, goals: [] };
  const natural = new Set(Object.values(ATTEMPTS).flat());
  if (!available.some((a) => natural.has(a))) { report.skipped = 'the library has none of the natural attempts'; report.gates = {}; return report; }
  for (const g of goals) {
    const spec = GOALS[g.kind]; if (!spec) throw new Error(`unknown goal kind ${g.kind}`);
    if (g.rig) await call('/checker/act', { rig: g.rig });                                    // the start pose, when the goal has one
    if (g.look) await call('/act', { look: g.look, wait: 300 });
    const s0 = await still(), start = s0.page.person, facing0 = s0.page.facing, thing = g.thing || null;
    const out = { id: g.id || g.kind, kind: g.kind, text: spec.text, start, facing: +facing0.toFixed(0), thing, attempts: [], reached: false, firstSuccessAt: null, wrongWayMetres: 0, statusLines: [], seconds: 0 };
    const t0 = Date.now(); let history = [], progress = 0, turned = 0;
    while (out.attempts.length < budget && Date.now() - t0 < seconds * 1000) {
      const attempt = nextAttempt(spec.want, history, available);
      if (!attempt) { out.gaveUp = 'nothing left to try'; break; }
      const sb = await state(), before = sb.page.person, facing = sb.page.facing;
      const r = await call('/act', { gesture: attempt, wait: 1200 });
      const s1 = await still(), after = s1.page.person;
      const e = effectOf(before, after, facing, thing), verdict = judge(spec.want, e);
      if (s1.page.status && !out.statusLines.includes(s1.page.status)) out.statusLines.push(s1.page.status);
      history.push({ attempt, verdict });
      out.attempts.push({ attempt, did: r.did, effect: e, verdict, status: s1.page.status || null });
      log(`  ${out.id}: ${attempt} -> ${verdict} (forward ${e.forward} m, left ${e.left} m, turn ${e.turn} deg${e.clear !== null ? `, clear ${e.clear} m` : ''})${s1.page.status ? ` "${s1.page.status}"` : ''}`);
      if (verdict === 'yes' && out.firstSuccessAt === null) out.firstSuccessAt = out.attempts.length;
      if (verdict === 'wrong way') out.wrongWayMetres += e.metres;
      // progress toward the goal, from the start
      const total = effectOf(start, after, facing0, thing);
      progress = spec.want === 'back' ? -total.forward : spec.want === 'forward' ? total.forward : spec.want === 'away' ? (total.clear ?? -total.forward) : 0;
      turned = spec.want === 'turn-right' ? -total.turn : spec.want === 'turn-left' ? total.turn : 0;
      if ((spec.metres && progress >= spec.metres) || (spec.degrees && turned >= spec.degrees)) { out.reached = true; break; }
    }
    out.seconds = +((Date.now() - t0) / 1000).toFixed(1); out.progressMetres = +progress.toFixed(2); out.turnedDegrees = +turned.toFixed(0);
    out.gesturesSpent = out.attempts.length; out.wrongWayMetres = +out.wrongWayMetres.toFixed(2);
    report.goals.push(out);
    log(`${out.id} (${spec.text}): ${out.reached ? 'reached' : 'NOT reached'} in ${out.attempts.length} attempts, ${out.seconds} s; first success at attempt ${out.firstSuccessAt ?? 'none'}; wrong way ${out.wrongWayMetres} m${out.gaveUp ? `; gave up: ${out.gaveUp}` : ''}`);
  }
  report.gates = {
    'every goal reached': report.goals.every((g) => g.reached),
    'back up within three attempts': report.goals.filter((g) => g.kind === 'back').every((g) => g.firstSuccessAt !== null && g.firstSuccessAt <= 3),
  };
  return report;
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === new URL(import.meta.url).pathname;
if (isMain) {
  const args = process.argv.slice(2);
  const arg = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
  const driver = arg('driver', 'http://127.0.0.1:3400');
  // The default goals each start from the middle of the play area facing -z, so a wrong-way move in one goal does not
  // leave the next one against a wall (the page's default room is small).
  const home = { x: 0, y: 0, z: 0, yaw: 0 };
  const goals = arg('goals') ? JSON.parse(fs.readFileSync(arg('goals'), 'utf8')) : [{ kind: 'back', rig: home }, { kind: 'forward', rig: home }, { kind: 'turn-right', rig: home }, { kind: 'turn-left', rig: home }];
  const report = await run({ driver, goals, budget: Number(arg('budget', 12)), seconds: Number(arg('seconds', 60)), log: console.log });
  console.log('gates:', JSON.stringify(report.gates));
  if (arg('out')) { fs.writeFileSync(arg('out'), JSON.stringify(report, null, 1)); console.log(`report in ${arg('out')}`); }
}
