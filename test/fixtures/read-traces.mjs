// Reads hand traces for the unit tests of the thumb readers: the made-up ones of make-thumb-traces.mjs, and recorded ones
// from a folder outside the repository when GLOSSY_TEST_TRACES names it. That folder holds an index, traces.json:
//   { "slides":   { "file": "<name>.ndjson.gz", "blocks": { "tip": [from, to], "knuckle": …, "acrossAway": …, "acrossToward": … },
//                   "strokes": { "tip": [least, most], "knuckle": [least, most] } },
//     "joystick": { "file": "<name>.ndjson.gz", "blocks": { "forward": [from, to], "flick": …, "left": …, "right": … } } }
// with the blocks in seconds. With the variable set and no such index, or a file it names missing, each test that needs it fails
// and names the path; they are skipped only when the variable is not set. A recording of a hand belongs to the person who made it, so none is stored here.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { thumbInFingerFrame } from '../../shared/thumb-joystick.js';
import { JOINTS } from './make-thumb-traces.mjs';

const at = (l, name) => { const i = 3 * JOINTS.indexOf(name); return [l[i], l[i + 1], l[i + 2]]; };

/** The frames of a trace, each with the thumb in the finger's frame: { t, seen, along, across, off }, NaN when the hand is lost. `left`: a left hand. */
export function framesOf(text, left = true) {
  return text.trim().split('\n').slice(1).map((line) => {
    const { t, l } = JSON.parse(line);
    if (!l) return { t, seen: false, along: NaN, across: NaN, off: NaN };
    return { t, seen: true, ...thumbInFingerFrame({ wrist: at(l, 'wrist'), indexMeta: at(l, 'index-finger-metacarpal'), indexProx: at(l, 'index-finger-phalanx-proximal'), indexTip: at(l, 'index-finger-tip'), pinkyMeta: at(l, 'pinky-finger-metacarpal'), thumbTip: at(l, 'thumb-tip') }, left) };
  });
}
/** The frames of one block, `from` and `to` in ms. */
export const within = (frames, { from, to }) => frames.filter((f) => f.t >= from && f.t < to);

const folder = process.env.GLOSSY_TEST_TRACES;
/** The `skip` option of a test that needs recorded traces. */
export const noRecording = folder ? false : 'GLOSSY_TEST_TRACES names no folder of recorded traces';
/** A recorded trace by its name in the index: { frames, blocks, strokes }, the blocks in ms. */
export function recorded(name) {
  const entry = JSON.parse(fs.readFileSync(path.join(folder, 'traces.json'), 'utf8'))[name];
  const blocks = Object.fromEntries(Object.entries(entry.blocks).map(([k, [a, z]]) => [k, { from: a * 1000, to: z * 1000 }]));
  return { frames: framesOf(zlib.gunzipSync(fs.readFileSync(path.join(folder, entry.file))).toString()), blocks, strokes: entry.strokes };
}
