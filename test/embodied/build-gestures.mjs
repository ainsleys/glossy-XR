// Cuts a library of named thumb gestures out of recorded headset sessions, and
// keeps only the clips that the page reads the same way when replayed through
// the emulated headset.
//
// Input: a data directory from a worn session (glossy.db with the session log,
// traces/<project>/<session>.ndjson with the 20 Hz head and hand trace).
// For each thumb gesture the page's own detector logged, the part of the trace
// around it is a candidate. A running driver (test/embodied/driver.mjs) replays
// each candidate three times; it is kept when the page logs the same gestures
// each time. The library file only points into the trace files, so the
// recordings themselves stay where they are.
//
//   node test/embodied/driver.mjs &
//   node test/embodied/build-gestures.mjs --data ../quest-2026-10-20 --out ../quest-2026-10-20/gestures.json
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const DATA = path.resolve(arg('data'));
const OUT = path.resolve(arg('out', path.join(DATA, 'gestures.json')));
const DRIVER = `http://localhost:${arg('port', 3400)}`;
const PER_KIND = Number(arg('candidates', 14)), KEEP = Number(arg('keep', 6)), PLAYS = 3;
const BEFORE_MS = 1500, AFTER_MS = 500;

const db = new DatabaseSync(path.join(DATA, 'glossy.db'), { readOnly: true });
const events = db.prepare("select session, t, data from events where kind = 'input:thumb' order by session, t").all()
  .map((e) => ({ session: e.session, t: e.t, ...JSON.parse(e.data) })).filter((e) => e.source === 'ours');
const traceFiles = {};
for (const dir of fs.readdirSync(path.join(DATA, 'traces'))) for (const f of fs.readdirSync(path.join(DATA, 'traces', dir))) traceFiles[f.replace('.ndjson', '')] = path.join(DATA, 'traces', dir, f);
const traces = {};
const trace = (session) => { const key = Object.keys(traceFiles).find((k) => session.startsWith(k)); if (!key) return null; return (traces[key] ??= { file: traceFiles[key], frames: fs.readFileSync(traceFiles[key], 'utf8').split('\n').filter(Boolean).map((l) => { const f = JSON.parse(l); return { t: f.t, l: !!f.l, r: !!f.r }; }) }); };

// candidates: the hand is tracked through the whole window, and the window's gestures on that hand end with this one
const candidates = {};
for (const e of events) {
  const tr = trace(e.session); if (!tr) continue;
  // A brake is only read as the flick back after a push, so its clip starts before that push.
  let fromT = e.t - BEFORE_MS; const toT = e.t + AFTER_MS, key = e.hand === 'left' ? 'l' : 'r';
  if (e.intent === 'brake') { const push = events.filter((x) => x.session === e.session && x.hand === e.hand && x.intent === 'push' && x.t < e.t && e.t - x.t < 4000).pop(); if (!push) continue; fromT = push.t - BEFORE_MS; }
  const win = tr.frames.filter((f) => f.t >= fromT && f.t <= toT);
  if (win.length < 30 || win.some((f) => !f[key])) continue;
  const inWin = events.filter((x) => x.session === e.session && x.hand === e.hand && x.t >= fromT - 300 && x.t <= toT + 300);
  if (inWin[inWin.length - 1] !== e) continue;
  const expect = inWin.map((x) => x.intent);
  if (e.intent === 'push' && expect.length !== 1) continue;                    // a push on its own
  if (e.intent === 'brake' && expect.join() !== 'push,brake') continue;
  (candidates[`${e.intent}/${e.hand}`] ??= []).push({ trace: tr.file, fromT, toT, hand: e.hand, expect, session: e.session.slice(0, 8) });
}
// The headset's own labels (Meta's recogniser: swipe-left, swipe-right, swipe-forward, swipe-backward, tap-thumb). The
// recogniser itself cannot be run here, so a clip carries the label it gave, at the moment it gave it, and the driver
// delivers that label the way the headset does. Named "<hand>-<label>". Kept when the page logs the label once and its
// own detector reads the motion the same way on each of the three plays.
const labels = db.prepare("select session, t, data from events where kind = 'input:microgesture' order by session, t").all().map((e) => ({ session: e.session, t: e.t, ...JSON.parse(e.data) }));
for (const e of labels) {
  const tr = trace(e.session); if (!tr) continue;
  const fromT = e.t - 1200, toT = e.t + 400, key = e.hand === 'left' ? 'l' : 'r';
  const win = tr.frames.filter((f) => f.t >= fromT && f.t <= toT);
  if (win.length < 24 || win.some((f) => !f[key])) continue;
  if (labels.some((x) => x !== e && x.session === e.session && x.hand === e.hand && x.t >= fromT - 300 && x.t <= toT + 300)) continue;   // one label in the clip
  (candidates[`${e.gesture}/${e.hand}/meta`] ??= []).push({ trace: tr.file, fromT, toT, hand: e.hand, meta: [{ t: e.t, hand: e.hand, gesture: e.gesture }], session: e.session.slice(0, 8) });
}
const spread = (list, n) => list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor(i * list.length / n)]);
const act = async (body) => (await fetch(`${DRIVER}/checker/act`, { method: 'POST', body: JSON.stringify(body) })).json();
const thumbs = async () => (await (await fetch(`${DRIVER}/checker/state`)).json()).thumb;
const micros = async () => (await (await fetch(`${DRIVER}/checker/state`)).json()).micro;

const only = arg('only'); const library = only && fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}, report = {};
for (const [kind, list] of Object.entries(candidates)) {
  if (only && !kind.startsWith(only)) continue;
  const [intent, hand, byMeta] = kind.split('/');
  const name = byMeta ? `${hand}-${intent}` : hand === 'left' ? intent : `${intent}-right`;
  const tried = spread(list, PER_KIND); let kept = [];
  for (const c of tried) {
    let ok = 0;
    if (byMeta) {
      const reads = [];
      for (let i = 0; i < PLAYS; i++) {
        const b1 = (await thumbs()).length, b2 = (await micros()).length;
        await act({ replay: { trace: c.trace, fromT: c.fromT, toT: c.toT, head: false, hands: [c.hand], meta: c.meta }, wait: 1700 });
        const lab = (await micros()).slice(b2).filter((x) => x.hand === c.hand).map((x) => x.gesture);
        if (lab.join() === intent) ok++;
        reads.push((await thumbs()).slice(b1).filter((x) => x.hand === c.hand && x.source === 'ours').map((x) => x.intent).join());
      }
      if (ok === PLAYS && reads.every((r) => r === reads[0])) kept.push({ trace: c.trace, fromT: c.fromT, toT: c.toT, hand: c.hand, meta: c.meta, ours: reads[0] ? reads[0].split(',') : [] });
      continue;
    }
    for (let i = 0; i < PLAYS; i++) {
      const before = (await thumbs()).length;
      await act({ replay: { trace: c.trace, fromT: c.fromT, toT: c.toT, head: false, hands: [c.hand] }, wait: 1700 });   // the wait lets the detector forget the last slide
      const got = (await thumbs()).slice(before).filter((x) => x.hand === c.hand && x.source === 'ours').map((x) => x.intent);
      if (got.join() === c.expect.join()) ok++;
    }
    if (ok === PLAYS) kept.push({ trace: c.trace, fromT: c.fromT, toT: c.toT, hand: c.hand, expect: c.expect });
  }
  report[name] = { inSessions: list.length, tried: tried.length, readTheSameThreeTimes: kept.length };
  if (kept.length) library[name] = kept.slice(0, KEEP);
  console.log(name, JSON.stringify(report[name]));
}
fs.writeFileSync(OUT, JSON.stringify(library, null, 1));
console.log(`wrote ${OUT}`);
