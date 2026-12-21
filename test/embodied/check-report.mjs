#!/usr/bin/env node
// Summary of a logged thumb check (client/check.html, stored by the server under <data>/checks/<id>.ndjson).
//
//   node test/embodied/check-report.mjs <file.ndjson>
//
// For each hand and kind of prompt (tip hold, knuckle hold, rest, turn right, turn left, back up, tilt forward and
// back, roll right and left): the thumb tip in the index finger's frame (thumbInFingerFrame in shared/thumb-joystick.js),
// median and 10th to 90th percentile of `along`, `across` and `off`, over the last 2.5 s of each hold and all of each
// rest; the hand's pitch and roll; the share of frames in which the hand was tracked. For the turn prompts it says
// whether the thumb went toward the tip or the knuckle, from the sign of `along` against the same hand's rest median.
// Prints a table and writes nothing.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { thumbInFingerFrame } from '../../shared/thumb-joystick.js';
import { checkSteps } from '../../shared/check-steps.js';

export const HOLD_TAIL_MS = 2500;   // a hold is read over its last 2.5 s: the first part is the thumb getting there
// 25-joint layout (WebXR XRHand order, client/src/hands.js JOINTS)
const WRIST = 0, THUMB_TIP = 4, INDEX_META = 5, INDEX_PROX = 6, INDEX_TIP = 9, MIDDLE_PROX = 11, PINKY_META = 20;
const KIND_ORDER = ['rest', 'tip', 'knuckle', 'turn-right', 'turn-left', 'back-up', 'tilt-forward', 'tilt-back', 'roll-right', 'roll-left'];
const ANGLE_KINDS = new Set(['rest', 'tilt-forward', 'tilt-back', 'roll-right', 'roll-left']);

const joint = (J, i) => [J[3 * i], J[3 * i + 1], J[3 * i + 2]];
const deg = (r) => (r * 180) / Math.PI;

/** The thumb tip in the index finger's frame, from one hand's 75 numbers. */
export function fingerFrame(J, side) {
  return thumbInFingerFrame({ wrist: joint(J, WRIST), indexMeta: joint(J, INDEX_META), indexProx: joint(J, INDEX_PROX), indexTip: joint(J, INDEX_TIP), pinkyMeta: joint(J, PINKY_META), thumbTip: joint(J, THUMB_TIP) }, side === 'left');
}

/** The hand's pitch and roll in degrees. Pitch: the wrist to the middle finger's first joint against the horizontal,
 *  positive with the fingers up. Roll: the pinky knuckle to the index knuckle against the horizontal, positive with the
 *  thumb side up. */
export function handAngles(J) {
  const w = joint(J, WRIST), m = joint(J, MIDDLE_PROX), im = joint(J, INDEX_META), pm = joint(J, PINKY_META);
  const f = [m[0] - w[0], m[1] - w[1], m[2] - w[2]], a = [im[0] - pm[0], im[1] - pm[1], im[2] - pm[2]];
  return { pitch: deg(Math.asin(f[1] / (Math.hypot(...f) || 1))), roll: deg(Math.asin(a[1] / (Math.hypot(...a) || 1))) };
}

/** Linear-interpolated percentile of a list of numbers (p in 0..1); null for an empty list. */
export function percentile(xs, p) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), k = (s.length - 1) * p, lo = Math.floor(k), hi = Math.ceil(k);
  return s[lo] + (s[hi] - s[lo]) * (k - lo);
}
const spread = (xs) => ({ median: percentile(xs, 0.5), p10: percentile(xs, 0.1), p90: percentile(xs, 0.9), n: xs.length });

/** The kind of prompt a frame was logged under: from the step list when the step's text matches, else by the prompt's words. */
const STEPS = checkSteps();
export function kindOf(f) {
  const s = STEPS[f.step];
  if (s && s.text === f.prompt) return s.kind;
  const p = String(f.prompt || '');
  if (/^Rest\b|rest, thumb relaxed/.test(p)) return 'rest';
  if (/toward the fingertip/.test(p)) return 'tip';
  if (/toward the knuckle/.test(p)) return 'knuckle';
  if (/TURN RIGHT/.test(p)) return 'turn-right';
  if (/TURN LEFT/.test(p)) return 'turn-left';
  if (/BACK UP/.test(p)) return 'back-up';
  if (/tilt .*forward/.test(p)) return 'tilt-forward';
  if (/tilt .*back/.test(p)) return 'tilt-back';
  if (/roll .*right/.test(p)) return 'roll-right';
  if (/roll .*left/.test(p)) return 'roll-left';
  return f.phase || 'other';
}

/** The summary of a check: one row per hand and prompt kind, and the turn directions.
 *  @param {{t:number, step:number, prompt:string, hand:'left'|'right'|null, phase:string, l:number[]|null, r:number[]|null}[]} frames */
export function summarise(frames) {
  // the frames of each step taken (one entry per step index), with the hand the prompt names
  const runs = new Map();
  for (const f of frames) {
    if (!f.hand || (f.phase !== 'hold' && f.phase !== 'rest')) continue;
    let r = runs.get(f.step); if (!r) runs.set(f.step, (r = { hand: f.hand, kind: kindOf(f), phase: f.phase, frames: [] }));
    r.frames.push(f);
  }
  const rows = new Map();
  for (const r of runs.values()) {
    const key = `${r.hand} ${r.kind}`;
    let row = rows.get(key); if (!row) rows.set(key, (row = { hand: r.hand, kind: r.kind, frames: 0, tracked: 0, along: [], across: [], off: [], pitch: [], roll: [] }));
    const tEnd = r.frames[r.frames.length - 1].t;
    for (const f of r.frames) {
      const J = r.hand === 'left' ? f.l : f.r;
      row.frames++; if (J) row.tracked++;
      if (!J || (r.phase === 'hold' && f.t <= tEnd - HOLD_TAIL_MS)) continue;
      const ff = fingerFrame(J, r.hand), a = handAngles(J);
      row.along.push(ff.along); row.across.push(ff.across); row.off.push(ff.off); row.pitch.push(a.pitch); row.roll.push(a.roll);
    }
  }
  const out = [...rows.values()].map((row) => ({ hand: row.hand, kind: row.kind, frames: row.frames, tracked: row.frames ? row.tracked / row.frames : 0,
    along: spread(row.along), across: spread(row.across), off: spread(row.off), pitch: spread(row.pitch), roll: spread(row.roll) }));
  out.sort((a, b) => (a.hand === b.hand ? KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) : a.hand === 'right' ? -1 : 1));
  const get = (hand, kind) => out.find((r) => r.hand === hand && r.kind === kind);
  const turns = {};
  for (const kind of ['turn-right', 'turn-left']) {
    const row = get('left', kind), rest = get('left', 'rest');
    if (!row?.along.n || !rest?.along.n) { turns[kind] = null; continue; }
    turns[kind] = row.along.median > rest.along.median ? 'tip' : 'knuckle';
  }
  return { rows: out, turns, get };
}

const mm = (x) => (x == null ? '   -' : String(Math.round(x * 1000)).padStart(4));
const dg = (x) => (x == null ? '   -' : String(Math.round(x)).padStart(4));
const band = (s, f) => `${f(s.median)} [${f(s.p10)},${f(s.p90)}]`;

/** The table as text: thumb positions in millimetres, angles in degrees. */
export function formatReport({ rows, turns }) {
  const lines = ['hand  prompt        frames tracked   along mm (p10,p90)    across mm             off mm                pitch deg             roll deg'];
  for (const r of rows) {
    const ang = ANGLE_KINDS.has(r.kind);
    lines.push([r.hand.padEnd(5), r.kind.padEnd(13), String(r.frames).padStart(6), `${Math.round(r.tracked * 100)}%`.padStart(7), '  ',
      band(r.along, mm).padEnd(21), band(r.across, mm).padEnd(21), band(r.off, mm).padEnd(21),
      ang ? band(r.pitch, dg).padEnd(21) : ''.padEnd(21), ang ? band(r.roll, dg) : ''].join(' '));
  }
  lines.push('');
  lines.push('along: thumb tip from the index finger\'s first joint toward its tip; across and off: to the side of and away from the finger.');
  lines.push('pitch: wrist to middle knuckle against the horizontal, + = fingers up. roll: pinky knuckle to index knuckle against the horizontal, + = thumb side up.');
  lines.push('Holds over their last 2.5 s, rests whole; median [10th, 90th percentile]. Pitch and roll shown for rest and the tilt and roll prompts.');
  lines.push('');
  for (const [kind, label] of [['turn-right', 'turn right'], ['turn-left', 'turn left']]) {
    lines.push(turns[kind] ? `${label} = toward the ${turns[kind] === 'tip' ? 'tip' : 'knuckle'}` : `${label}: not enough tracked frames`);
  }
  return lines.join('\n');
}

export function readCheck(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node test/embodied/check-report.mjs <file.ndjson>'); process.exit(1); }
  const frames = readCheck(file);
  console.log(`${file}: ${frames.length} frames over ${((frames.at(-1)?.t ?? 0) / 1000).toFixed(1)} s`);
  console.log(formatReport(summarise(frames)));
}
