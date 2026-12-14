// Measures how closely the emulated headset reproduces a worn one.
//
// Input: a data directory from worn sessions (glossy.db with the session log,
// traces/<project>/<session>.ndjson with the head and hand trace). The script
// picks parts of the recordings, replays each through a running driver
// (test/embodied/driver.mjs), and compares what the page logged during the
// replay with what it logged on the headset, event by event:
//
//   thumb   each thumb gesture the page's own detector read (same hand, same
//           reading, within 400 ms of the recorded moment)
//   labels  each thumb label the headset itself gave, delivered again through
//           the hand's gamepad (same hand, same label, within 400 ms)
//   notes   each start of a recording (within 1500 ms)
//
// For each kind it prints how many recorded events the replay reproduced
// (recall), how many replayed events were in the recording (precision), and
// F1, their harmonic mean. It also prints the frame rate the page reached in each
// part, since the detectors depend on it. The thumb F1 is the parity number: the thumb
// detector reads 25 hand joints over time, so it is the part of the page most
// sensitive to how the hands are emulated.
//
//   node test/embodied/driver.mjs --steady-hands &
//   node test/embodied/parity.mjs --data ../quest-2026-10-20 [--parts 12] [--seconds 60] [--port 3400]
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const DATA = path.resolve(arg('data'));
const DRIVER = `http://localhost:${arg('port', 3400)}`;
const PARTS = Number(arg('parts', 12)), PART_MS = Number(arg('seconds', 60)) * 1000;

const db = new DatabaseSync(path.join(DATA, 'glossy.db'), { readOnly: true });
const rows = db.prepare("select session, t, kind, data from events where kind in ('input:thumb','input:microgesture','record:start','setting') order by session, t").all()
  .map((e) => ({ session: e.session, t: e.t, kind: e.kind, ...JSON.parse(e.data) }));
const traceFiles = {};
for (const dir of fs.readdirSync(path.join(DATA, 'traces'))) for (const f of fs.readdirSync(path.join(DATA, 'traces', dir))) traceFiles[f.replace('.ndjson', '')] = path.join(DATA, 'traces', dir, f);

// candidate parts: at least one hand tracked in at least half the frames; the page's own detector was the one in use
const parts = [];
for (const [key, file] of Object.entries(traceFiles)) {
  const frames = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { const f = JSON.parse(l); return { t: f.t, hands: (f.l ? 1 : 0) + (f.r ? 1 : 0) }; });
  const mine = rows.filter((e) => e.session.startsWith(key));
  const toMeta = mine.find((e) => e.kind === 'setting' && e.thumbSource === 'meta')?.t ?? Infinity;   // after this the page's own detector no longer logged
  for (let from = frames[0].t; from + PART_MS <= frames[frames.length - 1].t; from += PART_MS) {
    const to = from + PART_MS; if (to > toMeta) break;
    const win = frames.filter((f) => f.t >= from && f.t <= to);
    if (win.length < PART_MS / 1000 * 10 || win.filter((f) => f.hands).length < win.length / 2) continue;
    const real = mine.filter((e) => e.t >= from && e.t <= to);
    parts.push({ key, file, from, to, real, thumbs: real.filter((e) => e.kind === 'input:thumb' && e.source === 'ours').length });
  }
}
// the busiest parts, at most three from one session, and two parts where the wearer made no thumb gesture at all
parts.sort((a, b) => b.thumbs - a.thumbs);
const chosen = [], per = {};
for (const p of parts) { if (chosen.length >= PARTS - 2) break; if ((per[p.key] = (per[p.key] || 0) + 1) > 3 || !p.thumbs) continue; chosen.push(p); }
chosen.push(...parts.filter((p) => !p.thumbs).slice(0, 2));

const act = async (body) => { const r = await fetch(`${DRIVER}/checker/act`, { method: 'POST', body: JSON.stringify(body) }); const j = await r.json(); if (j.error) throw new Error(j.error); return j; };
const state = async () => (await fetch(`${DRIVER}/checker/state`)).json();
// one-to-one matching in time order
const match = (real, got, same, tol) => { const used = new Set(); let hit = 0; for (const r of real) { const i = got.findIndex((g, k) => !used.has(k) && same(r, g) && Math.abs(g.t - r.t) <= tol); if (i >= 0) { used.add(i); hit++; } } return hit; };
const rates = [];
const total = { thumb: [0, 0, 0], labels: [0, 0, 0], notes: [0, 0, 0] };
const f1 = ([real, got, hit]) => { const r = real ? hit / real : 1, p = got ? hit / got : 1; return { recorded: real, replayed: got, matched: hit, recall: +r.toFixed(3), precision: +p.toFixed(3), f1: +(r + p ? 2 * r * p / (r + p) : 0).toFixed(3) }; };

for (const p of chosen) {
  const meta = p.real.filter((e) => e.kind === 'input:microgesture').map((e) => ({ t: e.t, hand: e.hand, gesture: e.gesture }));
  await state();   // start the driver's frame count for this part
  const done = await act({ replay: { trace: p.file, fromT: p.from, toT: p.to, head: true, meta } });
  const st = await state(), { began, t0 } = st.page.lastReplay, back = (t) => t0 + (t - began);   // the replay's clock → the recording's clock
  const got = (list) => list.map((e) => ({ ...e, t: back(e.t) })).filter((e) => e.t >= p.from - 50 && e.t <= p.to + 50);   // the same stretch of the recording's clock on both sides
  const line = { part: `${p.key} ${Math.round((p.from) / 1000)}s`, hz: st.page.hz }; rates.push(st.page.hz); void done;
  const kinds = {
    thumb: [p.real.filter((e) => e.kind === 'input:thumb' && e.source === 'ours'), got(st.thumb.filter((e) => e.source === 'ours')), (r, g) => r.hand === g.hand && r.intent === g.intent, 400],
    labels: [meta, got(st.micro), (r, g) => r.hand === g.hand && r.gesture === g.gesture, 400],
    notes: [p.real.filter((e) => e.kind === 'record:start'), got(st.recordStarts || []), () => true, 1500],
  };
  for (const [k, [real, mine, same, tol]] of Object.entries(kinds)) { const hit = match(real, mine, same, tol); total[k][0] += real.length; total[k][1] += mine.length; total[k][2] += hit; line[k] = `${hit}/${real.length} (replay ${mine.length})`; }
  console.log(JSON.stringify(line));
}
const slowest = Math.min(...rates.filter((r) => r != null));
if (slowest < 55) console.error(`the page ran as slowly as ${slowest} frames a second in one part; below about 55 the thumb detector reads differently, so run this again on a quieter machine`);
console.log(JSON.stringify({ parts: chosen.length, slowestFramesPerSecond: slowest, seconds: PART_MS / 1000, thumb: f1(total.thumb), labels: f1(total.labels), notes: f1(total.notes) }, null, 1));
