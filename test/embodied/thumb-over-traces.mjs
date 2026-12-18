// Measures every thumb reader over whole worn sessions, the way the driver replays them: the hand's joints interpolated
// between trace frames and each reader stepped 90 times a second on the trace clock. Written after the 18 Dec 2026
// headset session, in which the page's own slide detector logged 56 pushes in 175 s of a seated wearer who made about
// twenty strokes, and the headset's labels moved the wearer in the wrong direction: no test had ever run a reader over a
// session in which the wearer was doing something other than the stroke the reader was built on.
//
//   node test/embodied/thumb-over-traces.mjs --session <folder>          a folder holding trace*.ndjson and events.json (a session export)
//   node test/embodied/thumb-over-traces.mjs --trace <file.ndjson[.gz]> [--events <events.json>] [--from <s> --to <s>]
//
// Readers: `ours`, the page's slide detector (shared/thumb-slide.js, with travel.js's settle and jump rules), and
// `joystick` (shared/thumb-joystick.js). With an events file the headset's own labels (input:microgesture), the page's
// logged thumb events (input:thumb) and its moves are read too, so the tool's count can be set against what the page
// logged live (the page sampled at the display rate, the trace holds about 18 to 20 frames a second, so they differ).
// Per hand and per reader: fires, fires a minute, and the split between stretches where a note was recording and the
// rest. A fire is a move under the page's mapping (both hands moving, the scooter): every slide-detector event moves
// or brakes; a headset label moves unless its intent is none or it is the opposite of the last one within 900 ms.
// The traces stay where they are; nothing is written. A session folder under a private path is fine: only numbers come out.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { SlideDetector } from '../../shared/thumb-slide.js';
import { ThumbJoystick, thumbInFingerFrame } from '../../shared/thumb-joystick.js';

// The page's finger frame (travel.js sampleThumb): origin at the index finger's proximal joint, axis to its tip.
const LAYOUTS = {
  // the 25 joints of client/src/hands.js JOINTS, 75 numbers a hand
  75: { wrist: 0, thumbTip: 4, indexMeta: 5, indexProx: 6, indexTip: 9, pinkyMeta: 20 },
  // the six joints of the Oct 2026 thumb fixtures (test/fixtures/traces), 18 numbers a hand
  18: { wrist: 0, thumbTip: 1, indexMeta: 2, indexProx: 3, indexTip: 4, pinkyMeta: 5 },
};
const SETTLE_MS = 300, JUMP_M = 0.03;   // travel.js THUMB_SETTLE_MS, THUMB_JUMP_M
const RETURN_MS = 900;                   // travel.js RETURN_MS
const THUMB = {                          // travel.js THUMB
  left: { 'swipe-right': 'push', 'swipe-left': 'brake', 'swipe-forward': 'none', 'swipe-backward': 'none', 'tap-thumb': 'brake' },
  right: { 'swipe-left': 'turn-right', 'swipe-right': 'turn-left', 'swipe-forward': 'none', 'swipe-backward': 'none', 'tap-thumb': 'none' },
};
const OPPOSITE = { push: 'brake', brake: 'push', 'turn-left': 'turn-right', 'turn-right': 'turn-left' };

/** Frames of a trace file (.ndjson or .ndjson.gz): a header line without `t` is kept aside as `meta`. */
export function loadTrace(file) {
  let text = fs.readFileSync(file); if (file.endsWith('.gz')) text = zlib.gunzipSync(text);
  const rows = text.toString().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const meta = rows.length && rows[0].t === undefined ? rows.shift() : null;
  const frames = rows.filter((f) => typeof f.t === 'number');
  let layout = null;
  if (meta?.joints) layout = Object.fromEntries(Object.entries({ wrist: 'wrist', thumbTip: 'thumb-tip', indexMeta: 'index-finger-metacarpal', indexProx: 'index-finger-phalanx-proximal', indexTip: 'index-finger-tip', pinkyMeta: 'pinky-finger-metacarpal' }).map(([k, n]) => [k, meta.joints.indexOf(n)]));
  else { const f = frames.find((x) => x.l || x.r); layout = f ? LAYOUTS[(f.l || f.r).length] : null; }
  if (!layout) throw new Error(`${file}: unknown joint layout`);
  return { meta, frames, layout };
}
const pick = (a, i) => [a[3 * i], a[3 * i + 1], a[3 * i + 2]];
const lerp = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
/**
 * The thumb tip in the finger frame of one hand's joints: { along, across, off }. `along` and `across` come from
 * thumbInFingerFrame (the joystick's frame). `off` is the page's (travel.js sampleThumb): the thumb tip's distance from
 * the finger's axis, sqrt(|d|^2 - along^2). thumbInFingerFrame's own `off` is hypot(across, up) in a frame whose palm
 * normal is not square to the finger, and it differs from the page's by up to several centimetres (found in review).
 */
export function fingerFrame(joints, layout, side) {
  const prox = pick(joints, layout.indexProx), tip = pick(joints, layout.thumbTip);
  const f = thumbInFingerFrame({ wrist: pick(joints, layout.wrist), indexMeta: pick(joints, layout.indexMeta), indexProx: prox, indexTip: pick(joints, layout.indexTip), pinkyMeta: pick(joints, layout.pinkyMeta), thumbTip: tip }, side === 'left');
  const d2 = (tip[0] - prox[0]) ** 2 + (tip[1] - prox[1]) ** 2 + (tip[2] - prox[2]) ** 2;
  return { along: f.along, across: f.across, off: Math.sqrt(Math.max(0, d2 - f.along * f.along)) };
}

/**
 * Both readers over one hand of a trace at `hz`, with the page's settle-after-reappearing and jump rules.
 * @returns {{ ours: {t, intent, along, off}[], joystick: {t, dir, size}[], frames: number, tracked: number, lost: number, seconds: number }}
 */
export function readersOver(frames, layout, side, { hz = 90, from = -Infinity, to = Infinity } = {}) {
  const key = side === 'left' ? 'l' : 'r';
  const slide = new SlideDetector(), joy = new ThumbJoystick();
  const out = { ours: [], joystick: [], frames: 0, tracked: 0, lost: 0, seconds: 0 };
  let seen = 0, lastAlong = null, i = 0, wasTracked = false;
  const t0 = Math.max(frames[0].t, from), t1 = Math.min(frames.at(-1).t, to);
  out.seconds = Math.max(0, (t1 - t0) / 1000);
  for (let t = t0; t <= t1; t += 1000 / hz) {
    while (i < frames.length - 2 && frames[i + 1].t <= t) i++;
    const a = frames[i], b = frames[Math.min(i + 1, frames.length - 1)];
    out.frames++;
    // A frame without the hand is a lost hand, as in the driver. A gap of over 250 ms between frames counts as lost
    // too: that is the tool's own rule (the page sees frames at the display rate and has no such gap).
    if (!a[key] || !b[key] || b.t - a.t > 250) { if (wasTracked) out.lost++; wasTracked = false; seen = 0; lastAlong = null; slide.reset(); joy.reset(); continue; }
    out.tracked++; wasTracked = true;
    const k = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 0;
    const ff = fingerFrame(lerp(a[key], b[key], k), layout, side);
    if (!seen) seen = t;
    if (t - seen < SETTLE_MS) continue;                                              // a hand that just (re)appeared is not read
    // A tracking glitch starts the reader over, as on the page. Interpolation spreads a jump between two trace frames
    // over several 90 Hz steps, so this fires less often here than it does live; the live counts run higher partly for that.
    if (lastAlong !== null && Math.abs(ff.along - lastAlong) > JUMP_M) { seen = t; lastAlong = null; slide.reset(); continue; }
    lastAlong = ff.along;
    const s = slide.sample(t, ff.along, ff.off); if (s) out.ours.push({ t: Math.round(t), intent: s, along: +ff.along.toFixed(3), off: +ff.off.toFixed(3) });
    const j = joy.sample(t, ff.along, ff.across, ff.off); if (j) out.joystick.push({ t: Math.round(t), dir: j.dir, size: +j.size.toFixed(3) });
  }
  return out;
}

/** Rows of a session export's events.json (or an array of { kind, t, data }) with `data` parsed. */
export function loadEvents(file) {
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  return (Array.isArray(rows) ? rows : rows.events || []).map((r) => ({ ...r, data: typeof r.data === 'string' ? JSON.parse(r.data) : r.data })).sort((a, b) => a.t - b.t);
}
/** [start, end] stretches (trace clock, ms) in which a note was recording. */
export function noteStretches(events) {
  const out = []; let open = null;
  for (const e of events) {
    if (e.kind === 'record:start') open = e.t;
    else if (e.kind === 'record:end' && open !== null) { out.push([open, e.t]); open = null; }
  }
  if (open !== null) out.push([open, Infinity]);
  return out;
}
const inside = (t, stretches) => stretches.some(([a, z]) => t >= a && t <= z);
/** The headset's labels as the page would have acted on them: { t, hand, gesture, intent, moved }. */
export function metaMoves(events) {
  const out = []; let last = null;
  for (const e of events.filter((x) => x.kind === 'input:microgesture')) {
    const { hand, gesture } = e.data, intent = THUMB[hand]?.[gesture] || gesture;
    let moved = intent !== 'none';
    if (moved && last && last.hand === hand && OPPOSITE[last.intent] === intent && e.t - last.t < RETURN_MS) moved = false;   // the return stroke
    if (intent !== 'none') last = { hand, intent, t: e.t };
    out.push({ t: e.t, hand, gesture, intent, moved });
  }
  return out;
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
  let traceFile = arg('trace'), eventsFile = arg('events');
  if (arg('session')) {
    const dir = arg('session');
    traceFile ??= fs.readdirSync(dir).filter((f) => /^trace.*\.ndjson(\.gz)?$/.test(f)).map((f) => path.join(dir, f))[0];
    eventsFile ??= fs.existsSync(path.join(dir, 'events.json')) ? path.join(dir, 'events.json') : null;
  }
  if (!traceFile) { console.error('usage: --session <folder> | --trace <file> [--events <events.json>] [--from <s> --to <s>]'); process.exit(1); }
  const { meta, frames, layout } = loadTrace(traceFile);
  const first = frames[0].t;
  const seconds = (name) => { if (arg(name) == null) return null; const v = Number(arg(name)); if (!Number.isFinite(v)) { console.error(`--${name} must be seconds from the first frame`); process.exit(1); } return v; };
  const from = seconds('from') != null ? first + seconds('from') * 1000 : -Infinity, to = seconds('to') != null ? first + seconds('to') * 1000 : Infinity;
  const events = eventsFile ? loadEvents(eventsFile) : [];
  const notes = noteStretches(events);
  const perMin = (n, s) => (s > 0 ? (n / (s / 60)).toFixed(1) : '-');
  console.log(`${path.basename(traceFile)}: ${frames.length} frames, ${((frames.at(-1).t - first) / 1000).toFixed(0)} s${meta?.about ? `, "${String(meta.about).slice(0, 70)}…"` : ''}${eventsFile ? `; ${events.length} events, ${notes.length} notes recorded` : ''}`);
  for (const side of ['left', 'right']) {
    if (!frames.some((f) => f[side === 'left' ? 'l' : 'r'])) continue;
    const r = readersOver(frames, layout, side, { from, to });
    const noteS = notes.reduce((m, [a, z]) => m + (Math.min(z, to, frames.at(-1).t) - Math.max(a, from, first)) / 1000, 0);
    const line = (name, list, pickKind) => {
      const inN = list.filter((e) => inside(e.t, notes)).length, kinds = {};
      for (const e of list) kinds[pickKind(e)] = (kinds[pickKind(e)] || 0) + 1;
      console.log(`  ${side} ${name.padEnd(9)} ${String(list.length).padStart(4)} fires, ${perMin(list.length, r.seconds).padStart(5)} a minute${notes.length ? ` (${inN} while a note recorded, ${perMin(inN, noteS)} a minute there; ${list.length - inN} outside, ${perMin(list.length - inN, r.seconds - noteS)} a minute)` : ''}  ${JSON.stringify(kinds)}`);
    };
    console.log(`  ${side}: tracked ${(100 * r.tracked / Math.max(1, r.frames)).toFixed(1)} % of ${r.seconds.toFixed(0)} s, lost ${r.lost} times`);
    line('ours', r.ours, (e) => e.intent);
    line('joystick', r.joystick, (e) => e.dir);
    if (events.length) {
      const logged = events.filter((e) => e.kind === 'input:thumb' && e.data.hand === side && e.t >= from && e.t <= to);
      const kinds = {}; for (const e of logged) kinds[e.data.intent] = (kinds[e.data.intent] || 0) + 1;
      console.log(`  ${side} page logged ${String(logged.length).padStart(4)} input:thumb live (display rate)  ${JSON.stringify(kinds)}`);
      const labels = metaMoves(events).filter((m) => m.hand === side && m.t >= from && m.t <= to);
      const moved = labels.filter((m) => m.moved);
      const byG = {}; for (const m of labels) byG[`${m.gesture}>${m.intent}`] = (byG[`${m.gesture}>${m.intent}`] || 0) + 1;
      console.log(`  ${side} headset   ${String(labels.length).padStart(4)} labels, ${moved.length} would move (${moved.filter((m) => inside(m.t, notes)).length} while a note recorded)  ${JSON.stringify(byG)}`);
    }
  }
  if (events.length) {
    const moves = events.filter((e) => e.kind === 'move');
    console.log(`  page moves logged: ${moves.length} (${moves.filter((e) => inside(e.t, notes)).length} while a note recorded): ${JSON.stringify(moves.reduce((m, e) => ((m[e.data.kind + (e.data.blocked ? ':blocked' : '')] = (m[e.data.kind + (e.data.blocked ? ':blocked' : '')] || 0) + 1), m), {}))}`);
  }
}
