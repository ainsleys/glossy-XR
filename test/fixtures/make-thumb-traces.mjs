// Made-up traces of a left hand's joints, for the unit tests of the thumb readers. Nothing here was recorded: a thumb
// is moved along a written script and noise is added from a seed.
//
//   node test/fixtures/make-thumb-traces.mjs --out <folder>    writes slides.ndjson.gz and joystick.ndjson.gz
//
// The tests call slidesTrace() and joystickTrace() directly, so no trace is stored in the repository. Each returns
//   text    the trace as the page's hand traces are stored: one JSON object per line. The first line says what the file
//           is; every other line is a frame { t, head, rig, l }: t in ms from the first frame; head x,y,z and a
//           quaternion; rig x,y,z and yaw; l the six joints of JOINTS as x,y,z in world metres, or null when the
//           headset has lost the hand. Metres are rounded to the millimetre.
//   blocks  what the thumb was made to do: per block its start and end in ms and the counts a right reader must find.
//   thumb   per frame, where the thumb was put before noise: { along, across } in metres, or null when lost.
//
// Two things are sized after headset recordings, as summary figures: how often a frame comes and how much the joints
// jitter. Everything else is a round number chosen here: no count of strokes or lost frames, no length, pause, order or
// sequence comes from a recording.
//
// What is modelled:
//   frames      one every 54 to 57 ms (about 18 a second), and a late one of 65 to 80 ms once in a hundred
//   jitter      a slow tremor of 0.5 mm on the thumb in each direction, 0.5 mm shared by the whole hand from frame to
//               frame, 0.1 mm on each joint alone, and the rounding to a millimetre
//   hand        a left hand of round sizes, index finger bent 16 degrees to the palm, wrist swaying up to about 10 mm
//               and the hand slowly rolling; in the joystick trace it is also carried through the room, up to 0.5 m/s
//   hover       the thumb is never on the finger: about 14 mm above it at the knuckle, about 70 mm near the tip
//   strokes     twelve to a block of the slides; long and short ones in the joystick trace, down to 26 mm, and creeping ones
//               of 40 mm/s; the usual ones vary by 6 % in length and 12 % in time either way
//   rests       more than a second between strokes of the joystick trace and three at the start of a block. The reader
//               wants 350 ms of frames under 35 mm/s, which a millimetre of jitter often breaks; with shorter rests the
//               count would depend on the seed
//   lost hand   3 s without a hand at the end of the slides; 2.5 s in the middle of a joystick block, lost while the thumb
//               moves and found again with the thumb somewhere else
//   misreads    the thumb seen 35 mm away for one frame and back in the next
//   near misses moves of 18 mm (too small to count), a stroke that turns back half way home and goes out again (one
//               stroke, not two), strokes that come back to 8 mm from rest and go out again (each one counts), and a thumb
//               that floats 150 mm above the finger while it moves (too far to read)
//
// What is not modelled: a real hand's shape, a finger that bends as the thumb moves, noise that grows when the thumb is
// hidden, pinches, or how any person means a stroke. A reader that passes on these traces is not shown to work on a headset.
//
// Only + - * / and square roots are used, with whole-number random draws, so the text is the same on every machine.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const JOINTS = ['wrist', 'thumb-tip', 'index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-tip', 'pinky-finger-metacarpal'];
const MM = 0.001;

// ---- numbers from a seed ----
function randomFrom(seed) {                                            // mulberry32
  let a = seed >>> 0;
  const unit = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const normal = () => { let s = -6; for (let i = 0; i < 12; i++) s += unit(); return s; };   // near enough to a normal draw, and exact arithmetic
  return { unit, normal, vary: (x, share) => x * (1 + share * (2 * unit() - 1)) };
}

// ---- small vectors ----
const add = (...vs) => vs.reduce((m, v) => [m[0] + v[0], m[1] + v[1], m[2] + v[2]]);
const times = (v, k) => [v[0] * k, v[1] * k, v[2] * k];
const turn = ([x, y, z, w], v) => {                                    // a vector turned by a unit quaternion
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};
const unitQuat = (q) => { const l = Math.sqrt(q.reduce((m, x) => m + x * x, 0)); return q.map((x) => x / l); };
const ease = (k) => k * k * (3 - 2 * k);
const wave = (t, period) => { const k = (t / period) % 1; return k < 0.5 ? 2 * ease(2 * k) - 1 : 1 - 2 * ease(2 * k - 1); };   // -1 to 1 and back

// ---- the hand: palm down, fingers toward -z, a left hand's thumb side toward +x ----
const FINGER = [0, -0.28, -0.96];                                      // the index finger's direction, bent toward the palm
const TO_MIDDLE = [-1, 0, 0];                                          // across the finger, toward the middle finger
const ABOVE = [0, 0.96, -0.28];                                        // out of the back of the finger
const WRIST = [0, 0, 0], INDEX_META = [0.02, 0, -0.045], PINKY_META = [-0.025, 0, -0.04], INDEX_PROX = [0.025, 0, -0.11];
const INDEX_TIP = add(INDEX_PROX, times(FINGER, 0.08));
const hover = (along) => 14 + 0.8 * Math.max(0, along);                // mm above the finger, for a thumb `along` mm from the knuckle

/** The script of a thumb: where it is asked to be, in mm, over time. */
class Script {
  constructor(rnd, at) { this.rnd = rnd; this.keys = [{ t: 0, up: hover(at[0]), along: at[0], across: at[1] }]; this.jumps = []; this.lost = []; this.blocks = {}; }
  get now() { return this.keys.at(-1).t; }
  to([along, across], ms, up = hover(along)) { this.keys.push({ t: this.now + Math.round(ms), along, across, up }); return this; }
  hold(ms) { const { along, across, up } = this.keys.at(-1); return this.to([along, across], ms, up); }
  /** From rest to about `end` and back. */
  stroke(rest, end, { out, stay = 120, back, wait }) {
    const v = this.rnd.vary, size = v(1, 0.06), to = rest.map((x, i) => x + (end[i] - x) * size);
    return this.to(to, v(out, 0.12)).hold(stay).to(rest, v(back, 0.12)).hold(v(wait, 0.12));
  }
  /** The thumb seen `by` mm away for one frame. */
  jump(by, wait = 1500) { this.hold(wait / 2); this.jumps.push({ t: this.now, by }); return this.hold(wait / 2); }
  /** `ms` and the last `early` ms before them without a hand; the thumb is at `at` when it is seen again. */
  lose(ms, at, early = 0) { const from = this.now - early; this.to(at, ms); this.lost.push([from, this.now]); return this; }
  block(name, facts, fill) { const from = this.now; fill(); this.blocks[name] = { from, to: this.now, ...facts }; return this; }
  at(t) {
    let i = 1; while (i < this.keys.length - 1 && this.keys[i].t < t) i++;
    const a = this.keys[i - 1], b = this.keys[i], k = b.t > a.t ? ease(Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)))) : 1;
    return { along: a.along + (b.along - a.along) * k, across: a.across + (b.across - a.across) * k, up: a.up + (b.up - a.up) * k };
  }
}

function write(script, { about, seed, carried }) {
  const rnd = script.rnd, thumb = [], jumps = [...script.jumps];
  const lines = [JSON.stringify({ about: `Made up, not recorded: no person and no headset. Written by test/fixtures/make-thumb-traces.mjs with seed ${seed}. ${about}`, madeUp: true, seed, joints: JOINTS, hz: 18 })];
  const round = (v) => v.map((x) => Math.round(x * 1000) / 1000 + 0);
  const shake = (mm) => [rnd.normal() * mm * MM, rnd.normal() * mm * MM, rnd.normal() * mm * MM];
  let tremor = [0, 0, 0];                                              // 0.5 mm on each axis, nine tenths of it kept from one frame to the next
  for (let t = 0; t <= script.now; t += rnd.unit() < 0.01 ? 65 + Math.floor(rnd.unit() * 16) : 54 + Math.floor(rnd.unit() * 4)) {
    // carried: about 6 m one way and back again, 17 s each, at most 0.5 m/s, the hand turning about the vertical meanwhile
    const go = carried ? wave(t, 34000) : 0, rig = [2 * go, 0.3 * go, -2 * go, 0];
    const lost = script.lost.some(([a, b]) => t >= a && t < b);
    const p = script.at(t);
    if (!lost && jumps.length && t >= jumps[0].t) { const { by } = jumps.shift(); p.along += by[0]; p.across += by[1]; }
    const q = unitQuat([0.06 * wave(t, 9000), 0.1 * wave(t, 13000) + 0.4 * go, 0.05 * wave(t, 7000), 1]);
    tremor = add(times(tremor, 0.9), shake(0.218));
    const root = add(rig, [0.1, 1.2, -0.35], [0.01 * wave(t, 5000), 0.006 * wave(t, 6100), 0.01 * wave(t, 8300)], shake(0.5));
    const tip = add(INDEX_PROX, times(FINGER, p.along * MM), times(TO_MIDDLE, p.across * MM), times(ABOVE, p.up * MM), tremor);
    const l = [WRIST, tip, INDEX_META, INDEX_PROX, INDEX_TIP, PINKY_META].flatMap((j) => round(add(root, turn(q, add(j, shake(0.1))))));
    lines.push(JSON.stringify({ t, head: [0, 1.6, 0, 0, 0, 0, 1], rig: round(rig), l: lost ? null : l }));
    thumb.push(lost ? null : { along: p.along * MM, across: p.across * MM });
  }
  return { text: lines.join('\n') + '\n', blocks: script.blocks, thumb };
}
const many = (n, f) => { for (let i = 0; i < n; i++) f(i); };

/** Four blocks of twelve strokes each: across the finger both ways, slow toward the knuckle and fast back, slow toward the
 * tip and fast back. `strokes` is the count, `along` or `across` the length in metres as the joints show it. */
export function slidesTrace(seed = 1) {
  const s = new Script(randomFrom(seed), [40, 0]);
  // away from the middle finger the whole stroke is seen
  s.block('acrossAway', { strokes: 12, across: 0.05 }, () => { s.hold(500); many(12, () => s.stroke([40, 0], [40, -50], { out: 600, stay: 300, back: 300, wait: 1000 })); });
  s.to([40, -10], 1000);
  // toward it the finger hides the thumb: the same strokes show half their length, and four times the thumb is seen elsewhere for a frame
  s.block('acrossToward', { strokes: 12, across: 0.025 }, () => { s.hold(500); many(12, (i) => { s.stroke([40, -10], [40, 15], { out: 400, stay: 300, back: 400, wait: 1000 }); if (i % 3 === 2) s.jump([0, -35], 300); }); });
  s.to([70, -20], 1000);
  s.block('knuckle', { strokes: 12, along: 0.06 }, () => { s.hold(500); many(12, () => s.stroke([70, -20], [10, -30], { out: 1800, back: 400, wait: 400 })); });
  s.to([5, -30], 1000);
  s.block('tip', { strokes: 12, along: 0.07 }, () => { s.hold(500); many(12, () => s.stroke([5, -30], [75, -10], { out: 1800, back: 400, wait: 400 })); });
  s.lose(3000, [5, -30]).hold(1000);
  return write(s, { seed, carried: false, about: 'A left hand standing still, thumb strokes along and across the index finger; the hand is lost for 3 seconds near the end.' });
}

/** Four blocks for the joystick reader. `fires` is what a right reader reports, per direction, misreads included: a
 * thumb seen elsewhere for a frame cannot be told from a stroke. */
export function joystickTrace(seed = 2) {
  const s = new Script(randomFrom(seed), [20, -30]);
  s.block('right', { fires: { tip: 15, 'across-': 1 } }, () => {
    const rest = [20, -30];
    s.hold(3000); many(12, () => s.stroke(rest, [70, -10], { out: 500, back: 400, wait: 1300 })); s.jump([0, -35]);
    many(3, () => s.to([70, -30], 1250).hold(60).to(rest, 400).hold(1300));                                           // creeping out at 40 mm/s: too fast to be a rest, so a stroke
  });
  s.to([60, -20], 1500);
  s.block('left', { fires: { knuckle: 16, 'across-': 2 } }, () => {
    const rest = [60, -20], end = [10, -25];
    s.hold(3000); many(2, () => { many(6, () => s.stroke(rest, end, { out: 500, back: 500, wait: 1300 })); s.jump([0, -35]); });
    many(2, () => s.to(end, 500).to([52, -20], 500).hold(100).to(end, 500).to(rest, 500).hold(1300));                 // home but for 8 mm, and out again: two strokes each
  });
  s.to([35, -20], 1500);
  s.block('flick', { fires: { 'across+': 15, tip: 3 } }, () => {
    const rest = [35, -20], flick = { out: 150, stay: 100, back: 200, wait: 1300 };
    s.hold(3000); many(3, () => { many(5, () => s.stroke(rest, [40, 30], flick)); s.stroke(rest, [70, -10], { out: 400, back: 400, wait: 1300 }); });
  });
  s.to([60, -20], 1500);
  s.block('forward', { fires: { knuckle: 30, 'across-': 2, tip: 1 } }, () => {
    const rest = [60, -20], end = [5, -40], pace = { out: 500, back: 600, wait: 1300 };
    s.hold(3000); many(8, () => s.stroke(rest, end, pace));
    many(3, () => s.stroke(rest, [42, -20], { out: 250, back: 250, wait: 700 }));                                     // too small to count
    many(4, () => s.to([34, -20], 300).hold(100).to(rest, 300).hold(1300));                                           // 26 mm: just long enough to count
    many(2, () => s.to(end, 500).to([44, -20], 350).to(end, 350).to(rest, 600).hold(1300));                           // back half way and out again: one stroke
    s.jump([0, -35]);
    s.to(rest, 300, 150).to([20, -20], 300, 150).to(rest, 300, 150).to(rest, 300).hold(1300);                         // floating 150 mm above the finger: not read
    many(8, () => s.stroke(rest, end, pace));
    s.to([40, -20], 400).lose(2300, [30, -20], 200).hold(3000);                                                       // lost in mid move, found again in another place: not a stroke
    s.stroke([30, -20], [70, -20], pace).to(rest, 6000).hold(1500);                                                   // one stroke the other way, then a slow drift back to rest
    many(8, () => s.stroke(rest, end, pace)); s.jump([0, -35]);
  });
  return write(s, { seed, carried: true, about: 'A left hand carried through the room while its thumb strokes the index finger; the hand is lost for 2.5 seconds in the last block.' });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out'), out = i > 0 && process.argv[i + 1];
  if (!out) { console.error('usage: node test/fixtures/make-thumb-traces.mjs --out <folder>'); process.exit(2); }
  fs.mkdirSync(out, { recursive: true });
  for (const [name, trace] of [['slides', slidesTrace()], ['joystick', joystickTrace()]]) {
    const file = path.join(out, `${name}.ndjson.gz`);
    fs.writeFileSync(file, zlib.gzipSync(trace.text));
    console.log(`${file}: ${trace.thumb.length} frames, blocks (s) ${Object.entries(trace.blocks).map(([n, b]) => `${n} ${(b.from / 1000).toFixed(1)}-${(b.to / 1000).toFixed(1)}`).join(', ')}`);
  }
}
