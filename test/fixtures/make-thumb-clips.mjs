// Writes a small public repertoire of thumb strokes for the emulated headset: a hand resting palm down in a seated
// wearer's lap, its thumb tip moving along the index finger (toward the tip, toward the knuckle) or across it (out of
// the hand, in under the finger), each stroke slow out and fast back over about 1.2 s, as a trace file of 25-joint
// frames (client/src/hands.js JOINTS) and a gesture library pointing into it (the shape test/embodied/build-gestures.mjs
// writes: { trace, fromT, toT, hand, meta }). The joints are a drawn skeleton, not a recording: the clips carry no
// headset label, so under the headset's reading they move no one, and under the page's own reading they carry only the
// motion. Real recordings of a wearer live outside the repository and are named by a site file.
//
//   node test/fixtures/make-thumb-clips.mjs --out <folder>      writes <folder>/thumb-clips.ndjson and <folder>/thumb-clips.json
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };

// A right hand, palm down, fingers along -z (away from the body), thumb to the left (-x), in metres from the wrist.
// Finger joints: metacarpal, proximal, intermediate, distal, tip. Rough adult proportions.
const RIGHT = {
  wrist: [0, 0, 0],
  thumb: [[-0.025, -0.01, -0.03], [-0.05, -0.012, -0.055], [-0.07, -0.012, -0.075], [-0.085, -0.012, -0.09]],
  index: [[-0.02, 0, -0.06], [-0.025, 0, -0.1], [-0.027, 0, -0.14], [-0.028, 0, -0.165], [-0.029, 0, -0.185]],
  middle: [[0, 0, -0.06], [0, 0, -0.1], [0, 0, -0.145], [0, 0, -0.172], [0, 0, -0.192]],
  ring: [[0.02, 0, -0.058], [0.023, 0, -0.095], [0.025, 0, -0.135], [0.026, 0, -0.16], [0.027, 0, -0.178]],
  pinky: [[0.04, 0, -0.055], [0.045, 0, -0.085], [0.048, 0, -0.115], [0.05, 0, -0.135], [0.051, 0, -0.15]],
};
/** The 25 joints of one hand, in hands.js order, with the thumb tip displaced by `thumb` [dx, dy, dz] (metres). */
export function handJoints(side, thumb = [0, 0, 0]) {
  const mirror = side === 'left' ? -1 : 1;
  const order = [RIGHT.wrist, ...RIGHT.thumb, ...RIGHT.index, ...RIGHT.middle, ...RIGHT.ring, ...RIGHT.pinky];
  const out = [];
  order.forEach((p, i) => { const q = [p[0] * mirror, p[1], p[2]]; if (i === 4) { q[0] += thumb[0] * mirror; q[1] += thumb[1]; q[2] += thumb[2]; } out.push(...q); });
  return out;
}
// The thumb's rest beside the index finger's proximal joint, and the four strokes, as displacements of the thumb tip.
// Along the finger is -z (toward the tip) for both hands; across is x, out of the hand being away from the index finger.
const REST = { dx: 0.045, dy: 0.012, dz: -0.02 };   // from the drawn thumb tip to a point 1 cm off the index finger near its proximal joint
const STROKES = {
  'thumb-toward-tip': [0, 0, -0.045],
  'thumb-toward-knuckle': [0, 0, 0.045],
  'thumb-across-out': [-0.035, 0, 0],
  'thumb-across-in': [0.03, -0.01, 0],
};
const ease = (k) => k * k * (3 - 2 * k);
/** Frames of one stroke: 300 ms rest, 700 ms slow out, 150 ms fast back, 350 ms rest, 20 frames a second. */
export function strokeFrames(side, stroke, { t0 = 0, hz = 20, head = [0, 1.18, 0, 0, 0, 0, 1], rig = [0, 0, 0, 0] } = {}) {
  const d = STROKES[stroke]; if (!d) throw new Error(`unknown stroke ${stroke}`);
  const mirror = side === 'left' ? -1 : 1;
  // the hand in the lap: 0.34 m under the head, 0.30 m forward, a little to its own side
  const wrist = [head[0] + 0.12 * mirror, head[1] - 0.34, head[2] - 0.3];
  const frames = [];
  for (let ms = 0; ms <= 1500; ms += 1000 / hz) {
    let k = 0;
    if (ms < 300) k = 0; else if (ms < 1000) k = ease((ms - 300) / 700); else if (ms < 1150) k = 1 - (ms - 1000) / 150; else k = 0;
    const thumb = [REST.dx + d[0] * k, REST.dy + d[1] * k, REST.dz + d[2] * k];
    const J = handJoints(side, thumb).map((v, i) => +(v + wrist[i % 3]).toFixed(4));   // handJoints mirrors the thumb's x for a left hand
    frames.push({ t: Math.round(t0 + ms), head: head.map((v) => +v.toFixed(4)), rig, l: side === 'left' ? J : null, r: side === 'right' ? J : null, push: 0 });
  }
  return frames;
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === new URL(import.meta.url).pathname;
if (isMain) {
  const out = path.resolve(arg('out', 'test-results/thumb-clips'));
  fs.mkdirSync(out, { recursive: true });
  const trace = path.join(out, 'thumb-clips.ndjson'), lib = {};
  const lines = []; let t = 1000;
  for (const side of ['right', 'left']) for (const stroke of Object.keys(STROKES)) {
    const frames = strokeFrames(side, stroke, { t0: t });
    lines.push(...frames.map((f) => JSON.stringify(f)));
    lib[`${side}-${stroke}`] = [{ trace, fromT: t, toT: t + 1500, hand: side, meta: [] }];
    t += 2000;
  }
  fs.writeFileSync(trace, lines.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'thumb-clips.json'), JSON.stringify(lib, null, 1));
  console.log(`wrote ${lines.length} frames to ${trace} and ${Object.keys(lib).length} clips to ${path.join(out, 'thumb-clips.json')}`);
}
