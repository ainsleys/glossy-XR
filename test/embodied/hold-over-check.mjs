#!/usr/bin/env node
// Scores the held-thumb reader (shared/thumb-hold.js) on a logged thumb check: a seated wearer asked to rest, hold
// the thumb toward the fingertip or the knuckle, and show how they would turn and back up, one prompt at a time.
//
//   node test/embodied/hold-over-check.mjs <check.ndjson> [--turn along|across]
//
// The check file holds one frame a line, { t, step, prompt, hand, phase, head, l, r }, with each hand's 25 joints (75
// numbers, client/src/hands.js JOINTS) or null. The reader runs over each hand's tracked frames in order, the way the
// page feeds it, whatever the prompt. Per prompt step it prints, for holds, the last 1.5 s of the hold: the share of
// frames reading the prompt's intended command and the command read most; for rests, the share of frames reading any
// command. Then a summary line per hand.
// The wrist positions fed to the reader's jump check are the recording's scene-space ones; that is right for a check, in which nobody travels, but a recording with travel in it would need rig-local wrists (the page
// gives the reader the wrist in the rig's space). `--turn` picks the left hand's reader (default along). The check file can sit
// under a private path: only numbers are printed, and nothing is written.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { thumbInFingerFrame } from '../../shared/thumb-joystick.js';
import { HandHold } from '../../shared/thumb-hold.js';

export const TAIL_MS = 1500;   // a hold is read over its last 1.5 s: the first part is the thumb getting there
const WRIST = 0, THUMB_TIP = 4, INDEX_META = 5, INDEX_PROX = 6, INDEX_TIP = 9, PINKY_META = 20;
const joint = (J, i) => [J[3 * i], J[3 * i + 1], J[3 * i + 2]];

/** The thumb tip in the finger frame of one hand's 75 numbers: along and across from thumbInFingerFrame, off the page's way. */
export function fingerFrame(J, side) {
  const prox = joint(J, INDEX_PROX), tip = joint(J, THUMB_TIP);
  const f = thumbInFingerFrame({ wrist: joint(J, WRIST), indexMeta: joint(J, INDEX_META), indexProx: prox, indexTip: joint(J, INDEX_TIP), pinkyMeta: joint(J, PINKY_META), thumbTip: tip }, side === 'left');
  const d2 = (tip[0] - prox[0]) ** 2 + (tip[1] - prox[1]) ** 2 + (tip[2] - prox[2]) ** 2;
  return { along: f.along, across: f.across, off: Math.sqrt(Math.max(0, d2 - f.along * f.along)) };
}

/** What a prompt asks for, by its words: a short name and the command meant ('none' for a rest, null when no command is meant but the hand is busy). */
export function promptKind(prompt, hand) {
  const p = String(prompt || '');
  if (/^Rest\b|rest, thumb relaxed/.test(p)) return { kind: 'rest', want: 'none' };
  if (/toward the fingertip/.test(p)) return { kind: 'tip', want: hand === 'right' ? 'forward' : 'turn-right' };
  if (/toward the knuckle/.test(p)) return { kind: 'knuckle', want: hand === 'right' ? 'back' : 'turn-left' };
  if (/TURN RIGHT/.test(p)) return { kind: 'turn-right', want: 'turn-right' };
  if (/TURN LEFT/.test(p)) return { kind: 'turn-left', want: 'turn-left' };
  if (/BACK UP/.test(p)) return { kind: 'back-up', want: 'back' };
  if (/tilt .*forward/.test(p)) return { kind: 'tilt-fwd', want: null };
  if (/tilt .*back/.test(p)) return { kind: 'tilt-back', want: null };
  if (/roll .*right/.test(p)) return { kind: 'roll-right', want: null };
  if (/roll .*left/.test(p)) return { kind: 'roll-left', want: null };
  return { kind: 'other', want: null };
}

/** Runs one reader per hand over the frames. Returns per step { step, hand, phase, kind, want, n, share, top, any, read }. */
export function score(frames, { turn = 'along', ...over } = {}) {
  const readings = { left: new Map(), right: new Map() };   // frame index -> cmd
  const begins = { left: new Map(), right: new Map() };     // frame index -> the command that began there
  for (const side of ['left', 'right']) {
    const key = side === 'left' ? 'l' : 'r', hand = new HandHold({ hand: side, turn, ...over });   // as the page feeds it
    let was = 'none';
    frames.forEach((f, i) => {
      const J = f[key];
      if (!J) { hand.feed(f.t, { tracked: false }); return; }
      const ff = fingerFrame(J, side), cmd = hand.feed(f.t, { tracked: true, wrist: joint(J, WRIST), sample: ff }).cmd;
      readings[side].set(i, cmd);
      if (cmd !== was && cmd !== 'none') begins[side].set(i, cmd);
      was = cmd;
    });
  }
  const steps = new Map();
  frames.forEach((f, i) => {
    if (!f.hand || (f.phase !== 'hold' && f.phase !== 'rest')) return;
    let s = steps.get(f.step); if (!s) steps.set(f.step, (s = { step: f.step, hand: f.hand, phase: f.phase, ...promptKind(f.prompt, f.hand), idx: [] }));
    s.idx.push(i);
  });
  const out = [];
  for (const s of steps.values()) {
    const tEnd = frames[s.idx.at(-1)].t;
    const use = s.phase === 'hold' ? s.idx.filter((i) => frames[i].t > tEnd - TAIL_MS) : s.idx;
    const late = s.idx.filter((i) => frames[i].t > tEnd - TAIL_MS).map((i) => readings[s.hand].get(i)).filter((c) => c !== undefined);
    const cmds = use.map((i) => readings[s.hand].get(i)).filter((c) => c !== undefined);
    const alongs = use.map((i) => frames[i][s.hand === 'left' ? 'l' : 'r']).filter(Boolean).map((J) => fingerFrame(J, s.hand).along).sort((a, b) => a - b);
    const q = (p) => (alongs.length ? alongs[Math.round((alongs.length - 1) * p)] : null);
    const count = {}; for (const c of cmds) count[c] = (count[c] || 0) + 1;
    const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '-';
    const n = cmds.length;
    out.push({ step: s.step, hand: s.hand, phase: s.phase, kind: s.kind, want: s.want, n, top, count,
      share: n && s.want && s.want !== 'none' ? (count[s.want] || 0) / n : null,
      any: n ? cmds.filter((c) => c !== 'none').length / n : 0,
      spread: q(0.9) == null ? null : q(0.9) - q(0.1),
      lateN: late.length, lateAny: late.length ? late.filter((c) => c !== 'none').length / late.length : 0,
      begun: s.idx.filter((i) => begins[s.hand].has(i)).map((i) => begins[s.hand].get(i)),
      tracked: s.idx.length ? s.idx.filter((i) => readings[s.hand].has(i)).length / s.idx.length : 0 });
  }
  return out.sort((a, b) => a.step - b.step);
}

const pct = (x) => (x == null ? '   -' : `${Math.round(x * 100)}%`.padStart(4));
const HELD = 0.6;   // a hold counts as read when over 60 % of its last 1.5 s reads the intended command

/** The table and the summary lines as text. */
export function formatScore(rows, turn) {
  const lines = [`left hand turn reader: ${turn}`, 'step hand  prompt      frames  intended      read  most read   any cmd  late  spread  commands read (frames)          begun in the step'];
  for (const r of rows) {
    const cmds = Object.entries(r.count).map(([c, n]) => `${c} ${n}`).join(', ');
    lines.push([String(r.step).padStart(4), r.hand.padEnd(5), (r.phase === 'rest' ? 'rest' : r.kind).padEnd(11), String(r.n).padStart(6), ' ',
      (r.want || '(none meant)').padEnd(12), pct(r.share), ' ', r.top.padEnd(10), pct(r.any).padStart(8), r.phase === 'rest' ? pct(r.lateAny) : '    ', (r.spread == null ? '-' : String(Math.round(r.spread * 1000))).padStart(7), ' ', cmds.padEnd(32), r.begun.join(' ') || '-'].join(' '));
  }
  lines.push('');
  lines.push(`Holds: last ${TAIL_MS / 1000} s; rests whole. "read": the share of those frames reading the intended command; "any cmd": the share reading any command;`);
  lines.push(`"late": for rests, the share reading any command over the rest's last ${TAIL_MS / 1000} s (the wearer often held into the first second of a rest, then came back);`);
  lines.push(`"spread": the 10th to 90th percentile range of \`along\` over the same frames, mm (a held thumb spreads a few mm; a thumb moving back and forth tens); "begun": each command that began in the step.`);
  lines.push(`A hold counts as read over ${HELD * 100} %.`);
  for (const hand of ['right', 'left']) {
    const mine = rows.filter((r) => r.hand === hand);
    const parts = [];
    for (const kind of ['tip', 'knuckle', 'back-up', 'turn-right', 'turn-left']) {
      const hs = mine.filter((r) => r.phase === 'hold' && r.kind === kind); if (!hs.length) continue;
      parts.push(`${kind} ${hs.filter((r) => r.share > HELD).length}/${hs.length} read as ${hs[0].want} (${hs.map((r) => pct(r.share).trim()).join(' ')})`);
    }
    const others = mine.filter((r) => r.phase === 'hold' && r.want === null);
    if (others.length) parts.push(`tilt/roll holds firing ${others.map((r) => pct(r.any).trim()).join(' ')}`);
    const rests = mine.filter((r) => r.phase === 'rest'), rn = rests.reduce((m, r) => m + r.n, 0), rf = rests.reduce((m, r) => m + r.any * r.n, 0);
    const ln = rests.reduce((m, r) => m + r.lateN, 0), lf = rests.reduce((m, r) => m + r.lateAny * r.lateN, 0);
    parts.push(`rests reading a command ${pct(rn ? rf / rn : 0).trim()} of frames whole, ${pct(ln ? lf / ln : 0).trim()} over their last ${TAIL_MS / 1000} s (worst ${pct(Math.max(0, ...rests.map((r) => r.lateAny))).trim()})`);
    const stray = mine.filter((r) => r.phase === 'rest').reduce((m, r) => m + r.begun.length, 0) + mine.filter((r) => r.phase === 'hold').reduce((m, r) => m + r.begun.filter((c) => c !== r.want).length, 0);
    parts.push(`commands begun other than the one asked for: ${stray}`);
    lines.push(`summary ${hand}${hand === 'left' ? ` (${turn})` : ''}: ${parts.join('; ')}`);
  }
  return lines.join('\n');
}

export function readCheck(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--turn');
  const ti = args.indexOf('--turn'), turn = ti >= 0 ? args[ti + 1] : 'along';
  if (!file || !['along', 'across'].includes(turn)) { console.error('usage: node test/embodied/hold-over-check.mjs <check.ndjson> [--turn along|across]'); process.exit(1); }
  const frames = readCheck(file);
  console.log(`${frames.length} frames over ${((frames.at(-1)?.t ?? 0) / 1000).toFixed(1)} s`);
  console.log(formatScore(score(frames, { turn }), turn));
}
