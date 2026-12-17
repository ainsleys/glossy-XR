// Measures the replayed pinch rule (pinch-rule.mjs) against worn sessions, the way the driver replays them: joints
// interpolated between trace frames and the rule stepped 90 times a second on the trace clock.
//
//   node test/embodied/pinch-rule-over-traces.mjs --traces <folder of .ndjson traces> --db <glossy.db> [--clips <clips.json>]
//
// Over each whole trace it counts the right hand's pinch starts and matches them against the right-hand selects the
// headset logged (play:start, and record:start or record:blocked with source pinch; a start within 300 ms before or
// 100 ms after a logged select matches it). The log holds only selects that did something, so unmatched starts are
// not all false. With --clips (the list playback-baseline.mjs takes: { trace, fromT, toT, closeT, selectT }) it also
// replays each cut clip alone and reports how many pinches it gives and where the contact falls against the headset's
// select; the replayed select comes PINCH_DELAY_MS after the contact. The traces and database stay where they are;
// nothing is written.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pinchStep, PINCH_DELAY_MS } from './pinch-rule.mjs';

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const TRACES = arg('traces'), DB = arg('db'), CLIPS = arg('clips');
if (!TRACES || !DB) { console.error('usage: --traces <folder> --db <glossy.db> [--clips <clips.json>]'); process.exit(1); }

const gapOf = (J) => Math.hypot(J[12] - J[27], J[13] - J[28], J[14] - J[29]);
const lerp = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const load = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && 'r' in x);
/** The rule over frames at 90 Hz, as the driver: [{ t, event }] for each start and end, with the gap in mm. A lost hand is skipped, as the driver skips it. */
function run(frames, hz = 90) {
  const s = {}, ev = []; let i = 0;
  for (let t = frames[0].t; t <= frames.at(-1).t; t += 1000 / hz) {
    while (i < frames.length - 2 && frames[i + 1].t <= t) i++;
    const a = frames[i], b = frames[Math.min(i + 1, frames.length - 1)];
    if (!a.r || !b.r || b.t - a.t > 250) continue;
    const k = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 0, gap = gapOf(lerp(a.r, b.r, k));
    const e = pinchStep(s, gap, t); if (e) ev.push({ t: Math.round(t), event: e, gapMm: +(gap * 1000).toFixed(1) });
  }
  return ev;
}

const db = new DatabaseSync(DB, { readOnly: true });
const logged = {};
for (const r of db.prepare("select substr(session, 1, 8) s, kind, data, t from events where kind in ('play:start', 'record:start', 'record:blocked')").all()) {
  const d = JSON.parse(r.data); if (r.kind !== 'play:start' && d.source !== 'pinch') continue;
  (logged[r.s] ??= []).push(r.t);
}
let starts = 0, matched = 0, total = 0;
console.log('whole traces, right hand:');
for (const f of fs.readdirSync(TRACES).filter((f) => f.endsWith('.ndjson')).sort()) {
  const frames = load(path.join(TRACES, f)); if (!frames.some((x) => x.r)) continue;
  const sel = logged[f.slice(0, 8)] || [], st = run(frames).filter((e) => e.event === 'start').map((e) => e.t);
  const m = sel.filter((t) => st.some((x) => x >= t - 300 && x <= t + 100)).length;
  starts += st.length; matched += m; total += sel.length;
  console.log(`  ${f.slice(0, 8)}: ${st.length} pinch starts, ${m} of ${sel.length} logged selects matched`);
}
console.log(`  total: ${starts} pinch starts, ${matched} of ${total} logged selects matched`);
if (CLIPS) {
  console.log('cut clips, replayed alone:');
  const clips = JSON.parse(fs.readFileSync(CLIPS, 'utf8')); let one = 0;
  clips.forEach((c, n) => {
    const frames = load(c.trace).filter((f) => f.t >= c.fromT && f.t <= c.toT), ev = run(frames), st = ev.filter((e) => e.event === 'start');
    if (st.length === 1) one++;
    const contact = st[0] ? st[0].t - c.selectT : null;
    console.log(`  clip ${n}: ${st.length} pinch${st.length === 1 ? '' : 'es'}${st[0] ? `, contact ${contact} ms from the headset's select (replayed select ${contact + PINCH_DELAY_MS} ms), gap ${st[0].gapMm} mm` : ''}`);
  });
  console.log(`  ${one} of ${clips.length} clips give exactly one pinch`);
}
